import type { PinnedPlanStep } from "@ksp-gonogo/sitrep-sdk";
import { useContributions } from "@ksp-gonogo/ui-kit";
import { useMemo } from "react";
import { hydrateInputs } from "./inputs";
import type { FlightPlan, PlanStep } from "./plan";
import { stepKind } from "./stepKinds";

export const PINNED_SLOT = "flight-plan.pinned-steps";

/** The steps contributed to the head of the Flight Plan, each carrying where it is removed instead. */
export function usePinnedSteps(): readonly PlanStep[] {
  const entries = useContributions(PINNED_SLOT) as readonly PinnedPlanStep[];
  const key = JSON.stringify(
    entries.map((e) => [e.id, e.kind, e.inputs, e.reason, e.running, e.failed]),
  );
  // biome-ignore lint/correctness/useExhaustiveDependencies: the key holds every field read, so equal entries keep one array.
  return useMemo(
    () =>
      entries.map((e) => {
        const needsDv = stepKind(e.kind)?.needsDv?.(e.inputs);
        return {
          id: e.id,
          kind: e.kind,
          inputs: hydrateInputs(e.inputs),
          pinned: e.reason,
          ...(e.running === undefined ? {} : { running: e.running }),
          ...(e.failed ? { failed: true } : {}),
          ...(needsDv !== undefined ? { needsDv } : {}),
        };
      }),
    [key],
  );
}

/** `plan` as it is shown, scored and predicted: with the pinned steps at its head. */
export function withPinned(
  plan: FlightPlan | undefined,
  pinned: readonly PlanStep[],
): FlightPlan | undefined {
  if (!plan || pinned.length === 0) return plan;
  return { ...plan, steps: [...pinned, ...plan.steps] };
}
