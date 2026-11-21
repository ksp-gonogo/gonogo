import type { Vec3Tuple } from "./kepler";

/**
 * The sum of two vectors.
 *
 * @category Orbit and vector maths
 */
export function vecAdd(a: Vec3Tuple, b: Vec3Tuple): Vec3Tuple {
  return [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
}

/**
 * The vector from `b` to `a`.
 *
 * @category Orbit and vector maths
 */
export function vecSub(a: Vec3Tuple, b: Vec3Tuple): Vec3Tuple {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
}

/**
 * The vector `a` multiplied by the number `k`.
 *
 * @category Orbit and vector maths
 */
export function vecScale(a: Vec3Tuple, k: number): Vec3Tuple {
  return [a[0] * k, a[1] * k, a[2] * k];
}

/**
 * The dot product of two vectors.
 *
 * @category Orbit and vector maths
 */
export function vecDot(a: Vec3Tuple, b: Vec3Tuple): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

/**
 * The cross product `a × b`.
 *
 * @category Orbit and vector maths
 */
export function vecCross(a: Vec3Tuple, b: Vec3Tuple): Vec3Tuple {
  return [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ];
}

/**
 * The length of a vector.
 *
 * @category Orbit and vector maths
 */
export function vecNorm(a: Vec3Tuple): number {
  return Math.sqrt(vecDot(a, a));
}
