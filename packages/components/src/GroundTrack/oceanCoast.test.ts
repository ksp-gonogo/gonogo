import { describe, expect, it } from "vitest";
import { OCEAN_CHART } from "./__fixtures__/oceanChart";
import {
  fieldSize,
  planSketch,
  type SketchPlan,
  sketchFieldSteps,
} from "./pencilSketch";

const COLS = 256;
const ROWS = 128;

type Rgb = readonly [number, number, number];

/** What a map is painted with: its open sea, its shoals, and each kind of ground. */
interface Paints {
  deep: Rgb;
  shoal: Rgb;
  g: Rgb;
  l: Rgb;
  d: Rgb;
  i: Rgb;
}

/** The game's own tones for Kerbin: a sea shaded by depth, and forest as dark as its shoals. */
const HOME: Paints = {
  deep: [11, 27, 50],
  shoal: [22, 66, 104],
  g: [50, 58, 31],
  l: [71, 92, 64],
  d: [146, 119, 88],
  i: [232, 245, 253],
};

/** A lilac sea lighter than the violet ground beside it, as on Eve. */
const LILAC: Paints = {
  deep: [75, 63, 78],
  shoal: [76, 64, 79],
  g: [52, 41, 60],
  l: [58, 46, 70],
  d: [46, 34, 50],
  i: [60, 47, 72],
};

const CHART = OCEAN_CHART.map((row) =>
  [...row.matchAll(/(\d+)([a-z])/g)]
    .map(([, n, kind]) => kind.repeat(Number(n)))
    .join(""),
);

const isSea = (x: number, y: number) =>
  CHART[Math.min(ROWS - 1, Math.max(0, y))][((x % COLS) + COLS) % COLS] === "s";

/** How near land a sea cell is, 1 on the shore falling to 0 four cells out. */
function shoaling(x: number, y: number): number {
  for (let r = 1; r <= 3; r++) {
    for (let j = -r; j <= r; j++) {
      for (let i = -r; i <= r; i++) if (!isSea(x + i, y + j)) return 1 - r / 4;
    }
  }
  return 0;
}

/** A whole number from -4 to 4 with no pattern from one pixel to the next, the same on every run. */
function grainAt(x: number, y: number): number {
  let h = Math.imul(x, 374761393) ^ Math.imul(y, 668265263);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return (((h ^ (h >>> 16)) >>> 0) % 9) - 4;
}

/** The colour a share `t` of the way from one to another. */
function mix(from: Rgb, to: Rgb, t: number): Rgb {
  const at = (c: 0 | 1 | 2) => from[c] + (to[c] - from[c]) * t;
  return [at(0), at(1), at(2)];
}

/** The chart painted at `cols` by `rows` as RGBA pixels, with grain on the ground and none on the sea. */
function paint(paints: Paints) {
  const cells = CHART.map((row, y) =>
    [...row].map((kind, x): Rgb => {
      if (kind !== "s") return paints[kind as "g" | "l" | "d" | "i"];
      return mix(paints.deep, paints.shoal, shoaling(x, y));
    }),
  );
  return (cols: number, rows: number): Uint8ClampedArray => {
    const px = new Uint8ClampedArray(cols * rows * 4);
    for (let y = 0; y < rows; y++) {
      for (let x = 0; x < cols; x++) {
        const cx = Math.floor((x / cols) * COLS);
        const cy = Math.floor((y / rows) * ROWS);
        const grain = isSea(cx, cy) ? 0 : grainAt(x, y);
        for (let c = 0; c < 3; c++) {
          px[(y * cols + x) * 4 + c] = cells[cy][cx][c] + grain;
        }
        px[(y * cols + x) * 4 + 3] = 255;
      }
    }
    return px;
  };
}

function finish<T>(steps: Generator<void, T, void>): T {
  for (;;) {
    const r = steps.next();
    if (r.done) return r.value;
  }
}

/** The two sizes the widget sketches a home body at. */
const SKETCHES = [
  { name: "whole-map", width: 1024, height: 512, fineness: 1, spacing: 8 },
  { name: "close-zoom", width: 4096, height: 2048, fineness: 8, spacing: 5 },
] as const;

function sketch(
  paints: Paints,
  size: (typeof SKETCHES)[number],
  hasOcean: boolean,
): SketchPlan {
  const { cols, rows } = fieldSize(1);
  const { field, landShare } = finish(
    sketchFieldSteps(
      paint(paints),
      cols * size.fineness,
      rows * size.fineness,
      {
        fineness: size.fineness,
        hasOcean,
      },
    ),
  );
  return planSketch(field, size.width, size.height, 1, {
    fineness: size.fineness,
    hatchSpacing: size.spacing,
    landShare,
  });
}

/**
 * The share of points between 65 degrees north and south where the sketch and
 * the chart agree on land or sea. A point is sea where a line of the first
 * hatching pass runs through it, so the points lie along those lines.
 */
function agreement(plan: SketchPlan, size: (typeof SKETCHES)[number]): number {
  const runs = new Map<number, [number, number][]>();
  plan.hatch.forEach(([a, b], i) => {
    if (b[1] < a[1]) return;
    const line = runs.get(plan.hatchLine[i]) ?? [];
    line.push([a[0], b[0]]);
    runs.set(plan.hatchLine[i], line);
  });
  let points = 0;
  let agree = 0;
  for (
    let line = 0, off = -size.height;
    off < size.width;
    line++, off += size.spacing
  ) {
    for (let y = 0; y < size.height; y += 4) {
      const x = off + y;
      if (x < 0 || x >= size.width) continue;
      if (Math.abs(90 - (y / size.height) * 180) > 65) continue;
      const drawnSea = (runs.get(line) ?? []).some(
        ([from, to]) => x >= from && x <= to,
      );
      const sea = isSea(
        Math.floor((x / size.width) * COLS),
        Math.floor((y / size.height) * ROWS),
      );
      points++;
      if (drawnSea === sea) agree++;
    }
  }
  return agree / points;
}

/** The share of the outlines' points between 65 degrees north and south that lie within two chart cells of a real shore. */
function onShore(plan: SketchPlan, size: (typeof SKETCHES)[number]): number {
  const points = plan.coast
    .flat()
    .filter(([, y]) => Math.abs(90 - (y / size.height) * 180) <= 65);
  const near = points.filter(([x, y]) => {
    const cx = Math.floor((x / size.width) * COLS);
    const cy = Math.floor((y / size.height) * ROWS);
    const around = [-2, -1, 0, 1, 2].flatMap((j) =>
      [-2, -1, 0, 1, 2].map((i) => isSea(cx + i, cy + j)),
    );
    return around.includes(true) && around.includes(false);
  });
  return near.length / points.length;
}

/** How far a point is from the nearest outline, in pixels. */
function toCoast(plan: SketchPlan, [x, y]: readonly [number, number]): number {
  let nearest = Number.POSITIVE_INFINITY;
  for (const line of plan.coast) {
    for (let i = 1; i < line.length; i++) {
      const [ax, ay] = line[i - 1];
      const dx = line[i][0] - ax;
      const dy = line[i][1] - ay;
      const along = ((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy || 1);
      const t = Math.min(1, Math.max(0, along));
      nearest = Math.min(nearest, Math.hypot(x - ax - dx * t, y - ay - dy * t));
    }
  }
  return nearest;
}

/** The ends of the first hatching pass that are not at the edge of the map. */
function hatchEnds(plan: SketchPlan, size: { width: number; height: number }) {
  return plan.hatch
    .filter(([a, b]) => b[1] > a[1])
    .flat()
    .filter(
      ([x, y]) =>
        Math.min(x, y, size.width - x, size.height - y) >
        (size.width / 160) * 2,
    );
}

describe.each(SKETCHES)("the $name sketch of a body with an ocean", (size) => {
  it("has its land and sea where the map has them, where the sea is shaded by depth and the forest is as dark", () => {
    const plan = sketch(HOME, size, true);
    expect(agreement(plan, size)).toBeGreaterThanOrEqual(0.95);
    expect(onShore(plan, size)).toBeGreaterThanOrEqual(0.95);
  });

  it("has them there where the sea is not blue and is lighter than the land", () => {
    const plan = sketch(LILAC, size, true);
    expect(agreement(plan, size)).toBeGreaterThanOrEqual(0.95);
  });

  it("ends its hatching only where it draws a coast", () => {
    const plan = sketch(HOME, size, true);
    const cell = size.width / (160 * size.fineness);
    const bare = hatchEnds(plan, size).filter(
      (end) => toCoast(plan, end) > 6 + cell * 2,
    );
    expect(bare).toEqual([]);
  });

  it("cannot place them by lightness alone", () => {
    expect(agreement(sketch(HOME, size, false), size)).toBeLessThan(0.9);
  });

  it("leaves the ice caps clear of hatching", () => {
    for (const [a, b] of sketch(HOME, size, true).hatch) {
      for (const [, y] of [a, b]) {
        expect(Math.abs(90 - (y / size.height) * 180)).toBeLessThan(80);
      }
    }
  });
});

describe("islands and lakes on an ocean body", () => {
  const size = { width: 4096, height: 2048 };
  const COLUMNS = 1280;
  /** Open sea to the west and land to the east, with a square patch of the other in each. */
  const planWith = (cells: number) => {
    const field = new Float32Array(COLUMNS * 640);
    for (let i = 0; i < field.length; i++) {
      const x = i % COLUMNS;
      const y = Math.floor(i / COLUMNS);
      const land = x >= COLUMNS / 2;
      const inRow = y >= 300 && y < 300 + cells;
      const inPatch =
        inRow && x % (COLUMNS / 2) >= 300 && x % (COLUMNS / 2) < 300 + cells;
      field[i] = land !== inPatch ? 1 : 0;
    }
    return planSketch(field, size.width, size.height, 1, {
      fineness: 8,
      hatchSpacing: 5,
      landShare: true,
    });
  };
  const strokesIn = (plan: SketchPlan, east: boolean) =>
    plan.hatch.filter(([a]) => a[0] >= size.width / 2 + 40 === east);

  it("outlines one large enough to show, and leaves it out of the hatching or puts it in", () => {
    const plan = planWith(10);
    expect(plan.coast).toHaveLength(3);
    expect(strokesIn(plan, true).length).toBeGreaterThan(0);
    const inIsland = hatchEnds(plan, size).filter(([x]) => x < 1200);
    expect(inIsland.length).toBeGreaterThan(0);
  });

  it("leaves a smaller one out of the outline and the hatching alike", () => {
    const plan = planWith(5);
    expect(plan.coast).toHaveLength(1);
    expect(strokesIn(plan, true)).toEqual([]);
    expect(hatchEnds(plan, size).filter(([x]) => x < 1200)).toEqual([]);
  });
});

describe("the grid a sketch is planned from", () => {
  const grid = (paints: Paints, hasOcean: boolean) =>
    finish(sketchFieldSteps(paint(paints), 160, 80, { fineness: 1, hasOcean }));

  it("is the texture's lightness for a body with no ocean", () => {
    expect(grid(HOME, false).landShare).toBe(false);
  });

  it("falls back to lightness where no flat colour is large enough to be a sea", () => {
    const grained = (cols: number, rows: number) => {
      const px = new Uint8ClampedArray(cols * rows * 4);
      for (let i = 0; i < px.length; i++) px[i] = 40 + ((i * 7919) % 97);
      return px;
    };
    const read = finish(
      sketchFieldSteps(grained, 160, 80, { fineness: 1, hasOcean: true }),
    );
    expect(read.landShare).toBe(false);
  });

  it("is all sea for a body with no dry land", () => {
    const water = (cols: number, rows: number) => {
      const px = new Uint8ClampedArray(cols * rows * 4);
      for (let i = 0; i < px.length; i += 4) px.set([12, 30, 54, 255], i);
      return px;
    };
    const { field, landShare } = finish(
      sketchFieldSteps(water, 160, 80, { fineness: 1, hasOcean: true }),
    );
    expect(landShare).toBe(true);
    expect(field.every((v) => v === 0)).toBe(true);
  });
});
