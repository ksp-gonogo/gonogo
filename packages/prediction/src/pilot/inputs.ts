import { hydrate, isValue, type PlanStepValue } from "@ksp-gonogo/sitrep-sdk";
import type { PlanStep } from "../types";

/** A quantity in `unit`, or undefined when `v` is not one. */
export function quantityIn(
  v: PlanStepValue | undefined,
  unit: "m" | "s" | "m/s" | "°" | "ut",
): number | undefined {
  if (!isValue(v)) return undefined;
  const held = hydrate(v);
  return (held.unit === unit ? held : held.in(unit as never)).valueOf();
}

/**
 * A quantity input of a step in `unit`, or undefined when the step holds none
 * under that key. A run in a worker receives the plan structured-cloned, which
 * leaves a value without its methods, so it is hydrated before converting.
 */
export function amount(
  step: PlanStep | undefined,
  key: string,
  unit: "m" | "s" | "m/s" | "°" | "ut",
): number | undefined {
  return quantityIn(step?.inputs[key], unit);
}

/** A count or flag input, such as a manoeuvre node's number. */
export function count(
  step: PlanStep | undefined,
  key: string,
): number | undefined {
  const v = step?.inputs[key];
  return typeof v === "number" ? v : undefined;
}

/** A name input, such as a body. */
export function text(
  step: PlanStep | undefined,
  key: string,
): string | undefined {
  const v = step?.inputs[key];
  return typeof v === "string" ? v : undefined;
}
