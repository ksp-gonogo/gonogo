import { describe, expect, it } from "vitest";
import { type PathPoint, surfaceCrossingUt } from "./orbitImpact";

const RADIUS = 60_000;

/** Points straight down a line: radius `r` along x at each instant. */
const along = (...radii: [ut: number, r: number][]): PathPoint[] =>
  radii.map(([ut, r]) => ({ x: r, y: 0, z: 0, ut }));

describe("surfaceCrossingUt", () => {
  it("is the instant between the two points either side of the surface, interpolated", () => {
    const points = along([0, 80_000], [100, 70_000], [200, 50_000]);
    // 70 km at 100 s, 50 km at 200 s: 60 km is half way.
    expect(surfaceCrossingUt(points, RADIUS)).toBeCloseTo(150, 6);
  });

  it("reads the radius from all three axes", () => {
    const points: PathPoint[] = [
      { x: 0, y: 0, z: 100_000, ut: 10 },
      { x: 0, y: 30_000, z: 40_000, ut: 20 },
    ];
    expect(surfaceCrossingUt(points, RADIUS)).toBeCloseTo(18, 6);
  });

  it("is null for a path that stays above the surface", () => {
    expect(
      surfaceCrossingUt(
        along([0, 90_000], [100, 70_000], [200, 90_000]),
        RADIUS,
      ),
    ).toBeNull();
  });

  it("is null for a path that starts at or under the surface", () => {
    expect(
      surfaceCrossingUt(along([0, 60_000], [100, 50_000]), RADIUS),
    ).toBeNull();
  });

  it("is null for fewer than two points, and for no radius", () => {
    expect(surfaceCrossingUt(along([0, 90_000]), RADIUS)).toBeNull();
    expect(surfaceCrossingUt(along([0, 90_000], [1, 50_000]), 0)).toBeNull();
  });
});
