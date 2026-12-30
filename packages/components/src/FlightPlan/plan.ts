import { CORE_STEPS } from "@ksp-gonogo/core";
import { type PlanStepValue, type Value, value } from "@ksp-gonogo/sitrep-sdk";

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
  /** Set where a run of the prediction measured `needsDv`. A stored figure without it is not read back for a step only a run can cost. */
  flown?: true;
  /** Set on a step placed by the pinned steps contribution: where the operator removes it instead. Never saved with the plan. */
  pinned?: string;
  /** Whether a pinned step's program still runs on the craft, as its source says: `null` while that cannot be told. Never saved. */
  running?: boolean | null;
  /** Whether a pinned step's program ended in failure, as its source says. Never saved. */
  failed?: boolean;
  /** The contract objective the step was added for, by the key of its `PlanObjective`. The step's card shows whether the prediction meets it. */
  objective?: string;
  /** The script that flies the step, by name, and the processor it runs on. */
  script?: { name: string; cpu?: string };
}

export interface FlightPlan {
  id: string;
  name: string;
  /** The reserve held back from the margin, as a fraction of the plan's total need (0.1 is 10%). */
  reserve: number;
  steps: readonly PlanStep[];
  /** The game save the plan belongs to, by its folder name; `undefined` for a plan stored before any save was known. */
  save?: string;
  /** The burn the prediction last planned for the plan's Transfer step in flight, kept so the step can still place it once Planning is left. */
  plannedTransfer?: PlannedTransfer;
}

/**
 * A Transfer step's burn as the prediction planned it: the game time the burn
 * is centred on and its Δv along the craft's path, its orbit normal and away
 * from the body, in m/s. `craft` is the craft it was planned for, as the plan's
 * applied key, and `of` marks the steps it was planned from, so a burn planned
 * for another craft or before an edit is not placed.
 */
export interface PlannedTransfer {
  step: string;
  craft: string;
  of: string;
  ut: number;
  prograde: number;
  normal: number;
  radial: number;
}

/** The step kinds whose Δv only a run of the prediction can say. A step of one holds no figure until a run has flown it. */
export const FLOWN_COST: ReadonlySet<string> = new Set([
  CORE_STEPS.reachOrbit.id,
  CORE_STEPS.transfer.id,
  CORE_STEPS.land.id,
]);

/** The plan's total Δv need. */
export function totalNeed(plan: FlightPlan): Value<"m/s"> {
  return plan.steps.reduce(
    (sum, s) => (s.needsDv ? sum.plus(s.needsDv) : sum),
    value("m/s", 0),
  );
}
