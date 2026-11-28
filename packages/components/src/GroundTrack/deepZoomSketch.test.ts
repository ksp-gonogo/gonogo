import { describe, expect, it } from "vitest";
import { WORLD_H, WORLD_W, widestZoom } from "./camera";
import { paintMapBase } from "./canvasPaint";
import { DETAIL_SKETCH } from "./pencilSketch";

/**
 * The close-zoom sketch is one fixed raster, so past a few screen pixels per
 * sketch pixel it only blurs. Read off a recording context: which drawings were
 * laid on the paper, and at what strength.
 */

const drawingIds = new Map<unknown, string>();

/** A canvas the recording context reports by `id` when it is drawn. */
function named(id: string): HTMLCanvasElement {
  const canvas = document.createElement("canvas");
  drawingIds.set(canvas, id);
  return canvas;
}

function recordingCtx() {
  const draws: { id: string; alpha: number }[] = [];
  const ctx = {
    draws,
    fillStyle: "",
    strokeStyle: "",
    lineWidth: 1,
    globalAlpha: 1,
    clearRect() {},
    fillRect() {},
    setTransform() {},
    beginPath() {},
    moveTo() {},
    lineTo() {},
    stroke() {},
    drawImage(src: unknown) {
      draws.push({ id: drawingIds.get(src) ?? "?", alpha: ctx.globalAlpha });
    },
  };
  return ctx;
}

const W = 800;
const H = 400;

/** The zoom at which one close-zoom sketch pixel covers `px` screen pixels. */
const zoomAt = (px: number) => (px * DETAIL_SKETCH.width) / WORLD_W;

function paintAt(zoom: number) {
  const ctx = recordingCtx();
  paintMapBase(document.createElement("canvas"), ctx as never, {
    w: W,
    h: H,
    camera: { zoom, panX: WORLD_W / 2, panY: WORLD_H / 2 },
    textureImage: null,
    sketch: named("whole"),
    inkSketch: {
      canvas: named("fine"),
      coarse: named("coarse"),
      paper: "#222",
    } as never,
    bodyColor: undefined,
    suppressVanilla: false,
    layers: [],
  });
  return ctx.draws;
}

describe("the close-zoom pencil sketch at deep zoom", () => {
  it("draws the close sketch in full where a sketch pixel covers about two screen pixels", () => {
    expect(zoomAt(2) / widestZoom(W)).toBeGreaterThan(5);
    const draws = paintAt(zoomAt(2));
    expect(draws).toContainEqual({ id: "fine", alpha: 1 });
  });

  it("lays plain paper with no sketch once a sketch pixel covers well over three screen pixels", () => {
    const draws = paintAt(zoomAt(8));
    expect(draws.filter((d) => d.alpha > 0)).toEqual([]);
  });

  it("fades between the two without a step", () => {
    let last = 1;
    for (let px = 2; px <= 8; px += 0.25) {
      const fine = paintAt(zoomAt(px)).find((d) => d.id === "fine");
      const alpha = fine?.alpha ?? 0;
      expect(alpha).toBeLessThanOrEqual(last);
      expect(last - alpha).toBeLessThan(0.2);
      last = alpha;
    }
    expect(last).toBe(0);
  });
});
