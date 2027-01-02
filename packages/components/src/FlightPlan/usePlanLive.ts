import {
  ACTION_GROUP_KIND,
  actionGroupOf,
  inSpaceDv,
  standingSituation,
  useGameContext,
  useInSpaceDv,
  usePlanningPilotFacts,
  useTelemetry,
} from "@ksp-gonogo/core";
import { useManeuverNodes, useTimelineEpoch } from "@ksp-gonogo/data";
import {
  CELESTIAL_FACTS,
  UNAGED_DELTA_V_BUDGET,
  useProcessor,
  useTelemetryClientOptional,
  useTelemetryStoreOptional,
  useViewUt,
} from "@ksp-gonogo/sitrep-client";
import {
  bodyAtIndex,
  Situation,
  stillTrue,
  type Value,
  type VesselFlightModel,
  type VesselParts,
  value,
} from "@ksp-gonogo/sitrep-sdk";
import {
  conicApsides,
  type TimelineStore,
  useTelemetryOverlayRouting,
} from "@ksp-gonogo/sitrep-sdk/spine";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useSyncExternalStore,
} from "react";
import { useBodyName } from "../shared/useBodyName";
import { useFlightClock } from "../shared/useFlightClock";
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
  forgetManualDone,
  MANUAL_KIND,
  markManualDone,
  useManualDone,
} from "./manualStep";
import { useContractObjectives } from "./objectiveChecks";
import type { FlightPlan } from "./plan";
import { usePlanStepsFired } from "./planFired";
import { useApplyCount, useLoadedSave } from "./planStore";
import { reachBurns } from "./reachBurns";
import {
  type PlanLive,
  type PlanProgress,
  planStart,
  stageBeganAt,
  stepReached,
  stepStartedAt,
  waitSides,
} from "./scoring";
import { type StepSpans, usePlanStepSpans } from "./stepSpans";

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
  /** When each step the craft itself has done finished, as kept for this craft and plan: empty in the editor and for a preview. */
  latched: ReadonlyMap<string, Value<"s">>;
  /** Whether the craft itself stands on the pad, whatever moment of a predicted flight is on screen. */
  onPad: boolean;
  /** The Δv the craft itself has spent since lift-off. `undefined` where its Δv on the pad or now is not known. */
  spent: Value<"m/s"> | undefined;
  /** Marks a manual step of the plan done at the mission time now. */
  markDone: (stepId: string) => void;
} {
  const identity = stillTrue(useTelemetry("vessel.identity"), undefined);
  const flight = stillTrue(useTelemetry("vessel.flight"), undefined);
  const control = stillTrue(useTelemetry("vessel.control"), undefined);
  const orbit = stillTrue(useTelemetry("vessel.orbit"), undefined);
  const structure = stillTrue(useTelemetry("vessel.structure"), undefined);
  const budget = useProcessor(UNAGED_DELTA_V_BUDGET);
  const inSpace = useInSpaceDv();
  const nodes = useManeuverNodes();
  const nodesLeft = useMemo(
    () =>
      new Map(
        nodes.flatMap((n) =>
          n.deltaVRemaining === null
            ? []
            : [[n.id, n.deltaVRemaining] as const],
        ),
      ),
    [nodes],
  );
  const viewUt = useViewUt();
  const overlay = useTelemetryOverlayRouting();
  const spans = usePlanStepSpans();
  const { programs } = usePlanningPilotFacts();
  const facts = useProcessor(CELESTIAL_FACTS);
  const body = useBodyName(identity?.parentBodyIndex) ?? undefined;

  const flightClock = useFlightClock(identity?.vesselId);
  // A predicted run is read at its own cursor, whatever has become of the craft.
  const clockUt = overlay?.mode === "planning" ? viewUt : flightClock.ut;
  const launchUt = identity?.launchUt ?? undefined;
  /*
   * A plan's times count from lift-off. A predicted run that has fired no stage
   * states none, so they count from the run's own start, where its first step
   * begins.
   */
  const runStart =
    overlay?.mode === "planning" ? spans?.[0]?.fromUt : undefined;
  const zeroUt =
    launchUt ?? (runStart === undefined ? undefined : value("ut", runStart));
  const missionTime =
    clockUt !== undefined && zeroUt !== undefined
      ? clockUt.minus(zeroUt).max(0)
      : undefined;
  const budgetValue =
    budget?.state === "observed" || budget?.state === "held"
      ? budget.value
      : undefined;
  /* A predicted run states its own figure, and its frames carry no flight model to count another from */
  const worked =
    budgetValue !== undefined && overlay?.mode !== "planning"
      ? inSpace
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
    launchUt: zeroUt === undefined ? undefined : Number(zeroUt),
    altitude: flight?.altitudeAsl ?? undefined,
    apoapsis: apsis(orbit, radius, 1),
    periapsis: apsis(orbit, radius, -1),
    atmosphereTop,
    body,
    landed: landedOf(identity),
    dvLeft: budgetValue?.totalActual ?? undefined,
    dvVacuum: worked ?? budgetValue?.totalVac ?? undefined,
    dvVacuumWorked: worked !== undefined,
    nodesLeft,
    stage: structure?.currentStage,
    firedAt: new Map(),
  };
  /*
   * While Planning is on, the craft every read above answers with is the
   * predicted one. The burns a Reach orbit step still takes are those from the
   * orbit the craft is really in, which is where the prediction starts, so they
   * do not change as the moment on screen does. The vehicle editor has no such
   * orbit, whatever the last flight left in the stream.
   */
  const gameIdentity =
    useGameValue<NonNullable<typeof identity>>("vessel.identity");
  const gameOrbit = useGameValue<NonNullable<typeof orbit>>("vessel.orbit");
  const gameDv = useGameValue<{ totalDvVac?: Value<"m/s"> | null }>(
    "dv.summary",
  )?.totalDvVac;
  const gameParts = useGameValue<VesselParts>("vessel.parts");
  const gameModel = useGameValue<VesselFlightModel>("vessel.flightModel");
  const gameStage = useGameValue<{ currentStage?: number | null }>(
    "vessel.structure",
  )?.currentStage;
  const gameBody = useBodyName(gameIdentity?.parentBodyIndex) ?? undefined;
  const scene = useGameContext().scene;
  const inPlanning = overlay?.mode === "planning";
  const flownIdentity = inPlanning ? gameIdentity : identity;
  const flownOrbit = inPlanning
    ? scene === "Editor"
      ? undefined
      : gameOrbit
    : orbit;
  if (flownOrbit && plan) {
    const flownRadius =
      bodyAtIndex(known, flownOrbit.referenceBodyIndex)?.radius ?? undefined;
    live.reachBurns = reachBurns(
      plan.steps,
      {
        body: inPlanning ? gameBody : body,
        landed: landedOf(flownIdentity),
        apoapsis: apsis(flownOrbit, flownRadius, 1),
        periapsis: apsis(flownOrbit, flownRadius, -1),
        atmosphereTop:
          bodyAtIndex(known, flownIdentity?.parentBodyIndex)?.figures
            .atmosphereDepth ?? undefined,
      },
      {
        sma: flownOrbit.sma?.in("m").valueOf(),
        ecc: flownOrbit.ecc?.in("1").valueOf(),
        mu: flownOrbit.mu?.in("m³/s²").valueOf(),
        timeToAp: flownOrbit.timeToAp?.in("s").valueOf(),
        timeToPe: flownOrbit.timeToPe?.in("s").valueOf(),
      },
      flownRadius,
    );
  }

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

  /*
   * The Done presses are kept apart from the latch and were made on the flight
   * a revert or a load took back, so they go with it. They are read as gone
   * from the render that sees the rewind, and taken out of the store once it
   * has committed, since the store tells its readers as it changes.
   */
  const marksUndone = useRef(false);
  const planId = plan?.id ?? "";
  useEffect(() => {
    if (!marksUndone.current) return;
    marksUndone.current = false;
    forgetManualDone(craftKey, planId, apply);
  });
  /* A timeline newer than the one the latch was kept under is a revert or a load, and what it recorded no longer happened. The craft on the pad is a revert to launch. */
  const rewound =
    epoch !== undefined && l.epoch !== undefined && epoch > l.epoch;
  if ((rewound || (backOnPad && hasHistory(l))) && vesselId !== "") {
    l = emptyLatch(epoch, apply);
    latch.current.latch = l;
    latch.current.hosts = false;
    marksUndone.current = true;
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
  /* At lift-off the game reads the craft as landed until it clears the pad, so landed means nothing for a craft watched from the pad until it has flown. */
  if (!onPad && !planning && kept && judges && live.landed === false) {
    l.airborne = true;
  }
  live.airborne = l.fromPad ? l.airborne : l.airborne || undefined;

  const notKnown = new Set<string>();
  if (plan && kept && !planning && !onPad && missionTime !== undefined) {
    for (const [index, step] of plan.steps.entries()) {
      /* A failed program run again is flown again, and ends as that run does. */
      if (judges && step.running === true && !step.failed) {
        if (l.failedAt.delete(step.id)) l.judged.delete(step.id);
      }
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
      if (step.failed) {
        if (!judges) break;
        l.failedAt.set(step.id, missionTime);
        ended(step);
        continue;
      }
      /* A program that still runs holds nothing up: the steps after it are judged beside it. */
      if (step.running === true) continue;
      if (step.running === null) {
        notKnown.add(step.id);
        continue;
      }
      if (step.kind === MANUAL_KIND) {
        const pressed = marksUndone.current ? undefined : manual.get(step.id);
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
      const sides = waitSides(step, live, l.sides.get(step.id));
      if (judges && sides !== undefined) l.sides.set(step.id, sides);
      const stageBegan = stageBeganAt(plan.steps, index, l.stages, live);
      if (judges && stageBegan !== undefined) l.stages.set(step.id, stageBegan);
      const reached = stepReached(
        step,
        live,
        stepStartedAt(plan, l, index, planStart(l)),
        sides,
        stageBegan,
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

  /* A program can fail before lift-off. It is shown failed from that moment but not latched, since the craft on the pad holds no history. */
  const padFailed =
    onPad && !planning && kept
      ? (plan?.steps.filter((s) => s.failed) ?? [])
      : [];
  const failedAt =
    padFailed.length === 0
      ? l.failedAt
      : new Map([
          ...l.failedAt,
          ...padFailed.map((s) => [s.id, value("s", 0)] as const),
        ]);

  /* The craft's own Δv is counted as the live figure is, or the two differ by what an engine breathing air gives in space */
  const gameWorked =
    inPlanning && gameParts && gameModel && gameStage != null
      ? inSpaceDv(gameParts, gameModel, Number(gameStage))
      : undefined;
  const dvNow = inPlanning
    ? (gameWorked ?? gameDv ?? undefined)
    : live.dvVacuum;
  const craft = {
    onPad: flownIdentity?.situation === Situation.PreLaunch,
    spent:
      kept && l.vacuumDvAtLaunch !== undefined && dvNow !== undefined
        ? l.vacuumDvAtLaunch.minus(dvNow).max(0)
        : undefined,
  };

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
    l.airborne,
    l.padAltitude?.valueOf(),
    l.groupsAtApply ? [...l.groupsAtApply] : null,
    [...l.judged.keys()],
    [...l.sides],
    [...l.stages],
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
    zeroUt !== undefined &&
    viewUt !== undefined
  ) {
    const read = runProgress(
      plan,
      spans,
      zeroUt,
      viewUt,
      kept ? l.doneAt : NO_DONE,
      programs,
    );
    live.firedAt = read.firedAt;
    return {
      live,
      ...craft,
      markDone,
      latched: kept ? l.doneAt : NO_DONE,
      progress: {
        doneAt: read.doneAt,
        /* A predicted run starts on the pad. */
        fromPad: true,
        notKnown: read.notKnown,
        running: read.running,
        notFlown: read.notKnown,
        /* A prediction begun in flight has no moment on the pad of its own. */
        vacuumDvAtLaunch:
          padDv(overlay.store, zeroUt) ??
          (kept ? l.vacuumDvAtLaunch : undefined),
      },
    };
  }

  return {
    live,
    ...craft,
    markDone,
    latched: kept ? l.doneAt : NO_DONE,
    progress: {
      doneAt: l.doneAt,
      failedAt,
      judged: l.judged,
      notKnown,
      fromPad: l.fromPad,
      ...(l.activeFrom === undefined ? {} : { activeFrom: l.activeFrom }),
      vacuumDvAtLaunch: l.vacuumDvAtLaunch,
    },
  };
}

const NO_DONE: ReadonlyMap<string, Value<"s">> = new Map();

/** The craft's vacuum Δv on the pad of a predicted run: the last figure it has at or before lift-off. */
function padDv(
  store: TimelineStore,
  zeroUt: Value<"ut">,
): Value<"m/s"> | undefined {
  const points =
    store.sampleRange<{ totalDvVac?: unknown }>(
      "dv.summary",
      Number.NEGATIVE_INFINITY,
      Number(zeroUt),
    ) ?? [];
  const dv = points.filter((p) => p.payload != null).at(-1)
    ?.payload?.totalDvVac;
  if (dv == null || !Number.isFinite(Number(dv))) return undefined;
  return value("m/s", Number(dv));
}

/**
 * A predicted run's progress at the cursor, from the stretch the run gives each
 * step: a step is done at the moment the run met it, once the cursor has come
 * that far, and an Action group step's group fires then. A step the run did not
 * fly is not known from the moment the plan comes to it. A pinned step whose
 * script still runs then is not done until the script ends, and the steps
 * after it are judged beside it. A step in `latched`,
 * which the craft itself has done, is done at its own time.
 */
function runProgress(
  plan: FlightPlan,
  spans: StepSpans | undefined,
  zeroUt: Value<"ut">,
  cursorUt: Value<"ut">,
  latched: ReadonlyMap<string, Value<"s">>,
  programs: readonly { stepId: string; endsAt?: number }[],
): {
  running: Set<string>;
  doneAt: Map<string, Value<"s">>;
  notKnown: Set<string>;
  firedAt: Map<number, Value<"s">>;
} {
  /* The run's step ends are the only judgement made here: its samples stand further apart than those ends in a coast, so a step judged from them is done late, and each wait counted from it later still. */
  const zero = Number(zeroUt);
  const cursor = Number(cursorUt);
  const doneAt = new Map<string, Value<"s">>(latched);
  const firedAt = new Map<number, Value<"s">>();
  const notKnown = new Set<string>();
  const running = new Set<string>();
  if (!spans) return { doneAt, notKnown, firedAt, running };
  /* The run's own start, which its scripts' times count from: its zero is lift-off, which can come later. */
  const runFrom = spans[0]?.fromUt ?? zero;
  const programOf = new Map(programs.map((p) => [p.stepId, p]));
  const stated = new Map(spans.map((s) => [s.id, s]));
  /* The game time the plan has come to: its zero, then the end of each step done. */
  let reached = zero;
  for (const step of plan.steps) {
    const alongside = step.kind === ACTION_GROUP_KIND;
    const own = doneAt.get(step.id);
    if (own !== undefined) {
      if (!alongside) reached = zero + Number(own);
      continue;
    }
    const span = stated.get(step.id);
    if (!span) {
      if (cursor > reached) notKnown.add(step.id);
      continue;
    }
    if (span.unmet || span.toUt > cursor) {
      /* The run starts the step after an Action group step along with it, met or not. */
      if (alongside) continue;
      break;
    }
    const program = step.pinned ? programOf.get(step.id) : undefined;
    const endUt = program
      ? Math.max(
          span.toUt,
          runFrom + (program.endsAt ?? Number.POSITIVE_INFINITY),
        )
      : span.toUt;
    if (endUt > cursor) {
      running.add(step.id);
      reached = span.toUt;
      continue;
    }
    const at = value("s", Math.max(0, endUt - zero));
    doneAt.set(step.id, at);
    const group = actionGroupOf(step)?.group;
    if (group !== undefined && !firedAt.has(group)) firedAt.set(group, at);
    if (!alongside) reached = span.toUt;
  }
  return { doneAt, notKnown, firedAt, running };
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
const landedOf = (
  identity: { situation: Situation; onGround?: boolean | null } | undefined,
): boolean | undefined => {
  if (identity === undefined) return undefined;
  const standing = standingSituation(identity);
  return standing === Situation.Landed || standing === Situation.Splashed;
};

/**
 * A raw Topic's value as the game has it, read past any mode laid over the
 * screen. `undefined` while nothing of it is known.
 */
function useGameValue<Payload>(topic: string): Payload | undefined {
  const client = useTelemetryClientOptional();
  const store = useTelemetryStoreOptional();
  const subscribe = useCallback(
    (onChange: () => void) => {
      if (!client || !store) return () => {};
      const release = client.subscribe(topic, () => {});
      const stop = store.subscribeFrame(onChange);
      return () => {
        stop();
        release();
      };
    },
    [client, store, topic],
  );
  const read = () => store?.sampleReading<Payload>(topic, store.currentFrame());
  const reading = useSyncExternalStore(subscribe, read, read);
  return reading && stillTrue(reading, undefined);
}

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
