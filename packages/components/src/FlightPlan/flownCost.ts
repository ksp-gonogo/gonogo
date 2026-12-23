import { CORE_STEPS } from "@ksp-gonogo/core";
import { type PlanStepValue, type Value, value } from "@ksp-gonogo/sitrep-sdk";
import { FLOWN_COST, type PlanStep } from "./plan";
import type { PredictedStep } from "./scoring";

/* The take-off's own share of the Δv is measured too. It makes no plan's Need unknown, since no launch is flown without the orbit it leads to. */
const MEASURED: ReadonlySet<string> = new Set([
  ...FLOWN_COST,
  CORE_STEPS.launch.id,
]);

/** The smallest change to a figure worth writing, in m/s. */
const SAME = 1;

/**
 * The steps of a plan with the Δv a run of the prediction used on each, or
 * `undefined` where the runs change none of them. A step every run stopped
 * short of loses the figure it held.
 */
export function withFlownCosts(
  steps: readonly PlanStep[],
  flown: ReadonlyMap<string, PredictedStep>,
): PlanStep[] | undefined {
  let changed = false;
  const next = steps.map((step) => {
    const runs = MEASURED.has(step.kind) ? flown.get(step.id) : undefined;
    if (!runs || runs.of === 0) return step;
    const used = runs.dvUsed?.median;
    if (used === undefined) {
      if (runs.met > 0 || step.needsDv === undefined) return step;
      changed = true;
      const { needsDv: _, ...without } = step;
      return without;
    }
    const held = step.needsDv?.in("m/s").valueOf();
    if (step.flown && held !== undefined && Math.abs(held - used) < SAME)
      return step;
    changed = true;
    return { ...step, needsDv: value("m/s", used), flown: true as const };
  });
  return changed ? next : undefined;
}

/** Where a craft in flight is in its plan, as {@link withFlownCostsInFlight} reads it. */
export interface FlownSoFar {
  /** The index of the step being flown, which the prediction starts part way through. */
  from: number;
  /** The Δv spent since lift-off. Absent where the pad's Δv is not known. */
  spent?: Value<"m/s">;
  /** The steps flown as burns worked out from the craft's path, by id. */
  burns?: ReadonlySet<string>;
}

/**
 * The steps of a plan being flown with the Δv a run of the prediction used on
 * each, or `undefined` where the runs change none of them. A step not yet
 * begun takes what the runs used on it. The step being flown keeps the figure
 * it has, since the runs measure only the rest of it; with none, it takes what
 * the runs used and the Δv already spent on it. A step already flown keeps its
 * figure, and so does one no run got to.
 */
export function withFlownCostsInFlight(
  steps: readonly PlanStep[],
  flown: ReadonlyMap<string, PredictedStep>,
  { from, spent, burns }: FlownSoFar,
): PlanStep[] | undefined {
  const before = steps
    .slice(0, from)
    .reduce((sum, s) => sum + (s.needsDv?.in("m/s").valueOf() ?? 0), 0);
  const begun = Math.max(0, (spent?.in("m/s").valueOf() ?? 0) - before);
  const measured = new Map<string, PredictedStep>();
  for (const [i, step] of steps.entries()) {
    const runs = flown.get(step.id);
    if (i < from || !runs?.dvUsed || burns?.has(step.id)) continue;
    if (i > from) {
      measured.set(step.id, runs);
      continue;
    }
    if (step.needsDv !== undefined || partFlown(step)) continue;
    const median = runs.dvUsed.median + begun;
    measured.set(step.id, { ...runs, dvUsed: { ...runs.dvUsed, median } });
  }
  return withFlownCosts(steps, measured);
}

/** Whether a step counts Δv its nodes have spent against its figure, which what is left to use does not include. */
const partFlown = (step: PlanStep): boolean =>
  step.inputs.dvFlown !== undefined || step.inputs.dvAtNode !== undefined;

/** The figure a step keeps when saved with `inputs`: a measured one holds only for the inputs it was measured with. */
export function figureAfterEdit(
  step: PlanStep,
  inputs: Record<string, PlanStepValue>,
): Value<"m/s"> | undefined {
  if (!MEASURED.has(step.kind)) return step.needsDv;
  return JSON.stringify(inputs) === JSON.stringify(step.inputs)
    ? step.needsDv
    : undefined;
}
