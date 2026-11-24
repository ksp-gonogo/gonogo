import { describe, expect, it } from "vitest";
import { type OrbitElements, solve } from "./kepler";
import { soiExitAfter } from "./soi-exit";

const MU = 3.5316e12;
const SOI = 84_159_286;

function at(elements: OrbitElements, ut: number): number {
  return Math.hypot(...solve(elements, ut).position);
}

describe("soiExitAfter", () => {
  it("finds where an escaping orbit reaches the sphere's edge", () => {
    const escaping: OrbitElements = {
      sma: -2_000_000,
      ecc: 1.5,
      inc: 0,
      lan: 0,
      argPe: 0,
      meanAnomalyAtEpoch: 0,
      epoch: 0,
      mu: MU,
    };
    const exit = soiExitAfter(escaping, SOI, 100);
    if (exit === null) throw new Error("no exit");
    expect(at(escaping, exit)).toBeCloseTo(SOI, -2);
  });

  it("finds the next time an ellipse whose apoapsis is outside the sphere reaches its edge", () => {
    const wide: OrbitElements = {
      sma: 60_000_000,
      ecc: 0.9,
      inc: 0,
      lan: 0,
      argPe: 0,
      meanAnomalyAtEpoch: 0,
      epoch: 0,
      mu: MU,
    };
    const exit = soiExitAfter(wide, SOI, 1_000);
    if (exit === null) throw new Error("no exit");
    expect(exit).toBeGreaterThan(1_000);
    expect(at(wide, exit)).toBeCloseTo(SOI, -2);
  });

  it("has none for an ellipse that stays inside the sphere", () => {
    const low: OrbitElements = {
      sma: 700_000,
      ecc: 0.01,
      inc: 0,
      lan: 0,
      argPe: 0,
      meanAnomalyAtEpoch: 0,
      epoch: 0,
      mu: MU,
    };
    expect(soiExitAfter(low, SOI, 0)).toBeNull();
  });
});
