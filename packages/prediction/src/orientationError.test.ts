import { describe, expect, it } from "vitest";
import { SolarSystem } from "./conic";
import type { SystemBody } from "./types";

/*
 * The error of reading a body's orientation between the provider's answers at
 * a spacing of 256 to a rotation, as the ground station position error in
 * metres: the angle between the read and the provider's own answer, times the
 * body's radius. The provider's answer is the stock one, a uniform turn about
 * the pole, asked at off-grid instants.
 */

const STOCK: readonly { name: string; radius: number; period: number }[] = [
  { name: "Kerbol", radius: 261_600_000, period: 432_000 },
  { name: "Moho", radius: 250_000, period: 1_210_000 },
  { name: "Eve", radius: 700_000, period: 80_500 },
  { name: "Gilly", radius: 13_000, period: 28_255 },
  { name: "Kerbin", radius: 600_000, period: 21_549.425183089825 },
  { name: "Mun", radius: 200_000, period: 138_984.37657447575 },
  { name: "Minmus", radius: 60_000, period: 40_400 },
  { name: "Duna", radius: 320_000, period: 65_517.859 },
  { name: "Ike", radius: 130_000, period: 65_517.862 },
  { name: "Dres", radius: 138_000, period: 34_800 },
  { name: "Jool", radius: 6_000_000, period: 36_000 },
  { name: "Laythe", radius: 500_000, period: 52_980.879 },
  { name: "Vall", radius: 300_000, period: 105_962.09 },
  { name: "Tylo", radius: 600_000, period: 211_926.36 },
  { name: "Bop", radius: 65_000, period: 544_507.4 },
  { name: "Pol", radius: 44_000, period: 901_902.6 },
  { name: "Eeloo", radius: 210_000, period: 19_460 },
];

const PER_ROTATION = 256;
const START = 77_560;

const turn = (ut: number, period: number): [number, number, number, number] => {
  const half = (Math.PI * ut) / period;
  return [0, 0, Math.sin(half), Math.cos(half)];
};

/** The angle, in radians, the turn from `a` to `b` is, from the vector part of the turn between them so a tiny angle keeps its digits. */
const between = (a: readonly number[], b: readonly number[]): number => {
  const [ax, ay, az, aw] = a;
  const [bx, by, bz, bw] = b;
  /* conj(a) * b */
  const x = aw * bx - ax * bw - ay * bz + az * by;
  const y = aw * by + ax * bz - ay * bw - az * bx;
  const z = aw * bz - ax * by + ay * bx - az * bw;
  const w = aw * bw + ax * bx + ay * by + az * bz;
  return 2 * Math.atan2(Math.hypot(x, y, z), Math.abs(w));
};

describe("reading a body's orientation between the provider's answers", () => {
  it("puts a ground station within ten micrometres for every stock body at 256 answers to a rotation", () => {
    const worst: Record<string, number> = {};
    for (const { name, radius, period } of STOCK) {
      const step = period / PER_ROTATION;
      const count = PER_ROTATION * 3 + 1;
      const body: SystemBody = { name, radius, mu: 1 };
      const system = new SolarSystem(name, [body], START, {
        bodies: {},
        analyticBodies: {},
        vessels: {},
        orientations: {
          [name]: Array.from({ length: count }, (_, i) => ({
            ut: START + i * step,
            q: turn(START + i * step, period),
          })),
        },
      });
      let most = 0;
      for (let k = 0; k < 2_000; k++) {
        const t = ((k * 0.6180339887) % 1) * step * (count - 1);
        const read = system.orientationAt(name, t);
        if (!read) throw new Error(`no orientation of ${name} at ${t}`);
        most = Math.max(most, between(read, turn(START + t, period)) * radius);
      }
      worst[name] = most;
    }
    const greatest = Math.max(...Object.values(worst));
    console.info(
      "worst ground station position error, metres:",
      JSON.stringify(worst),
    );
    expect(greatest).toBeLessThan(1e-5);
    expect(worst.Kerbin).toBeLessThan(1e-7);
  });
});
