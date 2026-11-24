/**
 * The orbit elements and vector arithmetic the rendezvous circles share.
 * Everything here takes plain numbers in SI units and degrees as the wire
 * gives them, so a caller unwraps its readings once and the maths stays free
 * of the unit system. Where a craft goes comes from the propagation provider,
 * never from these elements.
 */

/** The elements of one conic around one body, as `vessel.orbit` and `vessel.target` report them. */
export interface Elements {
  /** Semi-major axis, metres. */
  sma: number;
  ecc: number;
  /** Inclination, degrees. */
  inc: number;
  /** Longitude of the ascending node, degrees; zero where the wire leaves it out. */
  lan: number;
  /** Argument of periapsis, degrees; zero where the wire leaves it out. */
  argPe: number;
  /** Mean anomaly at `epoch`, radians. */
  meanAnomalyAtEpoch: number;
  /** Universal time the mean anomaly is given at, seconds. */
  epoch: number;
  /** The body's gravitational parameter, m³/s². */
  mu: number;
}

export type Vec3 = readonly [number, number, number];

export const dot = (a: Vec3, b: Vec3): number =>
  a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const crossProduct = (a: Vec3, b: Vec3): Vec3 => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
export const sub = (a: Vec3, b: Vec3): Vec3 => [
  a[0] - b[0],
  a[1] - b[1],
  a[2] - b[2],
];
export const norm = (a: Vec3): number => Math.hypot(a[0], a[1], a[2]);
export const unitVector = (a: Vec3): Vec3 => {
  const n = norm(a);
  return n === 0 ? [0, 0, 0] : [a[0] / n, a[1] / n, a[2] / n];
};

/** Whether the conic is a closed ellipse, which has a period. */
export function isClosed(o: Elements): boolean {
  return o.sma > 0 && o.ecc >= 0 && o.ecc < 1 && o.mu > 0;
}

/** The orbit's period, seconds; null for an open conic. */
export function orbitalPeriod(o: Elements): number | null {
  return isClosed(o) ? 2 * Math.PI * Math.sqrt(o.sma ** 3 / o.mu) : null;
}
