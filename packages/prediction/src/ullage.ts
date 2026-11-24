/**
 * Propellant settling in an engine's tank, ported from the engine mod's ullage
 * simulator (its per-frame update and its propellant-stability probability) and
 * its engine throttle response. The port runs the frame the game runs, so every
 * constant of its per-frame arithmetic is the game's, and the settings it reads
 * are the ones the game reads.
 */
import type {
  PredictionThrottleResponse,
  PredictionUllageSettings,
} from "@ksp-gonogo/sitrep-sdk";
import { dot, length, normalize, scale, sub, type Vec3, ZERO } from "./math";

/** The bounds of the free surface of the propellant, each a fraction of the tank. */
export interface UllageBounds {
  heightMin: number;
  heightMax: number;
  radialMin: number;
  radialMax: number;
}

/**
 * How the craft moves in an engine's own frame, as the game's simulator reads
 * it each frame: the acceleration along the engine's axis, in the direction it
 * pushes the craft, and across it, and the turn about the axis and across it.
 */
export interface UllageMotion {
  /** m/s², positive in the direction the engine pushes the craft. */
  along: number;
  /** m/s², the size of the acceleration across the engine's axis. */
  across: number;
  /** rad/s, the size of the turn about an axis across the engine's. */
  turn: number;
  /** rad/s, the size of the turn about the engine's axis. */
  roll: number;
}

/** The seconds of one physics frame, which is the step the game's simulator runs at. */
export const PHYSICS_STEP_SECONDS = 0.02;

/** The engine mod reads a stability at or above this as exactly 1. */
export const VERY_STABLE = 0.996;

/** The bounds a long burn leaves: every clamp of the translation reached. */
export const SETTLED_BOUNDS: UllageBounds = {
  heightMin: 0.9,
  heightMax: 1,
  radialMin: 0,
  radialMax: 1,
};

/** The motion of a craft at rest or in no motion the simulator reads. */
export const NO_MOTION: UllageMotion = {
  along: 0,
  across: 0,
  turn: 0,
  roll: 0,
};

const clamp = (v: number, lo: number, hi: number) =>
  Math.min(hi, Math.max(lo, v));

const lerp = (from: number, to: number, by: number) => from + (to - from) * by;

/** The ullage simulator's stability, from 0 to 1, for a tank holding `fuelRatio` of its propellant. */
export function stability(bounds: UllageBounds, fuelRatio: number): number {
  const sloshing = clamp(
    (bounds.heightMax - bounds.heightMin) *
      (bounds.radialMax - bounds.radialMin) *
      10 *
      clamp(8.2 - 8 * fuelRatio, 0, 8.2) -
      1,
    0,
    15,
  );
  const vertical = clamp(1 - (bounds.heightMin - 0.1) * 5, 0, 1);
  const horizontal = clamp(1 - (bounds.radialMin - 0.1) * 5, 0, 1);
  return Math.max(0, 1 - vertical * horizontal * (0.75 + Math.sqrt(sloshing)));
}

/** The ullage simulator's propellant probability: the chance an engine keeps running through one frame. */
export function frameProbability(
  stabilityNow: number,
  settings: PredictionUllageSettings,
): number {
  return (
    (stabilityNow >= VERY_STABLE ? 1 : stabilityNow) ** settings.stabilityPower
  );
}

/**
 * The ullage simulator's update for one frame of `dt` seconds with the craft moving
 * as `motion` says and `fuelRatio` the fraction of the propellant left in the
 * tank, from 0 to 1. `drifts` is false while the tanks' venting holds the
 * propellant where it is, which is the game's closed gate on the natural
 * diffusion.
 */
export function update(
  bounds: UllageBounds,
  motion: UllageMotion,
  dt: number,
  fuelRatio: number,
  settings: PredictionUllageSettings,
  drifts = true,
): UllageBounds {
  const factor = (0.5 + fuelRatio) * (1 / 1.4);
  let { heightMin, heightMax, radialMin, radialMax } = bounds;
  if (
    drifts &&
    motion.along * motion.along + motion.across * motion.across <
      settings.naturalDiffusionAccThreshold ** 2
  ) {
    const drift = Math.min(1, (1 / factor) * dt);
    heightMin = lerp(heightMin, 0.05, settings.naturalDiffusionRateY * drift);
    heightMax = lerp(heightMax, 0.95, settings.naturalDiffusionRateY * drift);
    radialMin = lerp(radialMin, 0, settings.naturalDiffusionRateX * drift);
    radialMax = lerp(radialMax, 0.95, settings.naturalDiffusionRateX * drift);
  }

  const gained = motion.along * dt;
  const axialX =
    Math.abs(gained) * settings.translateAxialCoefficientX * factor;
  const axialY = gained * settings.translateAxialCoefficientY * factor;
  heightMin = clamp(heightMin + axialY, 0, 0.9);
  heightMax = clamp(heightMax + axialY, 0.1, 1);
  radialMin = clamp(radialMin - axialX, 0, 0.9);
  radialMax = clamp(radialMax + axialX, 0.1, 1);

  const sideways = Math.abs(motion.across * dt) * factor;
  const sideY = sideways * settings.translateSidewayCoefficientY;
  const sideX = sideways * settings.translateSidewayCoefficientX;
  heightMin = clamp(heightMin - sideY, 0, 0.9);
  heightMax = clamp(heightMax + sideY, 0.1, 1);
  radialMin = clamp(radialMin + sideX, 0, 0.9);
  radialMax = clamp(radialMax + sideX, 0.1, 1);

  /* The game adds a turn's share to the bounds every frame, whatever the frame's length. */
  const turnY = motion.turn * settings.rotateYawPitchCoefficientY;
  const turnX = motion.turn * settings.rotateYawPitchCoefficientX;
  heightMin =
    heightMin < 0.45
      ? clamp(heightMin + turnY, 0, 0.45)
      : clamp(heightMin - turnY, 0.45, 0.9);
  heightMax =
    heightMax < 0.55
      ? clamp(heightMax + turnY, 0.1, 0.55)
      : clamp(heightMax - turnY, 0.55, 1);
  radialMin = clamp(radialMin - turnX, 0, 0.9);
  radialMax = clamp(radialMax + turnX, 0.1, 1);

  const rolled = Math.abs(motion.roll * dt) * factor;
  const rollX = rolled * settings.rotateRollCoefficientX;
  const rollY = rolled * settings.rotateRollCoefficientY;
  return {
    heightMin: clamp(heightMin - rollY, 0, 0.9),
    heightMax: clamp(heightMax + rollY, 0.1, 1),
    radialMin: clamp(radialMin - rollX, 0, 0.9),
    radialMax: clamp(radialMax - rollX, 0.1, 1),
  };
}

/** How an engine's propellant has moved: its bounds and the part of a frame not yet run. */
export interface UllageTrack {
  bounds: UllageBounds;
  /** Frames of the interval still owed to the next one, from 0 to 1. */
  owed: number;
}

/** A track with the propellant settled, as a burn or the pad leaves it. */
export const settledTrack = (): UllageTrack => ({
  bounds: SETTLED_BOUNDS,
  owed: 0,
});

/**
 * Runs `track` through `seconds` of the craft moving as `motion` says, a
 * physics frame at a time, with the tank holding `fuelRatio` of its propellant,
 * which the game reads as full while the engine is not lit.
 */
export function advanceTrack(
  track: UllageTrack,
  seconds: number,
  motion: UllageMotion,
  settings: PredictionUllageSettings,
  drifts: boolean,
  fuelRatio = 1,
): UllageTrack {
  const wanted = track.owed + seconds / PHYSICS_STEP_SECONDS;
  const frames = Math.floor(wanted + 1e-9);
  let bounds = track.bounds;
  for (let i = 0; i < frames; i++)
    bounds = update(
      bounds,
      motion,
      PHYSICS_STEP_SECONDS,
      fuelRatio,
      settings,
      drifts,
    );
  return { bounds, owed: Math.max(0, wanted - frames) };
}

/**
 * The engine's throttle update for one frame, the throttle moving from
 * `current` toward fully open.
 */
export function nextThrottle(
  current: number,
  response: PredictionThrottleResponse,
  dt: number,
): number {
  if (response.instant) return 1;
  const gap = 1 - current;
  if (gap === 0) return current;
  let tick = response.responseRate * dt;
  if (current > 0.01 * response.igniteLevelMultiplier) {
    const unopened = 1 - gap;
    tick *= (1 - unopened * unopened) * 5 * response.startedMultiplier;
  } else {
    tick *=
      0.0005 +
      4.05 *
        current *
        response.startupMultiplier *
        (response.pressureFed ? response.pressureFedStartupMultiplier : 1);
  }
  return gap > tick && gap > response.clamp ? current + tick : 1;
}

/** The frames an engine is followed through after it lights, at the game's frame rate: sixty seconds. */
const RELIGHT_FRAMES = 3000;

/**
 * The chance a relight fails, for an engine lit with the propellant in
 * `bounds`, the craft accelerating at `acceleration` m/s² along the engine's
 * axis once the thrust has built, moving otherwise as `motion` says, and the
 * tank holding `fuelRatio` of its propellant. The game rolls `1 - probability`
 * on every frame the engine runs, and the thrust moves the propellant back
 * against the outlet frame by frame, as the engine's throttle opens, so the
 * chance is one minus the product of the frames' probabilities until the
 * stability reads 1 under thrust. Without a `throttle` the thrust is full from
 * the first frame.
 */
export function relightFailChance(
  bounds: UllageBounds,
  acceleration: number,
  settings: PredictionUllageSettings,
  fuelRatio = 1,
  throttle?: PredictionThrottleResponse,
  motion: UllageMotion = NO_MOTION,
): number {
  let state = bounds;
  let survive = 1;
  let open = throttle ? 0 : 1;
  for (let i = 0; i < RELIGHT_FRAMES; i++) {
    if (throttle) open = nextThrottle(open, throttle, PHYSICS_STEP_SECONDS);
    const thrust = acceleration * open;
    const now = stability(state, fuelRatio);
    if (now >= VERY_STABLE && thrust >= settings.naturalDiffusionAccThreshold)
      break;
    survive *= frameProbability(now, settings);
    if (survive <= 0) break;
    state = update(
      state,
      { ...motion, along: motion.along + thrust },
      PHYSICS_STEP_SECONDS,
      fuelRatio,
      settings,
    );
  }
  return 1 - survive;
}

/** The frames of velocity change the game averages for the craft's acceleration. */
const SMOOTHING_FRAMES = 20;

/**
 * The acceleration the game reports as the vessel's `perturbation` for a craft
 * in free fall at `pos` with velocity `vel` about a body of gravitational
 * parameter `mu`, in the same axes: the mean of the last twenty frames'
 * velocity changes, less the gravity of the frame before. The velocity changes
 * are the gravity of the twenty frames up to that one, so the mean lags it by
 * half of nineteen frames, and the gravity moves by its derivative over that
 * lag: `lag * mu * (v - 3 r̂ (r̂ · v)) / r³`, along the velocity for a circular
 * orbit. Zero when there is no body or no distance.
 */
export function freeFallPerturbation(pos: Vec3, vel: Vec3, mu: number): Vec3 {
  const r = length(pos);
  if (!(r > 0) || !(mu > 0)) return ZERO;
  const lag = ((SMOOTHING_FRAMES - 1) / 2) * PHYSICS_STEP_SECONDS;
  const up = normalize(pos);
  const along = scale(up, 3 * dot(up, vel));
  return scale(sub(vel, along), (lag * mu) / r ** 3);
}

/**
 * The motion of the craft in the frame of an engine that pushes it along
 * `axis` (a unit vector in the craft's frame): `accel` is the acceleration the
 * craft feels there in m/s², and `rate` its turn in rad/s.
 */
export function motionAlong(axis: Vec3, accel: Vec3, rate: Vec3): UllageMotion {
  const along = dot(accel, axis);
  const rolled = dot(rate, axis);
  const across = sub(accel, scale(axis, along));
  const turned = sub(rate, scale(axis, rolled));
  return {
    along,
    across: length(across),
    turn: length(turned),
    roll: Math.abs(rolled),
  };
}
