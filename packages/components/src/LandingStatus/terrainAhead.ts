import type { TerrainAhead } from "@ksp-gonogo/prediction";
import type { Value } from "@ksp-gonogo/sitrep-sdk";
import { finiteMagnitudes } from "./touchdownInputs";

export interface TerrainAheadInputs {
  /** The landing prediction's ground strip: distance from the point that was beneath the craft when it was sampled, and terrain height above sea level there. */
  trackDistances: readonly Value<"m">[] | null | undefined;
  trackElevations: readonly Value<"m">[] | null | undefined;
  /** The craft's height above sea level and above the terrain beneath it. */
  altitudeAsl: Value<"m"> | null | undefined;
  altitudeTerrain: Value<"m"> | null | undefined;
  /** Seconds from the strip's sample to the flight sample the heights come from. */
  secondsSinceTrack: number | undefined;
}

/**
 * The landing prediction's ground strip as the burn solve reads it: each
 * sample's height above the terrain beneath the craft, with the strip's age.
 * Undefined when any input is missing or the strip is newer than the flight
 * sample, so the solve falls back to level ground.
 */
export function terrainAheadOf(
  inp: TerrainAheadInputs,
): TerrainAhead | undefined {
  const { trackDistances, trackElevations, altitudeAsl, altitudeTerrain } = inp;
  const { secondsSinceTrack } = inp;
  if (trackDistances == null || trackElevations == null) return undefined;
  if (altitudeAsl == null || altitudeTerrain == null) return undefined;
  if (secondsSinceTrack === undefined || !(secondsSinceTrack >= 0)) {
    return undefined;
  }
  const under = altitudeAsl.minus(altitudeTerrain);
  const distances = finiteMagnitudes(trackDistances);
  const rises = finiteMagnitudes(
    trackElevations.map((elevation) => elevation.minus(under)),
  );
  if (distances === null || rises === null) return undefined;
  if (distances.length === 0 || distances.length !== rises.length) {
    return undefined;
  }
  return { distances, rises, age: secondsSinceTrack };
}
