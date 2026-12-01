import { CORE_STEPS, waitUntil } from "@ksp-gonogo/core";
import type { ComboboxOption } from "@ksp-gonogo/ui-kit";
import { MANEUVER, type PlanStep } from "./plan";

/** The manoeuvre nodes a Wait can wait for, by number: the plan's Maneuver steps in order, as the craft flies them. */
export function maneuverNodeChoices(
  steps: readonly PlanStep[],
): ComboboxOption[] {
  return steps
    .filter((s) => s.kind === MANEUVER)
    .map((_, i) => ({ key: String(i + 1), group: "Maneuver nodes" }));
}

/** The name a "Pick target" step gives that is none of `choices`, or `undefined` when it is one, gives none, or no choices have been heard yet. */
export function unknownTargetOf(
  step: Pick<PlanStep, "kind" | "inputs">,
  choices: readonly ComboboxOption[],
): string | undefined {
  if (step.kind !== CORE_STEPS.target.id || choices.length === 0)
    return undefined;
  const named = step.inputs.target;
  if (typeof named !== "string" || named === "") return undefined;
  return choices.some((c) => c.key === named) ? undefined : named;
}

/** The node number a Wait until a maneuver node names that the plan holds no Maneuver step for, or `undefined` when it holds one or the step waits for something else. */
export function unknownNodeOf(
  step: Pick<PlanStep, "kind" | "inputs">,
  steps: readonly PlanStep[],
): number | undefined {
  if (step.kind !== CORE_STEPS.wait.id) return undefined;
  if (waitUntil(step as PlanStep) !== "maneuver node") return undefined;
  const n = step.inputs.node;
  if (typeof n !== "number" || !Number.isFinite(n)) return undefined;
  const count = steps.filter((s) => s.kind === MANEUVER).length;
  return Number.isInteger(n) && n >= 1 && n <= count ? undefined : n;
}
