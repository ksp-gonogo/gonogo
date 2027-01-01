import {
  DashboardItemContext,
  PerfBudget,
  registerStockBodies,
} from "@ksp-gonogo/core";
import type { PlotEntry, PlotLayer } from "@ksp-gonogo/sitrep-sdk";
import { act, render } from "@ksp-gonogo/test-utils";
import { describe, expect, it } from "vitest";
import {
  EXTENT,
  GROUND,
  heightAt,
  inTheCircle,
  latticeWithin,
  standsOver,
} from "../test/craterSurvey";
import { rigFixture, startRigReplay } from "../test/replayRig";
import {
  installSizedResizeObserver,
  WidgetContributions,
} from "../test/widgetDomSnapshot";
import farSiteBurn from "./__fixtures__/recorded/far-site-mun-burn.json";
import { LandingStatusComponent } from "./index";
import { SIDE_VIEW_CELLS, sideView } from "./sideView";
import { sideViewBuilder } from "./sideViewPlot";
import type { TouchdownInputs } from "./touchdownInputs";
import { buildTouchdownReticlePlot } from "./touchdownReticlePlot";
import {
  touchdownScene,
  VEIL_EMPTY,
  VEIL_NONE,
  type Vec3,
  viewFovDegrees,
} from "./vesselView";
import { buildVesselViewPlot } from "./vesselViewPlot";

/**
 * What the craft sees of the ground is a circle in its own view, and the same ground in every plot: whatever lies outside the circle or behind a hill is drawn in none of them.
 */

const DEG = Math.PI / 180;
type Relief = Extract<PlotLayer, { kind: "relief" }>;

const reliefOf = (plot: PlotEntry | null): Relief => {
  const found = plot?.layers.find((l) => l.id === "terrain");
  if (found?.kind !== "relief") throw new Error("expected the ground");
  return found;
};
const seriesOf = (plot: PlotEntry | null, id: string) =>
  (plot?.layers ?? []).flatMap((l) =>
    l.kind === "series" && (l.id === id || l.id.startsWith(`${id}-`))
      ? [(l.points ?? []).map((p) => [+p.x, +p.y])]
      : [],
  );

/** Every cell of a relief: its centre in the plot's own units and whether it shows ground. */
function cellsOf(r: Relief) {
  const { bounds: b, size: n } = r;
  return Array.from({ length: n * n }, (_, i) => ({
    x: +b.x0 + (((i % n) + 0.5) / n) * (+b.x1 - +b.x0),
    y: +b.y0 + ((Math.floor(i / n) + 0.5) / n) * (+b.y1 - +b.y0),
    state: r.veil?.[i] ?? VEIL_NONE,
  }));
}
const shownIn = (r: Relief) => cellsOf(r).filter((c) => c.state !== VEIL_EMPTY);

function inputsAt(
  drift: number,
  height: number,
  ground: Partial<TouchdownInputs>,
): TouchdownInputs {
  return {
    driftMeters: drift,
    driftBearingDeg: 90,
    siteElevation: 0,
    altitudeAsl: height,
    aglMeters: height,
    zoneRadiusMeters: 20,
    slope: null,
    biome: null,
    hasAtmosphere: false,
    hasOcean: false,
    ...ground,
  };
}

/** A grid whose height is a function of east and north of the site. */
function grid(half: number, heightOf: (x: number, y: number) => number) {
  const size = 24;
  const cell = (2 * half) / size;
  return {
    siteHeights: Array.from({ length: size * size }, (_, i) =>
      heightOf(
        -half + ((i % size) + 0.5) * cell,
        half - (Math.floor(i / size) + 0.5) * cell,
      ),
    ),
    siteHeightsSize: size,
    siteHeightsExtentMeters: 2 * half,
  };
}
const plain = (half: number) => grid(half, () => 0);
const spread = (values: number[]) => Math.max(...values) - Math.min(...values);

describe("the view from the craft", () => {
  it("is a circle: ground fills it straight down, and nothing is drawn outside it", () => {
    const terrain = reliefOf(buildVesselViewPlot(inputsAt(0, 500, plain(900))));
    for (const c of cellsOf(terrain)) {
      expect(c.state).toBe(Math.hypot(c.x, c.y) <= 1 ? VEIL_NONE : VEIL_EMPTY);
    }
  });

  it("ends every line at the circle", () => {
    const plot = buildVesselViewPlot({
      ...inputsAt(700, 500, plain(1500)),
      zoneRadiusMeters: 600,
      horizonAngles: Array.from({ length: 72 }, () => -3),
    });
    const points = (plot?.layers ?? []).flatMap((l) =>
      l.kind === "series" ? (l.points ?? []).map((p) => [+p.x, +p.y]) : [],
    );
    expect(points.length).toBeGreaterThan(100);
    for (const [x, y] of points) {
      expect(Math.hypot(x, y)).toBeLessThanOrEqual(1 + 1e-6);
    }
    // The track runs on past the circle's foot, so it reaches the circle itself rather than stopping a step short.
    const track = seriesOf(plot, "drift").flat();
    expect(Math.max(...track.map(([x, y]) => Math.hypot(x, y)))).toBeCloseTo(
      1,
      6,
    );
  });

  it("leaves the sky and the ground nobody surveyed empty", () => {
    const terrain = reliefOf(
      buildVesselViewPlot(inputsAt(2000, 300, plain(3000))),
    );
    const states = new Set(cellsOf(terrain).map((c) => c.state));
    expect([...states].sort()).toEqual([VEIL_NONE, VEIL_EMPTY]);
    const top = cellsOf(terrain).filter((c) => c.y > 0.6);
    expect(top.every((c) => c.state === VEIL_EMPTY)).toBe(true);
  });
});

describe("the edge of the view from the craft", () => {
  const edgeOf = (inputs: TouchdownInputs) =>
    seriesOf(buildVesselViewPlot(inputs), "frame");
  const onGround = (inputs: TouchdownInputs) => {
    const scene = touchdownScene(inputs);
    if (!scene) throw new Error("expected a view");
    return ([x, y]: number[]) => scene.meets(scene.camera.ray(x, y)) != null;
  };

  it.each([
    ["over surveyed ground", plain(900)],
    ["with no survey", {}],
  ])("is a whole circle, closed, looking straight down %s", (_, ground) => {
    const edge = edgeOf(inputsAt(0, 500, ground));
    expect(edge).toHaveLength(1);
    expect(edge[0][0]).toEqual(edge[0].at(-1));
    for (const [x, y] of edge[0]) expect(Math.hypot(x, y)).toBeCloseTo(1, 9);
  });

  it.each([
    ["over surveyed ground", plain(3000)],
    ["with no survey", {}],
  ])("is open at the top where the circle looks past the ground %s", (_, ground) => {
    const inputs = inputsAt(2000, 300, ground);
    const edge = edgeOf(inputs);
    const meets = onGround(inputs);
    expect(edge).toHaveLength(1);
    expect(edge[0].every(meets)).toBe(true);
    // Nothing closes it: its two ends stand apart, one on each side of the sky.
    const [first, last] = [edge[0][0], edge[0].at(-1) ?? []];
    expect(Math.hypot(first[0] - last[0], first[1] - last[1])).toBeGreaterThan(
      0.5,
    );
    // And it runs right up to where the ground ends.
    const turns = Array.from({ length: 720 }, (_, i) => (i / 360) * Math.PI);
    for (const a of turns) {
      const p = [Math.cos(a), Math.sin(a)];
      const nearest = Math.min(
        ...edge[0].map(([x, y]) => Math.hypot(x - p[0], y - p[1])),
      );
      if (meets(p)) expect(nearest).toBeLessThan(0.04);
    }
  });

  it("breaks where the map's edge breaks, run for run", () => {
    const ridge = grid(1200, (x) => (Math.abs(x + 60) < 90 ? 160 : 0));
    for (const inputs of [
      inputsAt(500, 320, ridge),
      inputsAt(2000, 300, plain(3000)),
      inputsAt(0, 500, plain(900)),
    ]) {
      const map = seriesOf(buildTouchdownReticlePlot(inputs), "frame");
      expect(edgeOf(inputs).map((run) => run.length)).toEqual(
        map.map((run) => run.length),
      );
    }
  });
});

describe("the ground the circle falls on, from above", () => {
  const extentOf = (drift: number, height: number, half: number) => {
    const plot = buildTouchdownReticlePlot(
      inputsAt(drift, height, plain(half)),
    );
    const shown = shownIn(reliefOf(plot));
    const edge = seriesOf(plot, "frame");
    return { plot, shown, edge };
  };

  it("is a circle of the size the view opens to, straight down on a plain", () => {
    const { shown, edge } = extentOf(0, 500, 900);
    const radius = 500 * Math.tan((viewFovDegrees(500) * DEG) / 2);
    expect(edge.length).toBe(1);
    for (const [x, y] of edge[0]) {
      expect(Math.hypot(x, y) / radius).toBeCloseTo(1, 1);
    }
    expect(edge[0][0]).toEqual(edge[0].at(-1));
    for (const c of shown) expect(Math.hypot(c.x, c.y)).toBeLessThan(radius);
  });

  it("is an egg along the way of a slanting descent, longer and wider far off", () => {
    const { edge } = extentOf(600, 600, 1800);
    const ring = edge.flat();
    const ys = ring.map(([, y]) => y);
    expect(spread(ys)).toBeGreaterThan(1.3 * spread(ring.map(([x]) => x)));
    // Widest beyond its middle: the far end is the blunt one.
    const widest = ring.reduce((a, p) =>
      Math.abs(p[0]) > Math.abs(a[0]) ? p : a,
    );
    expect(widest[1]).toBeGreaterThan((Math.min(...ys) + Math.max(...ys)) / 2);
  });

  it("breaks its edge where a ridge cuts the view off", () => {
    const ridge = grid(1200, (x) => (Math.abs(x + 60) < 90 ? 160 : 0));
    const plot = buildTouchdownReticlePlot(inputsAt(500, 320, ridge));
    expect(seriesOf(plot, "frame").length).toBeGreaterThan(1);
    // No stretch of the edge jumps from the ridge to the ground beyond it.
    const all = seriesOf(plot, "frame");
    const across = spread(all.flat().map(([, y]) => y));
    for (const run of all) {
      for (let i = 1; i < run.length; i++) {
        expect(
          Math.hypot(run[i][0] - run[i - 1][0], run[i][1] - run[i - 1][1]),
        ).toBeLessThan(across / 8);
      }
    }
  });

  it("keeps the craft, the site, the ring and the track where no ground is drawn under them", () => {
    const { plot, shown } = extentOf(600, 600, 1800);
    const craft = plot?.layers.find((l) => l.id === "vessel");
    if (craft?.kind !== "marker") throw new Error("expected the craft");
    const nearest = Math.min(
      ...shown.map((c) => Math.hypot(c.x - +craft.at.x, c.y - +craft.at.y)),
    );
    expect(nearest).toBeGreaterThan(50);
    for (const id of ["site", "landing-zone", "drift"]) {
      expect(plot?.layers.some((l) => l.id === id)).toBe(true);
    }
  });

  it("marks the ground with dots only where it is drawn", () => {
    const inputs = inputsAt(600, 600, plain(1800));
    const plot = buildTouchdownReticlePlot(inputs);
    const scene = touchdownScene(inputs);
    const dots = seriesOf(plot, "lattice-dots").flat();
    const [edge] = seriesOf(plot, "frame");
    const box = [0, 1].map((a) => edge.map((p) => p[a]));
    expect(scene && dots.length).toBeGreaterThan(5);
    for (const [x, y] of dots) {
      expect(x).toBeGreaterThanOrEqual(Math.min(...box[0]));
      expect(x).toBeLessThanOrEqual(Math.max(...box[0]));
      expect(y).toBeGreaterThanOrEqual(Math.min(...box[1]));
      expect(y).toBeLessThanOrEqual(Math.max(...box[1]));
    }
  });

  it("still shows ground of one colour with the craft standing on it", () => {
    for (const [height, sunk] of [
      [0, 0],
      [1, 0],
      // The survey is read between samples, so it can put the ground a little over a craft standing on it.
      [1, 3],
    ]) {
      const inputs = {
        ...inputsAt(0, height, plain(77)),
        altitudeAsl: height - sunk,
      };
      for (const plot of [
        buildVesselViewPlot(inputs),
        buildTouchdownReticlePlot(inputs),
      ]) {
        expect(
          shownIn(reliefOf(plot)).length,
          `${height} ${sunk}`,
        ).toBeGreaterThan(0);
      }
    }
  });
});

describe("the three plots of one moment", () => {
  const site = heightAt(0, 0) ?? Number.NaN;
  const cases = [
    { name: "straight down", drift: 0, height: 1500 },
    { name: "at 45 degrees", drift: 1000, height: 1000 },
    {
      name: "shallow, over the crater's rim",
      drift: EXTENT * 0.35,
      height: 340,
    },
    { name: "low", drift: 120, height: 150 },
  ];

  it.each(cases)("show the same ground, and only what the craft sees: $name", ({
    drift,
    height,
  }) => {
    const inputs = {
      ...inputsAt(drift, height, GROUND),
      siteElevation: site,
      altitudeAsl: site + height,
    };
    const scene = touchdownScene(inputs);
    const side = scene && sideView(scene, 90);
    if (!scene || !side) throw new Error("expected a scene");
    const view = reliefOf(buildVesselViewPlot(inputs));
    const map = buildTouchdownReticlePlot(inputs);
    const ground = reliefOf(map);
    const at = map?.layers.find((l) => l.id === "site");
    if (at?.kind !== "marker") throw new Error("expected the site");
    const [su, sv] = [+at.at.x, +at.at.y];

    /** Whether a cell about a place of a picture shows ground, with its neighbours: `any` or `all` of them. */
    const around = (
      col: number,
      row: number,
      wide: number,
      high: number,
      stateAt: (c: number, r: number) => number,
    ) => {
      if (col < 1 || row < 1 || col > wide - 2 || row > high - 2) return null;
      const states = [-1, 0, 1].flatMap((dy) =>
        [-1, 0, 1].map((dx) => stateAt(col + dx, row + dy) !== VEIL_EMPTY),
      );
      return { any: states.includes(true), all: !states.includes(false) };
    };
    const inRelief = (r: Relief, x: number, y: number) => {
      const { bounds: b, size: n } = r;
      const col = Math.floor(((x - +b.x0) / (+b.x1 - +b.x0)) * n);
      const row = Math.floor(((y - +b.y0) / (+b.y1 - +b.y0)) * n);
      return around(col, row, n, n, (c, q) => r.veil?.[q * n + c] ?? 0);
    };
    const n = SIDE_VIEW_CELLS;
    const cell = (side.frame.y1 - side.frame.y0) / n;
    const places: Record<string, (p: Vec3) => ReturnType<typeof around>> = {
      view: (p) => {
        const s = scene.camera.project(p);
        return s && inRelief(view, s.x, s.y);
      },
      // East is up the map: the craft heads east.
      map: (p) => inRelief(ground, su - p[1], sv + p[0]),
      side: (p) => {
        const s = side.project(p);
        return side.clear(p)
          ? around(
              Math.floor((+s.x - side.frame.x0) / cell),
              Math.floor((+s.y - side.frame.y0) / cell),
              2 * n,
              n,
              (c, r) => side.halves[c < n ? 0 : 1].veil[r * n + (c % n)],
            )
          : null;
      },
    };
    // The line to a point comes down on it, so its last step is always close to the ground: by about the height over the number of steps.
    const clearBy = height / 2000;
    const truly = (p: Vec3) =>
      standsOver(scene.eye, p) < -clearBy &&
      inTheCircle(scene.eye, height, p, -0.02);
    const never = (p: Vec3) =>
      standsOver(scene.eye, p) > 3 || !inTheCircle(scene.eye, height, p, 0.05);
    const lattice = latticeWithin(Math.min(EXTENT / 2, 2 * height));
    const seen = lattice.filter(truly);
    const unseen = lattice.filter(never);
    expect(seen.length).toBeGreaterThan(20);
    expect(unseen.length).toBeGreaterThan(20);
    for (const [name, place] of Object.entries(places)) {
      const bare = seen.filter((p) => place(p)?.any === false);
      expect(bare.length, `${name}: seen ground left out`).toBe(0);
    }
    // Only the map keeps ground nobody sees apart from ground in front of it.
    const wrong = unseen.filter((p) => places.map(p)?.all === true);
    expect(wrong.length, "map: unseen ground drawn").toBeLessThanOrEqual(
      unseen.length * 0.002,
    );
  });
});

describe("ground past the body's horizon", () => {
  // A recorded Mun burn a few degrees down: 43 km from its site, which is past the horizon, and then 16 km from it, which is not.
  const [far, near] = farSiteBurn.map(
    (moment): TouchdownInputs => ({ ...inputsAt(0, 0, {}), ...moment }),
  );
  /** As far as the craft could see to a point this high, were everything between as low as the lowest ground surveyed: a sphere's own geometry. */
  const sightTo = (inputs: TouchdownInputs, elevation: number) => {
    const sea = (inputs.bodyRadiusMeters ?? 0) + lowestOf(inputs);
    const arc = (over: number) => sea * Math.acos(sea / (sea + over));
    return (
      arc((inputs.altitudeAsl ?? 0) - lowestOf(inputs)) +
      arc(elevation - lowestOf(inputs))
    );
  };
  const lowestOf = (inputs: TouchdownInputs) =>
    Math.min(
      (inputs.altitudeAsl ?? 0) - (inputs.aglMeters ?? 0),
      ...(inputs.siteHeights ?? []),
    );
  const pointsOf = (inputs: TouchdownInputs) => {
    const scene = touchdownScene(inputs);
    if (!scene?.field) throw new Error("expected a surveyed scene");
    const { field, groundAt, eye } = scene;
    const reach = field.bounds.x1 * 0.95;
    const points = Array.from({ length: 80 * 80 }, (_, i) =>
      groundAt(
        (((i % 80) + 0.5) / 40 - 1) * reach,
        ((Math.floor(i / 80) + 0.5) / 40 - 1) * reach,
      ),
    );
    const beyond = (p: Vec3) =>
      Math.hypot(p[0] - eye[0], p[1] - eye[1]) >
      1.02 * sightTo(inputs, field.elevationAt(p[0], p[1]) ?? 0);
    return { scene, points, beyond };
  };

  it("is seen in no plot", () => {
    const inputs = far;
    const { scene, points, beyond } = pointsOf(inputs);
    const over = points.filter(beyond);
    expect(over.length).toBeGreaterThan(100);
    expect(over.filter(scene.seen)).toEqual([]);
    expect(points.filter(scene.seen).length).toBeGreaterThan(20);
    // On flat ground the same craft sees some of it: the horizon is what hides it.
    const flat = pointsOf({ ...inputs, bodyRadiusMeters: null }).scene;
    expect(
      over.filter(([x, y]) => flat.seen(flat.groundAt(x, y))).length,
    ).toBeGreaterThan(20);

    const map = buildTouchdownReticlePlot(inputs);
    const at = map?.layers.find((l) => l.id === "site");
    if (at?.kind !== "marker") throw new Error("expected the site");
    const heading = ((inputs.driftBearingDeg ?? 0) * Math.PI) / 180;
    const ground = (x: number, y: number) => {
      const [u, v] = [x - +at.at.x, y - +at.at.y];
      return scene.groundAt(
        u * Math.cos(heading) + v * Math.sin(heading),
        v * Math.cos(heading) - u * Math.sin(heading),
      );
    };
    expect(shownIn(reliefOf(map)).length).toBeGreaterThan(20);
    for (const { x, y } of shownIn(reliefOf(map))) {
      expect(beyond(ground(x, y))).toBe(false);
    }
    // The outline stops where the ground does.
    for (const [x, y] of seriesOf(map, "frame").flat()) {
      expect(beyond(ground(x, y))).toBe(false);
    }
    // In the view, ground stops short of the level and the sky over it is empty.
    for (const { x, y } of shownIn(reliefOf(buildVesselViewPlot(inputs)))) {
      const met = scene.meets(scene.camera.ray(x, y));
      expect(met && beyond(met)).toBe(false);
    }
  });

  it("keeps the mark of a site past it, drawn as hidden, in every plot", () => {
    const scene = touchdownScene(far);
    expect(scene?.unhidden([0, 0, scene.siteGround])).toBe(false);
    const side = sideViewBuilder()({
      ...far,
      verticalSpeed: 20,
      horizontalSpeed: 500,
      burnAccel: null,
      vesselMarkState: "current",
    });
    for (const plot of [
      buildVesselViewPlot(far),
      buildTouchdownReticlePlot(far),
      side,
    ]) {
      expect(plot?.layers.some((l) => l.id === "site")).toBe(true);
    }
    const inView = buildVesselViewPlot(far)?.layers.find(
      (l) => l.id === "site",
    );
    if (inView?.kind !== "marker") throw new Error("expected the site");
    expect(inView.tone).toBe("neutral");
    expect(+inView.at.x).toBeCloseTo(0, 9);
    expect(+inView.at.y).toBeCloseTo(0, 9);
  });

  it("colours ground by its elevation, however far below the craft's level it lies", () => {
    const top = Math.max(...(near.siteHeights ?? []));
    for (const plot of [
      buildVesselViewPlot(near),
      buildTouchdownReticlePlot(near),
    ]) {
      const { values } = reliefOf(plot);
      expect(Math.min(...values)).toBeGreaterThanOrEqual(
        Math.min(...(near.siteHeights ?? [])),
      );
      expect(Math.max(...values)).toBeLessThanOrEqual(top);
    }
  });
});

describe("Landing Status over a recorded descent", () => {
  const pathPoints = (path: Element) =>
    [
      ...(path.getAttribute("d") ?? "").matchAll(/(-?[\d.]+)[ ,]+(-?[\d.]+)/g),
    ].map((m) => [Number(m[1]), Number(m[2])]);

  /** The far corner of every drawn run of ground, in radii of the circle from its middle. */
  const reachOf = (svg: Element, circle: Element) => {
    const edge = pathPoints(circle);
    const middle = [0, 1].map((axis) => {
      const along = edge.map((p) => p[axis]);
      return (Math.min(...along) + Math.max(...along)) / 2;
    });
    // The box a plot is drawn in here need not be square, so each axis is measured by the circle's own radius along it.
    const radius = [0, 1].map((axis) => spread(edge.map((p) => p[axis])) / 2);
    return [
      ...svg.querySelectorAll('[data-plot-layer="terrain"] rect'),
    ].flatMap((rect) => {
      const [x, y, w, h] = ["x", "y", "width", "height"].map((a) =>
        Number(rect.getAttribute(a)),
      );
      return [x, x + w].flatMap((cx) =>
        [y, y + h].map((cy) =>
          Math.hypot(
            (cx - middle[0]) / radius[0],
            (cy - middle[1]) / radius[1],
          ),
        ),
      );
    });
  };

  it("draws the touchdown view inside a circle", async () => {
    const restore = installSizedResizeObserver({ w: 720, h: 640 });
    registerStockBodies();
    const replay = startRigReplay(rigFixture("landing-crashfall"));
    const { container, unmount } = render(
      <replay.Provider>
        <DashboardItemContext.Provider value={{ instanceId: "rig" }}>
          <WidgetContributions Widget={LandingStatusComponent}>
            <LandingStatusComponent id="rig" w={14} h={24} />
          </WidgetContributions>
        </DashboardItemContext.Provider>
      </replay.Provider>,
    );
    let checked = 0;
    for (let second = 0; second <= Math.ceil(replay.duration); second++) {
      for (const b of PerfBudget.getAll()) b.reset();
      await act(async () => {
        replay.advanceTo(second);
        await new Promise((r) => setTimeout(r, second % 20 ? 5 : 250));
      });
      if (second % 20) continue;
      // The touchdown view is the plot with both the craft's circle and the frame captions, and no craft in it.
      const svg = [...container.querySelectorAll("svg")].find(
        (el) =>
          el.querySelector('[data-plot-layer="frame"]') &&
          /FOV/.test(el.textContent ?? ""),
      );
      const circle = svg?.querySelector('[data-plot-layer="frame"]');
      if (!svg || !circle) continue;
      checked++;
      const reach = reachOf(svg, circle);
      expect(reach.length).toBeGreaterThan(40);
      // A cell is a forty-fourth of the picture, so its corner may stand a little over the edge.
      expect(Math.max(...reach)).toBeLessThan(1.05);
    }
    expect(checked).toBeGreaterThan(1);
    unmount();
    restore();
  }, 60_000);
});
