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
