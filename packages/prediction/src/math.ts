import {
  vecAdd as add,
  vecCross as cross,
  vecNorm as length,
  vecScale as scale,
  vecSub as sub,
} from "@ksp-gonogo/sitrep-sdk/maths";

export type Vec3 = readonly [number, number, number];
/** A rotation as a unit quaternion, in the game's `x, y, z, w` order. */
export type Quat = readonly [number, number, number, number];
/** A 3 by 3 matrix, row by row. */
export type Mat3 = readonly [
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
];

export const ZERO: Vec3 = [0, 0, 0];
export const DEG = Math.PI / 180;

export {
  vecAdd as add,
  vecCross as cross,
  vecDot as dot,
  vecNorm as length,
  vecScale as scale,
  vecSub as sub,
} from "@ksp-gonogo/sitrep-sdk/maths";
/** The unit vector along `a`, or zero for a zero vector. */
export const normalize = (a: Vec3): Vec3 => {
  const l = length(a);
  return l > 0 ? scale(a, 1 / l) : ZERO;
};
export const clamp = (x: number, lo: number, hi: number): number =>
  x < lo ? lo : x > hi ? hi : x;

/** The vector rotated by the quaternion. */
export function rotate(q: Quat, v: Vec3): Vec3 {
  const x = q[0];
  const y = q[1];
  const z = q[2];
  const w = q[3];
  const tx = 2 * (y * v[2] - z * v[1]);
  const ty = 2 * (z * v[0] - x * v[2]);
  const tz = 2 * (x * v[1] - y * v[0]);
  return [
    v[0] + w * tx + (y * tz - z * ty),
    v[1] + w * ty + (z * tx - x * tz),
    v[2] + w * tz + (x * ty - y * tx),
  ];
}

/** Writes the vector `(x, y, z)` rotated by the quaternion into `out`, as {@link rotate} works it out, with nothing made for it. */
export function rotateInto(
  out: Float64Array,
  q: Quat,
  x: number,
  y: number,
  z: number,
): void {
  const qx = q[0];
  const qy = q[1];
  const qz = q[2];
  const w = q[3];
  const tx = 2 * (qy * z - qz * y);
  const ty = 2 * (qz * x - qx * z);
  const tz = 2 * (qx * y - qy * x);
  out[0] = x + w * tx + (qy * tz - qz * ty);
  out[1] = y + w * ty + (qz * tx - qx * tz);
  out[2] = z + w * tz + (qx * ty - qy * tx);
}

export const conjugate = (q: Quat): Quat => [-q[0], -q[1], -q[2], q[3]];

/** The rotation `b` followed by `a`. */
export function multiply(a: Quat, b: Quat): Quat {
  return [
    a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1],
    a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0],
    a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3],
    a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2],
  ];
}

export function normalizeQuat(q: Quat): Quat {
  const l = Math.hypot(q[0], q[1], q[2], q[3]) || 1;
  return [q[0] / l, q[1] / l, q[2] / l, q[3] / l];
}

/** The quaternion advanced by an angular velocity given in its own body frame, over `dt` seconds. */
export function integrateBodyRate(q: Quat, w: Vec3, dt: number): Quat {
  const angle = length(w) * dt;
  if (angle < 1e-12) return q;
  const axis = normalize(w);
  const s = Math.sin(angle / 2);
  return normalizeQuat(
    multiply(q, [axis[0] * s, axis[1] * s, axis[2] * s, Math.cos(angle / 2)]),
  );
}

/**
 * A rigid body's attitude and turn rate `dt` seconds on with no torque on it,
 * the rate in rad/s about the body's own axes and `inertia` in t·m².
 */
export function turnFreely(
  attitude: Quat,
  rate: Vec3,
  inertia: Mat3,
  dt: number,
): { attitude: Quat; rate: Vec3 } {
  const parts = Math.min(
    MOST_PARTS,
    Math.max(1, Math.ceil((length(rate) * dt) / TURN_PER_PART)),
  );
  const inverse = invertSymmetric(inertia);
  let q = attitude;
  let w = rate;
  for (let i = 0; i < parts; i++) {
    const next = advanceRate(w, inertia, inverse, [0, 0, 0], dt / parts);
    q = integrateBodyRate(q, scale(add(w, next), 0.5), dt / parts);
    w = next;
  }
  return { attitude: q, rate: w };
}

/** The rotation that takes the unit vectors `x`, `y` and `z` of a frame to the given orthonormal axes. */
export function quatFromAxes(x: Vec3, y: Vec3, z: Vec3): Quat {
  const m00 = x[0];
  const m11 = y[1];
  const m22 = z[2];
  const trace = m00 + m11 + m22;
  if (trace > 0) {
    const s = Math.sqrt(trace + 1) * 2;
    return normalizeQuat([
      (y[2] - z[1]) / s,
      (z[0] - x[2]) / s,
      (x[1] - y[0]) / s,
      s / 4,
    ]);
  }
  if (m00 > m11 && m00 > m22) {
    const s = Math.sqrt(1 + m00 - m11 - m22) * 2;
    return normalizeQuat([
      s / 4,
      (y[0] + x[1]) / s,
      (z[0] + x[2]) / s,
      (y[2] - z[1]) / s,
    ]);
  }
  if (m11 > m22) {
    const s = Math.sqrt(1 + m11 - m00 - m22) * 2;
    return normalizeQuat([
      (y[0] + x[1]) / s,
      s / 4,
      (z[1] + y[2]) / s,
      (z[0] - x[2]) / s,
    ]);
  }
  const s = Math.sqrt(1 + m22 - m00 - m11) * 2;
  return normalizeQuat([
    (z[0] + x[2]) / s,
    (z[1] + y[2]) / s,
    s / 4,
    (x[1] - y[0]) / s,
  ]);
}

export function mulMatVec(m: Mat3, v: Vec3): Vec3 {
  return [
    m[0] * v[0] + m[1] * v[1] + m[2] * v[2],
    m[3] * v[0] + m[4] * v[1] + m[5] * v[2],
    m[6] * v[0] + m[7] * v[1] + m[8] * v[2],
  ];
}

/** The inverse of a symmetric positive-definite matrix, as an inertia tensor is. */
export function invertSymmetric(m: Mat3): Mat3 {
  const a = m[0];
  const b = m[1];
  const c = m[2];
  const d = m[4];
  const e = m[5];
  const f = m[8];
  const A = d * f - e * e;
  const B = c * e - b * f;
  const C = b * e - c * d;
  const det = a * A + b * B + c * C;
  const i = 1 / det;
  return [
    A * i,
    B * i,
    C * i,
    B * i,
    (a * f - c * c) * i,
    (b * c - a * e) * i,
    C * i,
    (b * c - a * e) * i,
    (a * d - b * b) * i,
  ];
}

/** Radians a body may turn in one part of {@link advanceRate}'s step. */
const TURN_PER_PART = 0.1;
/** The most parts {@link advanceRate} cuts one step into. */
const MOST_PARTS = 64;

/**
 * A rigid body's turn rate `dt` seconds on, under a torque that holds steady
 * over the step. Rates are in rad/s about the body's own axes, the inertia in
 * t·m² with `inverse` its inverse, and the torque in kN·m.
 *
 * A body spinning free of any torque keeps its rotational energy and its
 * angular momentum, however fast it spins and however unequal its inertias.
 */
export function advanceRate(
  rate: Vec3,
  inertia: Mat3,
  inverse: Mat3,
  torque: Vec3,
  dt: number,
): Vec3 {
  /*
   * The rate of a body with unequal inertias wanders even with no torque on
   * it, and a single straight step along that wander adds energy at every
   * step, more the faster the body spins: a stage turning six times a second
   * doubles its spin in seconds and then never stops. So the step is cut
   * short enough that the body turns little in each part, and each part is
   * taken to fourth order.
   */
  const spinUp = (w: Vec3) =>
    mulMatVec(inverse, sub(torque, cross(w, mulMatVec(inertia, w))));
  const parts = Math.min(
    MOST_PARTS,
    Math.max(1, Math.ceil((length(rate) * dt) / TURN_PER_PART)),
  );
  const h = dt / parts;
  let w = rate;
  for (let i = 0; i < parts; i++) {
    const k1 = spinUp(w);
    const k2 = spinUp(add(w, scale(k1, h / 2)));
    const k3 = spinUp(add(w, scale(k2, h / 2)));
    const k4 = spinUp(add(w, scale(k3, h)));
    w = add(w, scale(add(add(k1, scale(add(k2, k3), 2)), k4), h / 6));
  }
  return w;
}

/** Any unit vector at right angles to the unit vector `a`. */
export function perpendicular(a: Vec3): Vec3 {
  const other: Vec3 = Math.abs(a[0]) < 0.9 ? [1, 0, 0] : [0, 0, 1];
  return normalize(cross(a, other));
}

/** Whether a figure that compares to its target as `order` (negative below, positive above) satisfies `op`. */
export const satisfies = (op: ">=" | "<=", order: number): boolean =>
  op === ">=" ? order >= 0 : order <= 0;
