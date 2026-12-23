import { useTelemetry } from "@ksp-gonogo/core";
import { useViewUt } from "@ksp-gonogo/sitrep-client";
import {
  LIVE_RUN_INPUT,
  liveRunForReading,
  useTelemetrySourceFor,
  useTelemetryStoreOptional,
} from "@ksp-gonogo/sitrep-sdk/spine";

/**
 * Whether the prediction has the craft down at the instant shown: the orbit has
 * no modelled value because the live run ended before it, and the run ended in
 * an impact. A prediction, so whatever states it carries the modelled mark.
 */
export function useForecastMetGround(): boolean {
  const { reckoning } = useTelemetry("vessel.orbit");
  // gonogo:reads none
  const orbitFrom = useTelemetrySourceFor("vessel.orbit").store;
  // gonogo:reads none
  const live = useTelemetryStoreOptional();
  // A run is replaced outside React, so it is read again with each instant shown.
  useViewUt();
  return (
    orbitFrom === live &&
    reckoning.status === "declined" &&
    reckoning.declined.input === LIVE_RUN_INPUT &&
    reckoning.declined.reason === "beyond-horizon" &&
    liveRunForReading()?.outcome?.kind === "impact"
  );
}
