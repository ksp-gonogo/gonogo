import type { ChartMark } from "@ksp-gonogo/ui-kit";
import { useMemo } from "react";
import "./coreSteps";
import { useCraftPlanId } from "./craftPlan";
import { stepName } from "./format";
import type { PlanStep } from "./plan";
import { useFlightPlan } from "./planStore";
import { type StepSpans, usePlanStepSpans } from "./stepSpans";

/** One step of the plan at the game time the prediction starts it. */
export interface PlanStepMark {
  /** The step's id in the plan. */
  id: string;
  /** The game time the step starts. */
  ut: number;
  /** The step's number in the plan. */
  label: string;
  /** The step's number and name. */
  name: string;
}

/** A mark for each step of the plan the prediction starts, numbered by its place in the plan. A step with no stretch has none. */
export function planStepMarks(
  steps: readonly PlanStep[],
  spans: readonly Pick<StepSpans[number], "id" | "fromUt">[],
): PlanStepMark[] {
  const startsAt = new Map(spans.map((s) => [s.id, s.fromUt]));
  return steps.flatMap((step, i) => {
    const ut = startsAt.get(step.id);
    if (ut === undefined) return [];
    const label = String(i + 1);
    return [
      { id: step.id, ut, label, name: `Step ${label}: ${stepName(step)}` },
    ];
  });
}

/** The marks placed on a chart whose x axis `toX` converts a game time into. */
export function chartMarksAt(
  marks: readonly PlanStepMark[],
  toX: (ut: number) => number,
): ChartMark[] {
  return marks.map(({ ut, ...mark }) => ({ ...mark, x: toX(ut) }));
}

/** The step marks of the plan applied to the craft. Empty outside Planning and without a prediction. */
export function usePlanStepMarks(): readonly PlanStepMark[] {
  const spans = usePlanStepSpans();
  const plan = useFlightPlan(useCraftPlanId());
  return useMemo(
    () => (plan && spans ? planStepMarks(plan.steps, spans) : NO_MARKS),
    [plan, spans],
  );
}

export const NO_MARKS: readonly PlanStepMark[] = [];
