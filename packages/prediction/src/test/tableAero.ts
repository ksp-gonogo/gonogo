import type { AeroFlow, AeroVector } from "@ksp-gonogo/sitrep-sdk";
import type { AeroConfiguration, AeroLoads, AeroModel } from "../providers";

interface Table {
  partIds: string[];
  referencePoint: { x: number; y: number; z: number };
  noseAxis: { x: number; y: number; z: number };
  rightAxis: { x: number; y: number; z: number };
  upAxis: { x: number; y: number; z: number };
  machAxis: number[];
  angleOfAttackAxis: number[];
  sideslipAxis: number[];
  /** `[alpha][beta][mach][6]` as little-endian float32, force over dynamic pressure in m² then moment over it in m³. */
  base: string;
}

const DEG = Math.PI / 180;
const v = (a: { x: number; y: number; z: number }): AeroVector => [
  a.x,
  a.y,
  a.z,
];
const dot = (a: AeroVector, b: AeroVector) =>
  a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: AeroVector, b: AeroVector): AeroVector => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];

function floats(packed: string): Float32Array {
  const bytes = Buffer.from(packed, "base64");
  return new Float32Array(
    bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.length),
  );
}

/** The two knots around `x` on an ascending axis, with the share of the upper one, clamped at the ends. */
function between(axis: number[], x: number): [number, number, number] {
  if (x <= axis[0]) return [0, 0, 0];
  const last = axis.length - 1;
  if (x >= axis[last]) return [last, last, 0];
  const high = axis.findIndex((k) => k >= x);
  if (axis[high] === x) return [high, high, 0];
  const low = high - 1;
  return [low, high, (x - axis[low]) / (axis[high] - axis[low])];
}

/** The recorded tables in an aero data object, none when the data is something else. */
function tablesOf(data: unknown): Table[] {
  return typeof data === "object" &&
    data !== null &&
    "tables" in data &&
    Array.isArray(data.tables)
    ? data.tables
    : [];
}

/**
 * A model that flies a recorded table by trilinear interpolation over angle of
 * attack, sideslip and Mach, on the base block alone. The table carries one
 * block per arrangement of the craft's parts, found by the set of part ids.
 */
export const tableAero: AeroModel = {
  id: "far",
  configure(parts, data): AeroConfiguration {
    const ids = new Set(parts.map((p) => p.part.id));
    const table = tablesOf(data).find(
      (t) =>
        t.partIds.length === ids.size && t.partIds.every((id) => ids.has(id)),
    );
    if (!table) return { loads: () => undefined };
    const base = floats(table.base);
    const nose = v(table.noseAxis);
    const up = v(table.upAxis);
    const right = v(table.rightAxis);
    const down: AeroVector = [-up[0], -up[1], -up[2]];
    const nb = table.sideslipAxis.length;
    const nm = table.machAxis.length;
    const at = (a: number, b: number, m: number, k: number) =>
      base[((a * nb + b) * nm + m) * 6 + k];
    return {
      loads(flow: AeroFlow): AeroLoads {
        const speed = Math.hypot(...flow.velocity);
        if (speed <= 0 || flow.density <= 0)
          return { force: [0, 0, 0], torque: [0, 0, 0] };
        const alpha =
          Math.atan2(dot(flow.velocity, down), dot(flow.velocity, nose)) / DEG;
        const beta =
          Math.asin(
            Math.max(-1, Math.min(1, dot(flow.velocity, right) / speed)),
          ) / DEG;
        const [a0, a1, ta] = between(table.angleOfAttackAxis, alpha);
        const [b0, b1, tb] = between(table.sideslipAxis, beta);
        const [m0, m1, tm] = between(table.machAxis, flow.mach);
        const c = [0, 0, 0, 0, 0, 0];
        for (const [ai, aw] of [
          [a0, 1 - ta],
          [a1, ta],
        ] as const)
          for (const [bi, bw] of [
            [b0, 1 - tb],
            [b1, tb],
          ] as const)
            for (const [mi, mw] of [
              [m0, 1 - tm],
              [m1, tm],
            ] as const)
              for (let k = 0; k < 6; k++)
                c[k] += at(ai, bi, mi, k) * aw * bw * mw;
        /* Dynamic pressure in kPa, so the table's m² and m³ give kN and kN·m. */
        const q = (0.5 * flow.density * speed * speed) / 1000;
        const force: AeroVector = [c[0] * q, c[1] * q, c[2] * q];
        const arm: AeroVector = [
          v(table.referencePoint)[0] - flow.centreOfMass[0],
          v(table.referencePoint)[1] - flow.centreOfMass[1],
          v(table.referencePoint)[2] - flow.centreOfMass[2],
        ];
        const moved = cross(arm, force);
        return {
          force,
          torque: [
            c[3] * q + moved[0],
            c[4] * q + moved[1],
            c[5] * q + moved[2],
          ],
        };
      },
    };
  },
};
