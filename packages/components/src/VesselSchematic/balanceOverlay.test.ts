import { describe, expect, it } from "vitest";
import { diagramPixel } from "./balanceOverlay";

const FIT = {
  width: 200,
  height: 100,
  bounds: { cx: 0, cy: 0, w: 4, h: 4 },
  baseScale: 10,
};

describe("diagramPixel", () => {
  it("places a point in the fitted frame with no camera", () => {
    expect(diagramPixel({ lat: 1, axial: 1 }, FIT)).toEqual({ x: 110, y: 40 });
  });

  it("moves the point with the zoom and pan the parts are drawn at", () => {
    const camera = { zoom: 2, panX: -30, panY: 5 };
    expect(diagramPixel({ lat: 1, axial: 1 }, { ...FIT, camera })).toEqual({
      x: 190,
      y: 85,
    });
  });
});
