import { useTelemetry } from "@ksp-gonogo/core";
import { liveRunNow } from "@ksp-gonogo/sitrep-sdk/spine";
import { useMemo } from "react";
import { type GroundPoint, groundSpread } from "./modelledSpread";
import { useThrottledBuckets } from "./predictionThrottle";

interface ModelledPositionInputs {
  /** Whether the craft moves over the ground; on the surface one mark stands for it. */
  enabled: boolean;
  flight: ReturnType<typeof useTelemetry<"vessel.flight">>;
  /** The instant the craft was last observed at. */
  receivedUt: number | undefined;
}

/** Where the prediction puts the craft, and the ground points it may be at about there. */
export interface ModelledPosition extends GroundPoint {
  /** From the earliest place the prediction's band allows to the latest; `null` where it states no band or does not place the craft across it. */
  spread: readonly GroundPoint[] | null;
}

/** `degrees` between -180 and 180. */
function wrappedLongitude(degrees: number): number {
  return ((((degrees + 180) % 360) + 360) % 360) - 180;
}

/**
 * Where the prediction puts the craft at the instant its flight reading is
 * reckoned for, or `null` where no prediction reaches past the received edge.
 * Drawn beside the observed position, never in its place.
 */
export function useModelledPosition({
  enabled,
  flight,
  receivedUt,
}: Readonly<ModelledPositionInputs>): ModelledPosition | null {
  const { latitude, longitude, reckoning } = flight;
  const orbitReading = useTelemetry("vessel.orbit");
  const carriedTo =
    enabled && reckoning.status === "available" && reckoning.beyondReceived
      ? reckoning.atUt.magnitude
      : undefined;
  const lat =
    carriedTo !== undefined && latitude.reckoning.status === "available"
      ? latitude.reckoning.modelled.in("°").magnitude
      : undefined;
  const lon =
    carriedTo !== undefined && longitude.reckoning.status === "available"
      ? wrappedLongitude(longitude.reckoning.modelled.in("°").magnitude)
      : undefined;
  // The place is the reading's own and moves with it; the band about it is many reads of the run, so it is taken again once a bucket.
  const [carriedBucket, receivedBucket] = useThrottledBuckets(
    [carriedTo, receivedUt],
    1,
  );
  const placed = lat !== undefined && lon !== undefined;
  // biome-ignore lint/correctness/useExhaustiveDependencies: the reading and the two instants change every frame; the throttled buckets decide when the band is taken again
  const spread = useMemo(() => {
    const run = liveRunNow();
    if (!placed || carriedTo === undefined || receivedUt === undefined)
      return null;
    if (run === undefined || orbitReading.reckoning.status !== "available")
      return null;
    const band = orbitReading.reckoning.bands?.meanAnomalyAtEpoch;
    const orbit =
      orbitReading.state === "observed" || orbitReading.state === "held"
        ? orbitReading.value
        : undefined;
    if (band === undefined || orbit === undefined) return null;
    return groundSpread({
      run,
      orbit,
      band,
      receivedUt,
      reckonedUt: carriedTo,
    });
  }, [placed, carriedBucket, receivedBucket]);
  return useMemo(
    () =>
      lat === undefined || lon === undefined ? null : { lat, lon, spread },
    [lat, lon, spread],
  );
}
