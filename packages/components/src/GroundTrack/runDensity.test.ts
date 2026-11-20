import { describe, expect, it } from "vitest";
import {
  densityBounds,
  densityShare,
  effectiveRuns,
  heatColour,
  landingField,
  middleLanding,
  middleRun,
  RunField,
  runLineOpacity,
  type WeightedRun,
} from "./runDensity";

/** A run due south along one meridian, a degree in a hundred seconds. */
const south = (lon: number, weight: number): WeightedRun => ({
  weight,
  path: Array.from({ length: 11 }, (_, i) => ({
    ut: i * 10,
    lat: -i / 10,
    lon,
  })),
});
const SIZE = 32;
const bounds = { north: 0.5, west: -1, side: 2 };

const field = (runs: WeightedRun[], atUt = Infinity) => {
  const built = new RunField(runs, bounds, SIZE);
  built.advanceTo(atUt);
  return built;
};
const cell = bounds.side / SIZE;
const cellAt = (built: RunField, lat: number, lon: number): number =>
  built.at(
    (lon - bounds.west) / bounds.side,
    (bounds.north - lat) / bounds.side,
  );

describe("the field the runs make", () => {
  it("reads as the share of the runs that stand on weaker ground", () => {
    // Bunched in the middle and thinning outward: the middle run stands on the densest ground, the outermost on the least dense.
    const lons = [-0.6, -0.35, -0.18, -0.07, 0, 0.07, 0.18, 0.35, 0.6];
    const built = field(lons.map((lon) => south(lon, 1)));
    expect(cellAt(built, -0.5, 0)).toBeGreaterThan(0.85);
    const outer = cellAt(built, -0.5, 0.6);
    expect(outer).toBeGreaterThan(0.05);
    expect(outer).toBeLessThan(0.3);
    // Stronger the nearer the middle.
    const across = [0.6, 0.35, 0.18, 0.07, 0].map((lon) =>
      cellAt(built, -0.5, lon),
    );
    expect(across).toEqual([...across].sort((a, b) => a - b));
  });

  it("fills the ground between neighbouring runs, strongest where they are closest", () => {
    // Five runs a cell and a half apart, and one far off to the east.
    const built = field([
      south(0.0, 1),
      south(0.1, 1),
      south(0.2, 1),
      south(0.3, 1),
      south(0.4, 1),
    ]);
    // Between two runs, where no run passes, the field is strong.
    expect(cellAt(built, -0.5, 0.15)).toBeGreaterThan(0.6);
    expect(cellAt(built, -0.5, 0.2)).toBeGreaterThan(0.9);
    // It falls away outside the outermost runs.
    const edge = cellAt(built, -0.5, 0.4);
    const beyond = cellAt(built, -0.5, 0.4 + 4 * cell);
    expect(beyond).toBeLessThan(edge / 2);
    expect(cellAt(built, -0.5, 0.95)).toBe(0);
  });

  it("leaves a gap between two groups of runs a gap", () => {
    const built = field([
      south(-0.6, 1),
      south(-0.55, 1),
      south(-0.5, 1),
      south(0.5, 1),
      south(0.55, 1),
      south(0.6, 1),
    ]);
    expect(cellAt(built, -0.5, -0.55)).toBeGreaterThan(0.8);
    expect(cellAt(built, -0.5, 0.55)).toBeGreaterThan(0.8);
    expect(cellAt(built, -0.5, 0)).toBeLessThan(0.02);
  });

  it("counts a run by its weight", () => {
    const built = field([
      south(-0.6, 3),
      south(-0.55, 3),
      south(-0.5, 3),
      south(0.5, 1),
      south(0.55, 1),
      south(0.6, 1),
    ]);
    const heavy = cellAt(built, -0.5, -0.55);
    const light = cellAt(built, -0.5, 0.55);
    // Three quarters of the weight stands on the heavy group's ground, which is the denser.
    expect(heavy).toBeGreaterThan(0.9);
    // The light group's ground is no denser than the ground under a quarter of the weight.
    expect(light).toBeGreaterThan(0.05);
    expect(light).toBeLessThanOrEqual(0.25);
  });

  it("grows with the moment on screen, and is unbroken along a path the runs share", () => {
    const runs = [south(0.03, 1), south(0.03, 1), south(0.03, 1)];
    const early = field(runs, 30);
    expect(cellAt(early, -0.2, 0.03)).toBeGreaterThan(0.9);
    expect(cellAt(early, -0.8, 0.03)).toBe(0);
    // Carried on, not built again: the same field reaches further.
    early.advanceTo(100);
    for (let lat = -0.05; lat > -0.95; lat -= cell / 2) {
      expect(cellAt(early, lat, 0.03)).toBeGreaterThan(0.85);
    }
  });
});

describe("the run nearest the middle of the spread", () => {
  // Five runs close together in the west, two far off in the east.
  const runs = [-0.62, -0.58, -0.55, -0.52, -0.48, 0.5, 0.7].map((lon) =>
    south(lon, 1),
  );
  const built = field(runs);

  it("is the one on the strongest ground, not the one nearest all the others", () => {
    expect(middleRun(runs, built)).toBe(2);
  });

  it("stays the run already chosen while that one is nearly as good, and gives it up when it is not", () => {
    // The run beside the best is within a tenth of it.
    expect(middleRun(runs, built, 3)).toBe(3);
    // One of the far runs is not.
    expect(middleRun(runs, built, 6)).toBe(2);
    expect(middleRun([], built)).toBe(-1);
  });
});

describe("where the runs come down", () => {
  /** A run that goes south to a given end and either comes down there or does not. */
  const to = (lat: number, lon: number, landed: boolean): WeightedRun => ({
    weight: 1,
    landed,
    path: [
      { ut: 0, lat: 0, lon: 0 },
      { ut: 100, lat, lon },
    ],
  });
  const runs = [
    to(-1, 0.0, true),
    to(-1, 0.02, true),
    to(-1.02, 0.01, true),
    to(-1.01, -0.02, true),
    to(-1.4, 0.5, true),
    to(-5, 3, false),
  ];
  const landings = landingField(runs, 128);
  if (!landings) throw new Error("no landings");
  const strength = (lat: number, lon: number) =>
    landings.field.at(
      (lon - landings.field.bounds.west) / landings.field.bounds.side,
      (landings.field.bounds.north - lat) / landings.field.bounds.side,
    );

  it("is a field of the last places of the runs that come down, and of nothing along the way", () => {
    expect(landings.landed).toBe(5);
    expect(landings.flown).toBe(6);
    // Strong where four of them come down together, between them as much as on them.
    expect(strength(-1.01, 0.005)).toBeGreaterThan(0.7);
    // Faint where one comes down alone.
    expect(strength(-1.4, 0.5)).toBeGreaterThan(0);
    expect(strength(-1.4, 0.5)).toBeLessThan(0.3);
    // The path there is no part of it, nor the run that never comes down.
    expect(strength(-0.5, 0)).toBe(0);
    expect(landingField([to(-5, 3, false)], 128)).toBeNull();
  });

  it("chooses the run that comes down on the strongest ground, and keeps one already chosen that is nearly as good", () => {
    const chosen = middleLanding(runs, landings.field);
    expect(chosen).toBeLessThan(4);
    const other = chosen === 0 ? 1 : 0;
    expect(middleLanding(runs, landings.field, other)).toBe(other);
    // The lone landing is not kept, and a run that never comes down is never chosen.
    expect(middleLanding(runs, landings.field, 4)).toBe(chosen);
    expect(middleLanding(runs, landings.field, 5)).toBe(chosen);
  });
});

describe("faint lines for the other runs", () => {
  it("are fainter the more of them there are, so that all of them together stay faint", () => {
    expect(runLineOpacity(8)).toBe(0.3);
    expect(runLineOpacity(96)).toBeLessThan(0.03);
    expect(96 * runLineOpacity(96)).toBeLessThanOrEqual(
      8 * runLineOpacity(8) + 1,
    );
  });
});

describe("the colour of a strength", () => {
  it("is clear where next to nothing goes and runs through several hues to the strongest", () => {
    expect(heatColour(0)[3]).toBe(0);
    expect(heatColour(0.03)[3]).toBeLessThan(heatColour(0.06)[3]);
    const weak = heatColour(0.25);
    const middling = heatColour(0.5);
    const strong = heatColour(1);
    // Blue, then green-blue, then yellow.
    expect(weak[2]).toBeGreaterThan(weak[0]);
    expect(middling[1]).toBeGreaterThan(middling[0]);
    expect(strong[0]).toBeGreaterThan(strong[2]);
    const opacity = [0, 0.03, 0.06, 0.25, 0.5, 0.75, 1].map(
      (s) => heatColour(s)[3],
    );
    expect(opacity).toEqual([...opacity].sort((a, b) => a - b));
  });
});

describe("the square the grid covers", () => {
  it("holds every run and stays put when a run inside it is added", () => {
    const first = densityBounds([south(0.03, 1), south(0.6, 1)]);
    const more = densityBounds([south(0.03, 1), south(0.6, 1), south(0.4, 1)]);
    expect(more).toEqual(first);
    if (!first) throw new Error("no bounds");
    expect(first.north).toBeGreaterThanOrEqual(0);
    expect(first.north - first.side).toBeLessThanOrEqual(-1);
    expect(first.west).toBeLessThanOrEqual(0.03);
    expect(first.west + first.side).toBeGreaterThanOrEqual(0.6);
    expect(densityBounds([])).toBeNull();
  });
});

describe("how far the picture has gone from lines to density", () => {
  const ones = (n: number) => Array.from({ length: n }, () => 1);
  it("is all lines for a few runs, all density for many, and moves smoothly between", () => {
    expect(densityShare(ones(8))).toBe(0);
    expect(densityShare(ones(12))).toBe(0);
    expect(densityShare(ones(96))).toBe(1);
    const steps = [16, 24, 32, 40].map((n) => densityShare(ones(n)));
    expect(steps).toEqual([...steps].sort((a, b) => a - b));
    expect(steps[0]).toBeGreaterThan(0);
    expect(steps[0]).toBeLessThan(0.1);
    expect(steps[3]).toBe(1);
  });

  it("goes by what the runs are worth, not how many there are or how their weights are scaled", () => {
    expect(effectiveRuns(ones(20))).toBe(20);
    expect(effectiveRuns(ones(20).map((w) => w * 0.01))).toBeCloseTo(20, 9);
    // One run holding nearly all the weight among forty is worth little more than one.
    expect(effectiveRuns([100, ...ones(39)])).toBeLessThan(2);
    expect(densityShare([100, ...ones(39)])).toBe(0);
  });
});
