import { describe, expect, it } from "vitest";
import { pathBox, WORLD_W } from "./camera";

describe("the box that frames a recorded path", () => {
  it("is the span the path flies where it crosses the map's edge", () => {
    const box = pathBox([
      { x: WORLD_W - 20, y: 100 },
      { x: WORLD_W - 5, y: 110 },
      { x: 10, y: 120 },
      { x: 30, y: 105 },
    ]);
    expect(box).toEqual({
      minX: WORLD_W - 20,
      maxX: WORLD_W + 30,
      minY: 100,
      maxY: 120,
    });
  });

  it("crosses the edge westward too", () => {
    const box = pathBox([
      { x: 10, y: 0 },
      { x: WORLD_W - 10, y: 0 },
    ]);
    expect([box.minX, box.maxX]).toEqual([-10, 10]);
  });
});
