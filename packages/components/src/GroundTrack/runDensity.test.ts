import { describe, expect, it } from "vitest";
import {
  densityBounds,
  densityShare,
  effectiveRuns,
  runDensity,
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
const cellAt = (grid: Float32Array, lat: number, lon: number): number => {
  const cell = bounds.side / SIZE;
  const x = Math.floor((lon - bounds.west) / cell);
  const y = Math.floor((bounds.north - lat) / cell);
  return grid[y * SIZE + x] ?? Number.NaN;
};

describe("runs counted on a grid", () => {
  it("reads whole where every run passes, and each run's share where they part", () => {
    const grid = runDensity(
      [south(0.03, 1), south(0.03, 1), south(0.6, 2)],
      Infinity,
      bounds,
      SIZE,
    );
    // Two of the four parts of weight go down each meridian.
    expect(cellAt(grid, -0.5, 0.03)).toBeCloseTo(0.5, 2);
    expect(cellAt(grid, -0.5, 0.6)).toBeCloseTo(0.5, 2);
    // Nothing went between them.
    expect(cellAt(grid, -0.5, 0.3)).toBe(0);
    const together = runDensity(
      [south(0.03, 1), south(0.03, 5)],
      Infinity,
      bounds,
      SIZE,
    );
    expect(cellAt(together, -0.5, 0.03)).toBeCloseTo(1, 2);
  });

  it("counts a run by its weight, and leaves out one with none", () => {
    const grid = runDensity(
      [south(0.03, 3), south(0.6, 1), south(-0.6, 0)],
      Infinity,
      bounds,
      SIZE,
    );
    expect(cellAt(grid, -0.5, 0.03)).toBeCloseTo(0.75, 2);
    expect(cellAt(grid, -0.5, 0.6)).toBeCloseTo(0.25, 2);
    expect(cellAt(grid, -0.5, -0.6)).toBe(0);
  });

  it("grows with the moment on screen", () => {
    const early = runDensity([south(0.03, 1)], 30, bounds, SIZE);
    expect(cellAt(early, -0.2, 0.03)).toBeGreaterThan(0.9);
    expect(cellAt(early, -0.8, 0.03)).toBe(0);
  });

  it("keeps a lone run a line: it fades within two cells to either side", () => {
    const grid = runDensity([south(0.03, 1)], Infinity, bounds, SIZE);
    const cell = bounds.side / SIZE;
    expect(cellAt(grid, -0.5, 0.03 + cell)).toBeCloseTo(4 / 6, 2);
    expect(cellAt(grid, -0.5, 0.03 + 2 * cell)).toBeCloseTo(1 / 6, 2);
    expect(cellAt(grid, -0.5, 0.03 + 3 * cell)).toBe(0);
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
