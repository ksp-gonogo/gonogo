import {
  conicApsides,
  elementsFromState,
  type OrbitElements,
  solveAnomalies,
} from "@ksp-gonogo/sitrep-sdk/maths";
import { add, DEG, length, scale, type Vec3 } from "./math";

export interface Orbit {
  sma: number;
  ecc: number;
  inc: number;
  lan: number;
  argPe: number;
  meanAnomalyAtEpoch: number;
  apoapsis: number;
  periapsis: number;
  timeToApoapsis: number | undefined;
  timeToPeriapsis: number | undefined;
}

const TURN = 2 * Math.PI;

/** Seconds from time `t` to the next apoapsis and periapsis of a closed orbit. */
export function timesToApsides(
  elements: OrbitElements,
  t: number,
): { apoapsis: number; periapsis: number } {
  const { meanAnomaly, meanMotion } = solveAnomalies(elements, t);
  const until = (anomaly: number) =>
    ((((anomaly - meanAnomaly) % TURN) + TURN) % TURN) / meanMotion;
  return { apoapsis: until(Math.PI), periapsis: until(TURN) };
}

/** The orbit a position and velocity are on at time `t`, with angles in degrees as the orbit Topic carries them and the mean anomaly in radians. */
export function orbitOf(
  pos: Vec3,
  vel: Vec3,
  mu: number,
  radius: number,
  t: number,
): Orbit {
  const elements = elementsFromState({ position: pos, velocity: vel }, mu, t);
  const apsides = conicApsides(elements, radius);
  const closed = elements.ecc < 1 && elements.sma > 0;
  const times = closed ? timesToApsides(elements, t) : undefined;
  return {
    sma: elements.sma,
    ecc: elements.ecc,
    inc: elements.inc / DEG,
    lan: elements.lan / DEG,
    argPe: elements.argPe / DEG,
    meanAnomalyAtEpoch: elements.meanAnomalyAtEpoch,
    apoapsis: apsides.apoapsisAlt ?? Number.POSITIVE_INFINITY,
    periapsis: apsides.periapsisAlt ?? Number.NaN,
    timeToApoapsis: times?.apoapsis,
    timeToPeriapsis: times?.periapsis,
  };
}

const fall = (pos: Vec3, mu: number): Vec3 =>
  scale(pos, -mu / length(pos) ** 3);

/**
 * Where a craft under a body's gravity alone is `dt` seconds on, for a step
 * short beside its orbit. Stepped to fourth order, which over half a second
 * keeps to the conic as closely as the numbers hold it, at any shape of orbit.
 */
export function fallFor(
  pos: Vec3,
  vel: Vec3,
  mu: number,
  dt: number,
): { pos: Vec3; vel: Vec3 } {
  const a1 = fall(pos, mu);
  const v2 = add(vel, scale(a1, dt / 2));
  const a2 = fall(add(pos, scale(vel, dt / 2)), mu);
  const v3 = add(vel, scale(a2, dt / 2));
  const a3 = fall(add(pos, scale(v2, dt / 2)), mu);
  const v4 = add(vel, scale(a3, dt));
  const a4 = fall(add(pos, scale(v3, dt)), mu);
  const mean = (a: Vec3, b: Vec3, c: Vec3, d: Vec3) =>
    scale(add(add(a, scale(b, 2)), add(scale(c, 2), d)), dt / 6);
  return {
    pos: add(pos, mean(vel, v2, v3, v4)),
    vel: add(vel, mean(a1, a2, a3, a4)),
  };
}
