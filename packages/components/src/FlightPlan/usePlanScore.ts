import {
  useGameContext,
  usePlanningFeasibility,
  usePlanningRefusedMainRun,
  usePlanningUnflown,
  useTelemetry,
} from "@ksp-gonogo/core";
import { stillTrue } from "@ksp-gonogo/sitrep-sdk";
import type { FlightPlan } from "./plan";
import {
  type PlanLive,
  type PlanProgress,
  type ScoredPlan,
  scorePlan,
} from "./scoring";
import { usePlanLive } from "./usePlanLive";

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
   * forecast's. `undefined` without a plan.
   */
  scored: ScoredPlan | undefined;
  /** Marks a manual step of the plan done now. */
  markDone: (stepId: string) => void;
}

/**
 * Scores a plan against the craft it is for. `predicted` says whether the
 * prediction's runs flew this plan, which they did only for the plan applied
 * to the craft.
 */
export function usePlanScore(
  plan: FlightPlan | undefined,
  predicted: boolean,
): PlanScore {
  const planning = useGameContext().scene === "Editor";
  const { live, progress, markDone } = usePlanLive(plan, predicted);
  const runs = usePlanningFeasibility();
  const unflown = usePlanningUnflown();
  const reachedBeforeRefusal = usePlanningRefusedMainRun();
  // With no vessel in the editor, the craft's Δv is the game's own figure for the craft being built.
  const built = stillTrue(useTelemetry("editor.craft"), undefined)?.deltaV;
  if (!planning) {
    return {
      planning,
      live,
      basis: { live, progress },
      forecast: undefined,
      scored: plan ? scorePlan(plan, live, progress) : undefined,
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
      markDone,
    };
  }
  const forecast = scorePlan(
    plan,
    pad,
    NOT_FLOWN,
    predicted ? runs : undefined,
    true,
    predicted && unflown,
    predicted ? reachedBeforeRefusal : undefined,
  );
  const now = scorePlan(plan, live, progress);
  const scored: ScoredPlan = {
    ...now,
    state: forecast.state,
    steps: now.steps.map((step, i) => {
      const ahead = forecast.steps[i];
      if (
        ahead === undefined ||
        step.status.kind === "done" ||
        step.status.kind === "failed" ||
        step.status.kind === "current"
      ) {
        return step;
      }
      return { ...ahead, flagged: step.flagged };
    }),
  };
  return { planning, live, basis, forecast, scored, markDone };
}
