import {
  ACTION_GROUP_KIND,
  actionGroupOf,
  burnMomentOf,
  CORE_STEPS,
  timedHold,
  waitUntil,
} from "@ksp-gonogo/core";
import { type Value, value } from "@ksp-gonogo/sitrep-sdk";
import { quantityOf, textOf } from "./inputs";
import { MANUAL_KIND, manualDueAt } from "./manualStep";
import type { FlightPlan, PlanStep } from "./plan";
import { FLOWN_COST, MANEUVER } from "./plan";
import { nodesOf, orbitHeld, type ReachBurn } from "./reachBurns";

/** The flight as the plan reads it. Every field is `undefined` when the stream has not given it; none of them defaults to zero. */
export interface PlanLive {
  /** Time since lift-off. */
  missionTime: Value<"s"> | undefined;
  /** The game time of lift-off, in UT seconds, which a step's game time is counted from. */
  launchUt?: number;
  /** Height above the body's datum. */
  altitude: Value<"m"> | undefined;
  apoapsis: Value<"m"> | undefined;
  periapsis: Value<"m"> | undefined;
  /** The craft's height above the datum when it was last seen on the pad, which a take-off's height is measured from. */
  padAltitude?: Value<"m">;
  /** How high the air of the body the craft is at reaches. `undefined` when the body has none, or when it is not known. */
  atmosphereTop?: Value<"m">;
  /** The name of the body the craft is at. */
  body: string | undefined;
  /** Whether the craft is landed or splashed down. */
  landed: boolean | undefined;
  /** Whether the craft has been off the ground since it was seen on the pad. `undefined` for a craft not watched from the pad. */
  airborne?: boolean;
  /** The craft's remaining Δv, from the game's stage simulation, at the air pressure it is in. A plan is scored from it only while `dvVacuum` is unknown. */
  dvLeft: Value<"m/s"> | undefined;
  /** The craft's remaining Δv in vacuum, which a plan is scored from. Its fall since lift-off is the Δv spent, whatever the air pressure did to `dvLeft`. */
  dvVacuum: Value<"m/s"> | undefined;
  /** True where `dvVacuum` is worked out here and not read from the game: the game gives 0 for an engine breathing air. */
  dvVacuumWorked?: boolean;
  /** The number of the craft's current stage, which falls by one each time a stage fires and is 0 once none is left. */
  stage?: number;
  /** Mission time at which each action group first changed state after the plan was applied, by group number. */
  firedAt: ReadonlyMap<number, Value<"s">>;
  /** The Δv each of the game's maneuver nodes has left to burn, as the game reckons it, by node id. A node the game gives no figure for is absent. */
  nodesLeft?: ReadonlyMap<string, Value<"m/s">>;
  /** The burns that would take the craft from the path it is on to a Reach orbit step's orbit, by step id. */
  reachBurns?: ReadonlyMap<string, readonly ReachBurn[]>;
}

/** What the flight has latched while flying the plan. */
export interface PlanProgress {
  /** Mission time each completed step finished at, by step id. */
  doneAt: ReadonlyMap<string, Value<"s">>;
  /** Mission time each step finished failed at, by step id: a step whose objective the game failed. Absent when none has. */
  failedAt?: ReadonlyMap<string, Value<"s">>;
  /** Each ended step as it stood when it was judged, by step id. A step is shown so while it is done or failed. */
  judged?: ReadonlyMap<string, PlanStep>;
  /** The steps the flight has got to whose end it cannot tell. Each is neither done nor not done, and the plan is flown past it. */
  notKnown?: ReadonlySet<string>;
  /** Along a predicted run, the pinned steps whose script the run has started and which still runs at the moment on screen. */
  running?: ReadonlySet<string>;
  /** Along a predicted run, the steps the plan has come to that the run does not fly. */
  notFlown?: ReadonlySet<string>;
  /** The steps among `notFlown` that a predicted run ended without reaching. */
  notReached?: ReadonlySet<string>;
  /** True when the flight has been watched since the pad, so its first step started at lift-off. */
  fromPad?: boolean;
  /** The mission time the plan became active on a craft first seen already flying, which its first step starts at. Absent for one seen on the pad, or not known. */
  activeFrom?: Value<"s">;
  /** The craft's vacuum Δv on the pad, before lift-off. `undefined` when the flight was first seen already flying. */
  vacuumDvAtLaunch: Value<"m/s"> | undefined;
}

/** A step's result from a prediction: how many of the runs met it. */
export interface PredictedStep {
  met: number;
  of: number;
  /** How many of the `of` runs were cut at their time limit before they met the step. */
  cut?: number;
  /** True when `of` counts the drawn runs, which leave out the main run, rather than the main run alone. */
  drawn?: true;
  /** True when a run does not know whether it met the step: no verdict is drawn for it. */
  unknown?: true;
  /** The Δv left in vacuum, in m/s, when the runs that met the step reached it: their median and the lowest and highest. */
  dvLeft?: { median: number; min: number; max: number };
  /** The Δv used in vacuum, in m/s, between the step before and this one by the runs that met it: their median and the lowest and highest. */
  dvUsed?: { median: number; min: number; max: number };
  /** The Δv left in vacuum, in m/s, when the step began, for the runs that met it: the median, lowest and highest of each run's own figure. */
  dvLeftAtStart?: { median: number; min: number; max: number };
}

export type StepStatus =
  | { kind: "done"; at: Value<"s"> }
  | { kind: "failed"; at: Value<"s"> }
  | { kind: "current" }
  | { kind: "met" }
  | { kind: "marginal" }
  | { kind: "short"; by: Value<"m/s"> }
  | { kind: "likely-to-fail"; met: number; of: number; drawn?: true }
  | { kind: "run-cut"; met: number; of: number; cut: number; drawn?: true }
  | { kind: "unscored" };

export interface ScoredStep {
  step: PlanStep;
  status: StepStatus;
  /** True when the step is a manual one past its target time and not done: the step is the one flagged. */
  flagged: boolean;
  /** True for a manual step flown now whose target time has passed with the step not done. */
  late?: boolean;
  /** True for a step the plan has come to along a predicted run that does not fly it. */
  notFlown?: true;
  /** Set beside `notFlown` where the predicted run ended without reaching the step. */
  notReached?: true;
  /** True when the prediction does not know whether the step is met. */
  unknown?: true;
  /** True for a step the flight has got to and cannot tell the end of, such as a script's, which the plan is flown past without a verdict. */
  endNotKnown?: true;
  /** For a step the run did not reach because an earlier step is not known: that step's number. Such a step has no verdict. */
  behindUnknown?: number;
  /** The Δv left when the step starts, for a step still ahead. */
  has?: Value<"m/s">;
  /** For the step being flown, the Δv the craft lacks to finish it. The plan fails at this step. */
  short?: Value<"m/s">;
  /** How many of a prediction's runs met the step. */
  runs?: PredictedStep;
}

export type PlanState =
  | { kind: "on-plan" }
  | { kind: "marginal" }
  | { kind: "run-cut" }
  | { kind: "off-plan" }
  /** The first step the plan is expected to fail at, where none has failed. */
  | { kind: "fails-at"; step: number }
  /** The first step that has failed in the flight so far. */
  | { kind: "failed-at"; step: number }
  /** A step is not known, in the flight so far or in the prediction ahead, so the plan has no verdict. */
  | { kind: "unknown" };

export interface ScoredPlan {
  steps: readonly ScoredStep[];
  current: number | undefined;
  state: PlanState;
  /** Δv the remaining steps need. `undefined` while the Δv left is unknown. */
  need: Value<"m/s"> | undefined;
  left: Value<"m/s"> | undefined;
  margin: Value<"m/s"> | undefined;
  reserve: Value<"m/s"> | undefined;
}

const ZERO = value("m/s", 0);

/**
 * The Δv the craft has left, as a plan is scored from it: its vacuum Δv, the
 * figure each step's need is counted in. The Δv at the air pressure the craft
 * is in stands in while the stream has given no vacuum figure.
 */
export function dvInHand(live: PlanLive): Value<"m/s"> | undefined {
  return live.dvVacuum ?? live.dvLeft;
}

/**
 * The mission time, in seconds, the step at `index` started: when the step
 * before it finished, an Action group step finishing when its group fires. The
 * first step starts at `start`: lift-off for a plan seen from the pad, or the
 * moment the plan became active on a craft already flying. `undefined` when
 * neither is known.
 */
export function stepStartedAt(
  plan: FlightPlan,
  progress: Pick<PlanProgress, "doneAt" | "failedAt">,
  index: number,
  start: Value<"s"> | undefined,
): Value<"s"> | undefined {
  const before = plan.steps[index - 1];
  if (!before) return start;
  /* A step whose program still runs is flown beside this one, which started when that one did. */
  if (before.running === true && !progress.doneAt.has(before.id)) {
    return stepStartedAt(plan, progress, index - 1, start);
  }
  return progress.doneAt.get(before.id) ?? progress.failedAt?.get(before.id);
}

/** When a plan's first step started: lift-off for one seen from the pad, otherwise the moment it became active, `undefined` when neither is known. */
export const planStart = (
  progress: Pick<PlanProgress, "fromPad" | "activeFrom">,
): Value<"s"> | undefined =>
  progress.fromPad === true ? value("s", 0) : progress.activeFrom;

/** Whether a wait for a time or a game time has ended, `undefined` when the time it ends at is not known. */
function timeReached(
  step: PlanStep,
  live: PlanLive,
  startedAt: Value<"s"> | undefined,
): boolean | undefined {
  const hold = timedHold(step);
  if (hold === undefined || live.missionTime === undefined) return undefined;
  if ("duration" in hold) {
    return startedAt === undefined
      ? undefined
      : live.missionTime.compare(startedAt.plus(value("s", hold.duration))) >=
          0;
  }
  return live.launchUt === undefined
    ? undefined
    : live.missionTime.compare(value("s", hold.ut - live.launchUt)) >= 0;
}

/** Set in a {@link WaitSides} when the craft was above the wait's altitude as the step began. */
const BEGAN_ABOVE = 1;
/** Set in a {@link WaitSides} once the craft has been seen below the wait's altitude. */
const SEEN_BELOW = 2;
/** Set in a {@link WaitSides} once the craft has been seen at or above the wait's altitude. */
const SEEN_ABOVE = 4;

/** Which sides of an altitude Wait's altitude the craft has been on since the step began, as bits. */
export type WaitSides = number;

/** The altitude an altitude Wait waits for, or `undefined` for any other step. */
function waitAltitude(step: PlanStep): Value<"m"> | undefined {
  if (step.kind !== CORE_STEPS.wait.id || waitUntil(step) !== "altitude")
    return undefined;
  return quantityOf(step, "altitude")?.in("m");
}

/**
 * The sides of an altitude Wait's altitude the craft has been on, with the
 * live altitude added to `sides`, the record so far. `undefined` for any other
 * step, and while the live altitude is not known.
 */
export function waitSides(
  step: PlanStep,
  live: PlanLive,
  sides: WaitSides | undefined,
): WaitSides | undefined {
  const wanted = waitAltitude(step);
  if (wanted === undefined || live.altitude === undefined) return sides;
  const above = live.altitude.compare(wanted) >= 0;
  const began = sides ?? (above ? BEGAN_ABOVE : 0);
  return began | (above ? SEEN_ABOVE : SEEN_BELOW);
}

/** Whether an altitude Wait has seen the crossing it waits for, as the prediction finds it on a flight path. */
function altitudeReached(
  step: PlanStep,
  live: PlanLive,
  sides: WaitSides | undefined,
): boolean | undefined {
  const wanted = waitAltitude(step);
  if (wanted === undefined || live.altitude === undefined) return undefined;
  if (sides === undefined) return false;
  const above = live.altitude.compare(wanted) >= 0;
  const direction = textOf(step, "direction");
  if (direction === "rising") return above && (sides & SEEN_BELOW) !== 0;
  if (direction === "falling") return !above && (sides & SEEN_ABOVE) !== 0;
  return above !== ((sides & BEGAN_ABOVE) !== 0);
}

/**
 * The craft's stage number as the Stage step at `index` began: what `began`
 * holds for it, else one below the number the Stage step just before it began
 * at, since that step fired one stage, else the craft's stage now. `undefined`
 * for any other step, and while the craft's stage is not known.
 */
export function stageBeganAt(
  steps: readonly PlanStep[],
  index: number,
  began: ReadonlyMap<string, number>,
  live: PlanLive,
): number | undefined {
  const isStage = (s: PlanStep | undefined) => s?.kind === CORE_STEPS.stage.id;
  const step = steps[index];
  if (!isStage(step)) return undefined;
  const held = began.get(step.id);
  if (held !== undefined) return held;
  const before = steps[index - 1];
  const fired = isStage(before) ? began.get(before.id) : undefined;
  return fired === undefined ? live.stage : Math.max(0, fired - 1);
}

/**
 * Whether a step's own goal is reached in the live flight. `undefined` where
 * the flight cannot tell: a Stage step with the craft's stage not known or no
 * stage left to fire as it began, a wait for a time with no start to count it
 * from, a take-off with no height on the pad to measure from, an Action group
 * step with no condition whose group has not been seen to change, and every
 * kind whose end is not read live, such as a wait for a moment of the flight path, picking
 * a target or a contributed kind. A pinned step, which the plan begins with,
 * is reached once the flight is judged at all. `startedAt` is the mission time
 * the step started, `sides` the {@link waitSides} of an altitude Wait, and
 * `stageBegan` the {@link stageBeganAt} of a Stage step.
 */
export function stepReached(
  step: PlanStep,
  live: PlanLive,
  startedAt?: Value<"s">,
  sides?: WaitSides,
  stageBegan?: number,
): boolean | undefined {
  const length = (k: string) => quantityOf(step, k)?.in("m");
  const str = (k: string) => textOf(step, k);
  switch (step.kind) {
    case "launch":
      return (
        live.altitude !== undefined &&
        live.altitude.compare(length("clearAltitude") ?? value("m", 10_000)) >=
          0
      );
    case CORE_STEPS.takeOff.id: {
      if (live.altitude === undefined || live.padAltitude === undefined) {
        return undefined;
      }
      const asked = length("until");
      const height = asked?.isPositive()
        ? asked
        : CORE_STEPS.takeOff.inputs.until;
      return live.altitude.minus(live.padAltitude).compare(height) >= 0;
    }
    case "reach-orbit": {
      const target = length("periapsis");
      if (target === undefined || live.periapsis === undefined) return false;
      const body = str("body");
      if (body !== undefined && live.body !== body) return false;
      // A path that does not close has no apoapsis, and is a pass of the body however low it comes.
      if (live.apoapsis === undefined) return false;
      return orbitHeld(
        target,
        live.periapsis,
        live.apoapsis,
        live.atmosphereTop,
      );
    }
    case "transfer":
      return live.body !== undefined && live.body === str("to");
    case "land":
      return (
        live.body !== undefined &&
        live.body === str("on") &&
        live.landed === true &&
        live.airborne !== false
      );
    case MANEUVER: {
      /* A step anchored to a point of the orbit has no time of its own until its node gives it one. */
      if (burnMomentOf(step) !== undefined && !step.inputs.node)
        return undefined;
      const at = quantityOf(step, "at")?.in("s");
      return (
        at !== undefined &&
        live.missionTime !== undefined &&
        live.missionTime.compare(at) >= 0
      );
    }
    case ACTION_GROUP_KIND: {
      const spec = actionGroupOf(step);
      if (!spec) return false;
      if (live.firedAt.has(spec.group)) return true;
      /* An Advisory step with no condition is fired from the ground, so only the group's own change says it fired. */
      if (spec.when === "none") return undefined;
      /* Only the altitude is read live by the plan; a step on another reading is judged by the craft's own alarm. */
      if (spec.reading !== "vessel.flight.altitudeAsl") return false;
      if (live.altitude === undefined || spec.limit === undefined) return false;
      const c = live.altitude.compare(value("m", spec.limit));
      return spec.op === ">=" ? c >= 0 : c <= 0;
    }
    case CORE_STEPS.stage.id:
      return live.stage === undefined || !stageBegan
        ? undefined
        : live.stage < stageBegan;
    case CORE_STEPS.wait.id: {
      const until = waitUntil(step);
      if (until === "altitude") return altitudeReached(step, live, sides);
      return until === "time elapsed" || until === "game time"
        ? timeReached(step, live, startedAt)
        : undefined;
    }
    default:
      return step.pinned !== undefined ? true : undefined;
  }
}

/** The index of the first of `steps` the craft has not done, or the length of the plan when it has done them all. */
export function firstNotDone(
  steps: readonly PlanStep[] | undefined,
  done: ReadonlyMap<string, unknown>,
): number {
  const index = (steps ?? []).findIndex((s) => !done.has(s.id));
  return index < 0 ? (steps?.length ?? 0) : index;
}

/** The index of the first step the flight has not reached, or `undefined` when every step is done. */
export function currentStepIndex(
  plan: FlightPlan,
  progress: PlanProgress,
): number | undefined {
  const open = (s: PlanStep) =>
    !progress.doneAt.has(s.id) && !progress.failedAt?.has(s.id);
  /* A step that is not known carries on too, unless nothing else is left: a plan with one open is never read as flown. */
  const known = (s: PlanStep) => open(s) && !progress.notKnown?.has(s.id);
  /* A step whose program still runs is flown beside the next, which is the one the Δv is counted to. */
  const flown = plan.steps.findIndex((s) => known(s) && s.running !== true);
  const first = flown >= 0 ? flown : plan.steps.findIndex(known);
  const i = first >= 0 ? first : plan.steps.findIndex(open);
  return i < 0 ? undefined : i;
}

/**
 * Scores a plan against the flight: each step's state, each intent's state,
 * and the Δv the remaining steps need against what is left.
 *
 * The current step's remaining need is what the steps up to and including it
 * need, less the Δv spent since lift-off, measured as the fall in vacuum Δv; for a flight first seen already
 * flying, whose pad Δv is unknown, it is the step's whole need. Each later step is scored with what will be left when it
 * starts: short when that is below its need, marginal when the margin it leaves
 * is under the reserve. A craft without the Δv to finish the step it is flying fails at that step. A prediction's result replaces "met" with "likely to
 * fail" when fewer than half the runs met the step, and never overrides a
 * shortfall in m/s. A step the prediction's runs did not fly is left unscored
 * where its Δv alone would have read as met.
 */
export function scorePlan(
  plan: FlightPlan,
  live: PlanLive,
  progress: PlanProgress,
  predicted?: ReadonlyMap<string, PredictedStep>,
  /** Scoring a plan before flight: no step is current, and every step is scored from the Δv the craft has. */
  planning = false,
  /** True when the main run ended with a step it never flew and nothing failed before it: the plan has no verdict. */
  unflown = false,
  /** The steps the main run reached before a propagation provider refused it. Each is judged by that run alone, and every other step ahead has no verdict. */
  reachedBeforeRefusal?: ReadonlySet<string>,
): ScoredPlan {
  const current = planning ? undefined : currentStepIndex(plan, progress);
  const reserve = reserveOf(plan, live, progress, current);
  const left = dvInHand(live);

  /* Whether a step behind the current one may or may not have spent its Δv, which leaves what the rest of the plan needs unknown. */
  const needUnread = plan.steps
    .slice(0, current ?? 0)
    .some(
      (s) => progress.notKnown?.has(s.id) && s.needsDv?.isPositive() === true,
    );
  /* The first step still to fly that nothing has put a figure on. What is left after it cannot be said, so neither can what the plan needs. */
  const unfigured = plan.steps.findIndex(
    (s, i) =>
      i >= (current ?? 0) &&
      !progress.doneAt.has(s.id) &&
      !progress.failedAt?.has(s.id) &&
      FLOWN_COST.has(s.kind) &&
      figureOf(s, live) === undefined,
  );
  const noNeed =
    needUnread ||
    unfigured >= 0 ||
    (!planning &&
      current !== undefined &&
      allowanceSpent(plan, progress, live, current));
  const start = needUnread
    ? undefined
    : startingCarry(plan, progress, live, current, planning);
  let carry = start?.carry;
  let need = start?.need ?? ZERO;

  let firstUnknown: number | undefined;
  const steps: ScoredStep[] = plan.steps.map((planned, i) => {
    /* An ended step is shown as it was judged: its Done time is a fact of that condition, not of an edit made since. */
    const step =
      progress.doneAt.has(planned.id) || progress.failedAt?.has(planned.id)
        ? (progress.judged?.get(planned.id) ?? planned)
        : planned;
    const late = isLate(plan, progress, live, step, i, current);
    const flagged = late;
    if (
      progress.notKnown?.has(step.id) &&
      !progress.doneAt.has(step.id) &&
      !progress.failedAt?.has(step.id)
    )
      return {
        step,
        status: { kind: "unscored" },
        flagged,
        late,
        endNotKnown: true,
      };
    let has: Value<"m/s"> | undefined;
    let status: StepStatus = positionStatus(
      progress.doneAt.get(step.id),
      progress.failedAt?.get(step.id),
      i === current || (!planning && step.running === true),
    ) ?? { kind: "unscored" };
    if (i === unfigured) carry = undefined;
    const figure = figureOf(step, live);
    if (
      status.kind === "unscored" &&
      !progress.notKnown?.has(step.id) &&
      carry !== undefined &&
      figure !== undefined
    ) {
      const stepNeed = planning
        ? figure
        : stepRemaining(plan, progress, live, i);
      has = carry;
      need = need.plus(stepNeed);
      const after = carry.minus(stepNeed);
      status = budgetStatus(after, stepNeed, reserve);
      carry = after;
    }
    const counted = predicted?.get(step.id);
    /* With the main run refused, the drawn runs say nothing about the plan, so a step it reached is judged by that run alone. */
    const p =
      counted && reachedBeforeRefusal?.has(step.id)
        ? { ...counted, met: 1, of: 1 }
        : counted;
    /* A step whose verdict rests on a resource the prediction does not know has none: not met, not marginal, not likely to fail. A shortfall in m/s does not rest on it and stands. */
    if (p?.unknown && status.kind !== "short") {
      firstUnknown ??= i + 1;
      return {
        step,
        status: { kind: "unscored" },
        flagged,
        late,
        has,
        runs: p,
        unknown: true,
      };
    }
    /* A step the run did not reach because an earlier one is not known rests on that one, so it has no verdict either. */
    if (
      firstUnknown !== undefined &&
      p !== undefined &&
      p.of > 0 &&
      p.met === 0 &&
      status.kind !== "short"
    ) {
      return {
        step,
        status: { kind: "unscored" },
        flagged,
        late,
        has,
        runs: p,
        unknown: true,
        behindUnknown: firstUnknown,
      };
    }
    if (
      p !== undefined &&
      p.of > 0 &&
      p.met / p.of < 0.5 &&
      (status.kind === "met" || status.kind === "marginal")
    ) {
      status = underHalf(p);
    }
    /*
     * A take-off and a Stage step have no Δv of their own, so their state is
     * the prediction's: met when every run got through the step, likely to
     * fail when fewer than half did, marginal between.
     */
    if (
      (step.kind === "take-off" || step.kind === CORE_STEPS.stage.id) &&
      status.kind === "unscored" &&
      p !== undefined &&
      p.of > 0
    ) {
      status =
        p.met === p.of
          ? { kind: "met" }
          : p.met / p.of < 0.5
            ? underHalf(p)
            : { kind: "marginal" };
    }
    /* A step with no Δv of its own that fewer than half the runs got through fails on the prediction alone. */
    if (
      step.kind !== "take-off" &&
      status.kind === "unscored" &&
      p !== undefined &&
      p.of > 0 &&
      p.met / p.of < 0.5
    ) {
      status = underHalf(p);
    }
    // Enough Δv is not a step met: with a prediction in hand, a step none of its runs flew has no result.
    if (predicted !== undefined && p === undefined && status.kind === "met") {
      status = { kind: "unscored" };
    }
    if (
      reachedBeforeRefusal !== undefined &&
      !reachedBeforeRefusal.has(step.id) &&
      status.kind !== "done" &&
      status.kind !== "failed" &&
      status.kind !== "current"
    ) {
      return { step, status: { kind: "unscored" }, flagged, late, has };
    }
    return { step, status, flagged, late, has, runs: p };
  });

  /*
   * The step being flown is never scored short by its own row, so a craft
   * that cannot finish it would read as on plan with a negative margin, or as
   * failing at a later step it never gets to. It fails at that step.
   */
  const shortNow = current !== undefined && start?.carry.isNegative() === true;
  /* A step the flight has got to and cannot tell the end of leaves the plan with no verdict, whatever the steps ahead have to spend. */
  const openUnknown = plan.steps.some(
    (s) =>
      progress.notKnown?.has(s.id) &&
      !progress.doneAt.has(s.id) &&
      !progress.failedAt?.has(s.id),
  );
  const state = planState(steps, unflown || noNeed || openUnknown);
  const lacking = shortNow ? start.need.min(start.carry.abs()) : undefined;
  return {
    steps: steps.map((s, i) => {
      const flown = progress.notFlown?.has(s.step.id)
        ? {
            ...s,
            notFlown: true as const,
            ...(progress.notReached?.has(s.step.id)
              ? { notReached: true as const }
              : {}),
          }
        : s;
      return lacking && i === current ? { ...flown, short: lacking } : flown;
    }),
    current,
    state:
      shortNow &&
      state.kind !== "failed-at" &&
      (state.kind !== "fails-at" || state.step > (current ?? 0) + 1)
        ? { kind: "fails-at", step: (current ?? 0) + 1 }
        : state,
    need: left === undefined || noNeed ? undefined : need,
    left,
    margin: left === undefined || noNeed ? undefined : left.minus(need),
    reserve: left === undefined || noNeed ? undefined : reserve,
  };
}

/**
 * The steps of a plan as it would be applied now, with the Δv still needed and
 * left. The steps are judged as the flight judges them, so one already ended
 * stays done or failed and Δv is asked only of what is left, and the step being
 * flown is also given a verdict from what it still needs. Used by the Apply
 * plan sheet.
 */
export function scoreToApply(
  plan: FlightPlan,
  live: PlanLive,
  progress: PlanProgress,
): Pick<ScoredPlan, "steps" | "need" | "left"> {
  const { steps, need, left, reserve } = scorePlan(plan, live, progress);
  return {
    need,
    left,
    steps: steps.map((s, i) => {
      if (s.status.kind !== "current") return s;
      /* An unknown need is an unknown Δv left, or a step behind this one that may or may not have spent its own */
      if (
        left === undefined ||
        need === undefined ||
        reserve === undefined ||
        figureOf(s.step, live) === undefined
      )
        return { ...s, status: { kind: "unscored" } };
      const remaining = stepRemaining(plan, progress, live, i);
      return {
        ...s,
        has: left,
        status: budgetStatus(left.minus(remaining), remaining, reserve),
      };
    }),
  };
}

/** The plan's reserve: its fraction of the whole plan's need, each step still to fly counted by the figure its Need is taken from and an ended one by the figure saved on it. */
function reserveOf(
  plan: FlightPlan,
  live: PlanLive,
  progress: PlanProgress,
  current: number | undefined,
): Value<"m/s"> {
  return plan.steps
    .reduce((sum, step, i) => {
      const ended =
        i < (current ?? 0) ||
        progress.doneAt.has(step.id) ||
        progress.failedAt?.has(step.id);
      const figure = ended ? step.needsDv : figureOf(step, live);
      return figure ? sum.plus(figure) : sum;
    }, ZERO)
    .times(plan.reserve);
}

/** Whether the manual step being flown has passed its target time without being marked done. */
function isLate(
  plan: FlightPlan,
  progress: PlanProgress,
  live: PlanLive,
  step: PlanStep,
  i: number,
  current: number | undefined,
): boolean {
  if (step.kind !== MANUAL_KIND || i !== current) return false;
  if (progress.notFlown?.has(step.id)) return false;
  if (live.missionTime === undefined) return false;
  const started = stepStartedAt(plan, progress, i, planStart(progress));
  const due = manualDueAt(step, started?.valueOf(), live.launchUt);
  return due !== undefined && live.missionTime.compare(due) > 0;
}

/** The plan's state: the first step that has failed, else the first expected to, else a late intent, else a step a cut run never got to, else a step with no verdict, else a marginal step, else on plan. */
function planState(steps: readonly ScoredStep[], unflown: boolean): PlanState {
  const failed = steps.findIndex((s) => s.status.kind === "failed");
  if (failed >= 0) return { kind: "failed-at", step: failed + 1 };
  const failing = steps.findIndex(
    (s) => s.status.kind === "short" || s.status.kind === "likely-to-fail",
  );
  if (failing >= 0) return { kind: "fails-at", step: failing + 1 };
  if (steps.some((s) => s.flagged)) return { kind: "off-plan" };
  if (steps.some((s) => s.status.kind === "run-cut"))
    return { kind: "run-cut" };
  if (unflown || steps.some((s) => s.unknown)) return { kind: "unknown" };
  return steps.some((s) => s.status.kind === "marginal")
    ? { kind: "marginal" }
    : { kind: "on-plan" };
}

/** What the steps after the current one have to start with: the Δv left less what the current step still needs. */
function startingCarry(
  plan: FlightPlan,
  progress: PlanProgress,
  live: PlanLive,
  current: number | undefined,
  planning: boolean,
): { carry: Value<"m/s">; need: Value<"m/s"> } | undefined {
  const left = dvInHand(live);
  if (left === undefined) return undefined;
  if (planning) return { carry: left, need: ZERO };
  if (current === undefined) return undefined;
  const remaining = stepRemaining(plan, progress, live, current);
  return { carry: left.minus(remaining), need: remaining };
}

/** A step's status from where the flight is: done, current, or `undefined` for one still ahead. */
function positionStatus(
  doneAt: Value<"s"> | undefined,
  failedAt: Value<"s"> | undefined,
  current: boolean,
): StepStatus | undefined {
  if (doneAt !== undefined) return { kind: "done", at: doneAt };
  if (failedAt !== undefined) return { kind: "failed", at: failedAt };
  return current ? { kind: "current" } : undefined;
}

/** A step ahead, from the Δv it will leave: short below zero, marginal under the reserve. */
function budgetStatus(
  after: Value<"m/s">,
  need: Value<"m/s">,
  reserve: Value<"m/s">,
): StepStatus {
  if (after.isNegative()) {
    return { kind: "short", by: need.min(after.abs()) };
  }
  return after.compare(reserve) < 0 ? { kind: "marginal" } : { kind: "met" };
}

/**
 * What a Transfer step still needs where the pad Δv is not known. With no node
 * placed, what its last flown node had left as the game gave it
 * (`dvNodeLeft`). Otherwise its own need less the Δv its flown nodes spent
 * where the game gave no remainder (`dvFlown`) and the fall in the Δv in hand
 * since its node was placed (`dvAtNode`). `undefined` for any other step, and
 * for a Transfer step with none of these.
 */
function needSinceNode(
  step: PlanStep,
  live: PlanLive,
): Value<"m/s"> | undefined {
  if (step.kind !== "transfer" || !step.needsDv) return undefined;
  const nodeLeft = quantityOf(step, "dvNodeLeft")?.in("m/s");
  if (!step.inputs.node && nodeLeft !== undefined) return nodeLeft;
  const flown = quantityOf(step, "dvFlown")?.in("m/s");
  const atNode = step.inputs.node
    ? quantityOf(step, "dvAtNode")?.in("m/s")
    : undefined;
  const inHand = dvInHand(live);
  const sinceNode =
    atNode !== undefined && inHand !== undefined
      ? atNode.minus(inHand).max(0)
      : undefined;
  if (flown === undefined && sinceNode === undefined) return undefined;
  return step.needsDv
    .minus(flown ?? ZERO)
    .minus(sinceNode ?? ZERO)
    .max(0);
}

/** What a step has left to burn as the flight gives it: what its nodes in the game have left while the game lists one for every burn, and otherwise the burns that would take the craft from its path to the step's orbit. */
function burnAhead(step: PlanStep, live: PlanLive): Value<"m/s"> | undefined {
  const listed = [step.inputs.node, ...nodesOf(step)].flatMap((id) =>
    typeof id === "string" ? (live.nodesLeft?.get(id) ?? []) : [],
  );
  const burns = live.reachBurns
    ?.get(step.id)
    ?.map((b) => value("m/s", Math.abs(b.prograde.in("m/s").valueOf())));
  const left = listed.length >= (burns?.length ?? 1) ? listed : burns;
  return left?.reduce((sum, dv) => sum.plus(dv), ZERO);
}

/** The Δv figure a step has to be judged by, or `undefined` while nothing has given one. */
const figureOf = (step: PlanStep, live: PlanLive): Value<"m/s"> | undefined =>
  burnAhead(step, live) ?? step.needsDv ?? undefined;

/**
 * What a step still needs: what its node in the game has left to burn while
 * the game lists it, and otherwise the steps through it, less the Δv spent
 * since lift-off, and never more than its own need. Δv spent beyond what the steps
 * through the current one need counts against the step after, as it will once
 * that step is the current one.
 */
function stepRemaining(
  plan: FlightPlan,
  progress: PlanProgress,
  live: PlanLive,
  current: number,
): Value<"m/s"> {
  const step = plan.steps[current];
  const ahead = step && burnAhead(step, live);
  if (ahead !== undefined) return ahead;
  const own = step?.needsDv ?? ZERO;
  const atLaunch = progress.vacuumDvAtLaunch;
  if (atLaunch === undefined || live.dvVacuum === undefined)
    return (step && needSinceNode(step, live)) ?? own;
  const through = plan.steps
    .slice(0, current + 1)
    .reduce((sum, s) => sum.plus(s.needsDv ?? ZERO), ZERO);
  /*
   * Spent is read from vacuum Δv because it depends only on the propellant
   * burnt. The Δv at the air pressure the craft is in rises through the climb
   * as the air thins, so its fall would read as nothing spent for the whole
   * ascent.
   */
  const spent = atLaunch.minus(live.dvVacuum).max(0);
  return through.minus(spent).max(0).min(own);
}

/**
 * Whether the Δv spent since lift-off has used up everything the steps through
 * this one were given while the step is still to finish, with no burn in the
 * game or from the craft's path to count instead. What the step still needs is
 * then not known: it is not nothing, since the step has not ended.
 */
function allowanceSpent(
  plan: FlightPlan,
  progress: PlanProgress,
  live: PlanLive,
  index: number,
): boolean {
  const step = plan.steps[index];
  if (!step?.needsDv?.isPositive() || burnAhead(step, live) !== undefined)
    return false;
  const atLaunch = progress.vacuumDvAtLaunch;
  if (atLaunch === undefined || live.dvVacuum === undefined) return false;
  const through = plan.steps
    .slice(0, index + 1)
    .reduce((sum, s) => sum.plus(s.needsDv ?? ZERO), ZERO);
  return !through.minus(atLaunch.minus(live.dvVacuum).max(0)).isPositive();
}

/**
 * A step fewer than half the runs met, with the count those runs were taken
 * over: likely to fail, unless the runs cut at their time limit before meeting
 * it would make up the half, when it is not known to fail.
 */
export function underHalf(
  p: PredictedStep,
): Extract<StepStatus, { kind: "likely-to-fail" | "run-cut" }> {
  const counts = {
    met: p.met,
    of: p.of,
    ...(p.drawn ? { drawn: true as const } : {}),
  };
  const cut = p.cut ?? 0;
  return cut > 0 && (p.met + cut) / p.of >= 0.5
    ? { kind: "run-cut", cut, ...counts }
    : { kind: "likely-to-fail", ...counts };
}
