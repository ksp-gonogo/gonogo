import {
  inSpaceDv as countInSpace,
  inSpaceStageDv as countStagesInSpace,
  type PredictionCraft,
} from "@ksp-gonogo/prediction";
import {
  stillTrue,
  type Value,
  type VesselFlightModel,
  type VesselParts,
  value,
} from "@ksp-gonogo/sitrep-sdk";
import { useMemo } from "react";
import { useTelemetry } from "../hooks/useTelemetry";
import { craftParts } from "./editorAdapter";

/** The mark on a figure drawn from {@link useInSpaceDv} or {@link useInSpaceStageDv}. */
export const WORKED_DV = { kind: "modelled", caption: "predicted" } as const;

function predictionCraft(
  parts: VesselParts,
  model: VesselFlightModel,
): PredictionCraft | undefined {
  const craft = craftParts(parts.parts, model.parts);
  if (typeof craft === "string") return undefined;
  return {
    name: "",
    rootPartId: model.rootPartId,
    parts: craft,
    aerodynamics: model.aerodynamics,
  };
}

/**
 * A flying craft's vacuum Δv with each engine that changes mode by itself
 * counted in its mode in space, from `vessel.parts`, `vessel.flightModel` and
 * the stage it is on. `undefined` where the game's own figure stands: no such
 * engine is breathing air, or the two readings list different parts.
 */
export function inSpaceDv(
  parts: VesselParts,
  model: VesselFlightModel,
  stage: number,
): Value<"m/s"> | undefined {
  const craft = predictionCraft(parts, model);
  const dv = craft && countInSpace(craft, stage);
  return dv === undefined ? undefined : value("m/s", dv);
}

/** {@link inSpaceDv} stage by stage, in m/s, under the craft's own stage numbers. */
export function inSpaceStageDv(
  parts: VesselParts,
  model: VesselFlightModel,
  stage: number,
): ReadonlyMap<number, number> | undefined {
  const craft = predictionCraft(parts, model);
  return craft && countStagesInSpace(craft, stage);
}

/** What `count` makes of the active craft, `undefined` until its readings are in. */
function useActiveCraft<T>(
  count: (
    parts: VesselParts,
    model: VesselFlightModel,
    stage: number,
  ) => T | undefined,
): T | undefined {
  const parts = stillTrue(useTelemetry("vessel.parts"), undefined);
  const model = stillTrue(useTelemetry("vessel.flightModel"), undefined);
  const stage = stillTrue(
    useTelemetry("vessel.structure"),
    undefined,
  )?.currentStage;
  return useMemo(
    () =>
      parts && model && stage !== undefined && stage !== null
        ? count(parts, model, Number(stage))
        : undefined,
    [count, parts, model, stage],
  );
}

/**
 * {@link inSpaceDv} for the active craft. It is worked out here and not read
 * from the game, so whatever draws it marks it with {@link WORKED_DV}.
 */
export function useInSpaceDv(): Value<"m/s"> | undefined {
  return useActiveCraft(inSpaceDv);
}

/** {@link inSpaceStageDv} for the active craft, marked as {@link useInSpaceDv} is. */
export function useInSpaceStageDv(): ReadonlyMap<number, number> | undefined {
  return useActiveCraft(inSpaceStageDv);
}
