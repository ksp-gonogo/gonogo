import type { Vec3Tuple } from "./kepler";

/** A position and the velocity it is moving at, at one instant. */
export interface HermiteState {
  position: Vec3Tuple;
  velocity: Vec3Tuple;
}

/** Cubic Hermite between two answered states, which reproduces both answers and both velocities exactly at the ends. */
export function hermiteBetween(
  t0: number,
  s0: HermiteState,
  t1: number,
  s1: HermiteState,
  ut: number,
): HermiteState {
  const dt = t1 - t0;
  const s = (ut - t0) / dt;
  const s2 = s * s;
  const s3 = s2 * s;
  const h00 = 2 * s3 - 3 * s2 + 1;
  const h10 = s3 - 2 * s2 + s;
  const h01 = -2 * s3 + 3 * s2;
  const h11 = s3 - s2;
  const d00 = (6 * s2 - 6 * s) / dt;
  const d10 = 3 * s2 - 4 * s + 1;
  const d01 = (-6 * s2 + 6 * s) / dt;
  const d11 = 3 * s2 - 2 * s;
  const blend = (
    a: number,
    va: number,
    b: number,
    vb: number,
    k: readonly [number, number, number, number],
  ) => k[0] * a + k[1] * va + k[2] * b + k[3] * vb;
  const at = [h00, h10 * dt, h01, h11 * dt] as const;
  const rate = [d00, d10, d01, d11] as const;
  const p0 = s0.position;
  const p1 = s1.position;
  const v0 = s0.velocity;
  const v1 = s1.velocity;
  const position: Vec3Tuple = [
    blend(p0[0], v0[0], p1[0], v1[0], at),
    blend(p0[1], v0[1], p1[1], v1[1], at),
    blend(p0[2], v0[2], p1[2], v1[2], at),
  ];
  const velocity: Vec3Tuple = [
    blend(p0[0], v0[0], p1[0], v1[0], rate),
    blend(p0[1], v0[1], p1[1], v1[1], rate),
    blend(p0[2], v0[2], p1[2], v1[2], rate),
  ];
  return { position, velocity };
}
