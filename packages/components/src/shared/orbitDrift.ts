/** The part of an orbit that says whether it is still the same one; angles in radians. */
export interface OrbitShape {
  sma: number;
  ecc: number;
  inc: number;
  lan: number;
  argPe: number;
}

/**
 * How far an orbit may move and still have a held answer shown for it, as a
 * fraction of the semi-major axis and as a change in its normal and
 * eccentricity vectors. A burn of a few metres per second moves it further.
 */
export const DROP_TOLERANCE = 2e-3;

/** How far an orbit moves before a held answer is worth asking for again: past what the sampled elements of an unchanged orbit wander by. */
export const NOISE_TOLERANCE = 1e-5;

type Vector = readonly [number, number, number];

/** The orbit's normal and eccentricity vectors, which stay well defined where a circular or equatorial orbit leaves its angles undefined. */
function vectorsOf({ ecc, inc, lan, argPe }: OrbitShape) {
  const [cosL, sinL] = [Math.cos(lan), Math.sin(lan)];
  const [cosI, sinI] = [Math.cos(inc), Math.sin(inc)];
  const [cosW, sinW] = [Math.cos(argPe), Math.sin(argPe)];
  const normal: Vector = [sinI * sinL, -sinI * cosL, cosI];
  const eccentricity: Vector = [
    ecc * (cosL * cosW - sinL * sinW * cosI),
    ecc * (sinL * cosW + cosL * sinW * cosI),
    ecc * (sinW * sinI),
  ];
  return { normal, eccentricity };
}

const apart = (a: Vector, b: Vector): number =>
  Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

/** Whether `b` is within `tolerance` of the orbit `a`. */
export function sameOrbit(
  a: OrbitShape,
  b: OrbitShape,
  tolerance: number,
): boolean {
  const [was, is] = [vectorsOf(a), vectorsOf(b)];
  return (
    Math.abs(a.sma - b.sma) <= tolerance * Math.abs(a.sma) &&
    apart(was.normal, is.normal) <= tolerance &&
    apart(was.eccentricity, is.eccentricity) <= tolerance
  );
}
