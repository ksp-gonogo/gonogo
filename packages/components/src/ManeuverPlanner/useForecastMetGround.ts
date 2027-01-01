import { useTelemetry } from "@ksp-gonogo/core";
import { useViewUt } from "@ksp-gonogo/sitrep-client";
import {
  liveRunForReading,
  mag,
  useTelemetrySourceFor,
  useTelemetryStoreOptional,
} from "@ksp-gonogo/sitrep-sdk/spine";

/**
 * Whether the prediction has the craft down at the instant shown: the live run
 * ended before it, in an impact, and the orbit was last read before that. A
 * prediction, so whatever states it carries the modelled mark.
 */
export function useForecastMetGround(): boolean {
  const { reckoning } = useTelemetry("vessel.orbit");
  // gonogo:reads none
  const orbitFrom = useTelemetrySourceFor("vessel.orbit").store;
  // gonogo:reads none
  const live = useTelemetryStoreOptional();
  // A run is replaced outside React, so it is read again with each instant shown.
  useViewUt();
  const run = liveRunForReading();
  return (
    orbitFrom === live &&
    run?.outcome?.kind === "impact" &&
    run.endUt <= run.outcome.ut &&
    reckoning.status === "available" &&
    mag(reckoning.atUt) > run.endUt
  );
}
