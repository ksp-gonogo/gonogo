import {
  unknownBodyOf,
  useGameContext,
  usePlanningActive,
  usePlanningFeasibility,
  usePlanningFlownFor,
  usePlanningOutOfDate,
  usePlanningPredicts,
  usePlanningRefusedMainRun,
  usePlanningRun,
  usePlanningSimulating,
  usePlanningUnflown,
  useTelemetry,
} from "@ksp-gonogo/core";
import { stillTrue, type Value } from "@ksp-gonogo/sitrep-sdk";
import { useMemo } from "react";
import { withFlownCosts, withFlownCostsInFlight } from "./flownCost";
import type { FlightPlan, PlanStep } from "./plan";
import {
  firstNotDone,
  type PlanLive,
  type PlanProgress,
  type ScoredPlan,
  scorePlan,
} from "./scoring";
import { useBodyNames } from "./targetChoices";
import { usePlanLive } from "./usePlanLive";

/** A prediction that is on its way and has flown nothing yet: no step has a run that met it. */
const NO_RUNS: ReadonlyMap<string, never> = new Map<string, never>();

const NOT_FLOWN: PlanProgress = {
  doneAt: new Map(),
  vacuumDvAtLaunch: undefined,
};

/** A plan's score, with what it was scored from. */
export interface PlanScore {
  /** True in the vehicle editor, where the plan is judged for the whole flight ahead. */
  planning: boolean;
  /** The flight at the moment on screen. */
  live: PlanLive;
  /** What a plan is budgeted from: the craft on the pad while planning, the flight as it stands otherwise. */
  basis: { live: PlanLive; progress: PlanProgress };
  /**
   * While planning, the plan judged for the whole flight ahead, from the
   * craft's Δv on the pad and the prediction's runs. It does not change with
   * the moment on screen. `undefined` in flight and without a plan.
   */
  forecast: ScoredPlan | undefined;
  /**
   * The plan at the moment on screen: the steps done and the step being
   * flown. While planning its state, and each step still ahead, are the
   * forecast's, except that a step reached and not known leaves a state that
   * is not known in place of on plan or marginal. `undefined` without a plan.
   */
  scored: ScoredPlan | undefined;
  /**
   * The plan's steps with the Δv the prediction measured on them, which the
   * score is made from. `undefined` where it changes none of their figures.
   */
  measured: readonly PlanStep[] | undefined;
  /** When each step the craft itself has done finished: empty in the editor. */
  latched: ReadonlyMap<string, Value<"s">>;
  /** Marks a manual step of the plan done now. */
  markDone: (stepId: string) => void;
}

/**
 * Scores a plan against the craft it is for. `predicted` says whether the
 * prediction's runs flew this plan, which they did only for the plan applied
 * to the craft.
 */
export function usePlanScore(
  held: FlightPlan | undefined,
  predicted: boolean,
): PlanScore {
  const planning = useGameContext().scene === "Editor";
  const { live, progress, latched, markDone, onPad, spent } = usePlanLive(
    held,
    predicted,
  );
  const runs = usePlanningFeasibility();
  const unflown = usePlanningUnflown();
  const reachedBeforeRefusal = usePlanningRefusedMainRun();
  // With no vessel in the editor, the craft's Δv is the game's own figure for the craft being built.
  const built = stillTrue(useTelemetry("editor.craft"), undefined)?.deltaV;
  const bodies = useBodyNames();
  const simulating = usePlanningSimulating();
  const outOfDate = usePlanningOutOfDate();
  const flownFor = usePlanningFlownFor();
  const predicting = usePlanningActive();
  const expected = usePlanningPredicts();
  const running = usePlanningRun().status === "running";
  const steps = held?.steps;
  const { reachBurns } = live;
  /* A plan is scored with the figures of the prediction on show, saved or not: a joined screen saves none. Before flight a run measures each step whole. */
  const measured = useMemo(() => {
    if (!predicted || !steps || !runs || outOfDate) return undefined;
    if (planning) return withFlownCosts(steps, runs);
    if (!predicting) return undefined;
    if (onPad) return withFlownCosts(steps, runs);
    return withFlownCostsInFlight(steps, runs, {
      from: firstNotDone(steps, latched),
      spent,
      burns: new Set(reachBurns?.keys()),
    });
  }, [
    predicted,
    steps,
    runs,
    outOfDate,
    planning,
    predicting,
    onPad,
    latched,
    spent,
    reachBurns,
  ]);
  const costed = held && measured ? { ...held, steps: measured } : held;
  /* Along a predicted run, whether a pinned step's script still runs is the run's to say, at the moment on screen. */
  const still = progress.running;
  const plan =
    costed && still?.size
      ? {
          ...costed,
          steps: costed.steps.map((s) =>
            still.has(s.id) ? { ...s, running: true } : s,
          ),
        }
      : costed;
  /*
   * The runs a step's verdict is held to: those flown so far, or none while a
   * prediction is on its way and has flown nothing, so a step the Δv alone
   * reads as met has no verdict until a run has met it.
   */
  const flown =
    predicted && (planning || predicting)
      ? (runs ??
        (expected && (simulating || outOfDate || running)
          ? NO_RUNS
          : undefined))
      : undefined;
  if (!planning) {
    return {
      planning,
      live,
      basis: { live, progress },
      forecast: undefined,
      scored: plan ? scorePlan(plan, live, progress, flown) : undefined,
      measured,
      latched,
      markDone,
    };
  }
  /*
   * The pad's Δv, wherever the moment on screen is in a predicted flight: the
   * plan's needs are for the whole flight, so they are set against what the
   * craft starts with.
   */
  const pad: PlanLive =
    progress.vacuumDvAtLaunch !== undefined
      ? { ...live, dvVacuum: progress.vacuumDvAtLaunch, dvLeft: undefined }
      : live.dvVacuum !== undefined
        ? live
        : {
            ...live,
            dvLeft: built?.totalDvActual ?? undefined,
            dvVacuum: built?.totalDvVac ?? undefined,
          };
  const basis = { live: pad, progress: NOT_FLOWN };
  if (!plan) {
    return {
      planning,
      live,
      basis,
      forecast: undefined,
      scored: undefined,
      measured,
      latched,
      markDone,
    };
  }
  /*
   * A step naming a body the pilot does not know is not flown, so it has no
   * verdict and neither has the plan. Nor has a step the prediction never flew,
   * or one added since the prediction on show was flown, while the next one is.
   */
  const shown =
    (simulating || outOfDate) && flownFor ? new Set(flownFor) : undefined;
  const notFlown = new Set(
    plan.steps.flatMap((s) =>
      unknownBodyOf(s, bodies) ||
      (shown && !shown.has(s.id)) ||
      (predicted && unflown.includes(s.id))
        ? [s.id]
        : [],
    ),
  );
  /* A step naming an unknown body stays not known: that is why it was not flown. */
  const notReached = new Set(
    predicted
      ? plan.steps.flatMap((s) =>
          unflown.includes(s.id) && !unknownBodyOf(s, bodies) ? [s.id] : [],
        )
      : [],
  );
  const forecast = scorePlan(
    plan,
    pad,
    notFlown.size > 0 ? { ...NOT_FLOWN, notFlown, notReached } : NOT_FLOWN,
    flown,
    true,
    notFlown.size > 0,
    predicted ? reachedBeforeRefusal : undefined,
  );
  const now = scorePlan(plan, live, progress);
  const scored: ScoredPlan = {
    ...now,
    /* The forecast says nothing of where the moment on screen has got to: a step reached there and not known takes away a verdict that would have read as flown to plan. */
    state:
      now.state.kind === "unknown" &&
      (forecast.state.kind === "on-plan" || forecast.state.kind === "marginal")
        ? now.state
        : forecast.state,
    steps: now.steps.map((step, i) => {
      const ahead = forecast.steps[i];
      if (
        ahead === undefined ||
        step.status.kind === "done" ||
        step.status.kind === "failed"
      ) {
        return step;
      }
      /* A step the prediction never flew is not reached at every moment on screen, including those the cursor reads as not known. */
      if (
        !ahead.notReached &&
        (step.status.kind === "current" || step.notFlown || step.endNotKnown)
      ) {
        return step;
      }
      return { ...ahead, flagged: step.flagged };
    }),
  };
  return {
    planning,
    live,
    basis,
    forecast,
    scored,
    measured,
    latched,
    markDone,
  };
}
