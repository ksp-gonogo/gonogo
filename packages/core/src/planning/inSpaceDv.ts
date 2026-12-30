import { inSpaceDv as countInSpace } from "@ksp-gonogo/prediction";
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
  const craft = craftParts(parts.parts, model.parts);
  if (typeof craft === "string") return undefined;
  const dv = countInSpace(
    {
      name: "",
      rootPartId: model.rootPartId,
      parts: craft,
      aerodynamics: model.aerodynamics,
    },
    stage,
  );
  return dv === undefined ? undefined : value("m/s", dv);
}

/**
 * {@link inSpaceDv} for the active craft. It is worked out here and not read
 * from the game, so whatever draws it marks it modelled.
 */
export function useInSpaceDv(): Value<"m/s"> | undefined {
  const parts = stillTrue(useTelemetry("vessel.parts"), undefined);
  const model = stillTrue(useTelemetry("vessel.flightModel"), undefined);
  const stage = stillTrue(
    useTelemetry("vessel.structure"),
    undefined,
  )?.currentStage;
  return useMemo(
    () =>
      parts && model && stage !== undefined && stage !== null
        ? inSpaceDv(parts, model, Number(stage))
        : undefined,
    [parts, model, stage],
  );
}
