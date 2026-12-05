import type { PlanUploadStep } from "@ksp-gonogo/sitrep-sdk";
import {
  type AboardContext,
  aboardProgram,
  uploadStepOf,
} from "./aboardProgram";
import { useCraftKey, useCraftPlanId, useCraftPlanUnsent } from "./craftPlan";
import type { FlightPlan } from "./plan";
import { useFlightPlan, useSentPlan } from "./planStore";

/** One step of the plan as the craft holds it: the step, the group an armed step fires, and how the craft tells it has ended. */
export interface PlanAlarmRequest {
  plan: string;
  step: string;
  name: string;
  /** The group an armed Action group step fires. Absent for a step that only moves the plan on. */
  group?: number;
  /** The step as the upload sends it, less the alarm id and its end. */
  aboard: Omit<PlanUploadStep, "id" | "endedAtUt">;
}

/**
 * The steps of a plan as the craft holds it, in order: every step up to the
 * last Action group step the craft can reach, each ended by the condition the
 * craft judges aboard, and an armed step firing its group as it ends. A plan
 * with no Action group step asks for none.
 */
export function planAlarmRequests(
  plan: FlightPlan | undefined,
  ctx: AboardContext,
): PlanAlarmRequest[] {
  if (!plan) return [];
  return aboardProgram(plan, ctx).steps.map((s) => {
    const { id: _, endedAtUt: __, ...aboard } = uploadStepOf(s, "");
    return {
      plan: plan.id,
      step: s.step,
      name: s.name,
      ...(s.group === undefined ? {} : { group: s.group }),
      aboard,
    };
  });
}

/** The plan applied to the craft being looked at, with no plan when none is. */
export function useAppliedFlightPlan(): FlightPlan | undefined {
  return useFlightPlan(useCraftPlanId());
}

/**
 * The plan the craft being looked at is flying: the applied plan as it was
 * last sent, which edits since have not changed. A plan carried to the craft
 * from the editor, never sent from here, is flown as it stands. A plan applied
 * without being sent is not flown: the craft keeps the plan it was last sent,
 * or none.
 */
export function useFlownFlightPlan(): FlightPlan | undefined {
  const applied = useAppliedFlightPlan();
  const sent = useSentPlan(useCraftKey());
  const unsent = useCraftPlanUnsent();
  if (applied === undefined) return undefined;
  if (unsent) return sent;
  return sent?.id === applied.id ? sent : applied;
}
