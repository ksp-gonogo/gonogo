// @vitest-environment node
import { SolarSystem } from "@ksp-gonogo/prediction";
import { conicPlaces } from "@ksp-gonogo/prediction/testing";
import { describe, expect, it } from "vitest";
import { subsolarPoints } from "./planningRun";

const bodies = [
  { name: "Sun", index: 0, radius: 261_600_000, mu: 1.1723327948324905e18 },
  {
    name: "Kerbin",
    index: 1,
    parent: "Sun",
    radius: 600_000,
    mu: 3.5316e12,
    soi: 84_159_286,
    rotationPeriod: 21_549.425183089825,
    initialRotation: 90,
    orbit: {
      sma: 13_599_840_256,
      ecc: 0,
      inc: 0,
      lan: 0,
      argPe: 0,
      meanAnomalyAtEpoch: 3.14,
      epoch: 0,
    },
  },
];
const system = new SolarSystem(
  "Kerbin",
  bodies,
  1_000,
  conicPlaces({ ut: 1_000, bodies }),
);

describe("where a plan says the sun is overhead", () => {
  it("is stated every minute from the start, and at the end", () => {
    const points = subsolarPoints(system, "Kerbin", 1_000, 150);
    expect(points.map((p) => p.ut)).toEqual([1_000, 1_060, 1_120, 1_150]);
  });

  it("carries the sun west at a solar day's rate, from a start at the plan's own moment", () => {
    const points = subsolarPoints(system, "Kerbin", 1_000, 3_600);
    const first = points[0];
    const last = points[points.length - 1];
    let moved = (last?.longitude ?? 0) - (first?.longitude ?? 0);
    if (moved > 180) moved -= 360;
    if (moved < -180) moved += 360;
    expect(moved).toBeCloseTo(-60, 0);
    expect(first?.latitude).toBeCloseTo(0, 1);
  });

  it("is never more than a couple of thousand places, however long the span", () => {
    const wide = new SolarSystem(
      "Kerbin",
      bodies,
      1_000,
      conicPlaces({ ut: 1_000, bodies }, [], 2_000_000),
    );
    /* A span of a billion seconds is stated every half million, not every minute, and as far as the table goes. */
    const long = subsolarPoints(wide, "Kerbin", 1_000, 1e9);
    expect(long.length).toBeGreaterThan(1);
    expect(long.length).toBeLessThanOrEqual(2_002);
    expect(long[1].ut - long[0].ut).toBeGreaterThan(60);
  });

  it("stops where the provider was not asked where the bodies are, and does not throw", () => {
    const short = new SolarSystem(
      "Kerbin",
      bodies,
      1_000,
      conicPlaces({ ut: 1_000, bodies }, [], 4_000),
    );
    const points = subsolarPoints(short, "Kerbin", 1_000, 1e9);
    expect(points.length).toBeGreaterThan(0);
    expect(points.at(-1)?.ut ?? Infinity).toBeLessThan(1_000 + 1e9);
  });

  it("is empty for a body the system does not list", () => {
    expect(subsolarPoints(system, "Duna", 1_000, 120)).toEqual([]);
  });
});
