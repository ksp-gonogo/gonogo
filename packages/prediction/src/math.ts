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

export const add = (a: Vec3, b: Vec3): Vec3 => [
  a[0] + b[0],
  a[1] + b[1],
  a[2] + b[2],
];
export const sub = (a: Vec3, b: Vec3): Vec3 => [
  a[0] - b[0],
  a[1] - b[1],
  a[2] - b[2],
];
export const scale = (a: Vec3, s: number): Vec3 => [
  a[0] * s,
  a[1] * s,
  a[2] * s,
];
export const dot = (a: Vec3, b: Vec3): number =>
  a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const cross = (a: Vec3, b: Vec3): Vec3 => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
export const length = (a: Vec3): number => Math.sqrt(dot(a, a));
/** The unit vector along `a`, or zero for a zero vector. */
export const normalize = (a: Vec3): Vec3 => {
  const l = length(a);
  return l > 0 ? scale(a, 1 / l) : ZERO;
};
export const clamp = (x: number, lo: number, hi: number): number =>
  x < lo ? lo : x > hi ? hi : x;

/** The vector rotated by the quaternion. */
export function rotate(q: Quat, v: Vec3): Vec3 {
  const [x, y, z, w] = q;
  const tx = 2 * (y * v[2] - z * v[1]);
  const ty = 2 * (z * v[0] - x * v[2]);
  const tz = 2 * (x * v[1] - y * v[0]);
  return [
    v[0] + w * tx + (y * tz - z * ty),
    v[1] + w * ty + (z * tx - x * tz),
    v[2] + w * tz + (x * ty - y * tx),
  ];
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
  const [a, b, c, , d, e, , , f] = m;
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

/** Any unit vector at right angles to the unit vector `a`. */
export function perpendicular(a: Vec3): Vec3 {
  const other: Vec3 = Math.abs(a[0]) < 0.9 ? [1, 0, 0] : [0, 0, 1];
  return normalize(cross(a, other));
}
