import {
  bodyAtIndex,
  type CelestialFacts,
  STANDARD_GRAVITY,
} from "@ksp-gonogo/sitrep-sdk";
import { twrOf } from "./scale";

/** A stage that makes thrust, and its thrust over its weight as it ignites. */
export interface IgnitionTwr {
  stage: number;
  twr: number;
}

/**
 * The surface gravity of the body at `index` of the body catalogue, in m/s².
 * `undefined` while either is missing: no other body's gravity stands in for
 * it.
 */
export function surfaceGravityOf(
  catalogue: CelestialFacts | undefined,
  index: number | null | undefined,
): number | undefined {
  const gee = bodyAtIndex(catalogue, index)?.geeASL;
  return gee != null && Number.isFinite(gee) && gee > 0
    ? gee * STANDARD_GRAVITY
    : undefined;
}

/** The highest stage at or below the current one that makes thrust: the one the next ignition lights. */
export function nextStageWithThrust(
  stages:
    | ReadonlyArray<{ stage: number; thrustActual: number; startMass: number }>
    | undefined,
  currentStage: number | undefined,
  gravity: number | undefined,
): IgnitionTwr | undefined {
  let best: IgnitionTwr | undefined;
  for (const s of stages ?? []) {
    if (currentStage !== undefined && s.stage > currentStage) continue;
    if (!Number.isFinite(s.thrustActual) || s.thrustActual <= 0) continue;
    const twr = twrOf(s.thrustActual, s.startMass, gravity);
    if (twr === null || !Number.isFinite(twr)) continue;
    if (best === undefined || s.stage > best.stage) {
      best = { stage: s.stage, twr };
    }
  }
  return best;
}
