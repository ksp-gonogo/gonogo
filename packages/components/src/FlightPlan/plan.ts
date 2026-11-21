import { type PlanStepValue, type Value, value } from "@ksp-gonogo/sitrep-sdk";

/**
 * What fires an intent: a mission time, or a live value crossing a threshold.
 * Times are from lift-off; altitudes and apsides are lengths above the body's
 * datum.
 */
export type IntentTrigger =
  | { kind: "time"; at: Value<"s" | "min"> }
  | {
      kind: "value";
      quantity: "altitude" | "apoapsis";
      op: ">=" | "<=";
      value: Value<"m" | "km">;
      /** The body the value is measured over; any body when absent. */
      body?: string;
    };

/** An action group the plan fires inside a step, at a time or a value. */
export interface PlanIntent {
  /** 1-based action group number, as `vessel.control.actionGroups[].index`. */
  group: number;
  label: string;
  trigger: IntentTrigger;
}

/** The step kinds core scores. A contributed step type uses its own id. */
export type CoreStepKind =
  | "launch"
  | "take-off"
  | "reach-orbit"
  | "transfer"
  | "land"
  | typeof MANEUVER;

/**
 * The kind of a manoeuvre node the plan holds: inputs `at` (the time from
 * lift-off of the instant an impulsive burn would happen), `prograde`,
 * `normal` and `radial` (speeds), and `node`, the id of the game's node once
 * one is placed.
 */
export const MANEUVER = "maneuver";

export interface PlanStep {
  id: string;
  kind: CoreStepKind | (string & {});
  /** The step's own inputs, such as `{ heading: value("°", 90) }` or `{ periapsis: value("km", 80) }`. */
  inputs: Readonly<Record<string, PlanStepValue>>;
  /** The Δv the step needs, recorded when the plan was scored. Absent for a step with no Δv of its own. */
  needsDv?: Value<"m/s">;
  /** Set on a step placed by the pinned steps contribution: where the operator removes it instead. Never saved with the plan. */
  pinned?: string;
  /** The contract objective the step was added for, by the key of its `PlanObjective`. The step's card shows whether the prediction meets it. */
  objective?: string;
  /** The script that flies the step, by name, and the processor it runs on. */
  script?: { name: string; cpu?: string };
  intents: readonly PlanIntent[];
}

export interface FlightPlan {
  id: string;
  name: string;
  /** The reserve held back from the margin, as a fraction of the plan's total need (0.1 is 10%). */
  reserve: number;
  steps: readonly PlanStep[];
}

/** The plan's total Δv need. */
export function totalNeed(plan: FlightPlan): Value<"m/s"> {
  return plan.steps.reduce(
    (sum, s) => (s.needsDv ? sum.plus(s.needsDv) : sum),
    value("m/s", 0),
  );
}

/** The reserve as a Δv. */
export function reserveDv(plan: FlightPlan): Value<"m/s"> {
  return totalNeed(plan).times(plan.reserve);
}
