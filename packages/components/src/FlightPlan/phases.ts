import {
  ACTION_GROUP_KIND,
  usePlanningCentre,
  usePlanningRun,
  usePlanningStartUt,
} from "@ksp-gonogo/core";
import { useMemo } from "react";
import { stepName } from "./format";
import type { PlanStep } from "./plan";

/** One step of the plan as the stretch of game time the prediction spends on it. */
export interface PlanPhase {
  /** The step's id in the plan. */
  stepId: string;
  /** The step kind id, which contributions address. */
  kind: string;
  /** The step's name, as the Flight Plan writes it. */
  label: string;
  /** The game time the step began. */
  from: number;
  /** The game time the step was met, or where the run ended when it never was. */
  to: number;
  /** True when the run ended while flying this step, without meeting it. */
  unmet?: true;
}

/**
 * Each step the prediction's centre run met, with the game time it began, which
 * is when the step before it was met, and the time it was met. An Action group
 * step carries on, so it never counts as the step before another. A step met
 * the moment the step before it was, such as a Stage step, has a stretch of no
 * length. A step the run did not reach has no stretch and is left out, except
 * where `runEnd` is given: the first such step is the one the run was flying
 * when it ended, so it takes the stretch from when it began to `runEnd`, marked
 * `unmet`, and the figures of what the craft did in it have somewhere to read.
 */
export function planPhases(
  steps: readonly PlanStep[],
  reachedAt: ReadonlyMap<string, number | undefined>,
  startUt: number,
  runEnd?: number,
): PlanPhase[] {
  const phases: PlanPhase[] = [];
  let began = 0;
  let flying = false;
  for (const step of steps) {
    const at = reachedAt.get(step.id);
    if (at === undefined && !flying && step.kind !== ACTION_GROUP_KIND) {
      flying = true;
      if (runEnd !== undefined && runEnd > startUt + began) {
        phases.push({
          stepId: step.id,
          kind: step.kind,
          label: stepName(step),
          from: startUt + began,
          to: runEnd,
          unmet: true,
        });
      }
      continue;
    }
    if (at === undefined || at < began) continue;
    phases.push({
      stepId: step.id,
      kind: step.kind,
      label: stepName(step),
      from: startUt + began,
      to: startUt + at,
    });
    if (step.kind !== ACTION_GROUP_KIND) began = at;
  }
  return phases;
}

/**
 * The stretches a whole-plan figure draws, and the time its axis ends at: the
 * last moment any step is met. An Action group step runs alongside the steps
 * after it, and a step met in an instant takes no time, so neither has a
 * stretch of its own on the axis.
 */
export function planAxis(all: readonly PlanPhase[]): {
  phases: PlanPhase[];
  to: number | undefined;
} {
  return {
    phases: all.filter((p) => p.kind !== ACTION_GROUP_KIND && p.to > p.from),
    to: all.length > 0 ? Math.max(...all.map((p) => p.to)) : undefined,
  };
}

/** The parts of a predicted run that say how far it reaches, each stamped in seconds since the run began. */
export interface RunExtent {
  resources?: readonly { t: number }[];
  samples: readonly { t: number }[];
  track: readonly { t: number }[];
}

/**
 * The game time the centre run's last moment is at, from its latest resource
 * sample, full sample or track point. `undefined` when the run holds none of
 * them. Reads the run itself, so it holds for a plan whose steps the run never
 * met, such as a craft that cannot leave the pad.
 */
export function runEndUt(
  run: RunExtent | undefined,
  startUt: number,
): number | undefined {
  if (!run) return undefined;
  const ends = [
    run.resources?.[run.resources.length - 1]?.t,
    run.samples[run.samples.length - 1]?.t,
    run.track[run.track.length - 1]?.t,
  ].filter((t): t is number => t !== undefined);
  return ends.length > 0 ? startUt + Math.max(...ends) : undefined;
}

/**
 * The stretch of game time a chart of the prediction is drawn over: from where
 * the prediction began to where its centre run ends, as the Timeline's is.
 * `lastMet` is the last game time a step of the plan is met, which the stretch
 * reaches at least as far as. `undefined` where neither is known.
 */
export function predictionSpan(
  startUt: number,
  runEnd: number | undefined,
  lastMet: number | undefined,
): { from: number; to: number } | undefined {
  const ends = [runEnd, lastMet].filter((t): t is number => t !== undefined);
  return ends.length > 0 ? { from: startUt, to: Math.max(...ends) } : undefined;
}

const STEP_MARGIN_SHARE = 0.1;
const STEP_MARGIN_LEAST_S = 5;

/**
 * The stretch of game time a step's charts are drawn over: the step's own
 * stretch with a tenth of its length either side, and at least five seconds,
 * so what led into the step and what followed it can be read. It never reaches
 * outside `within`, the stretch the prediction covers, where that is known.
 */
export function stepWindow(
  step: { from: number; to: number },
  within: { from: number; to: number } | undefined,
): { from: number; to: number } {
  const margin = Math.max(
    (step.to - step.from) * STEP_MARGIN_SHARE,
    STEP_MARGIN_LEAST_S,
  );
  return {
    from: Math.max(
      step.from - margin,
      within?.from ?? Number.NEGATIVE_INFINITY,
    ),
    to: Math.min(step.to + margin, within?.to ?? Number.POSITIVE_INFINITY),
  };
}

/**
 * The run the planning tiles read, which `centre` names by its number, or the
 * prediction's first run where it holds no run of that number. A prediction
 * still gaining its runs holds them with numbers missing, so a run's number is
 * not its place in the list.
 */
export function centreRun<Run extends { run?: number }>(
  runs: readonly Run[],
  centre: number,
): Run | undefined {
  return runs.find((r) => r.run === centre) ?? runs[0];
}

/** The game time the prediction's centre run ends at. `undefined` without a ready prediction, and where its run holds no sample and no track point. */
export function usePredictionEndUt(): number | undefined {
  const run = usePlanningRun();
  const centre = usePlanningCentre();
  const startUt = usePlanningStartUt();
  if (run.status !== "ready") return undefined;
  return runEndUt(centreRun(run.prediction.runs, centre), startUt);
}

/**
 * The plan's steps as stretches of the prediction's centre run. Empty without
 * a ready prediction. With `unmet`, the step the run ended in without meeting
 * it is included, running to the run's end.
 */
export function usePlanPhases(
  steps: readonly PlanStep[],
  options?: { unmet?: boolean },
): PlanPhase[] {
  const unmet = options?.unmet === true;
  const run = usePlanningRun();
  const centre = usePlanningCentre();
  const startUt = usePlanningStartUt();
  return useMemo(() => {
    if (run.status !== "ready") return [];
    const main = centreRun(run.prediction.runs, centre);
    if (!main) return [];
    return planPhases(
      steps,
      new Map(main.steps.map((s) => [s.stepId, s.reachedAt])),
      startUt,
      unmet ? runEndUt(main, startUt) : undefined,
    );
  }, [run, centre, steps, startUt, unmet]);
}
