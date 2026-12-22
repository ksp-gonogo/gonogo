import { PerfBudget } from "@ksp-gonogo/core";
import { type Value, type VesselOrbit, value } from "@ksp-gonogo/sitrep-sdk";
import type { LiveRun } from "@ksp-gonogo/sitrep-sdk/spine";
import { SPREAD_SAMPLES } from "../shared/orbitSpread";

/** One Ground Track takes its spread at most four times a second at any warp, so this leaves room for several of them. */
export const GROUND_SPREAD_READS = new PerfBudget({
  name: "Ground Track modelled spreads/sec",
  threshold: 30,
  windowMs: 1000,
  unit: "spreads",
});

/** A place on the ground, in degrees. */
export interface GroundPoint {
  lat: number;
  lon: number;
}

interface SpreadInputs {
  /** The prediction the places are read from. */
  run: Pick<LiveRun, "startUt" | "endUt" | "figuresAt">;
  orbit: Pick<VesselOrbit, "sma" | "mu" | "ecc">;
  /** The model's band on the mean anomaly at the reckoned instant. */
  band: { lo: Value<string>; hi: Value<string> };
  /** The instant the craft was last observed at. */
  receivedUt: number;
  /** The instant the modelled position is for. */
  reckonedUt: number;
}

/** Where the prediction puts the craft at `ut`, or `null` where it does not say. */
function placeAt(
  run: Pick<LiveRun, "figuresAt">,
  ut: number,
): GroundPoint | null {
  const figures = run.figuresAt?.(ut);
  const lat = figures?.latitude;
  const lon = figures?.longitude;
  if (lat === undefined || lon === undefined) return null;
  return Number.isFinite(lat) && Number.isFinite(lon) ? { lat, lon } : null;
}

/**
 * The ground points the craft may be at, from the earliest instant the band
 * allows to the latest, or `null` where the prediction does not place the
 * craft across that stretch. The band is in mean anomaly, which is time along
 * the orbit, so its half-width is divided by the mean motion to give seconds
 * either side of the reckoned instant. The stretch starts no earlier than the
 * last observation, which is where the craft is known to have been.
 */
export function groundSpread({
  run,
  orbit,
  band,
  receivedUt,
  reckonedUt,
}: Readonly<SpreadInputs>): readonly GroundPoint[] | null {
  if (
    !band.lo.isFinite() ||
    !band.hi.isFinite() ||
    band.hi.lessThanOrEqual(band.lo)
  ) {
    return null;
  }
  const full = band.hi.minus(band.lo).scaled(0.5);
  // A closed orbit repeats every turn, so a band wider than one turn is the whole orbit.
  const half = orbit.ecc.lessThan(1) ? full.min(value("rad", Math.PI)) : full;
  const meanMotion = Math.sqrt(
    orbit.mu.magnitude / Math.abs(orbit.sma.magnitude) ** 3,
  );
  if (!Number.isFinite(meanMotion) || meanMotion <= 0) return null;
  const seconds = half.in("rad").magnitude / meanMotion;
  const start = Math.max(receivedUt, run.startUt, reckonedUt - seconds);
  const end = Math.min(run.endUt, reckonedUt + seconds);
  if (!(end > start)) return null;
  GROUND_SPREAD_READS.record();

  const points: GroundPoint[] = [];
  for (let i = 0; i < SPREAD_SAMPLES; i++) {
    const place = placeAt(
      run,
      start + ((end - start) * i) / (SPREAD_SAMPLES - 1),
    );
    if (place === null) return null;
    points.push(place);
  }
  return points;
}
