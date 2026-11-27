import {
  hydrate,
  isValue,
  type PlanStepValue,
  type Value,
} from "@ksp-gonogo/sitrep-sdk";
import type { PlanStep } from "./plan";

/** A step's quantity input with its methods, or undefined when the step holds none under that key. */
export function quantityOf(
  step: PlanStep,
  key: string,
): Value<string> | undefined {
  const v: PlanStepValue | undefined = step.inputs[key];
  return isValue(v) ? hydrate(v) : undefined;
}

/** A step's name input, such as a body. */
export function textOf(step: PlanStep, key: string): string | undefined {
  const v = step.inputs[key];
  return typeof v === "string" ? v : undefined;
}

/** A step's count input, such as a manoeuvre node's number. */
export function countOf(step: PlanStep, key: string): number | undefined {
  const v = step.inputs[key];
  return typeof v === "number" ? v : undefined;
}

/** A step's inputs with each quantity given its methods back, as a saved plan needs after JSON. */
export function hydrateInputs(
  inputs: Readonly<Record<string, PlanStepValue>>,
): Readonly<Record<string, PlanStepValue>> {
  return Object.fromEntries(
    Object.entries(inputs).map(([k, v]) => [k, hydrate(v)]),
  );
}

/**
 * A step's Δv need read back from JSON, with its methods restored. Throws when
 * what was kept is not a quantity, so the plan holding it is dropped as
 * unreadable rather than scored with it.
 */
export function hydrateDv(raw: unknown): Value<"m/s"> {
  if (!isValue(raw)) throw new TypeError("a step's Δv need is not a quantity");
  return hydrate(raw) as Value<"m/s">;
}
