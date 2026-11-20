import {
  conicApsides,
  elementsFromState,
  type OrbitElements,
  solveAnomalies,
} from "@ksp-gonogo/sitrep-sdk/maths";
import { DEG, type Vec3 } from "./math";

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
