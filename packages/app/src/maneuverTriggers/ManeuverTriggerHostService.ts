import {
  type ArmedTrigger,
  type ArmTriggerInput,
  buildCurrentOrbit,
  compareThreshold,
  EMPTY_TRIGGER_SNAPSHOT,
  type FrozenPlanInputs,
  fireTriggerPlan,
  type ManeuverTriggerService,
  type ThresholdOp,
  type TriggerFailure,
  type TriggerSnapshot,
} from "@ksp-gonogo/components";
import { safeRandomUuid } from "@ksp-gonogo/core";
import { LocalStorageStore } from "@ksp-gonogo/data";
import {
  bodyRadiusOf,
  getActiveTimelineEpoch,
  getOrbitSolve,
  getSystemBodies,
  getValue,
  getVesselIdentity,
  getVesselOrbit,
  getVesselTarget,
  getVesselTargetAt,
  getViewUt,
  holdActiveTopicRead,
  onActiveTimelineFrame,
  ProviderOrbitSolver,
  resolveValueTopic,
  sampleActiveReading,
} from "@ksp-gonogo/sitrep-client";
import { magnitudeOf, type Quantityish } from "@ksp-gonogo/ui-kit";
import type { PeerHostService } from "../peer/PeerHostService";
import { viewUtSeconds } from "../telemetry/viewUtSeconds";

/**
 * Main-screen owner of conditional maneuver triggers.
 *
 * Responsibilities:
 *   - Maintain the canonical trigger list (persisted in localStorage so a
 *     reload doesn't lose armed conditions, including ones armed by a
 *     station, which is the whole point of moving them off the widget).
 *   - Evaluate every trigger's condition on each ingested stream frame, and
 *     once more at arm time so a condition that already holds fires without
 *     waiting for the next one. A trigger fires once, when the comparison
 *     first holds. The stream frame is the only clock here: there is no
 *     independent timer, so a trigger is only ever as live as the stream.
 *   - On fire: recompute the plan from the trigger's frozen inputs against
 *     the *current* orbit, then dispatch each burn via the stream. A fired
 *     trigger leaves the list, and comes back carrying what went wrong when
 *     no plan could be computed or any burn was not taken.
 *   - Auto-clear triggers whose observed vessel identity no longer matches
 *     the one it was armed against, a circularize armed for vessel A
 *     shouldn't fire on vessel B.
 *   - Follow a game load: a trigger armed after the instant the game went
 *     back to is dropped, and one that fired after it is armed again.
 *   - Broadcast snapshots to connected peers; accept arm / cancel from
 *     them via the host service.
 *
 * `readLiveOrbit()`/`readVesselName()` read the vessel's own orbit, the
 * current target's orbit, and vessel identity off the non-hook
 * `getVesselOrbit()`/`getVesselTarget()`/`getVesselIdentity()` accessors
 * (`@ksp-gonogo/sitrep-client`): the same `TimelineStore` a mounted widget's
 * `useTelemetry` would read. An armed
 * trigger's own `dataKey` is operator-picked but never arbitrary: the widget's
 * `DataKeyPicker` only offers `@ksp-gonogo/data`'s `useNumericFields`, so the threshold read
 * and the maneuver-node fire (`dispatchActiveCommand`) both ride the stream.
 * Each armed trigger holds its own subscription to the Topic its condition
 * reads, and compares only a reading the stream is currently reporting.
 */

const STORAGE_KEY = "gonogo.maneuverTriggers.list";
const FLOWN_STORAGE_KEY = "gonogo.maneuverTriggers.flown";

/** How many fired triggers are kept for a load to arm again. */
const FLOWN_KEPT = 20;

/** A persisted trigger's frozen plan inputs, and an empty set when the record
 *  carried none: a trigger with no inputs fires against nothing. */
function asFrozenPlanInputs(inputs: unknown): FrozenPlanInputs {
  return typeof inputs === "object" && inputs !== null
    ? (inputs as FrozenPlanInputs)
    : ({} as FrozenPlanInputs);
}

/**
 * Takes a wire quantity's magnitude, for handing to the orbital solver.
 *
 * `computePlan` and everything under it is closed-form Keplerian maths: it
 * multiplies semi-major axes by gravitational parameters and takes square
 * roots of the results, and there is no unit token that names what those
 * intermediates are. So `PlanInputs` carries the orbital elements as plain
 * numbers, canonical SI, and this is the one place their units come off. Time
 * is the exception: the instant stays a `Value<"ut">` all the way to the burn.
 *
 * That the element maths is unit-blind is not a hole the unit system should paper
 * over: the values going in are checked, the burn coming out is re-declared,
 * and in between is maths that reasons about dimensions the registry has no
 * names for.
 *
 * `undefined` rather than the canonical `null`, because `PlanInputs` declares
 * its optional fields that way and the solver's own guards read `undefined`.
 * The unwrap is ui-kit's, so an absent field cannot become a number here.
 */
function solverInput(v: Quantityish): number | undefined {
  return magnitudeOf(v) ?? undefined;
}

/** What a firing trigger's burn is planned from, read on demand when it fires. */
const PLAN_TOPICS = ["vessel.orbit", "vessel.target", "trackingStation.bodies"];

/** The part of the peer host this service uses: the trigger requests it hears and the snapshots it sends. */
export type ManeuverTriggerPeerHost = Pick<
  PeerHostService,
  | "broadcast"
  | "sendToPeer"
  | "onTriggerArm"
  | "onTriggerCancel"
  | "onPeerConnect"
>;

export interface ManeuverTriggerHostOptions {
  nowMs?: () => number;
  storage?: Storage;
}

export class ManeuverTriggerHostService implements ManeuverTriggerService {
  private triggers: ArmedTrigger[] = [];
  private listeners = new Set<(snap: TriggerSnapshot) => void>();
  private fired = new Set<string>();
  /**
   * The wire subscription each armed trigger keeps on the Topic its condition
   * reads, by trigger id. Without one the Topic arrives only while some widget
   * happens to show it, and a condition on a field nothing shows never fires.
   */
  private holds = new Map<string, () => void>();
  /** The subscriptions to what a firing trigger plans from, held while any trigger waits. */
  private planHolds: Array<() => void> = [];
  private vesselUnsub: (() => void) | null = null;
  /** Every peer subscription this service holds, released on dispose so a replaced service stops hearing stations. */
  private peerUnsubs: Array<() => void> = [];
  /** The snapshot last handed to listeners and peers, serialised, so an unchanged one is not sent again. */
  private lastEmitted: string | null = null;
  private host: ManeuverTriggerPeerHost | null;
  private store: LocalStorageStore<ArmedTrigger[]>;
  /** Triggers whose burns were all taken, kept so a load to before they fired can arm them again. */
  private flownStore: LocalStorageStore<ArmedTrigger[]>;
  /** The epoch each store showed at its last frame, so a frame can tell a new timeline from one more frame of the same. */
  private epochs = new WeakMap<object, number>();
  private readonly nowMs: () => number;

  constructor(
    host: ManeuverTriggerPeerHost | null,
    opts: ManeuverTriggerHostOptions = {},
  ) {
    this.host = host;
    this.nowMs = opts.nowMs ?? (() => Date.now());
    this.store = new LocalStorageStore<ArmedTrigger[]>({
      key: STORAGE_KEY,
      defaults: [],
      storage: opts.storage ?? globalThis.localStorage,
    });
    this.flownStore = new LocalStorageStore<ArmedTrigger[]>({
      key: FLOWN_STORAGE_KEY,
      defaults: [],
      storage: opts.storage ?? globalThis.localStorage,
    });
    this.load();
    this.bindPeerListeners();
    this.bindVesselWatcher();
    // Evaluate once on startup so an already-true condition (rare but
    // possible: page reload after telemetry has crossed the threshold)
    // fires immediately rather than waiting for the next stream frame.
    this.evaluate();
  }

  dispose(): void {
    this.vesselUnsub?.();
    this.vesselUnsub = null;
    for (const release of this.peerUnsubs) release();
    this.peerUnsubs = [];
    for (const release of this.holds.values()) release();
    this.holds.clear();
    this.releasePlanHolds();
    this.listeners.clear();
  }

  // ── Public API ──────────────────────────────────────────────────────

  snapshot(): TriggerSnapshot {
    return {
      triggers: [...this.triggers],
      vesselName: this.readVesselName(),
    };
  }

  subscribe(cb: (snap: TriggerSnapshot) => void): () => void {
    this.listeners.add(cb);
    return () => this.listeners.delete(cb);
  }

  arm(input: ArmTriggerInput): void {
    this.armFor(input, "main");
  }

  cancel(id: string): void {
    // A trigger whose nodes are already sent has nothing left to cancel.
    if (this.triggers.some((t) => t.id === id && t.sent)) return;
    const before = this.triggers.length;
    this.triggers = this.triggers.filter((t) => t.id !== id);
    this.fired.delete(id);
    this.syncHolds();
    if (this.triggers.length !== before) {
      this.persist();
      this.emit();
    }
  }

  // ── Internals ───────────────────────────────────────────────────────

  private armFor(input: ArmTriggerInput, createdBy: string): void {
    const trigger: ArmedTrigger = {
      id: generateId(),
      dataKey: input.dataKey,
      op: input.op,
      value: input.value,
      inputs: input.inputs,
      vesselName: this.readVesselName(),
      createdAt: this.nowMs(),
      armedAtUt: viewUtSeconds(),
      createdBy,
    };
    this.triggers.push(trigger);
    this.persist();
    this.emit();
    this.evaluate();
  }

  private bindPeerListeners(): void {
    if (!this.host) return;
    this.peerUnsubs.push(
      this.host.onTriggerArm((peerId, msg) => {
        this.armFor(
          {
            dataKey: msg.dataKey,
            op: msg.op as ThresholdOp,
            value: msg.value,
            inputs: msg.inputs as FrozenPlanInputs,
          },
          peerId,
        );
      }),
      this.host.onTriggerCancel((_peerId, id) => {
        this.cancel(id);
      }),
      // A change-only broadcast never reaches a station that joins between changes.
      this.host.onPeerConnect((peerId) => {
        this.host?.sendToPeer(peerId, {
          type: "trigger-snapshot",
          snapshot: this.snapshot(),
        });
      }),
    );
  }

  private bindVesselWatcher(): void {
    // Vessel-identity/orbit reads ride the stream (`getVesselIdentity()` et
    // al, sampled on demand: see `readLiveOrbit`/`readVesselName`), so this
    // watches for a new stream FRAME rather than subscribing per key. The same
    // frame tick re-evaluates every armed trigger's `dataKey` threshold below
    // (`evaluate()`).
    this.vesselUnsub = onActiveTimelineFrame(() => {
      this.noteTimeline();
      // Vessel changed: drop triggers for the old one. A `live` of null is
      // "no identity read yet", not "a different vessel", so it drops nothing.
      const live = this.readVesselName();
      const before = this.triggers.length;
      this.triggers = this.triggers.filter(
        (t) => t.vesselName === null || live === null || t.vesselName === live,
      );
      this.pruneFired();
      if (this.triggers.length !== before) {
        this.persist();
      }
      // A renamed vessel changes the snapshot, so it still reaches peers and the UI.
      this.emit();
      this.evaluate();
    });
  }

  /**
   * Follows the game onto a new timeline (a revert, a quickload), compared per
   * store as the go/no-go poll does: a replay's epoch and the live stream's are
   * unrelated numbers.
   */
  private noteTimeline(): void {
    const now = getActiveTimelineEpoch();
    if (!now) return;
    const prev = this.epochs.get(now.store);
    this.epochs.set(now.store, now.epoch);
    if (prev === undefined || now.epoch <= prev) return;
    const loadedUt = viewUtSeconds();
    if (loadedUt === undefined) return;
    this.followLoad(loadedUt);
  }

  /**
   * The game went back to `loadedUt`. A trigger armed after it was armed on a
   * flight that no longer happened, and one that fired after it has not fired
   * on this one, so it waits on its condition again under a new id: a burn still
   * settling from the old flight then finds nothing listed to settle.
   */
  private followLoad(loadedUt: number): void {
    const after = (ut: number | undefined) => ut !== undefined && ut > loadedUt;
    const rearm = (t: ArmedTrigger): ArmedTrigger => ({
      ...t,
      id: generateId(),
      sent: undefined,
      failure: undefined,
      firedAtUt: undefined,
    });
    const kept = this.triggers
      .filter((t) => !after(t.armedAtUt))
      .map((t) => (after(t.firedAtUt) ? rearm(t) : t));
    const flown = this.flownStore.get();
    const back = flown
      .filter((t) => t.armedAtUt !== undefined && !after(t.armedAtUt))
      .filter((t) => after(t.firedAtUt))
      .map(rearm);
    const stillFlown = flown.filter(
      (t) => !after(t.armedAtUt) && !after(t.firedAtUt),
    );
    this.triggers = [...kept, ...back];
    this.fired.clear();
    this.flownStore.set(stillFlown);
    this.persist();
  }

  /**
   * Drops every `fired` id that no longer names a listed trigger.
   *
   * `fired` exists to stop a trigger firing twice while it is still listed,
   * which is only the case when a dispatch left it there. A trigger removed on
   * firing, on a vessel swap or by the operator can never be seen again, so
   * its id is dead weight: ids are minted per arm and never reused.
   */
  private pruneFired(): void {
    if (this.fired.size === 0) return;
    const listed = new Set(this.triggers.map((t) => t.id));
    for (const id of this.fired) {
      if (!listed.has(id)) this.fired.delete(id);
    }
  }

  private releasePlanHolds(): void {
    for (const release of this.planHolds) release();
    this.planHolds = [];
  }

  private syncPlanHolds(wanted: boolean): void {
    if (!wanted) {
      this.releasePlanHolds();
      return;
    }
    if (this.planHolds.length > 0) return;
    this.planHolds = PLAN_TOPICS.map((topic) =>
      holdActiveTopicRead(topic, "maneuver-trigger"),
    );
  }

  /** Hold the Topic of every trigger still waiting on its condition, and what its burn is planned from, and let go of the rest. */
  private syncHolds(): void {
    const waiting = new Map(
      this.triggers.filter((t) => !t.failure && !t.sent).map((t) => [t.id, t]),
    );
    for (const [id, release] of this.holds) {
      if (waiting.has(id)) continue;
      release();
      this.holds.delete(id);
    }
    for (const [id, trigger] of waiting) {
      if (this.holds.has(id)) continue;
      const topic = resolveValueTopic(trigger.dataKey);
      if (topic === undefined) continue;
      this.holds.set(id, holdActiveTopicRead(topic, "maneuver-trigger"));
    }
    this.syncPlanHolds(waiting.size > 0);
  }

  /**
   * The condition's field as the stream reports it now, or `undefined` when
   * there is no current report. A value the stream has stopped sending is not
   * compared: a burn must not be commanded on a figure nothing is updating.
   */
  private readCondition(dataKey: string): number | undefined {
    const topic = resolveValueTopic(dataKey);
    if (topic === undefined) return undefined;
    if (sampleActiveReading<unknown>(topic).state !== "observed") {
      return undefined;
    }
    return getValue(dataKey);
  }

  private evaluate(): void {
    this.syncHolds();
    if (this.triggers.length === 0) {
      this.fired.clear();
      return;
    }
    const live = this.readVesselName();
    let mutated = false;
    for (const t of [...this.triggers]) {
      // Vessel mismatch: drop. Only against a vessel identity we actually
      // have, so a trigger restored from storage before the first frame
      // survives until there is a live name to disagree with.
      if (t.vesselName !== null && live !== null && t.vesselName !== live) {
        this.triggers = this.triggers.filter((x) => x.id !== t.id);
        mutated = true;
        continue;
      }
      if (this.fired.has(t.id) || t.failure || t.sent) continue;
      const value = this.readCondition(t.dataKey);
      if (value === undefined) continue;
      if (!compareThreshold(value, t.op, t.value)) continue;
      this.fired.add(t.id);
      // Listed as sent until its burns settle, so the operator sees a fired trigger while its nodes travel.
      const firedAtUt = viewUtSeconds();
      this.triggers = this.triggers.map((x) =>
        x.id === t.id ? { ...x, sent: true, firedAtUt } : x,
      );
      this.fire({ ...t, firedAtUt });
      mutated = true;
    }
    this.pruneFired();
    if (mutated) {
      this.syncHolds();
      this.persist();
      this.emit();
    }
  }

  private fire(trigger: ArmedTrigger): void {
    const live = this.readLiveOrbit();
    fireTriggerPlan(trigger.id, { ...trigger.inputs, ...live }, (failure) =>
      this.settle(trigger, failure),
    );
  }

  /** Drops a sent trigger once its burns settle, or keeps it carrying what went wrong so every screen shows it until it is dismissed. */
  private settle(
    trigger: ArmedTrigger,
    failure: TriggerFailure | undefined,
  ): void {
    // Cancelled-by-vessel-change or disposed meanwhile: nothing is listed to settle.
    if (!this.triggers.some((t) => t.id === trigger.id)) return;
    this.triggers = this.triggers.flatMap((t) => {
      if (t.id !== trigger.id) return [t];
      return failure ? [{ ...trigger, sent: undefined, failure }] : [];
    });
    if (!failure) {
      this.flownStore.set(
        [...this.flownStore.get(), { ...trigger, sent: undefined }].slice(
          -FLOWN_KEPT,
        ),
      );
    }
    this.pruneFired();
    this.persist();
    this.emit();
  }

  private readonly orbits = new ProviderOrbitSolver(() => this.evaluate());

  private readLiveOrbit() {
    const orbit = getVesselOrbit();
    const bodies = getSystemBodies();
    const target = getVesselTarget();
    const targetOrbit = target?.orbit;
    /*
     * The target's own orbit, solved here: the same `solveOrbit` the craft's
     * orbit goes through, on the target's elements at the same instant, the received edge.
     * The altitude needs the TARGET's reference body, not the craft's, which is
     * why the radius is resolved from its own `referenceBodyIndex`.
     */
    const currentUT = getViewUt();
    /* Where the target is on its orbit at the instant its own reading is for, which only the provider can say; nothing until it answers. */
    const targetSolved = this.orbits.solve(
      targetOrbit ?? undefined,
      getVesselTargetAt(),
      bodyRadiusOf(getSystemBodies(), targetOrbit?.referenceBodyIndex),
    );
    /*
     * The craft's own orbit through the same `solveOrbit` the target's goes
     * through, reached here by the non-hook `getOrbitSolve` because the model's
     * refusal is what says whether these figures exist at all, and a payload
     * read carries no model. `null` from it leaves every figure below
     * `undefined`, which `buildCurrentOrbit` already treats as nothing to plan
     * against.
     */
    const solve = getOrbitSolve();
    return {
      currentOrbit: buildCurrentOrbit({
        sma: solverInput(orbit?.sma),
        ecc: solverInput(orbit?.ecc),
        ApR: solve?.apoapsisRadius ?? undefined,
        PeR: solve?.periapsisRadius ?? undefined,
        timeToAp: solve?.timeToAp ?? undefined,
        timeToPe: solve?.timeToPe ?? undefined,
      }),
      // The instant the orbit above is solved at, so a countdown added to it names an absolute UT.
      currentUT,
      // The parent body's GM as the orbit carries it; 0 is the planner's own "no mu" and plans nothing.
      mu: solverInput(orbit?.mu) ?? 0,
      trueAnomaly: solve?.trueAnomaly ?? undefined,
      orbitedIndex: orbit?.referenceBodyIndex,
      argPe: solverInput(orbit?.argPe),
      inclination: solverInput(orbit?.inc),
      lan: solverInput(orbit?.lan),
      targetInclinationLive: solverInput(targetOrbit?.inc),
      targetLanLive: solverInput(targetOrbit?.lan),
      targetSma: solverInput(targetOrbit?.sma),
      targetPeA: targetSolved?.periapsisAlt ?? undefined,
      targetArgPe: solverInput(targetOrbit?.argPe),
      targetTrueAnomaly: targetSolved?.trueAnomaly ?? undefined,
      targetPeriod: targetSolved?.period ?? undefined,
      /*
       * Off the wire, by index, never by name against the bundled stock
       * bodies: under a planet pack the names do not match, the lookup
       * misses, and a transfer that needs a radius quietly plans nothing.
       */
      bodyRadius: solverInput(
        bodyRadiusOf(bodies, getVesselIdentity()?.parentBodyIndex) ??
          bodyRadiusOf(bodies, orbit?.referenceBodyIndex),
      ),
    };
  }

  private readVesselName(): string | null {
    return getVesselIdentity()?.name ?? null;
  }

  private emit(): void {
    const snap = this.snapshot();
    const key = JSON.stringify(snap);
    if (key === this.lastEmitted) return;
    this.lastEmitted = key;
    for (const cb of this.listeners) cb(snap);
    this.host?.broadcast({ type: "trigger-snapshot", snapshot: snap });
  }

  private persist(): void {
    this.store.set(this.triggers);
  }

  private load(): void {
    const parsed = this.store.get();
    if (Array.isArray(parsed)) {
      this.triggers = parsed
        .map(migrateTrigger)
        .filter((t): t is ArmedTrigger => t !== null && !t.sent);
    }
  }
}

function migrateTrigger(raw: unknown): ArmedTrigger | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  if (
    typeof r.id !== "string" ||
    typeof r.dataKey !== "string" ||
    typeof r.value !== "number" ||
    typeof r.op !== "string"
  ) {
    return null;
  }
  return {
    id: r.id,
    dataKey: r.dataKey,
    op: r.op as ThresholdOp,
    value: r.value,
    inputs: asFrozenPlanInputs(r.inputs),
    vesselName: typeof r.vesselName === "string" ? r.vesselName : null,
    createdAt: typeof r.createdAt === "number" ? r.createdAt : Date.now(),
    createdBy: typeof r.createdBy === "string" ? r.createdBy : "main",
    failure:
      typeof r.failure === "object" && r.failure !== null
        ? (r.failure as TriggerFailure)
        : undefined,
  };
}

function generateId(): string {
  if (typeof crypto !== "undefined" && "randomUUID" in crypto) {
    return safeRandomUuid();
  }
  return `trigger_${Date.now().toString(36)}_${Math.random()
    .toString(36)
    .slice(2, 10)}`;
}

export { EMPTY_TRIGGER_SNAPSHOT };
