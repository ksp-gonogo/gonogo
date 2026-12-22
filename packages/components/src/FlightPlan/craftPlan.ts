import { useGameContext, useTelemetry } from "@ksp-gonogo/core";
import {
  KSP_EDITOR_FACILITY_NAMES,
  Situation,
  stillTrue,
} from "@ksp-gonogo/sitrep-sdk";
import { useRef } from "react";
import {
  craftId,
  type PlanCraft,
  useAppliedPlanId,
  useFlightPlan,
  useLoadedSave,
  useUnsentPlanId,
} from "./planStore";

/**
 * The craft a plan is applied to: the craft in the editor, by its facility and
 * name, or the active vessel in flight, in the loaded save. `undefined` while either is not known.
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
  if (save === undefined) return undefined;
  if (scene === "Editor") {
    const facility =
      built === undefined
        ? undefined
        : KSP_EDITOR_FACILITY_NAMES.get(built.facility);
    /* A craft with no name or no editor has no identity a plan could be recorded against. */
    if (!built?.name || (facility !== "VAB" && facility !== "SPH")) {
      return undefined;
    }
    return { save, craft: craftId(facility, built.name) };
  }
  return lastHeard.current === undefined
    ? undefined
    : { save, craft: lastHeard.current };
}

/**
 * Whether the craft may already have launched: it is in flight and not known to
 * stand on the pad or runway. A plan is chosen for a craft only while this is
 * false, since one sent to a craft already flying fires the steps whose
 * condition already holds.
 */
export function useMayHaveLaunched(): boolean {
  const { scene } = useGameContext();
  const situation = stillTrue(
    useTelemetry("vessel.identity"),
    undefined,
  )?.situation;
  return scene === "Flight" && situation !== Situation.PreLaunch;
}

/** The id of the plan applied to the craft, or `undefined` where none is, or where the applied one is not among the saved plans. */
export function useCraftPlanId(): string | undefined {
  const applied = useAppliedPlanId(useCraftKey());
  return useFlightPlan(applied)?.id;
}

/**
 * Whether the plan applied to the craft has not been sent to it: it was opened
 * on the craft to be worked on and predicted from, and the craft flies what it
 * was sent before. Used by the Plan button, which leaves such a plan unmarked.
 */
export function useCraftPlanUnsent(): boolean {
  const applied = useCraftPlanId();
  const unsent = useUnsentPlanId(useCraftKey());
  return applied !== undefined && unsent === applied;
}
