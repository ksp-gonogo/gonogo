import {
  type ConditionRun,
  evaluateCondition,
  type PredictionRun,
  usePlanningCentre,
  usePlanningRun,
  useTelemetry,
} from "@ksp-gonogo/core";
import {
  type PlanConditionResult,
  stillTrue,
  type Value,
  value,
} from "@ksp-gonogo/sitrep-sdk";
import { useMemo } from "react";
import { type PlanObjective, planObjectives } from "./objectives";
import type { FlightPlan, PlanStep } from "./plan";

/** One objective as a step's card shows it: what it is and what the prediction made of it. */
export interface ObjectiveRow {
  key: string;
  title: string;
  /** Whether the contract can be completed without it. */
  optional: boolean;
  /** For a landing objective the prediction judged, the speed over the ground the run touches down at. */
  touchdown?: Value<"m/s">;
  /**
   * Met at a time since lift-off, or missed, as predicted; or complete or
   * failed, as the game already has it. An objective the prediction cannot
   * judge has no row.
   */
  result:
    | Exclude<PlanConditionResult, { kind: "unknown" }>
    | { kind: "complete" }
    | { kind: "failed" };
}

/** The part of a prediction's run the checks read: what conditions read, and when each step was reached. */
export type CheckedRun = ConditionRun & Pick<PredictionRun, "steps">;

/** The objectives a plan has steps for, as the prediction judges them. */
export interface ObjectiveChecks {
  /** The row to draw on each step's card, by step id. A step is added for one objective, so it has one row. */
  rows: ReadonlyMap<string, ObjectiveRow>;
}

const NONE: ObjectiveChecks = { rows: new Map() };

/**
 * Judges the objective each step was added for, and gives that step the row. An
 * objective has a row only on the step added for it: nothing is placed on a
 * step the operator did not add it to. A predictable objective shows the time
 * the run meets it or that it misses, an objective the prediction cannot judge
 * shows nothing, and one the game already has complete or failed shows that.
 */
export function checkObjectives(
  objectives: readonly PlanObjective[],
  steps: readonly PlanStep[],
  run: CheckedRun | undefined,
): ObjectiveChecks {
  if (!run) return NONE;
  const rows = new Map<string, ObjectiveRow>();
  for (const o of objectives) {
    const step = steps.find((s) => s.objective === o.key);
    if (!step) continue;
    const base = {
      key: o.key,
      title: o.objective.title ?? "",
      optional: o.optional,
    };
    let result: ObjectiveRow["result"] | undefined;
    if (o.state !== "incomplete") result = { kind: o.state };
    const judged =
      o.state === "incomplete" && o.mapping
        ? evaluateCondition(o.mapping.condition, run)
        : undefined;
    if (judged && judged.kind !== "unknown") result = judged;
    const touchdown =
      o.mapping?.condition.kind === "landed" &&
      run.outcome.kind === "impact" &&
      judged &&
      judged.kind !== "unknown"
        ? value("m/s", run.outcome.speed)
        : undefined;
    if (result)
      rows.set(step.id, {
        ...base,
        ...(touchdown ? { touchdown } : {}),
        result,
      });
  }
  return { rows };
}

/** The active contracts' objectives, as the stream last carried them. */
export function useContractObjectives(): readonly PlanObjective[] {
  const contracts = stillTrue(useTelemetry("career.status"), undefined)
    ?.contracts?.active;
  return useMemo(() => planObjectives(contracts), [contracts]);
}

/** The plan's objectives judged over the prediction's main run. Empty until a prediction is ready. */
export function useObjectiveChecks(plan: FlightPlan): ObjectiveChecks {
  const objectives = useContractObjectives();
  const run = usePlanningRun();
  const centre = usePlanningCentre();
  return useMemo(() => {
    if (run.status !== "ready") return NONE;
    const main = run.prediction.runs[centre] ?? run.prediction.runs[0];
    return checkObjectives(objectives, plan.steps, main);
  }, [objectives, plan.steps, run, centre]);
}
