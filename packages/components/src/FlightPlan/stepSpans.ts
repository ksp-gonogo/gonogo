import { getModeLayer, onModeLayerChange } from "@ksp-gonogo/sitrep-client";
import { useSyncExternalStore } from "react";

/** The stretch of the timeline each plan step covers, as `ModeSourceOutput.steps` states it. */
export type StepSpans = NonNullable<
  NonNullable<ReturnType<typeof getModeLayer>>["steps"]
>;

const readSpans = () => {
  const layer = getModeLayer();
  return layer?.mode === "planning" ? layer.steps : undefined;
};

/**
 * The stretch of the timeline each plan step covers while Planning is on. Read
 * from the mode layer, which a station is sent as well, and `undefined` outside
 * Planning.
 */
export function usePlanStepSpans(): StepSpans | undefined {
  return useSyncExternalStore(onModeLayerChange, readSpans, readSpans);
}
