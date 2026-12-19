import {
  type PlanningTransferBurn,
  useGameContext,
  usePlanningOutOfDate,
  usePlanningTransferBurn,
} from "@ksp-gonogo/core";
import { type Value, value } from "@ksp-gonogo/sitrep-sdk";
import { useEffect, useMemo } from "react";
import { quantityOf } from "./inputs";
import type { FlightPlan, PlannedTransfer, PlanStep } from "./plan";
import {
  type PlanCraft,
  savePredictedPlan,
  updatePlan,
  useFlightPlanChangeBlock,
} from "./planStore";

/** True for a Transfer step. */
export const isTransfer = (step: PlanStep): boolean => step.kind === "transfer";

/**
 * A Transfer step with the burn the prediction planned for it, in the form a
 * Maneuver step holds its node: the time from lift-off the burn is centred on,
 * and its Δv along the craft's path, its orbit normal and away from the body.
 */
export function withTransferBurn(
  step: PlanStep,
  burn: PlanningTransferBurn,
  launchUt: number,
): PlanStep {
  return {
    ...step,
    inputs: {
      ...step.inputs,
      at: value("ut", burn.ut).minus(value("ut", launchUt)),
      prograde: value("m/s", burn.prograde),
      normal: value("m/s", burn.normal),
      radial: value("m/s", burn.radial),
    },
  };
}

/**
 * Saves the node a Transfer step placed on the stored step: the node's id and
 * the time from lift-off of its burn. `dvAtNode` is the craft's Δv in hand at
 * the press, given where the step was the one being flown, which the Δv the
 * burn spends is counted from. The burn's own Δv is the node's to hold and
 * stays off the step.
 */
export function keepTransferNode(
  planId: string,
  placed: PlanStep,
  dvAtNode?: Value<"m/s">,
): void {
  const at = quantityOf(placed, "at");
  const node = placed.inputs.node;
  updatePlan(planId, (p) => ({
    ...p,
    steps: p.steps.map((s) =>
      s.id === placed.id
        ? {
            ...s,
            inputs: {
              ...s.inputs,
              ...(typeof node === "string" && node ? { node } : {}),
              ...(at ? { at } : {}),
              ...(dvAtNode ? { dvAtNode } : {}),
            },
          }
        : s,
    ),
  }));
}

/** A short mark of a plan's steps, which changes with any edit to them. */
export function stepsMark(steps: readonly PlanStep[]): string {
  const text = JSON.stringify(steps);
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16);
}

const craftKey = (craft: PlanCraft): string => `${craft.save}/${craft.craft}`;

/** The burn `plan` keeps for its Transfer step `stepId`, where it was planned for `craft` from the steps the plan has now. */
export function keptTransferBurn(
  plan: FlightPlan,
  stepId: string,
  craft: PlanCraft | undefined,
): PlanningTransferBurn | undefined {
  const kept = plan.plannedTransfer;
  if (
    !kept ||
    !craft ||
    kept.step !== stepId ||
    kept.craft !== craftKey(craft) ||
    kept.of !== stepsMark(plan.steps)
  )
    return undefined;
  const { ut, prograde, normal, radial } = kept;
  return { ut, prograde, normal, radial };
}

/**
 * The burn for the Transfer step `step` of the stored plan applied to `craft`:
 * the one the prediction planned while a run is shown, and otherwise the one
 * the plan kept from the last run of it in flight. Each run in flight that
 * plans the burn for the plan as it stands is kept on the plan.
 */
export function useTransferBurn(
  plan: FlightPlan | undefined,
  step: PlanStep | undefined,
  craft: PlanCraft | undefined,
): PlanningTransferBurn | undefined {
  const live = usePlanningTransferBurn(step?.id ?? "");
  const outOfDate = usePlanningOutOfDate();
  const flying = useGameContext().scene === "Flight";
  const blocked = useFlightPlanChangeBlock() !== undefined;
  const mark = useMemo(() => (plan ? stepsMark(plan.steps) : ""), [plan]);
  useEffect(() => {
    /* A burn planned before lift-off is for a launch at another time, so only a run in flight is kept. */
    if (!plan || !step || !live || !craft || outOfDate || !flying || blocked)
      return;
    const next: PlannedTransfer = {
      step: step.id,
      craft: craftKey(craft),
      of: mark,
      ...live,
    };
    if (JSON.stringify(next) === JSON.stringify(plan.plannedTransfer)) return;
    savePredictedPlan({ ...plan, plannedTransfer: next });
  }, [plan, step, live, craft, outOfDate, flying, blocked, mark]);
  if (!plan || !step) return undefined;
  return live ?? keptTransferBurn(plan, step.id, craft);
}
