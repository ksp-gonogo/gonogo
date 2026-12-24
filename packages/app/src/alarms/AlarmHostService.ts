import {
  anotherFlight,
  forgetPlanStepFired,
  handOverPlanFires,
  planStepFiredAt,
  planStepsFiredOn,
  recordPlanStepFired,
} from "@ksp-gonogo/components";
import { safeRandomUuid } from "@ksp-gonogo/core";
import { LocalStorageStore } from "@ksp-gonogo/data";
import { logger } from "@ksp-gonogo/logger";
import {
  estimateOneWayDelaySeconds,
  getActiveTelemetryClient,
  getActiveTimelineEpoch,
  getGameUtNow,
  getVesselIdentity,
  hasActiveCraftReadingArrived,
  lightSecondsPerMetre,
  sampleActiveReading,
  sampleActiveTopic,
} from "@ksp-gonogo/sitrep-client";
import {
  type ActiveVessel,
  type CommandCentreEntry,
  type CommsDelay,
  type CommsPath,
  type ManeuverNode,
  type SystemBodies,
  type TrackingStationCatalog,
  value,
} from "@ksp-gonogo/sitrep-sdk";
import { dispatchActionGroup } from "../dispatchActionGroup";
import type { HostJobs } from "../hosting/HostJobs";
import type { PeerHostService } from "../peer/PeerHostService";
import { getSitrepHello } from "../telemetry/sitrepRuntime";
import { viewUtSeconds } from "../telemetry/viewUtSeconds";
import { AlarmPeerBridge } from "./AlarmPeerBridge";
import { AlarmWarpPlanner } from "./AlarmWarpPlanner";
import { FirstSignalWatch } from "./FirstSignalWatch";
import {
  type EditedInGame,
  MAX_ACKNOWLEDGED_KEPT,
  ScetAlarmBridge,
} from "./ScetAlarmBridge";
import {
  type Alarm,
  type AlarmOwner,
  type AlarmSnapshot,
  type AlarmTrigger,
  DEFAULT_WARP_SAFETY_MARGIN_SECONDS,
  MAX_WARP_SAFETY_MARGIN_SECONDS,
  MIN_WARP_SAFETY_MARGIN_SECONDS,
  parseAlarm,
} from "./types";
import { WarpControl } from "./WarpControl";
import { WarpObserver } from "./WarpObserver";

/**
 * Main-screen mission-alarm service.
 *
 * Responsibilities:
 *   - Maintain the canonical alarm list (persisted in localStorage).
 *   - Have the simulation watch every alarm (`ScetAlarmBridge`), and move an
 *     alarm to `firing` when the simulation says it fired. Nothing here judges
 *     a condition: the simulation evaluates every alarm and stops the warp
 *     itself.
 *   - Tick at 1 Hz on the SDK's view time (`getViewUt`) to settle the banner
 *     window, drive the warp-to ladder and reconcile with the simulation.
 *   - Watch observed warp state for unscheduled changes (warp went up
 *     without an alarm commanding it or a station explicitly asking for
 *     it): surface as `unscheduledWarp` in the snapshot.
 *   - Broadcast snapshots to connected peers via the host service.
 *   - Accept add / update / delete from peers via the host service.
 *
 * The stateful pieces are extracted into collaborating modules:
 *   - `AlarmWarpPlanner`: the closest/eligible-alarm queries `WarpControl`
 *     asks.
 *   - `WarpControl`: the warp-to controller.
 *   - `WarpObserver`: warp telemetry + unscheduled-warp detection.
 *   - `AlarmPeerBridge`: peer event wiring and broadcasts.
 */

/** How far behind the latch the clock may read before the fire is taken as belonging to a timeline that is gone: view-time jitter is well inside it. */
const REWIND_TOLERANCE_SECONDS = 1;

const STORAGE_KEY = "gonogo.alarms.list";
const WARP_MARGIN_STORAGE_KEY = "gonogo.alarms.warpSafetyMargin";
const SCET_ARMED_STORAGE_KEY = "gonogo.alarms.scetArmed";
const ACKNOWLEDGED_STORAGE_KEY = "gonogo.alarms.acknowledged";
const REMOVED_STORAGE_KEY = "gonogo.alarms.removed";
const PLAN_REVISION_STORAGE_KEY = "gonogo.alarms.planRevision";

/** The start of 2025 in Unix time, which plan revisions count seconds from so that they fit the contract's 32-bit count. */
const REVISION_EPOCH_MS = Date.UTC(2025, 0, 1);

type SnapshotListener = (snapshot: AlarmSnapshot) => void;
type FireListener = (alarm: Alarm) => void;

/** How long after warp comes down its fire notice may still arrive and be read, real seconds. */
const STOP_REPORT_SLACK_SECONDS = 10;

export interface AlarmHostOptions {
  nowMs?: () => number;
  tickIntervalMs?: number;
  storage?: Storage;
  /**
   * One-way signal delay to the craft, seconds. Defaults to the live
   * `comms.delay` reading; a test injects its own.
   */
  getOwltSeconds?: () => number;
  /**
   * The host's own jobs connection, which the simulation's copy of every alarm
   * is armed through. Omitted on a screen that holds none.
   */
  hostJobs?: HostJobs;
}

/** A node-bound time trigger naming the active craft, when there is one to name. */
function boundToActiveCraft(trigger: AlarmTrigger): AlarmTrigger {
  if (trigger.kind !== "time" || !trigger.node || trigger.node.vesselId) {
    return trigger;
  }
  const craft = getVesselIdentity()?.vesselId;
  if (!craft) return trigger;
  return { ...trigger, node: { ...trigger.node, vesselId: craft } };
}

/**
 * The current one-way delay off the wire, or 0 where there is none.
 *
 * Read through `sampleActiveTopic` because this is a headless service with no
 * widget to hang a hook on, the same way it reads `vessel.control` to resolve
 * an action group. A null `oneWaySeconds` means "NO PATH" rather than a measured
 * zero, but for the one thing this feeds (how much room to leave at the end of
 * a warp) an unmeasurable link and a LAN link both come back to the operator's
 * own configured margin, so both collapse to 0 here.
 */
function readOwltSeconds(): number {
  const seconds =
    sampleActiveTopic<CommsDelay>("comms.delay")?.oneWaySeconds?.magnitude;
  return typeof seconds === "number" && Number.isFinite(seconds) && seconds > 0
    ? seconds
    : 0;
}

export class AlarmHostService {
  private alarms: Alarm[] = [];
  private snapshotListeners = new Set<SnapshotListener>();
  private fireListeners = new Set<FireListener>();
  private tickHandle: ReturnType<typeof setInterval> | null = null;
  private observedUT: number | null = null;
  private readonly firstSignal = new FirstSignalWatch({
    readActive: () => {
      const reading = sampleActiveReading<ActiveVessel>("ksp.activeVessel");
      if (reading.state === "absent") return "none";
      return reading.state === "observed" || reading.state === "held"
        ? { vesselId: reading.value.vesselId, name: reading.value.name }
        : null;
    },
    gameUtNow: () => getGameUtNow()?.valueOf() ?? null,
    ownDataObserved: () => {
      const flight = sampleActiveReading<unknown>("vessel.flight");
      return flight.state === "observed";
    },
    ownDataArrived: () => hasActiveCraftReadingArrived("vessel.flight"),
    readEstimate: () => {
      const scale = this.lastSecondsPerMetre;
      const now = getGameUtNow()?.valueOf();
      const active = sampleActiveReading<ActiveVessel>("ksp.activeVessel");
      if (scale === null || now === undefined) return null;
      if (active.state !== "observed" && active.state !== "held") return null;
      const heldValue = <T>(topic: string): T | undefined => {
        const reading = sampleActiveReading<T>(topic);
        return reading.state === "observed" || reading.state === "held"
          ? reading.value
          : undefined;
      };
      return estimateOneWayDelaySeconds({
        secondsPerMetre: scale,
        roster: heldValue<CommandCentreEntry[]>("commandCentre.roster"),
        bodies: heldValue<SystemBodies>("trackingStation.bodies"),
        catalog: heldValue<TrackingStationCatalog>("trackingStation.catalog"),
        vesselId: active.value.vesselId,
        atUt: now,
      });
    },
    readDelay: () => {
      const delay = sampleActiveReading<CommsDelay>("comms.delay");
      if (delay.state !== "observed" && delay.state !== "held") {
        return { kind: "unknown" };
      }
      /*
       * Every delay frame names what it describes: a craft, or the game while
       * none is loaded (a scene load between two craft carries a null here).
       * Only a frame naming the active craft says anything of it, and only a
       * null naming it says there is no route.
       */
      const active = sampleActiveReading<ActiveVessel>("ksp.activeVessel");
      const named = delay.value.meta?.source;
      if (
        (active.state !== "observed" && active.state !== "held") ||
        named !== `vessel:${active.value.vesselId}`
      ) {
        return { kind: "unknown" };
      }
      const seconds = delay.value.oneWaySeconds?.valueOf();
      if (seconds === undefined) return { kind: "none" };
      return Number.isFinite(seconds) && seconds > 0
        ? { kind: "known", seconds }
        : { kind: "none" };
    },
  });
  /** The signal delay per metre of route last measured for a craft, kept across a switch to estimate the delay to the next one. */
  private lastSecondsPerMetre: number | null = null;
  private opts: Required<
    Pick<AlarmHostOptions, "nowMs" | "tickIntervalMs" | "getOwltSeconds">
  >;
  private storage: Storage;
  private readonly hostJobs: HostJobs | undefined;
  /** The save each craft's plan was last synced for, by vessel id. */
  private readonly planSaves = new Map<string, string>();
  private alarmStore: LocalStorageStore<Alarm[]>;
  /** The alarms that left this list by acknowledgement, deletion or cancellation, kept for a load that brings one back still to fire. */
  private removedStore: LocalStorageStore<Alarm[]>;
  private warpPlanner: AlarmWarpPlanner;
  private warp: WarpControl;
  private warpObserver: WarpObserver;
  private peerBridge: AlarmPeerBridge;
  private scetBridge: ScetAlarmBridge;
  /**
   * Why the simulation would not arm an alarm, by alarm id.
   *
   * Not persisted: it is a fact about the mod this client is talking to right
   * now, and the next one may address a different set of Topics. An entry is
   * dropped the moment the same alarm arms successfully or its trigger is
   * edited, so it can never outlive the condition it describes.
   */
  private scetArmRefusals = new Map<string, string>();

  /**
   * Why this alarm's `onFire` list did not all reach the wire, by alarm id.
   *
   * Not persisted, for the same reason the arm refusals are not: it describes
   * one firing against the vessel and the link as they were at that moment,
   * and the next run of the same alarm decides for itself. An entry is replaced
   * on the alarm's next fire and dropped when it fires cleanly, is edited, or
   * is deleted.
   */
  private onFireRefusals = new Map<string, string>();

  /** Alarms the simulation cancelled on a craft switch since the operator last acknowledged it. */
  private cancelledUnacknowledged = 0;
  /** Foreign fires awaiting acknowledgement, by id. */
  private foreignFires = new Map<string, number>();
  /**
   * Foreign ids already announced, kept after acknowledgement so the notice a
   * reconnecting client is replayed does not announce the same fire again.
   */
  private foreignAnnounced = new Set<string>();

  /**
   * Alarms read from storage that no tick has settled yet. A fire latched
   * before that first tick is the simulation's notice replayed to a screen
   * that was not running when it fired, so it is a late fire.
   */
  private unevaluated = new Set<string>();

  /**
   * Ids of alarms made in a save other than the loaded one, as the simulation
   * said when it refused their arm. They stay in the stored list so that
   * loading their own save brings them back, and are left out of every list
   * this screen shows and plans against meanwhile.
   */
  private otherSave = new Set<string>();

  /**
   * What a fired alarm held before a rewind put it back to pending, kept until
   * the simulation says whether the rewind was a load of the same save. A load
   * of another save looks the same from here until the arm is refused, and then
   * the alarm has not un-fired: it is put back as it was.
   */
  private rewoundFrom = new Map<
    string,
    Pick<Alarm, "state" | "matchSinceUT" | "eventUT" | "actionsWithheld">
  >();

  /** The standing read of the maneuver plan, held while a node-bound alarm needs it. */
  private unsubscribePlan: (() => void) | null = null;
  private planClient: unknown = null;

  /** The craft the last maneuver plan was read for, and the node ids it held. */
  private planCraft: string | undefined;
  private planNodeIds = new Set<string>();

  /** How many consecutive ticks each node-bound alarm's node has been missing from the plan. */
  private nodeMissingTicks = new Map<string, number>();

  constructor(host: PeerHostService | null, opts: AlarmHostOptions = {}) {
    this.opts = {
      nowMs: opts.nowMs ?? (() => Date.now()),
      tickIntervalMs: opts.tickIntervalMs ?? 1000,
      getOwltSeconds: opts.getOwltSeconds ?? readOwltSeconds,
    };
    this.storage = opts.storage ?? globalThis.localStorage;
    this.hostJobs = opts.hostJobs;
    this.alarmStore = new LocalStorageStore<Alarm[]>({
      key: STORAGE_KEY,
      defaults: [],
      storage: this.storage,
    });

    this.removedStore = new LocalStorageStore<Alarm[]>({
      key: REMOVED_STORAGE_KEY,
      defaults: [],
      storage: this.storage,
    });

    this.uploadRevision = new LocalStorageStore<number>({
      key: PLAN_REVISION_STORAGE_KEY,
      defaults: 0,
      storage: this.storage,
    });

    this.warpPlanner = new AlarmWarpPlanner(
      /* An alarm the simulation refused can never fire, and neither can one it
         does not hold yet (an arm still owed or in flight), so a warp is never
         planned toward either. */
      () =>
        this.alarmsWithFollowedInstants().filter(
          (alarm) =>
            !alarm.owner &&
            !this.scetArmRefusals.has(alarm.id) &&
            this.scetBridge.holdsAlarm(alarm.id) !== false,
        ),
      () => this.observedUT,
      () => this.opts.getOwltSeconds(),
      () => this.firstSignal.awaited(),
      () => getGameUtNow()?.valueOf() ?? null,
      () =>
        this.alarmsWithFollowedInstants().filter(
          (alarm) =>
            !alarm.owner &&
            !this.otherSave.has(alarm.id) &&
            !this.scetArmRefusals.has(alarm.id) &&
            this.scetBridge.awaitsHolding(alarm.id),
        ),
    );

    const initialMargin = this.loadMargin();
    this.warpObserver = new WarpObserver(
      {
        getAlarms: () => this.alarms,
        getObservedUT: () => this.observedUT,
        isWarpToActive: () => this.warp.isActive(),
      },
      this.opts.nowMs,
    );

    this.warp = new WarpControl(
      this.warpPlanner,
      {
        getObservedIndex: () => this.warpObserver.getWarp().index,
        getRateTable: () => this.warpObserver.getRateTable(),
        getMaxIndex: () => this.warpObserver.getMaxIndex(),
        registerOwnWarpIntent: () => this.warpObserver.registerIntent(),
        getOwltSeconds: () => this.opts.getOwltSeconds(),
      },
      initialMargin,
    );

    this.peerBridge = new AlarmPeerBridge(host, {
      addAlarm: (input) => {
        this.addAlarm(input);
      },
      updateAlarm: (id, patch) => this.updateAlarm(id, patch),
      deleteAlarm: (id) => this.deleteAlarm(id),
      acknowledgeAlarm: (id) => this.acknowledgeAlarm(id),
      acknowledgeUnscheduledWarp: () => this.acknowledgeUnscheduledWarp(),
      registerStationWarpIntent: () => this.registerStationWarpIntent(),
      acknowledgeAlarmsCancelled: () => this.acknowledgeAlarmsCancelled(),
      beginWarpTo: () => this.beginWarpTo(),
      beginWarpToFirstSignal: () => this.beginWarpToFirstSignal(),
      cancelWarpTo: () => this.cancelWarpTo(),
      setWarpSafetyMargin: (seconds) => this.setWarpSafetyMargin(seconds),
      getSnapshot: () => this.snapshot(),
    });

    /* AFTER the list is loaded, and that ordering is load-bearing: binding
       subscribes to the fire notice, and `TelemetryClient.subscribe` replays
       the sticky last value SYNCHRONOUSLY. Built first, the replayed notice for
       an alarm that fired while this client was away would arrive before the
       alarm it names had been read out of storage, and be dropped. */
    this.loadAlarms();
    this.scetBridge = new ScetAlarmBridge({
      hostJobs: opts.hostJobs,
      getAlarms: () => this.alarms,
      onFired: (id, firedAtUt, actionsWithheld) =>
        this.onScetFired(id, firedAtUt, actionsWithheld),
      onForeignFired: (id, firedAtUt) => this.onForeignFired(id, firedAtUt),
      onArmRefused: (id, reason) => {
        if (this.scetArmRefusals.get(id) === reason) return;
        this.scetArmRefusals.set(id, reason);
        this.emit();
      },
      onOtherSave: (id, other) => {
        if (other) this.restoreFired(id);
        else this.rewoundFrom.delete(id);
        if (other ? this.otherSave.has(id) : !this.otherSave.delete(id)) return;
        if (other) this.otherSave.add(id);
        this.emit();
      },
      onSaveLearned: (id, save) => {
        const idx = this.alarms.findIndex((a) => a.id === id);
        if (idx < 0 || this.alarms[idx].save) return;
        this.alarms[idx] = { ...this.alarms[idx], save };
        this.persist();
      },
      onArmAccepted: (id) => {
        if (this.scetArmRefusals.delete(id)) this.emit();
      },
      armedIds: new LocalStorageStore<readonly string[]>({
        key: SCET_ARMED_STORAGE_KEY,
        defaults: [],
        storage: this.storage,
      }),
      acknowledgedIds: new LocalStorageStore<readonly string[]>({
        key: ACKNOWLEDGED_STORAGE_KEY,
        defaults: [],
        storage: this.storage,
      }),
      onRoster: () => {
        this.pruneForeignFires();
        this.emit();
      },
      onRestored: (ids) => this.takeBackRemoved(ids),
      onCancelled: (ids) => this.onScetCancelled(ids),
      onDeletedInGame: (ids) => this.onScetDeletedInGame(ids),
      onEditedInGame: (edits) => this.onScetEditedInGame(edits),
      nowMs: () => this.opts.nowMs(),
    });
    /* Bound only once assigned: a replayed fire notice ticks the host, and the
       tick asks the bridge what the mod holds. */
    this.scetBridge.start();
    this.start();
  }

  // ── Public API ────────────────────────────────────────────────────────

  /**
   * The list with each alarm that follows a Topic carrying the instant the mod
   * last read for it, which is what the warp ladder and the rows plan against.
   */
  private alarmsWithFollowedInstants(): Alarm[] {
    const here = this.alarms.filter((a) => !this.otherSave.has(a.id));
    const followed = this.scetBridge?.followedInstants();
    if (!followed || followed.size === 0) return here;
    return here.map((alarm) => {
      const ut = followed.get(alarm.id);
      return ut === undefined ? alarm : { ...alarm, followedUT: ut };
    });
  }

  snapshot(): AlarmSnapshot {
    return {
      /* An alarm a plan step armed is not the operator's to read, hear or delete until an armed step fires its group: then it is told as any fired alarm is. */
      alarms: this.alarmsWithFollowedInstants().filter(
        (a) => !a.owner || ((a.onFire?.length ?? 0) > 0 && hasFired(a.state)),
      ),
      ut: this.observedUT,
      warp: this.warpObserver.getWarp(),
      unscheduledWarp: this.warpObserver.getUnscheduled(),
      warpTo: this.warp.snapshot(),
      firstSignal: this.firstSignal.snapshot(),
      warpSafetyMarginSeconds: this.warp.getMarginSeconds(),
      owltSeconds: this.warp.getOverridingOwltSeconds(),
      scetArmRefusals:
        this.scetArmRefusals.size > 0
          ? Object.fromEntries(this.scetArmRefusals)
          : undefined,
      onFireRefusals:
        this.onFireRefusals.size > 0
          ? Object.fromEntries(this.onFireRefusals)
          : undefined,
      scetUnreachable: this.unreachableHeld(),
      scetGameCopyIds: this.gameCopyIdsHeld(),
      scetForeign: this.foreignHeld(),
      scetForeignFired:
        this.foreignFires.size > 0
          ? [...this.foreignFires].map(([id, firedAtUt]) => ({
              id,
              firedAtUt,
            }))
          : undefined,
      alarmsCancelled:
        this.cancelledUnacknowledged > 0
          ? { count: this.cancelledUnacknowledged }
          : undefined,
    };
  }

  private foreignHeld(): AlarmSnapshot["scetForeign"] {
    const rows = this.scetBridge.foreignAlarms();
    return rows.length > 0 ? [...rows] : undefined;
  }

  /** The game alarm ids of the copies of this list's alarms, or undefined for none. */
  private gameCopyIdsHeld(): number[] | undefined {
    const ids = this.scetBridge.gameCopyIds();
    return ids.length > 0 ? [...ids] : undefined;
  }

  /** The alarms of this list the simulation holds as unreachable, or undefined for none. */
  private unreachableHeld(): string[] | undefined {
    const ids = this.scetBridge
      .unreachableIds()
      .filter((id) => this.alarms.some((a) => a.id === id));
    return ids.length > 0 ? ids : undefined;
  }

  subscribe(cb: SnapshotListener): () => void {
    this.snapshotListeners.add(cb);
    return () => this.snapshotListeners.delete(cb);
  }

  onFire(cb: FireListener): () => void {
    this.fireListeners.add(cb);
    return () => this.fireListeners.delete(cb);
  }

  /**
   * Create an alarm and own it.
   *
   * `requestedBy` marks one an Uplink asked for, and makes the call idempotent
   * for that Uplink: `(uplinkId, key)` identifies one alarm, so a repeat
   * request retargets the existing row rather than adding a second. Without
   * that a widget whose button fires the request twice, or one re-issuing it
   * after a reconnect, would grow the operator a pile of near-identical rows
   * they never asked for and would have to delete one at a time.
   *
   * The retarget keeps the alarm's id, so anything already holding it (a warp-to
   * session, a SCET arm on the mod) follows the change instead of being orphaned
   * by a delete-and-recreate.
   */
  addAlarm(input: {
    name: string;
    notes?: string;
    trigger: AlarmTrigger;
    createdBy?: string;
    requestedBy?: import("./types").AlarmRequestedBy;
    eventKey?: string;
    onFire?: import("./types").AlarmFireAction[];
  }): Alarm {
    const existing = input.requestedBy
      ? this.findRequested(input.requestedBy)
      : input.eventKey !== undefined
        ? this.alarms.find((a) => a.eventKey === input.eventKey)
        : undefined;
    if (existing) {
      // `onFire` is deliberately not in the patch. A request carries no side
      // effects, so anything attached to this row was attached by the operator,
      // and a retarget moves the condition without discarding their work.
      this.updateAlarm(
        existing.id,
        {
          name: input.name,
          notes: input.notes,
          trigger: input.trigger,
        },
        /* A fired alarm asked for again is a new alarm under the same key: the
           fire belonged to the instant it had. */
        { rearm: hasFired(existing.state) },
      );
      return this.alarms.find((a) => a.id === existing.id) ?? existing;
    }
    const alarm: Alarm = {
      id: generateId(),
      name: input.name.trim() || "Alarm",
      notes: input.notes?.trim() || undefined,
      trigger: boundToActiveCraft(input.trigger),
      state: "pending",
      createdBy: input.createdBy ?? "main",
      requestedBy: input.requestedBy,
      eventKey: input.eventKey,
      createdAt: this.opts.nowMs(),
      matchSinceUT: null,
      onFire:
        input.onFire && input.onFire.length > 0 ? input.onFire : undefined,
    };
    this.alarms.push(alarm);
    this.persist();
    this.scetBridge.owe(alarm);
    this.tick();
    return alarm;
  }

  /**
   * The alarm this Uplink already has under this key, if any. The key is scoped
   * to the Uplink, so two Uplinks may both call theirs `"burn"` without one
   * retargeting the other's row.
   */
  private findRequested(
    requestedBy: import("./types").AlarmRequestedBy,
  ): Alarm | undefined {
    return this.alarms.find(
      (a) =>
        a.requestedBy?.uplinkId === requestedBy.uplinkId &&
        a.requestedBy?.key === requestedBy.key,
    );
  }

  /** The alarms plan steps have armed, which the operator's list leaves out. */
  plannedAlarms(): readonly Alarm[] {
    return this.alarms.filter((a) => a.owner);
  }

  /**
   * Makes the alarms `scope.plan` has armed on `scope.vessel` be exactly
   * `wanted`: one per Action group step with a condition, each asking the craft
   * to fire the step's group. A step no longer wanted, or armed for an earlier
   * apply or another flight of the craft, has its alarm removed; a step whose
   * condition changed has it retargeted. A step this apply has already fired in
   * this flight is not armed again, whether or not its alarm is still held, so
   * it fires its group once. A scope with no flight, a craft on the pad, finds
   * no alarm to be another flight's. The alarms and fires from before lift-off
   * are handed to the first flight a scope names. A second screen asking for the same plan on the same craft and flight changes
   * nothing, so a plan loaded twice makes one alarm a step.
   */
  syncPlanAlarms(
    scope: import("./types").PlanAlarmScope,
    wanted: readonly import("./types").PlanAlarmWant[],
  ): void {
    this.planSaves.set(scope.vessel, scope.save);
    const want = new Map(wanted.map((w) => [w.step, w]));
    const held = this.alarms.filter(
      (a) =>
        a.owner?.save === scope.save &&
        a.owner.vessel === scope.vessel &&
        a.owner.plan === scope.plan,
    );
    const current = (owner: AlarmOwner) =>
      (owner.apply ?? 0) === (scope.apply ?? 0) &&
      !anotherFlight(owner.flight, scope.flight);
    if (scope.flight !== undefined) {
      handOverPlanFires({ ...scope, flight: scope.flight });
    }
    for (const alarm of held) {
      if (alarm.owner && (!current(alarm.owner) || !want.has(alarm.owner.step)))
        this.deleteAlarm(alarm.id);
    }
    for (const [step, w] of want) {
      const onFire =
        w.group === undefined
          ? []
          : [{ kind: "action-group" as const, action: `AG${w.group}` }];
      const existing = held.find(
        (a) => a.owner?.step === step && current(a.owner),
      );
      if (existing) {
        /* Armed before lift-off: this is the flight that followed. */
        if (
          existing.owner &&
          existing.owner.flight === undefined &&
          scope.flight !== undefined
        ) {
          existing.owner = { ...existing.owner, flight: scope.flight };
          this.persist();
        }
        if (hasFired(existing.state)) continue;
        if (
          JSON.stringify(existing.trigger) !== JSON.stringify(w.trigger) ||
          existing.name !== w.name ||
          existing.onFire?.[0]?.action !== onFire[0]?.action
        )
          this.updateAlarm(existing.id, {
            name: w.name,
            trigger: w.trigger,
            onFire,
          });
        continue;
      }
      if (planStepFiredAt({ ...scope, step }) !== undefined) continue;
      const alarm: Alarm = {
        id: generateId(),
        name: w.name.trim() || "Action group",
        trigger: w.trigger,
        state: "pending",
        createdBy: "main",
        owner: { ...scope, step },
        createdAt: this.opts.nowMs(),
        matchSinceUT: null,
        onFire,
      };
      this.alarms.push(alarm);
      this.persist();
      this.tick();
    }
    this.uploadPlan(scope, wanted);
  }

  /**
   * What the last upload of each craft's plan said and the timeline it was sent
   * on, by `save/vessel/plan/apply`, so a plan is not sent again while neither
   * has changed.
   */
  private readonly uploads = new Map<
    string,
    { sent: string; timeline: string }
  >();

  /** The plan last synced to each craft of each save and the timeline it was synced on, by `save/vessel`. */
  private readonly planSynced = new Map<
    string,
    {
      scope: import("./types").PlanAlarmScope;
      wanted: readonly import("./types").PlanAlarmWant[];
      timeline: string;
    }
  >();

  /** The timeline the mod states it is on, told apart from the same number in another run of the game. */
  private planTimeline(): string {
    return `${this.statedBoot() ?? ""}/${this.statedTimeline() ?? 0}`;
  }

  /**
   * Sends the craft its plan again once a load or a revert has put the game on
   * another timeline: the craft then holds whatever plan the save held, which
   * may be an earlier one or none. Waits until the clock shows that timeline,
   * so the fires it took back are already forgotten and their steps are armed.
   */
  private resendPlanAfterLoad(): void {
    const craft = getVesselIdentity()?.vesselId;
    const save = craft && this.planSaves.get(craft);
    if (!save) return;
    const loaded = this.loadedSave();
    if (loaded !== undefined && loaded !== save) return;
    const shown = getActiveTimelineEpoch()?.epoch;
    if (shown === undefined || shown < (this.statedTimeline() ?? 0)) return;
    const synced = this.planSynced.get(`${save}/${craft}`);
    const timeline = this.planTimeline();
    if (!synced || synced.timeline === timeline) return;
    /* Marked first: syncing ticks, which comes back here. */
    synced.timeline = timeline;
    /* Synced whole, not only uploaded, so a step whose alarm is gone gets the one alarm every later sync finds, and fires its group once. */
    this.syncPlanAlarms(synced.scope, synced.wanted);
  }

  /** The revision of the last upload sent, whichever plan it was of, kept across a reload. */
  private readonly uploadRevision: LocalStorageStore<number>;

  /**
   * A revision above every one the craft can have taken, since it drops an
   * upload older than the last. The count kept here passes this page's own
   * uploads, however quickly they follow each other, and the clock passes those
   * of another browser that hosted before.
   */
  private nextRevision(): number {
    const kept = this.uploadRevision.get();
    const next = Math.max(
      (Number.isSafeInteger(kept) ? kept : 0) + 1,
      Math.floor((this.opts.nowMs() - REVISION_EPOCH_MS) / 1000),
    );
    this.uploadRevision.set(next);
    return next;
  }

  /**
   * Sends the craft the plan as one upload: every step in `wanted`, in order,
   * under the id of the alarm this list keeps for it. A step that has fired
   * goes with the instant it fired at, so the craft does not arm it again and
   * the step after it is active from then. Sent again only when what it says
   * has changed or the game has gone to another timeline, with the next
   * revision.
   */
  private uploadPlan(
    scope: import("./types").PlanAlarmScope,
    wanted: readonly import("./types").PlanAlarmWant[],
  ): void {
    const current = (owner: AlarmOwner) =>
      owner.save === scope.save &&
      owner.vessel === scope.vessel &&
      owner.plan === scope.plan &&
      (owner.apply ?? 0) === (scope.apply ?? 0) &&
      !anotherFlight(owner.flight, scope.flight);
    const steps = wanted.map((w) => {
      const held = this.alarms.find(
        (a) => a.owner?.step === w.step && current(a.owner),
      );
      const ended =
        planStepFiredAt({ ...scope, step: w.step }) ??
        (held && hasFired(held.state) ? held.eventUT : undefined);
      return {
        ...w.aboard,
        id: held?.id ?? `${scope.plan}/${w.step}`,
        endedAtUt: ended === undefined ? null : value("ut", ended),
      };
    });
    const key = `${scope.save}/${scope.vessel}/${scope.plan}/${scope.apply ?? 0}`;
    const sent = JSON.stringify(steps);
    const timeline = this.planTimeline();
    this.planSynced.set(`${scope.save}/${scope.vessel}`, {
      scope,
      wanted,
      timeline,
    });
    const last = this.uploads.get(key);
    if (last?.sent === sent && last.timeline === timeline) return;
    this.uploads.set(key, { sent, timeline });
    this.scetBridge.upload({
      save: scope.save,
      vessel: `vessel:${scope.vessel}`,
      plan: scope.plan,
      revision: this.nextRevision(),
      steps,
    });
  }

  updateAlarm(
    id: string,
    patch: Partial<Pick<Alarm, "name" | "notes" | "trigger" | "onFire">>,
    opts: { rearm?: boolean } = {},
  ): void {
    const idx = this.alarms.findIndex((a) => a.id === id);
    if (idx < 0) return;
    const prev = this.alarms[idx];
    const next: Alarm = {
      ...prev,
      ...(patch.name !== undefined
        ? { name: patch.name.trim() || prev.name }
        : {}),
      ...(patch.notes !== undefined
        ? { notes: patch.notes.trim() || undefined }
        : {}),
      ...(patch.trigger !== undefined ? { trigger: patch.trigger } : {}),
      // Empty array is the explicit "clear" sentinel, same convention as
      // addAlarm, which normalises [] to undefined so an alarm without
      // side effects always stores `onFire: undefined`.
      ...(patch.onFire !== undefined
        ? { onFire: patch.onFire.length > 0 ? patch.onFire : undefined }
        : {}),
    };
    const reset =
      patch.trigger &&
      (patch.trigger.kind !== prev.trigger.kind || opts.rearm === true);
    if (reset) {
      // The fire belonged to the trigger being replaced.
      next.matchSinceUT = null;
      next.eventUT = undefined;
      next.state = "pending";
      next.actionsWithheld = undefined;
    }
    this.alarms[idx] = next;
    // The refusal describes a firing of the alarm as it was configured before this edit, so it does not survive one.
    this.onFireRefusals.delete(id);
    // An arm refusal describes the condition that was replaced.
    if (patch.trigger) this.scetArmRefusals.delete(id);
    /* Owed an arm whatever state the edit left it in, since the mod already
       holds this id: the diff against its roster sees it as armed, and the
       simulation would go on with the name, condition, or onboard actions that
       were replaced. An alarm that had already fired before the edit is not
       live any more and is left alone. */
    if (
      (patch.trigger || patch.onFire || patch.name !== undefined) &&
      (reset || !hasFired(prev.state))
    ) {
      this.scetBridge.owe(next);
      this.scetBridge.reconcile();
    }
    this.persist();
    this.emit();
  }

  /**
   * Remove an alarm. One this list does not hold but the simulation does,
   * armed by another screen or by an Uplink for itself, is disarmed: any
   * vantage may remove any alarm.
   */
  deleteAlarm(id: string): void {
    const alarm = this.alarms.find((a) => a.id === id);
    if (alarm) {
      this.alarms = this.alarms.filter((a) => a.id !== id);
      /* A plan step's alarm comes and goes with its plan, which makes its own again. */
      if (!alarm.owner) this.keepRemoved(alarm);
      this.forgetAlarm(id);
      this.persist();
      this.emit();
      return;
    }
    if (this.scetBridge.holdsAlarm(id)) this.scetBridge.disarm(id);
  }

  acknowledgeUnscheduledWarp(): void {
    if (this.warpObserver.acknowledgeUnscheduled()) this.emit();
  }

  /** The operator has read that alarms were cancelled on a craft switch. */
  acknowledgeAlarmsCancelled(): void {
    if (this.cancelledUnacknowledged === 0) return;
    this.cancelledUnacknowledged = 0;
    this.emit();
  }

  /**
   * Dismiss a firing or fired alarm. Threshold and time alarms both stay in the
   * `fired` state until the user (or a peer) acks, the original "auto
   * purge after 5s" behaviour silently swallowed alarms before the
   * operator noticed them.
   */
  acknowledgeAlarm(id: string): void {
    if (this.foreignFires.delete(id)) {
      this.scetBridge.acknowledged(id);
      this.emit();
      return;
    }
    const idx = this.alarms.findIndex((a) => a.id === id);
    if (idx < 0) return;
    if (!hasFired(this.alarms[idx].state)) return;
    const [alarm] = this.alarms.splice(idx, 1);
    this.keepRemoved(alarm);
    this.scetBridge.acknowledged(id);
    this.forgetAlarm(id);
    this.persist();
    this.emit();
  }

  private keepRemoved(alarm: Alarm): void {
    this.removedStore.set(
      [...this.keptRemoved(), alarm].slice(-MAX_ACKNOWLEDGED_KEPT),
    );
  }

  private keptRemoved(): Alarm[] {
    return this.removedStore
      .get()
      .map(parseAlarm)
      .filter((a): a is Alarm => a !== null);
  }

  /**
   * Put back on the list, pending, each alarm kept by {@link keepRemoved}
   * that a load holds still to fire. Its row is on the roster again, and without this it
   * reads as another screen's.
   */
  private takeBackRemoved(ids: ReadonlySet<string>): void {
    const kept = this.keptRemoved();
    const back = kept.filter((a) => ids.has(a.id));
    if (back.length === 0) return;
    this.removedStore.set(kept.filter((a) => !ids.has(a.id)));
    for (const alarm of back) {
      if (alarm.owner) forgetPlanStepFired(alarm.owner);
      this.alarms.push({
        ...alarm,
        state: "pending",
        matchSinceUT: null,
        eventUT: undefined,
        firedTimeline: undefined,
        firedBoot: undefined,
        actionsWithheld: undefined,
      });
    }
    this.persist();
  }

  /** Everything held per alarm id, dropped when the alarm itself goes. */
  private forgetAlarm(id: string): void {
    this.unevaluated.delete(id);
    this.scetArmRefusals.delete(id);
    this.onFireRefusals.delete(id);
    this.nodeMissingTicks.delete(id);
    this.rewoundFrom.delete(id);
  }

  /**
   * "A screen on this service meant the warp it is about to command."
   *
   * Suppresses this observer's unscheduled-warp alert for the next couple of
   * seconds and nothing else. Every other screen keeps its own observer, so a
   * pilot announcing here does not quiet the command centre's banner, which is
   * the point: the ground would not otherwise know a pilot was warping.
   */
  announceWarpIntent(): void {
    this.warpObserver.registerIntent();
    this.endWarpToForManualRate();
  }

  /**
   * A rate chosen by hand on any screen of the command centre ends a running
   * warp-to. The controller's own commands stamp the observer directly and
   * never come through here, so this only ever hears someone else.
   *
   * No warp command on the way out: the press is already on its way to the
   * game, and a second command would race it.
   */
  private endWarpToForManualRate(): void {
    if (this.warp.endOnExternalStop()) this.emit();
  }

  /**
   * A station's rate press, heard over the peer link. Ends a running warp-to and
   * stamps nothing, so it adds no banner suppression of its own. The
   * unscheduled-warp banner can still stay quiet: if the warp-to's own last
   * command went out less than two seconds before the press, that stamp's
   * window is still open and attributes the new rate to it, and the banner then
   * stays quiet for as long as that rung holds.
   */
  registerStationWarpIntent(): void {
    this.endWarpToForManualRate();
  }

  /**
   * Begin a "warp to next alarm" session. The controller targets the
   * closest pending time alarm by its UT, and re-targets each tick.
   */
  beginWarpTo(): void {
    if (!this.warp.begin()) return;
    this.tick();
  }

  /** Keeps the delay per metre of route while the active craft has a measured delay and route, for estimating the delay to the next craft switched to. */
  private noteLightScale(): void {
    const delay = sampleActiveReading<CommsDelay>("comms.delay");
    const path = sampleActiveReading<CommsPath>("comms.path");
    const active = sampleActiveReading<ActiveVessel>("ksp.activeVessel");
    if (
      (delay.state !== "observed" && delay.state !== "held") ||
      (path.state !== "observed" && path.state !== "held") ||
      (active.state !== "observed" && active.state !== "held") ||
      delay.value.meta?.source !== `vessel:${active.value.vesselId}`
    ) {
      return;
    }
    const scale = lightSecondsPerMetre({
      hops: path.value.hops,
      oneWaySeconds: delay.value.oneWaySeconds,
      source: delay.value.source,
    });
    if (scale !== null) this.lastSecondsPerMetre = scale;
  }

  /** Begin a warp-to session toward the newly active craft's first signal, under the same rate cap and re-ramp as a warp to an alarm. */
  beginWarpToFirstSignal(): void {
    if (!this.warp.begin("first-signal")) return;
    this.tick();
  }

  cancelWarpTo(): void {
    if (this.warp.cancel()) this.emit();
  }

  setWarpSafetyMargin(seconds: number): void {
    if (!Number.isFinite(seconds)) return;
    const clamped = Math.max(
      MIN_WARP_SAFETY_MARGIN_SECONDS,
      Math.min(MAX_WARP_SAFETY_MARGIN_SECONDS, seconds),
    );
    if (clamped === this.warp.getMarginSeconds()) return;
    this.warp.setMarginSeconds(clamped);
    this.persistWarpMargin();
    this.emit();
  }

  dispose(): void {
    if (this.tickHandle !== null) {
      clearInterval(this.tickHandle);
      this.tickHandle = null;
    }
    this.peerBridge.dispose();
    this.scetBridge.dispose();
    this.unsubscribePlan?.();
    this.unsubscribePlan = null;
  }

  /**
   * The simulation fired an alarm and has already stopped the warp.
   *
   * Records the instant it reported on `eventUT`, the UT the thing happened,
   * as opposed to the reveal UT that opens the banner window.
   *
   * Idempotent, because the notice is deliberately replayed to a client that
   * reconnects after the fire: an alarm that is not still pending has already
   * been told.
   */
  private onScetFired(
    id: string,
    firedAtUt: number,
    actionsWithheld: boolean,
  ): void {
    const alarm = this.alarms.find((a) => a.id === id);
    if (!alarm) return;
    if (alarm.state !== "pending" || alarm.matchSinceUT != null) return;
    /* Rewound and not armed again yet: the notice describes the fire it was
       rewound from. */
    if (this.rewoundFrom.has(id)) return;
    if (actionsWithheld) alarm.actionsWithheld = true;
    // The reveal UT, which is this client's own now: the banner window runs on
    // the clock the operator is watching, while the instant it NAMES is the
    // craft's. Read live rather than off `observedUT`, which is as of the last
    // tick and would put the latch up to a tick in the past. Falling back to
    // the mod's instant only matters before any frame has anchored the view
    // clock, and an alarm cannot be armed before then.
    alarm.matchSinceUT = viewUtSeconds() ?? this.observedUT ?? firedAtUt;
    alarm.eventUT = firedAtUt;
    alarm.firedTimeline = this.statedTimeline();
    alarm.firedBoot = this.statedBoot();
    if (alarm.owner) {
      recordPlanStepFired(
        alarm.owner,
        firedAtUt,
        alarm.firedTimeline,
        alarm.firedBoot,
      );
    }
    // Any warp-to session is over: the thing it was warping towards has
    // happened and the game is already at zero. Left running it would keep
    // reporting a target for the whole light-time it takes the stop to show up
    // in `time.warp`.
    this.warp.endOnExternalStop();
    this.persist();
    /* Straight to a tick so the transition to `firing` is this moment rather
       than up to a second away: the whole argument for the notice being
       TrueNow is that the operator learns WITH the stop. No warp command on
       the way through, here or in the tick that follows: the mod already
       stopped it, and a second authority for one piece of state is a race. */
    this.tick();
  }

  /**
   * Another screen's alarm fired. It is announced here but never latched: the
   * screen that armed it owns the row, and the roster keeps showing it as fired
   * until someone disarms it.
   */
  private onForeignFired(id: string, firedAtUt: number): void {
    if (this.foreignAnnounced.has(id)) return;
    this.foreignAnnounced.add(id);
    this.foreignFires.set(id, firedAtUt);
    this.emit();
  }

  /**
   * Forget foreign fires whose alarm has left the roster, so an id that is
   * armed and fires again later is announced again.
   */
  private pruneForeignFires(): void {
    if (this.foreignAnnounced.size === 0) return;
    const held = new Set(this.scetBridge.foreignAlarms().map((a) => a.id));
    for (const id of [...this.foreignAnnounced]) {
      if (held.has(id)) continue;
      this.foreignAnnounced.delete(id);
      this.foreignFires.delete(id);
    }
  }

  /**
   * The player deleted these alarms' copies in the game's own alarm clock, so
   * they leave the list with no row and are not counted as cancelled. Ids this
   * list does not hold were set by another screen and are left to it.
   */
  private onScetDeletedInGame(ids: readonly string[]): void {
    const deleted = new Set(ids);
    if (!this.alarms.some((a) => deleted.has(a.id))) return;
    this.removeByMod(deleted);
    this.persist();
    this.emit();
  }

  /**
   * The player edited these alarms' copies in the game's alarm clock, and the
   * simulation already holds the new name and time, so they are taken as they
   * are without arming again.
   */
  private onScetEditedInGame(edits: readonly EditedInGame[]): void {
    let changed = false;
    for (const edit of edits) {
      const idx = this.alarms.findIndex((a) => a.id === edit.id);
      if (idx < 0) continue;
      const prev = this.alarms[idx];
      if (prev.trigger.kind !== "time") continue;
      this.alarms[idx] = {
        ...prev,
        name: edit.name === "" ? prev.name : edit.name,
        trigger: { ...prev.trigger, ut: edit.ut },
        gameEditsSeen: edit.edits,
      };
      changed = true;
    }
    if (!changed) return;
    this.persist();
    this.emit();
  }

  /**
   * The simulation cancelled these alarms on a switch to another craft, so they
   * leave the list with no row, counted into the notice the operator
   * acknowledges instead. Ids this list does not hold were set by another
   * screen and are left to it.
   */
  private onScetCancelled(ids: readonly string[]): void {
    const cancelled = new Set(ids);
    const removed = this.removeByMod(cancelled);
    if (removed === 0) return;
    this.cancelledUnacknowledged += removed;
    this.persist();
    this.emit();
  }

  /** Take off the list the alarms the mod removed, returning how many there were. */
  private removeByMod(ids: ReadonlySet<string>): number {
    const leaving = this.alarms.filter((a) => ids.has(a.id));
    for (const alarm of leaving) {
      /* A plan step's alarm comes and goes with its plan, which makes its own again. */
      if (!alarm.owner) this.keepRemoved(alarm);
      this.forgetAlarm(alarm.id);
    }
    this.alarms = this.alarms.filter((a) => !ids.has(a.id));
    return leaving.length;
  }

  // ── Tick loop ─────────────────────────────────────────────────────────

  private start(): void {
    if (this.tickHandle !== null) return;
    this.tickHandle = setInterval(() => this.tick(), this.opts.tickIntervalMs);
    this.tick();
  }

  private tick(): void {
    // Not a data-source key: `t.universalTime` was DROPPED, this is the
    // SDK's own view time, read via the non-hook `getViewUt` accessor rather
    // than the legacy telemetry reader.
    const ut = viewUtSeconds() ?? null;
    this.observedUT = ut ?? this.observedUT;
    this.warpObserver.observeWarp();
    this.followManeuverNodes();

    if (ut !== null) {
      let changed = false;
      this.forgetRewoundFires(ut);
      for (const alarm of this.alarms) {
        if (!this.otherSave.has(alarm.id) && this.firedInOtherSave(alarm)) {
          this.otherSave.add(alarm.id);
          changed = true;
        }
        if (!this.otherSave.has(alarm.id) && this.rearmIfRewound(alarm, ut)) {
          changed = true;
        }
        if (this.otherSave.has(alarm.id) && this.rewoundFrom.has(alarm.id)) {
          /* Its own save's clock is back past the fire: the alarm is listed
             again, as the fired alarm it still is. */
          if (ut >= (alarm.matchSinceUT ?? Infinity)) {
            this.otherSave.delete(alarm.id);
            this.rewoundFrom.delete(alarm.id);
            changed = true;
          }
        }
        const late = this.unevaluated.delete(alarm.id);
        if (this.commitState(alarm, settleState(alarm, ut), late)) {
          changed = true;
        }
      }
      if (changed) this.persist();
      this.resendPlanAfterLoad();
    }

    /* The craft's first signal arriving, or its due instant passing, ends a warp toward it and drops to 1x. */
    this.noteLightScale();
    if (
      this.firstSignal.observe() === "ended" &&
      this.warp.isActive("first-signal")
    ) {
      this.warp.cancel();
    }
    this.warp.reconcile(this.observedUT);
    this.warpObserver.detectUnscheduled();
    // Every tick, not only on an edit: the mod's roster is what this reconciles
    // against, and it moves for reasons this side never hears about (a
    // quickload clears it, a fire retires a row).
    this.scetBridge.reconcile();
    this.emit();
  }

  /**
   * Keeps every pending alarm bound to a maneuver node on that node: its
   * instant follows the node's burn time, and the alarm is deleted when the
   * plan no longer holds the node. Nothing is done until a plan has been
   * reported, so a screen that has not heard one yet deletes nothing.
   *
   * Only alarms of the loaded save and of the active craft are touched: the
   * plan is the active craft's, so a node missing from it says nothing about an
   * alarm bound to another craft or made in another save.
   *
   * A quickload or revert gives every node a new id, so a plan sharing no id
   * with the one before it is the same nodes renamed, and an alarm whose node
   * is not found follows the node at its burn time instead of being deleted.
   * A node missing from the plan only deletes its alarm after the absence has
   * outlasted the signal delay, and while the mod holds the alarm: after a load
   * the plan moves before the roster does.
   */
  private followManeuverNodes(): void {
    const craft = getVesselIdentity()?.vesselId;
    if (craft !== this.planCraft) {
      this.planCraft = craft;
      this.planNodeIds = new Set();
    }
    const bound = this.alarms.filter(
      (a) =>
        a.state === "pending" &&
        a.trigger.kind === "time" &&
        a.trigger.node &&
        !this.otherSave.has(a.id) &&
        (a.trigger.node.vesselId === undefined ||
          a.trigger.node.vesselId === craft),
    );
    if (bound.length === 0) return;
    /* The plan is read off the store without a subscription, which carries
       nothing unless some widget happens to be reading the same Topic. */
    const client = getActiveTelemetryClient();
    if (client !== this.planClient) {
      this.unsubscribePlan?.();
      this.planClient = client;
      this.unsubscribePlan =
        client?.subscribe("vessel.maneuver", () => {}) ?? null;
    }
    const plan = sampleActiveTopic<{ nodes?: readonly ManeuverNode[] }>(
      "vessel.maneuver",
    );
    if (!plan || !Array.isArray(plan.nodes)) return;
    const ids = new Set(plan.nodes.map((n) => n.id));
    const renamed =
      this.planNodeIds.size > 0 &&
      ids.size > 0 &&
      ![...this.planNodeIds].some((id) => ids.has(id));
    this.planNodeIds = ids;
    for (const alarm of bound) {
      const trigger = alarm.trigger;
      if (trigger.kind !== "time" || !trigger.node) continue;
      const boundNode = trigger.node;
      let node = plan.nodes.find((n) => n.id === boundNode.id);
      let binding = boundNode;
      if (craft && !binding.vesselId) binding = { ...binding, vesselId: craft };
      if (!node && renamed) {
        const burnUt = trigger.ut + boundNode.beforeSeconds;
        node = plan.nodes.find(
          (n) => n.ut && Math.abs(n.ut.valueOf() - burnUt) < 1,
        );
        if (node) binding = { ...binding, id: node.id };
      }
      if (!node) {
        /* A load moves the plan before the roster that says which save an alarm
           belongs to, the roster arriving a signal delay behind. So an absence
           only counts once it has outlasted that delay and the mod still holds
           the alarm. */
        const ticks = (this.nodeMissingTicks.get(alarm.id) ?? 0) + 1;
        this.nodeMissingTicks.set(alarm.id, ticks);
        const settled =
          ticks >=
          Math.ceil(
            (this.opts.getOwltSeconds() * 1000) / this.opts.tickIntervalMs,
          ) +
            2;
        if (settled && this.scetBridge.holdsAlarm(alarm.id) !== false) {
          this.deleteAlarm(alarm.id);
        }
        continue;
      }
      this.nodeMissingTicks.delete(alarm.id);
      const ut = node.ut
        ? node.ut.minus(value("s", binding.beforeSeconds)).valueOf()
        : trigger.ut;
      if (ut !== trigger.ut || binding !== boundNode) {
        this.updateAlarm(alarm.id, {
          trigger: { ...trigger, ut, node: binding },
        });
      }
    }
  }

  /** The timeline the mod states it is on, which goes up with every load, or `undefined` before it has said one. */
  private statedTimeline(): number | undefined {
    const client = this.hostJobs
      ? this.hostJobs.client
      : getActiveTelemetryClient();
    return client?.wireEpoch;
  }

  /** The run of the game the mod states it is in, which changes with every start of the game, or `undefined` before it has said one. */
  private statedBoot(): string | undefined {
    return getSitrepHello()?.bootId;
  }

  /** The save the game has loaded, or `undefined` while it is not known. */
  private loadedSave(): string | undefined {
    const reading = sampleActiveReading<{ save?: string | null }>("ksp.saves");
    if (reading.state !== "observed" && reading.state !== "held") {
      return undefined;
    }
    return reading.value.save ?? undefined;
  }

  /**
   * Whether a fired alarm was latched in a run of the game that has ended, in
   * a save other than the one now loaded. Such a fire says nothing of this
   * game, and arming the alarm again would put it into a save it does not
   * belong to, so it is hidden and left alone. Where the alarm does not say
   * which save it was in, or the game does not say which is loaded, it cannot
   * be told and is left as it is.
   */
  private firedInOtherSave(alarm: Alarm): boolean {
    if (!hasFired(alarm.state) || !alarm.firedBoot) return false;
    const boot = this.statedBoot();
    if (!boot || boot === alarm.firedBoot) return false;
    const loaded = this.loadedSave();
    if (loaded === undefined || !alarm.save) return false;
    return alarm.save !== loaded;
  }

  /**
   * Whether a fire made on timeline `fired`, in the run of the game `firedBoot`,
   * at game time `firedUt` has been taken back: `"rewound"` once the mod states
   * another timeline, or a timeline of another run, and the clock shows it
   * behind the fire, `"stands"` once it shows the fire still behind it, and
   * `undefined` while there is no other timeline to judge by. A new run counts
   * its timelines from the start again, so the same number in another run is
   * another timeline.
   */
  private judgeFire(
    fired: number | undefined,
    firedBoot: string | undefined,
    firedUt: number,
    ut: number,
  ): "rewound" | { stands: number } | undefined {
    const stated = this.statedTimeline();
    const boot = this.statedBoot();
    const otherRun =
      firedBoot !== undefined && boot !== undefined && firedBoot !== boot;
    /* 0 is what a screen reads before the mod has said a timeline. */
    if (!stated || fired === undefined || (stated === fired && !otherRun)) {
      return undefined;
    }
    /* The view clock still reads the timeline before until a sample of the new one arrives. */
    const shown = getActiveTimelineEpoch()?.epoch;
    if (shown === undefined || shown < stated) return undefined;
    /* A measured signal delay replacing a stand-in moves the view clock back by
       up to that delay, which is no timeline change. */
    const slack = REWIND_TOLERANCE_SECONDS + this.opts.getOwltSeconds();
    return ut < firedUt - slack ? "rewound" : { stands: stated };
  }

  /**
   * Forgets each plan step's fire the active craft has been taken back from, so
   * the step is armed again whether or not its alarm is still held.
   */
  private forgetRewoundFires(ut: number): void {
    const craft = getVesselIdentity()?.vesselId;
    if (!craft) return;
    /* The save the craft's plan was last synced for: another save's copy of the craft shares its id. */
    const save = this.planSaves.get(craft);
    if (save === undefined) return;
    for (const fire of planStepsFiredOn(save, craft)) {
      const verdict = this.judgeFire(fire.timeline, fire.boot, fire.ut, ut);
      if (verdict === undefined) continue;
      if (verdict === "rewound") forgetPlanStepFired(fire);
      else recordPlanStepFired(fire, fire.ut, verdict.stands, fire.boot);
    }
  }

  /**
   * An alarm that fired in a timeline the game has since left goes back to
   * pending, with the mod owed a fresh arm: a quickload or a revert puts the clock
   * behind the instant the alarm was latched, so the fire has not happened yet and
   * its banner, counting down to a time already past, describes nothing. Returns
   * whether the alarm changed.
   *
   * It takes both. A clock behind the fire on the timeline it fired on is a view
   * clock still catching up, such as after a reload, and arming then would fire
   * the alarm's actions a second time. The timeline is the one the mod states.
   */
  private rearmIfRewound(alarm: Alarm, ut: number): boolean {
    if (!hasFired(alarm.state) || alarm.matchSinceUT == null) return false;
    const verdict = this.judgeFire(
      alarm.firedTimeline,
      alarm.firedBoot,
      alarm.matchSinceUT,
      ut,
    );
    if (verdict === undefined) return false;
    if (verdict !== "rewound") {
      alarm.firedTimeline = verdict.stands;
      this.persist();
      return false;
    }
    if (alarm.owner) forgetPlanStepFired(alarm.owner);
    this.rewoundFrom.set(alarm.id, {
      state: alarm.state,
      matchSinceUT: alarm.matchSinceUT,
      eventUT: alarm.eventUT,
      actionsWithheld: alarm.actionsWithheld,
    });
    alarm.state = "pending";
    alarm.matchSinceUT = null;
    alarm.eventUT = undefined;
    alarm.actionsWithheld = undefined;
    this.scetBridge.owe(alarm);
    return true;
  }

  private restoreFired(id: string): void {
    const before = this.rewoundFrom.get(id);
    const alarm = this.alarms.find((a) => a.id === id);
    if (!before || !alarm || alarm.state !== "pending") return;
    Object.assign(alarm, before);
    if (alarm.owner && alarm.eventUT !== undefined) {
      recordPlanStepFired(
        alarm.owner,
        alarm.eventUT,
        alarm.firedTimeline,
        alarm.firedBoot,
      );
    }
    this.scetBridge.release(id);
    this.persist();
  }

  /**
   * Move an alarm to `nextState` and pay whatever the move owes. Returns
   * whether the state changed.
   *
   * A fire is keyed on entering `firing` or `fired` from a state that had not
   * fired, so no route can leave an alarm fired without the operator having
   * been told. No warp command on the way: the simulation stopped the warp in
   * the frame the alarm fired.
   *
   * `late` marks a fire discovered rather than watched: a notice replayed as
   * this screen starts. The notice still goes out, and the `onFire` actions do
   * not: dispatched now, they would act on a condition met arbitrarily long
   * ago, and the row records that they were withheld.
   */
  private commitState(
    alarm: Alarm,
    nextState: Alarm["state"],
    late = false,
  ): boolean {
    if (nextState === alarm.state) return false;
    if (!hasFired(nextState)) {
      alarm.actionsWithheld = undefined;
      alarm.stoppedWarp = undefined;
    }
    if (!hasFired(alarm.state) && hasFired(nextState)) {
      alarm.stoppedWarp = !late && this.stoppedWarp(alarm);
      const withhold = late && (alarm.onFire?.length ?? 0) > 0;
      if (withhold) alarm.actionsWithheld = true;
      this.notifyFire(alarm, !withhold);
    }
    alarm.state = nextState;
    return true;
  }

  /**
   * Whether this fire is what brought warp down. A plan step's alarm leaves
   * warp alone, and the others stop it no earlier than their lead or sustain
   * window before they fire, so a game already at 1x for longer than that had
   * nothing to stop.
   */
  private stoppedWarp(alarm: Alarm): boolean {
    if (alarm.owner) return false;
    const { trigger } = alarm;
    const window =
      trigger.kind === "time" || trigger.kind === "instant"
        ? trigger.leadSeconds + this.warp.getMarginSeconds()
        : trigger.sustainSeconds;
    return this.warpObserver.warpedWithin(window + STOP_REPORT_SLACK_SECONDS);
  }

  // ── Listeners + persistence ──────────────────────────────────────────

  private emit(): void {
    const snap = this.snapshot();
    for (const cb of this.snapshotListeners) cb(snap);
    this.peerBridge.broadcastSnapshot(snap);
  }

  private notifyFire(alarm: Alarm, runActions: boolean): void {
    for (const cb of this.fireListeners) cb(alarm);
    this.peerBridge.broadcastFire(alarm, this.observedUT);
    // Actions the mod holds ran aboard in the fire's own frame, or were withheld there, and sending them from here too would act on the craft a second time a light-time later.
    if (
      runActions &&
      !this.scetBridge.actsAboard(alarm.id) &&
      alarm.onFire &&
      alarm.onFire.length > 0
    ) {
      void this.dispatchOnFire(alarm);
    }
  }

  private async dispatchOnFire(alarm: Alarm): Promise<void> {
    if (!alarm.onFire) return;
    const refusals: string[] = [];
    for (const fx of alarm.onFire) {
      switch (fx.kind) {
        case "action-group": {
          const outcome = dispatchActionGroup(fx.action);
          if (!outcome.routed) {
            refusals.push(outcome.refusal);
            break;
          }
          try {
            await outcome.settled;
          } catch {
            // Swallow individual action failures so one missing action
            // group (e.g. `f.ag5` not bound on this vessel) doesn't
            // block the rest of the list. The visible alarm fire still
            // shows up regardless.
          }
          break;
        }
      }
    }
    this.recordFireRefusals(alarm.id, refusals);
  }

  /**
   * Carry, or clear, why this alarm's `onFire` list did not all go.
   *
   * A refusal that nobody can see is the defect it was meant to fix wearing
   * another hat: the alarm still reads `fired`, the operator still watches the
   * gear stay down, and nothing anywhere connects the two. So it rides the
   * snapshot to the row, the same way a SCET arm refusal does, and every
   * station's copy of the row gets it too.
   */
  private recordFireRefusals(id: string, refusals: readonly string[]): void {
    if (refusals.length === 0) {
      if (this.onFireRefusals.delete(id)) this.emit();
      return;
    }
    const reason = refusals.join("; ");
    logger.warn("alarm-host: onFire action group not dispatched", {
      id,
      reason,
    });
    if (this.onFireRefusals.get(id) === reason) return;
    this.onFireRefusals.set(id, reason);
    this.emit();
  }

  private loadAlarms(): void {
    const stored = this.alarmStore.get();
    if (Array.isArray(stored) && stored.length > 0) {
      this.alarms = stored
        .map(parseAlarm)
        .filter((a): a is Alarm => a !== null);
      this.unevaluated = new Set(this.alarms.map((a) => a.id));
    }
  }

  private loadMargin(): number {
    const rawMargin = this.storage.getItem(WARP_MARGIN_STORAGE_KEY);
    if (rawMargin === null) return DEFAULT_WARP_SAFETY_MARGIN_SECONDS;
    const parsed = Number.parseFloat(rawMargin);
    if (!Number.isFinite(parsed)) return DEFAULT_WARP_SAFETY_MARGIN_SECONDS;
    return Math.max(
      MIN_WARP_SAFETY_MARGIN_SECONDS,
      Math.min(MAX_WARP_SAFETY_MARGIN_SECONDS, parsed),
    );
  }

  private persist(): void {
    this.alarmStore.set(this.alarms);
  }

  private persistWarpMargin(): void {
    this.storage.setItem(
      WARP_MARGIN_STORAGE_KEY,
      String(this.warp.getMarginSeconds()),
    );
  }
}

/**
 * Convenience factory, a thin pass-through with the same shape as
 * `createManeuverTriggerHost`.
 */
export function createAlarmHost(
  host: PeerHostService | null,
  opts?: AlarmHostOptions,
): AlarmHostService {
  return new AlarmHostService(host, opts);
}

/**
 * Where an alarm stands at view time `now`: pending until the simulation's
 * notice latches it, then `firing` for the two-second banner window from the
 * moment this screen learned of it, then `fired` until acknowledged.
 */
function settleState(alarm: Alarm, now: number): Alarm["state"] {
  if (alarm.matchSinceUT == null) return alarm.state;
  if (alarm.state === "fired") return "fired";
  if (alarm.state !== "firing") return "firing";
  // A UT behind the latch (a quickload) is outside the window, never inside it.
  const age = now - alarm.matchSinceUT;
  return age >= 0 && age < 2 ? "firing" : "fired";
}

function hasFired(state: Alarm["state"]): boolean {
  return state === "firing" || state === "fired";
}

function generateId(): string {
  if (typeof crypto !== "undefined" && "randomUUID" in crypto) {
    return safeRandomUuid();
  }
  return `alarm_${Date.now().toString(36)}_${Math.random()
    .toString(36)
    .slice(2, 10)}`;
}
