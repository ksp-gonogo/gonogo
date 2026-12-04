import { useGameContext, useTelemetry } from "@ksp-gonogo/core";
import { stillTrue } from "@ksp-gonogo/sitrep-sdk";
import { useRef } from "react";
import {
  EDITOR,
  type PlanCraft,
  useAppliedPlanId,
  useFlightPlan,
  useLoadedSave,
} from "./planStore";

/**
 * The craft a plan is applied to: the craft in the editor, or the active vessel
 * in flight, in the loaded save. `undefined` while either is not known.
 */
export function useCraftKey(): PlanCraft | undefined {
  const save = useLoadedSave();
  const { scene } = useGameContext();
  const identity = stillTrue(useTelemetry("vessel.identity"), undefined);
  /*
   * In Planning the identity comes from the predicted frames, which are absent
   * while a prediction starts and after one the provider refused. The craft is
   * still the last one heard until another is.
   */
  const lastHeard = useRef<string | undefined>(undefined);
  if (!identity?.vesselId && scene !== "Flight") lastHeard.current = undefined;
  if (identity?.vesselId) lastHeard.current = identity.vesselId;
  const built = stillTrue(useTelemetry("editor.craft"), undefined);
  const craft = scene === "Editor" ? EDITOR : lastHeard.current;
  if (save === undefined || craft === undefined) return undefined;
  return craft === EDITOR && built !== undefined
    ? { save, craft, name: built.name }
    : { save, craft };
}

/** The id of the plan applied to the craft, or `undefined` where none is, or where the applied one is not among the saved plans. */
export function useCraftPlanId(): string | undefined {
  const applied = useAppliedPlanId(useCraftKey());
  return useFlightPlan(applied)?.id;
}
