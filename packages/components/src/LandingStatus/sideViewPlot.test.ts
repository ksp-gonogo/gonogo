import type { PlotEntry, PlotLayer } from "@ksp-gonogo/sitrep-sdk";
import { describe, expect, it } from "vitest";
import { rigFixture } from "../test/replayRig";
import { SIDE_VIEW_CELLS, SIDE_VIEW_TILT_DEG, sideView } from "./sideView";
import { type SideViewInputs, sideViewBuilder } from "./sideViewPlot";
import { touchdownScene, VEIL_EMPTY, type Vec3 } from "./vesselView";

/**
 * The side view over ground a real flight surveyed: the terrain grids the recorded crash from a 6 km orbit carried, with the craft set where each case needs it.
 * What is hidden is worked out again here from the grid alone, by walking the line from the craft in fine steps, so the plot is never checked against its own sight lines.
 */

interface Survey {
  siteHeights: number[];
  siteHeightsSize: number;
  siteHeightsExtentMeters: number;
}

function isSurvey(payload: unknown): payload is Survey {
  return (
    typeof payload === "object" &&
    payload !== null &&
    "siteHeights" in payload &&
    Array.isArray(payload.siteHeights) &&
    "siteHeightsSize" in payload &&
    "siteHeightsExtentMeters" in payload
  );
}

const SURVEYS: readonly Survey[] = rigFixture(
  "landing-crashfall",
).frames.flatMap((raw) => {
  const frame: unknown = JSON.parse(raw);
  return typeof frame === "object" &&
    frame !== null &&
    "payload" in frame &&
    isSurvey(frame.payload)
    ? [frame.payload]
    : [];
});

/** The widest survey of the flight: 4.6 km of crater ground. */
const [GROUND] = SURVEYS;
const SIZE = GROUND.siteHeightsSize;
const EXTENT = GROUND.siteHeightsExtentMeters;

/** The surveyed height at a point, metres east and north of the site, read between the four samples about it; null outside them. */
function heightAt(east: number, north: number): number | null {
  const col = ((east + EXTENT / 2) * SIZE) / EXTENT - 0.5;
  const row = ((EXTENT / 2 - north) * SIZE) / EXTENT - 0.5;
  const [c, r] = [Math.floor(col), Math.floor(row)];
  if (c < 0 || r < 0 || c >= SIZE - 1 || r >= SIZE - 1) return null;
  const h = (i: number, j: number) => GROUND.siteHeights[j * SIZE + i];
  const top = h(c, r) + (h(c + 1, r) - h(c, r)) * (col - c);
  const foot = h(c, r + 1) + (h(c + 1, r + 1) - h(c, r + 1)) * (col - c);
  return top + (foot - top) * (row - r);
}

/** How far the ground stands over the line from the craft to a point at its highest, metres: negative where nothing reaches the line. */
function standsOver(eye: Vec3, p: Vec3): number {
  let most = Number.NEGATIVE_INFINITY;
  const steps = 800;
  for (let i = 1; i < steps; i++) {
    const t = i / steps;
    const ground = heightAt(
      eye[0] + (p[0] - eye[0]) * t,
      eye[1] + (p[1] - eye[1]) * t,
    );
    if (ground != null)
      most = Math.max(most, ground - (eye[2] + (p[2] - eye[2]) * t));
  }
  return most;
}

const SITE = heightAt(0, 0) ?? Number.NaN;
const DRIFT = EXTENT * 0.35;
const SHALLOW = DRIFT * Math.tan((12 * Math.PI) / 180);

/** The surveyed ground under the line through the site along a bearing, from one side of the survey to the other. */
function sectionAlong(bearingDeg: number): Vec3[] {
  const bearing = (bearingDeg * Math.PI) / 180;
  return Array.from({ length: 2000 }, (_, i): Vec3[] => {
    const s = (i / 1999 - 0.5) * EXTENT * 1.5;
    const east = s * Math.sin(bearing);
    const north = s * Math.cos(bearing);
    const up = heightAt(east, north);
    return up == null ? [] : [[east, north, up]];
  }).flat();
}

const craftAlong = (bearingDeg: number): Vec3 => [
  -DRIFT * Math.sin((bearingDeg * Math.PI) / 180),
  -DRIFT * Math.cos((bearingDeg * Math.PI) / 180),
  SITE + SHALLOW,
];

/** The bearing over the survey whose ground line is most evenly part hidden from the craft and part seen. */
const HEADING = Array.from({ length: 36 }, (_, i) => i * 10)
  .filter((bearing) => {
    const [east, north, up] = craftAlong(bearing);
    return up > (heightAt(east, north) ?? Number.POSITIVE_INFINITY) + 5;
  })
  .map((bearing) => {
    const over = sectionAlong(bearing).map((p) =>
      standsOver(craftAlong(bearing), p),
    );
    const hidden = over.filter((h) => h > 1).length;
    const seen = over.filter((h) => h < -1).length;
    return { bearing, mixed: Math.min(hidden, seen) };
  })
  .reduce((best, b) => (b.mixed > best.mixed ? b : best)).bearing;

/** A craft coming in over the survey at a shallow angle, flying the way `driftBearingDeg` points. */
function inputs(over: Partial<SideViewInputs> = {}): SideViewInputs {
  const aglMeters = over.aglMeters ?? SHALLOW;
  return {
    ...GROUND,
    driftMeters: DRIFT,
    driftBearingDeg: HEADING,
    altitudeAsl: SITE + aglMeters,
    siteElevation: SITE,
    aglMeters,
    zoneRadiusMeters: 40,
    slope: null,
    biome: null,
    hasAtmosphere: false,
    hasOcean: false,
    verticalSpeed: 30,
    horizontalSpeed: 60,
    burnAccel: null,
    vesselMarkState: "current",
    ...over,
  };
}

function built(plot: PlotEntry | null): PlotEntry & {
  frame: NonNullable<PlotEntry["frame"]>;
} {
  if (!plot?.frame) throw new Error("expected a side view");
  return { ...plot, frame: plot.frame };
}

const layer = (plot: PlotEntry | null, id: string): PlotLayer => {
  const found = built(plot).layers.find((l) => l.id === id);
  if (!found) throw new Error(`no ${id} layer`);
  return found;
};

const pointsOf = (l: PlotLayer) =>
  l.kind === "series" ? (l.points ?? []).map(({ x, y }) => [+x, +y]) : [];

const craftOf = (plot: PlotEntry | null) => {
  const mark = layer(plot, "vessel");
  if (mark.kind !== "marker") throw new Error("the vessel is not a marker");
  return mark.at;
};

/** Every ground point of a fine lattice over the survey. */
const LATTICE: Vec3[] = Array.from({ length: 140 * 140 }, (_, i): Vec3[] => {
  const east = ((i % 140) / 139 - 0.5) * EXTENT;
  const north = (Math.floor(i / 140) / 139 - 0.5) * EXTENT;
  const up = heightAt(east, north);
  return up == null ? [] : [[east, north, up]];
}).flat();

describe("the ground on the side view", () => {
  const scene = touchdownScene(inputs());
  if (!scene) throw new Error("expected a scene");
  const view = sideView(scene, HEADING);
  if (!view) throw new Error("expected a side view");
  const n = SIDE_VIEW_CELLS;
  const cell = (view.frame.y1 - view.frame.y0) / n;
  const veilAt = (col: number, row: number) =>
    view.halves[col < n ? 0 : 1].veil[row * n + (col % n)];
  const cellOf = (p: Vec3) => {
    const at = view.project(p);
    return [
      Math.floor((+at.x - view.frame.x0) / cell),
      Math.floor((+at.y - view.frame.y0) / cell),
    ];
  };
  const onPicture = ([col, row]: number[]) =>
    col > 0 && row > 0 && col < 2 * n - 1 && row < n - 1;
  const seen = LATTICE.filter((p) => standsOver(scene.eye, p) < -0.5);
  const near = ([col, row]: number[]) =>
    [-1, 0, 1].flatMap((dy) =>
      [-1, 0, 1].map((dx) => [col + dx, row + dy] as const),
    );

  it("is of ground with both kinds in it, or the cases under it prove nothing", () => {
    expect(seen.length).toBeGreaterThan(LATTICE.length * 0.2);
    expect(seen.length).toBeLessThan(LATTICE.length * 0.9);
  });

  it("shows something wherever ground the craft can see lands on it", () => {
    const shown = seen.map(cellOf).filter(onPicture);
    expect(shown.length).toBeGreaterThan(1000);
    const bare = shown.filter((at) =>
      near(at).every(([c, r]) => veilAt(c, r) === VEIL_EMPTY),
    );
    expect(bare).toEqual([]);
  });

  it("leaves a cell empty unless ground the craft can see is there", () => {
    const reached = new Set(
      LATTICE.filter((p) => standsOver(scene.eye, p) < 1)
        .map(cellOf)
        .flatMap(near)
        .map(([c, r]) => `${c},${r}`),
    );
    const cells = Array.from({ length: 2 * n * n }, (_, i) => [
      i % (2 * n),
      Math.floor(i / (2 * n)),
    ]);
    const filled = cells.filter(([c, r]) => veilAt(c, r) !== VEIL_EMPTY);
    const wrong = filled
      .map(([c, r]) => `${c},${r}`)
      .filter((at) => !reached.has(at));
    expect(wrong).toEqual([]);
    expect(cells.length - filled.length).toBeGreaterThan(100);
  });

  it("keeps most of the craft's height over the site, so it can be read off the picture", () => {
    const foot = view.project([scene.eye[0], scene.eye[1], scene.siteGround]);
    const share = -foot.y / SHALLOW;
    expect(share).toBeGreaterThan(0.6);
    expect(share).toBeLessThan(Math.cos((SIDE_VIEW_TILT_DEG * Math.PI) / 180));
  });
});

describe("the line of ground under the path", () => {
  const plot = sideViewBuilder()(inputs());
  const runs = built(plot).layers.filter((l) => l.id.startsWith("skyline"));
  const scene = touchdownScene(inputs());
  const view = scene && sideView(scene, HEADING);
  const section = sectionAlong(HEADING);

  /** Whether the run of the line drawn over a place along the picture is dashed. */
  const dashedAt = (x: number) =>
    runs
      .filter((l) => {
        const xs = pointsOf(l).map((p) => p[0]);
        return Math.min(...xs) <= x && x <= Math.max(...xs);
      })
      .map((l) => l.kind === "series" && l.dashed === true);

  it("is dashed where the ground is hidden from the craft and whole where it is not", () => {
    if (!scene || !view) throw new Error("expected a side view");
    const wrong: number[] = [];
    const counted = { hidden: 0, seen: 0 };
    for (const p of section) {
      const over = standsOver(scene.eye, p);
      // A metre either side of grazing is neither.
      if (Math.abs(over) < 1) continue;
      const hidden = over > 0;
      counted[hidden ? "hidden" : "seen"]++;
      const drawn = dashedAt(+view.project(p).x);
      if (!drawn.includes(hidden)) wrong.push(+view.project(p).x);
    }
    expect(counted.hidden).toBeGreaterThan(50);
    expect(counted.seen).toBeGreaterThan(50);
    // A change of kind falls between two samples of the line.
    expect(wrong.length).toBeLessThan(section.length * 0.01);
  });

  it("runs unbroken from one side of the survey to the other", () => {
    const ordered = runs.map(pointsOf).sort((a, b) => a[0][0] - b[0][0]);
    expect(ordered.length).toBeGreaterThan(1);
    for (let i = 1; i < ordered.length; i++)
      expect(ordered[i][0]).toEqual(ordered[i - 1].at(-1));
  });
});

describe("a craft with no direction to look along", () => {
  const overhead = (over: Partial<SideViewInputs>) =>
    inputs({ aglMeters: 600, driftMeters: 0, driftBearingDeg: 90, ...over });

  it("draws one straight over the site from the start", () => {
    const plot = built(sideViewBuilder()(overhead({})));
    for (const edge of [...plot.frame.xDomain, ...plot.frame.yDomain])
      expect(Number.isFinite(Number(edge))).toBe(true);
    for (const l of plot.layers)
      for (const [x, y] of pointsOf(l))
        expect([Number.isFinite(x), Number.isFinite(y)]).toEqual([true, true]);
  });

  it("keeps looking the way it was while the bearing to the site swings about under it", () => {
    const build = sideViewBuilder();
    const first = built(
      build(
        inputs({ aglMeters: 700, driftMeters: 200, driftBearingDeg: HEADING }),
      ),
    );
    const titles = [12, 205, 91, 300, 158].map(
      (driftBearingDeg, i) =>
        built(
          build(
            overhead({
              driftMeters: 2,
              driftBearingDeg,
              aglMeters: 600 - i * 80,
            }),
          ),
        ).title,
    );
    expect(new Set([first.title, ...titles]).size).toBe(1);
  });

  it("turns with the craft again once it is away from the site", () => {
    const build = sideViewBuilder();
    const first = built(build(inputs({ driftBearingDeg: HEADING })));
    expect(
      built(build(inputs({ driftBearingDeg: HEADING + 40 }))).title,
    ).not.toBe(first.title);
  });
});

describe("what a redraw works out again", () => {
  const terrain = (plot: PlotEntry | null) => {
    const l = layer(plot, "terrain");
    if (l.kind !== "relief") throw new Error("the terrain is not a relief");
    return l.values;
  };

  it("keeps the ground and the picture while the craft stands still, whatever else is read", () => {
    const build = sideViewBuilder();
    const first = build(inputs());
    const again = build(
      inputs({
        siteHeights: [...GROUND.siteHeights],
        verticalSpeed: 5,
        vesselMarkState: "held",
      }),
    );
    expect(terrain(again)).toBe(terrain(first));
    expect(built(again).frame).toEqual(built(first).frame);
    expect(layer(again, "velocity")).not.toEqual(layer(first, "velocity"));
  });

  it("moves the craft by less than a cell without working out the ground, and draws it where it is", () => {
    const build = sideViewBuilder();
    const first = build(inputs());
    const fallen = build(inputs({ aglMeters: SHALLOW - 2 }));
    expect(terrain(fallen)).toBe(terrain(first));
    expect(+craftOf(fallen).y - +craftOf(first).y).toBeCloseTo(
      -2 * Math.cos((SIDE_VIEW_TILT_DEG * Math.PI) / 180),
      1,
    );
  });

  it("works the ground out again once the craft has moved far enough to show, and when the survey changes", () => {
    const build = sideViewBuilder();
    const first = build(inputs());
    const lower = build(inputs({ aglMeters: SHALLOW * 0.8 }));
    expect(terrain(lower)).not.toBe(terrain(first));
    const raised = build(
      inputs({
        aglMeters: SHALLOW * 0.8,
        siteHeights: GROUND.siteHeights.map((h, i) => (i === 0 ? h + 1 : h)),
      }),
    );
    expect(terrain(raised)).not.toBe(terrain(lower));
  });
});

describe("when there is no side view", () => {
  it.each<[string, Partial<SideViewInputs>]>([
    ["no survey about the site", { siteHeights: null }],
    ["no predicted landing", { driftMeters: null, driftBearingDeg: null }],
    ["no height over the ground", { aglMeters: null }],
    ["a crash", { impact: { distanceMeters: 20, bearingDeg: 340 } }],
    [
      "a craft high in an atmosphere",
      { hasAtmosphere: true, aglMeters: 60_000 },
    ],
    [
      "a site on the sea",
      {
        hasOcean: true,
        siteHeights: GROUND.siteHeights.map((h) => h - SITE - 50),
      },
    ],
  ])("draws none for %s", (_, over) => {
    expect(sideViewBuilder()({ ...inputs(), ...over })).toBeNull();
  });
});
