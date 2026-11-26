import {
  ACTION_GROUP_KIND,
  actionGroupOf,
  useTelemetry,
} from "@ksp-gonogo/core";
import { useTimelineEpoch } from "@ksp-gonogo/data";
import {
  CELESTIAL_FACTS,
  DELTA_V_BUDGET,
  useProcessor,
  useViewUt,
} from "@ksp-gonogo/sitrep-client";
import {
  bodyAtIndex,
  Situation,
  stillTrue,
  type Value,
  value,
} from "@ksp-gonogo/sitrep-sdk";
import {
  conicApsides,
  type TimelineStore,
  useTelemetryOverlay,
} from "@ksp-gonogo/sitrep-sdk/spine";
import { useEffect, useRef, useSyncExternalStore } from "react";
import { useBodyName } from "../shared/useBodyName";
import {
  emptyLatch,
  hasHistory,
  type Latch,
  latchesFromHost,
  latchKey,
  readLatches,
  type StoredLatch,
  subscribeLatches,
  toLatch,
  writeLatch,
} from "./latchStore";
import {
  MANUAL_KIND,
  manualDueAt,
  markManualDone,
  useManualDone,
} from "./manualStep";
import { useContractObjectives } from "./objectiveChecks";
import type { FlightPlan } from "./plan";
import { usePlanStepsFired } from "./planFired";
import { useApplyCount, useLoadedSave } from "./planStore";
import {
  type PlanLive,
  type PlanProgress,
  planStart,
  stepReached,
  stepStartedAt,
} from "./scoring";

const NO_STEPS: FlightPlan["steps"] = [];

/**
 * The live flight as a plan reads it, and what the flight has latched while
 * flying the plan: the craft's Δv on the pad, when each step finished, and
 * when each action group first changed state.
 * The latch is kept per craft and plan in this screen's browser, so a reload
 * keeps it. It starts again when the craft or the plan changes, and is cleared
 * when the game reverts: a new timeline, or the craft back on the pad, and
 * when the plan is applied again. Only the plan the craft is flying (`flown`)
 * latches anything: a preview of another has no progress and records none.
 */
export function usePlanLive(
  plan: FlightPlan | undefined,
  flown = true,
): {
  live: PlanLive;
  progress: PlanProgress;
  /** Marks a manual step of the plan done at the mission time now. */
  markDone: (stepId: string) => void;
} {
  const identity = stillTrue(useTelemetry("vessel.identity"), undefined);
  const flight = stillTrue(useTelemetry("vessel.flight"), undefined);
  const control = stillTrue(useTelemetry("vessel.control"), undefined);
  const orbit = stillTrue(useTelemetry("vessel.orbit"), undefined);
  const budget = useProcessor(DELTA_V_BUDGET);
  const viewUt = useViewUt();
  const overlay = useTelemetryOverlay();
  const facts = useProcessor(CELESTIAL_FACTS);
  const body = useBodyName(identity?.parentBodyIndex) ?? undefined;

  const launchUt = identity?.launchUt ?? undefined;
  const missionTime =
    viewUt !== undefined && launchUt !== undefined
      ? viewUt.minus(launchUt).max(0)
      : undefined;
  const budgetValue =
    budget?.state === "observed" || budget?.state === "held"
      ? budget.value
      : undefined;

  const known =
    facts?.state === "observed" || facts?.state === "held"
      ? facts.value
      : undefined;
  const radius =
    bodyAtIndex(known, orbit?.referenceBodyIndex)?.radius ?? undefined;
  const atmosphereTop =
    bodyAtIndex(known, identity?.parentBodyIndex)?.figures.atmosphereDepth ??
    undefined;
  const objectives = useContractObjectives();
  const live: PlanLive = {
    missionTime,
    launchUt: launchUt === undefined ? undefined : Number(launchUt),
    altitude: flight?.altitudeAsl ?? undefined,
    apoapsis: apsis(orbit, radius, 1),
    periapsis: apsis(orbit, radius, -1),
    atmosphereTop,
    body,
    landed:
      identity === undefined
        ? undefined
        : identity.situation === Situation.Landed ||
          identity.situation === Situation.Splashed,
    dvLeft: budgetValue?.totalActual ?? undefined,
    dvVacuum: budgetValue?.totalVac ?? undefined,
    firedAt: new Map(),
  };

  const epoch = useTimelineEpoch();
  const vesselId = identity?.vesselId ?? "";
  /* Copied saves share vessel ids, so everything kept for a craft is kept per save. */
  const save = useLoadedSave();
  const apply = useApplyCount(
    save === undefined || vesselId === ""
      ? undefined
      : { save, craft: vesselId },
  );
  const craftKey = `${save}/${vesselId}`;
  const key = latchKey(craftKey, plan?.id ?? "");
  const manual = useManualDone(craftKey, plan?.id ?? "", apply);
  const markDone = (stepId: string) => {
    if (
      plan &&
      flown &&
      save !== undefined &&
      vesselId !== "" &&
      missionTime !== undefined
    )
      markManualDone(craftKey, plan.id, stepId, Number(missionTime), apply);
  };
  /* A craft that is not known yet has no latch to read, and neither does a preview; nothing is kept for either. */
  const kept = flown && vesselId !== "" && save !== undefined;
  const held = `${key}/${apply}/${kept}`;
  /*
   * Every reader of a craft's plan shares one kept latch: what one reader
   * latched, another takes up as soon as it is kept, so each step has one Done
   * time on a screen. A joined screen holds the main screen's latches, so its
   * Done times are the main screen's.
   */
  const latches = useSyncExternalStore(
    subscribeLatches,
    readLatches,
    readLatches,
  );
  const fromHost = useSyncExternalStore(
    subscribeLatches,
    latchesFromHost,
    latchesFromHost,
  );
  const stored = kept ? latches[key] : undefined;
  const latch = useRef<
    | {
        held: string;
        seen: StoredLatch | undefined;
        latch: Latch;
        /** Whether the latch is the main screen's record, which a joined screen shows and judges nothing into. */
        hosts: boolean;
      }
    | undefined
  >(undefined);
  const backOnPad = identity?.situation === Situation.PreLaunch;
  /* The main screen's record of this apply, unless it is from before a revert this screen has already seen. */
  const hostRecord =
    fromHost &&
    stored !== undefined &&
    (stored.apply ?? 0) === apply &&
    !(
      epoch !== undefined &&
      stored.epoch !== undefined &&
      epoch > stored.epoch
    ) &&
    !(
      backOnPad &&
      [stored.doneAt, stored.failedAt, stored.firedAt].some(
        (m) => Object.keys(m).length > 0,
      )
    );
  if (
    latch.current?.held !== held ||
    latch.current.seen !== stored ||
    (hostRecord && !latch.current.hosts)
  ) {
    const read = toLatch(stored);
    const current = read.apply === apply;
    const pad = latch.current?.latch.padAltitude;
    latch.current = {
      held,
      seen: stored,
      latch: current ? read : emptyLatch(undefined, apply),
      hosts: fromHost && stored !== undefined && current,
    };
    if (fromHost) latch.current.latch.padAltitude ??= pad;
  }
  let l = latch.current.latch;
  const fired = usePlanStepsFired(
    {
      save: save ?? "",
      vessel: vesselId,
      plan: plan?.id ?? "",
      apply,
      flight: launchUt === undefined ? undefined : Number(launchUt),
    },
    plan?.steps ?? NO_STEPS,
  );

  /* A timeline newer than the one the latch was kept under is a revert or a load, and what it recorded no longer happened. The craft on the pad is a revert to launch. */
  const rewound =
    epoch !== undefined && l.epoch !== undefined && epoch > l.epoch;
  if ((rewound || (backOnPad && hasHistory(l))) && vesselId !== "") {
    l = emptyLatch(epoch, apply);
    latch.current.latch = l;
    latch.current.hosts = false;
  }
  /* A screen showing the main screen's record takes each step's end from it, and judges none itself. */
  const judges = !latch.current.hosts;
  if (epoch !== undefined && vesselId !== "") l.epoch = epoch;

  const planning = overlay?.mode === "planning";
  if (!planning && kept && judges) {
    latchGroups(l, control?.actionGroups ?? undefined, missionTime);
  }
  /* A step is kept as it stood when it ended, so an edit made since shows only from the next apply. */
  const ended = (step: FlightPlan["steps"][number]) => {
    if (!l.judged.has(step.id)) l.judged.set(step.id, step);
  };
  /* A step whose alarm the craft fired is done at that moment, whatever this screen was reading then. */
  if (plan && kept && !planning && launchUt !== undefined) {
    for (const step of plan.steps) {
      const ut = fired.get(step.id);
      const spec = actionGroupOf(step);
      if (ut === undefined || !spec) continue;
      const at = value("s", Math.max(0, ut - Number(launchUt)));
      l.doneAt.set(step.id, at);
      l.firedAt.set(spec.group, at);
      ended(step);
    }
  }
  live.firedAt = l.firedAt;

  /* On the pad the craft's Δv is the budget the whole plan is scored from, so it is held until lift-off. An unknown mission time is not the pad: in flight it would write the burnt-down Δv over the budget. */
  const onPad = identity?.situation === Situation.PreLaunch;
  if (onPad) l.vacuumDvAtLaunch = live.dvVacuum;
  if (onPad && !planning && kept) {
    l.fromPad = true;
    l.padAltitude = live.altitude ?? l.padAltitude;
  }
  /* A plan first seen on a craft already flying is active from that moment, which is when the craft took it. */
  if (
    plan &&
    !onPad &&
    !l.fromPad &&
    l.activeFrom === undefined &&
    !planning &&
    kept &&
    judges &&
    missionTime !== undefined
  ) {
    l.activeFrom = missionTime;
  }
  live.padAltitude = l.padAltitude;

  const notKnown = new Set<string>();
  if (plan && kept && !planning && !onPad && missionTime !== undefined) {
    for (const [index, step] of plan.steps.entries()) {
      if (l.doneAt.has(step.id) || l.failedAt.has(step.id)) continue;
      /* A step made from an objective the game tracks follows the game's state for it: reached finishes the step, failed fails it, and the plan moves on either way. */
      const tracked =
        step.objective === undefined
          ? undefined
          : objectives.find((o) => o.key === step.objective);
      if (tracked?.state === "complete" || tracked?.state === "failed") {
        if (!judges) break;
        (tracked.state === "complete" ? l.doneAt : l.failedAt).set(
          step.id,
          missionTime,
        );
        ended(step);
        continue;
      }
      if (step.kind === MANUAL_KIND) {
        const pressed = manual.get(step.id);
        if (pressed === undefined) break;
        l.doneAt.set(step.id, value("s", pressed));
        ended(step);
        continue;
      }
      /* An Action group step is done when its group fires, by the craft's alarm or from the ground, and the steps after it wait for that: the condition holding on this screen is not the group firing. */
      const spec = actionGroupOf(step);
      if (spec && spec.when !== "none" && !live.firedAt.has(spec.group)) {
        break;
      }
      const reached = stepReached(
        step,
        live,
        stepStartedAt(plan, l, index, planStart(l)),
      );
      if (reached === undefined) {
        notKnown.add(step.id);
        continue;
      }
      if (!reached) break;
      if (!judges) break;
      l.doneAt.set(step.id, missionTime);
      ended(step);
    }
  }

  const saved = useRef<string | undefined>(undefined);
  const stamp = JSON.stringify([
    key,
    l.apply,
    l.epoch,
    [...l.doneAt],
    [...l.failedAt],
    [...l.firedAt],
    l.vacuumDvAtLaunch?.valueOf(),
    l.fromPad,
    l.activeFrom?.valueOf(),
    l.padAltitude?.valueOf(),
    l.groupsAtApply ? [...l.groupsAtApply] : null,
    [...l.judged.keys()],
  ]);
  const shown = latch.current;
  useEffect(() => {
    if (!kept || planning || saved.current === stamp) return;
    saved.current = stamp;
    shown.seen = writeLatch(key, l);
  });

  // A predicted run is known whole, so what has happened by the cursor is read from the run, not from where the cursor has been.
  if (
    plan &&
    flown &&
    overlay?.mode === "planning" &&
    launchUt !== undefined &&
    viewUt !== undefined
  ) {
    const read = seriesProgress(overlay.store, plan, launchUt, viewUt, known);
    live.firedAt = read.firedAt;
    return {
      live,
      markDone,
      progress: {
        doneAt: read.doneAt,
        /* A predicted run starts on the pad. */
        fromPad: true,
        notKnown: read.notKnown,
        vacuumDvAtLaunch: read.vacuumDvAtLaunch,
      },
    };
  }

  return {
    live,
    markDone,
    progress: {
      doneAt: l.doneAt,
      failedAt: l.failedAt,
      judged: l.judged,
      notKnown,
      fromPad: l.fromPad,
      ...(l.activeFrom === undefined ? {} : { activeFrom: l.activeFrom }),
      vacuumDvAtLaunch: l.vacuumDvAtLaunch,
    },
  };
}

/** A sample's field as a plain number, whether the store holds it bare or as a value. */
const n = (v: unknown): number | undefined => {
  if (v == null) return undefined;
  const x = Number(v);
  return Number.isFinite(x) ? x : undefined;
};

function at<P>(
  points: ReadonlyArray<{ validAt: number; payload: P | null }>,
  t: number,
): P | undefined {
  let found: P | undefined;
  for (const p of points) {
    if (p.validAt > t) break;
    if (p.payload != null) found = p.payload;
  }
  return found;
}

/**
 * Walks a predicted run from lift-off to the cursor, as the flight would have
 * met it: the Δv on the pad, the moment each step was reached and the moment
 * each action group first changed. `facts` gives the radius of the body the
 * craft is at, which turns the orbit's elements into apoapsis and periapsis
 * heights.
 */
function seriesProgress(
  store: TimelineStore,
  plan: FlightPlan,
  launchUt: Value<"ut">,
  cursorUt: Value<"ut">,
  facts: Parameters<typeof bodyAtIndex>[0],
): {
  doneAt: Map<string, Value<"s">>;
  notKnown: Set<string>;
  firedAt: Map<number, Value<"s">>;
  vacuumDvAtLaunch: Value<"m/s"> | undefined;
} {
  const lift = Number(launchUt);
  const cursor = Number(cursorUt);
  const range = <P>(topic: string) =>
    (store.sampleRange<P>(topic, Number.NEGATIVE_INFINITY, cursor) ??
      []) as ReadonlyArray<{ validAt: number; payload: P | null }>;
  const flight = range<{ altitudeAsl?: unknown }>("vessel.flight");
  const orbits = range<{ sma?: unknown; ecc?: unknown }>("vessel.orbit");
  const control = range<{
    actionGroups?: Array<{ index: number; state?: boolean | null }> | null;
  }>("vessel.control");
  const dv = range<{ totalDvVac?: unknown }>("dv.summary");
  /* A flight that reaches another body is at that body from then on, so each moment is measured against the body the craft was at. */
  const identities = range<{
    parentBodyIndex?: number | null;
    situation?: number | null;
  }>("vessel.identity");

  const padDv = n(at(dv, lift)?.totalDvVac);
  const padAlt = n(at(flight, lift)?.altitudeAsl);
  const doneAt = new Map<string, Value<"s">>();
  const firedAt = new Map<number, Value<"s">>();
  const notKnown = new Set<string>();
  const times = [
    ...new Set([...flight, ...orbits, ...control].map((p) => p.validAt)),
  ]
    .filter((t) => t > lift && t <= cursor)
    .sort((a, b) => a - b);
  const groupsAtLift = new Map(
    (at(control, lift)?.actionGroups ?? []).map((g) => [
      g.index,
      g.state ?? null,
    ]),
  );
  let next = 0;
  for (const t of times) {
    const since = value("s", t - lift);
    for (const g of at(control, t)?.actionGroups ?? []) {
      const was = groupsAtLift.get(g.index);
      if (
        !firedAt.has(g.index) &&
        g.state != null &&
        was != null &&
        g.state !== was
      ) {
        firedAt.set(g.index, since);
      }
    }
    const identity = at(identities, t);
    const around = bodyAtIndex(facts, identity?.parentBodyIndex);
    const radius = around?.radius ?? undefined;
    const o = at(orbits, t);
    const sma = n(o?.sma);
    const ecc = n(o?.ecc);
    const apsis = (sign: 1 | -1) =>
      sma === undefined || ecc === undefined || radius === undefined
        ? undefined
        : apsisAltitude({ sma, ecc }, radius, sign);
    const alt = n(at(flight, t)?.altitudeAsl);
    const sample: PlanLive = {
      missionTime: since,
      launchUt: lift,
      altitude: alt === undefined ? undefined : value("m", alt),
      padAltitude: padAlt === undefined ? undefined : value("m", padAlt),
      apoapsis: apsis(1),
      periapsis: apsis(-1),
      atmosphereTop: around?.figures.atmosphereDepth ?? undefined,
      body: around?.name ?? undefined,
      landed:
        identity?.situation === Situation.Landed ||
        identity?.situation === Situation.Splashed,
      dvLeft: undefined,
      dvVacuum: undefined,
      firedAt,
    };
    while (next < plan.steps.length) {
      const step = plan.steps[next];
      if (!step) break;
      const started = stepStartedAt(plan, { doneAt }, next, value("s", 0));
      if (step.kind === MANUAL_KIND) {
        /* A predicted run passes a manual step at its target time, or the moment it starts when it has none. */
        const due = manualDueAt(step, started?.valueOf(), lift);
        if (due !== undefined && t - lift < due) break;
        const passed = due === undefined ? started : value("s", due);
        /* With no target worked out and no known start there is no moment to pass it at. */
        if (passed === undefined) notKnown.add(step.id);
        else doneAt.set(step.id, passed);
        next += 1;
        continue;
      }
      const reached = stepReached(step, sample, started);
      if (reached === undefined) {
        notKnown.add(step.id);
        next += 1;
        continue;
      }
      if (!reached) break;
      doneAt.set(step.id, since);
      next += 1;
    }
  }
  return {
    doneAt,
    notKnown,
    firedAt,
    vacuumDvAtLaunch: padDv === undefined ? undefined : value("m/s", padDv),
  };
}

/** Records the state of every action group when the plan starts, then the mission time each one first changes from it. */
function latchGroups(
  l: Latch,
  groups: ReadonlyArray<{ index: number; state?: boolean | null }> | undefined,
  missionTime: Value<"s"> | undefined,
): void {
  if (!groups) return;
  if (l.groupsAtApply === undefined) {
    l.groupsAtApply = new Map(groups.map((g) => [g.index, g.state ?? null]));
    return;
  }
  if (missionTime === undefined) return;
  for (const g of groups) {
    const was = l.groupsAtApply.get(g.index);
    const changed = g.state != null && was != null && g.state !== was;
    if (changed && !l.firedAt.has(g.index)) l.firedAt.set(g.index, missionTime);
  }
}

/*
 * The apsides are the conic's own shape, constants of the orbit as observed,
 * so they are read from its elements: an orbit the model declines to carry
 * forward, such as one dipping into the atmosphere on the way up, still has
 * them.
 */
function apsis(
  elements: { sma: Value<"m">; ecc: Value<"1"> } | undefined,
  radius: number | undefined,
  sign: 1 | -1,
): Value<"m"> | undefined {
  if (elements === undefined || radius === undefined) return undefined;
  return apsisAltitude(elements, radius, sign);
}

/** An apsis as a height above the body's datum, from the orbit's shape. `undefined` for the apoapsis of an orbit that does not close. */
function apsisAltitude(
  elements: Parameters<typeof conicApsides>[0],
  radius: number,
  sign: 1 | -1,
): Value<"m"> | undefined {
  const apsides = conicApsides(elements, radius);
  const altitude = sign === 1 ? apsides.apoapsisAlt : apsides.periapsisAlt;
  return altitude == null ? undefined : value("m", altitude);
}
