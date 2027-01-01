import type { PlotEntry, PlotLayer, PlotPoint } from "@ksp-gonogo/sitrep-sdk";
import { value } from "@ksp-gonogo/sitrep-sdk";
import { writeQuantity } from "@ksp-gonogo/ui-kit";
import {
  burnFlame,
  descentCaptions,
  descentDescription,
  restOffsetPx,
  VELOCITY_LOOKAHEAD_S,
  VELOCITY_MAX_SHARE,
} from "./craftMarks";
import { rememberGround } from "./landedSideView";
import { roundedHeight } from "./readouts";
import { SIDE_VIEW_CELLS, type SideView, sideView } from "./sideView";
import { siteWorthPlotting } from "./siteGate";
import {
  sameFigure,
  siteDescription,
  type TouchdownInputs,
} from "./touchdownInputs";
import {
  bearingLabel,
  craftFrom,
  groundDots,
  RING_MARK,
  SITE_MARK_TONE,
  TERRAIN_BAND_METRES,
  TERRAIN_BANDS,
  type TouchdownScene,
  TRACK_MARK,
  touchdownScene,
  type Vec3,
  zoneRing,
} from "./vesselView";

/**
 * The descent from beside it: all the surveyed ground the craft has in its line of sight, as it was surveyed, with the craft above it at its real height, the line to the predicted site and the ground along the track.
 * Ground that is hidden from the craft, or was never surveyed, is not drawn; the line of ground along the track runs through it, dashed.
 */

/** Points along the touchdown ring, along the track, and along each edge of the outline of the craft's view. */
const ZONE_STEPS = 72;
const TRACK_STEPS = 80;
const EDGE_STEPS = 8;
/** Points along the line of ground under the track, and how far it runs either side of the site as a multiple of the survey's half width: past its corners. */
const SECTION_STEPS = 400;
const SECTION_REACH = 1.5;
/** The site mark's size beside a plain marker's. */
const SITE_SCALE = 2.2;

type Point = readonly [number, number];

export interface SideViewInputs extends TouchdownInputs {
  /** Descent rate, m/s, down-positive. */
  verticalSpeed: number | null;
  /** Ground speed, m/s. */
  horizontalSpeed: number | null;
  /** What the burn lit now does to the craft's speed, m/s squared, up and along the track; null when the engines are off or any input to it is unknown. */
  burnAccel: { up: number; along: number } | null;
  /** How the vessel's position is known, for the shared vessel mark. */
  vesselMarkState: "current" | "held" | "modelled" | "lost" | undefined;
}

/** The figures the ground and its line of sight rest on, besides where the craft is. */
const GROUND_FIGURES = [
  "siteElevation",
  "siteHeights",
  "siteHeightsSize",
  "siteHeightsExtentMeters",
  "hasOcean",
  "zoneRadiusMeters",
  "slope",
  "biome",
  "roughnessFootprint",
] as const satisfies readonly (keyof TouchdownInputs)[];

/** How far the craft may move before its ground is worked out again, as a share of a cell of the picture: too little to change what a cell shows. */
const STILL_CELLS = 0.5;
/** Within this share of its height of being straight over the site, the craft has no steady way toward it, and the picture keeps the way it last looked along. */
const OVERHEAD_SHARE = 0.03;

/** What is drawn of the ground, and the picture it is drawn in. */
interface Ground {
  scene: TouchdownScene;
  headingDeg: number;
  view: SideView;
  layers: PlotLayer[];
}

/**
 * A builder of the side view. It returns null when there is none to draw: no predicted site, no survey about it, a crash, or a site on the sea.
 * Working out the ground takes thousands of sight lines, so each builder keeps the last it worked out and uses it until the survey changes or the craft has moved far enough to show; the craft, its velocity, its flame and the readouts are laid over it where they are now on every call.
 */
export function sideViewBuilder(
  tiltDeg?: number,
): (inputs: Readonly<SideViewInputs>) => PlotEntry | null {
  let kept: { inputs: SideViewInputs; ground: Ground | null } | undefined;
  return (inputs) => {
    const { driftMeters, driftBearingDeg, aglMeters } = inputs;
    if (driftMeters == null || driftBearingDeg == null) return null;
    if (aglMeters == null || !Number.isFinite(aglMeters)) return null;
    if (inputs.impact || siteOnSea(inputs)) return null;
    if (!siteWorthPlotting(inputs.hasAtmosphere, aglMeters)) return null;
    const craftOver = ({ scene }: Ground) =>
      craftFrom(
        driftMeters,
        driftBearingDeg,
        inputs.altitudeAsl ?? scene.siteGround + Math.max(0, aglMeters),
      );
    const last = kept;
    const stands =
      last !== undefined &&
      GROUND_FIGURES.every((key) => sameFigure(last.inputs[key], inputs[key]));
    if (!stands || !last.ground || moved(last.ground, craftOver(last.ground))) {
      const overhead = driftMeters <= OVERHEAD_SHARE * aglMeters;
      const headingDeg =
        overhead && last?.ground ? last.ground.headingDeg : driftBearingDeg;
      kept = { inputs, ground: drawGround(inputs, headingDeg, tiltDeg) };
    }
    const ground = kept?.ground;
    if (!ground) return null;
    const { x0, x1, y0, y1 } = ground.view.frame;
    const craft = craftLayers(inputs, aglMeters, ground, craftOver(ground));
    rememberGround(craft, ({ east, north }) => {
      const at = ground.view.project(ground.scene.groundAt(east, north));
      return at.x >= x0 && at.x <= x1 && at.y >= y0 && at.y <= y1 ? at : null;
    });
    return {
      subject: "landing-cross-section",
      title: `Side view, looking ${bearingLabel(ground.headingDeg - 90)}`,
      frame: {
        kind: "spatial",
        xDomain: [x0, x1],
        xUnit: "m",
        yDomain: [y0, y1],
        yUnit: "m",
      },
      layers: [...ground.layers, ...craft],
    };
  };
}

/** Whether the craft is far enough from where its ground was worked out for the ground to show it. */
function moved({ scene, view }: Ground, craft: Vec3): boolean {
  const cell = (view.frame.y1 - view.frame.y0) / SIDE_VIEW_CELLS;
  const [x, y, z] = scene.eye;
  return (
    Math.hypot(craft[0] - x, craft[1] - y, craft[2] - z) > STILL_CELLS * cell
  );
}

/** Whether the predicted site is water: the middle of the survey lies below the surface of a body with an ocean. */
function siteOnSea(inputs: Readonly<TouchdownInputs>): boolean {
  if (inputs.hasOcean !== true) return false;
  const floor = touchdownScene({ ...inputs, hasOcean: false })?.field?.at(0, 0);
  return floor != null && floor < 0;
}

function drawGround(
  inputs: Readonly<TouchdownInputs>,
  headingDeg: number,
  tiltDeg?: number,
): Ground | null {
  const scene = touchdownScene(inputs);
  const view = scene && sideView(scene, headingDeg, tiltDeg);
  if (!scene || !view) return null;
  const { eye, groundAt, seen, siteGround } = scene;
  const { frame, project } = view;
  const layers: PlotLayer[] = view.halves.map((half, i) => ({
    kind: "relief",
    id: i === 0 ? "terrain" : `terrain-${i + 1}`,
    values: half.values,
    veil: half.veil,
    size: SIDE_VIEW_CELLS,
    bandMetres: TERRAIN_BAND_METRES,
    bands: TERRAIN_BANDS,
    bounds: { x0: half.x0, x1: half.x1, y0: frame.y0, y1: frame.y1 },
    ...(i === 0
      ? {
          description:
            "the ground in the vessel's line of sight, from beside the way it travels",
        }
      : {}),
  }));
  const dots = groundDots(
    view.lattice,
    frame,
    (x, y) => project(groundAt(x, y)),
    (x, y) => view.drawn(groundAt(x, y)),
  );
  if (dots) layers.push(dots);
  layers.push(...sectionLayers(scene, view));

  const outline = view.footprint.flatMap((p, i): Point[] => {
    const q = view.footprint[(i + 1) % view.footprint.length];
    return Array.from({ length: EDGE_STEPS }, (_, k) => [
      p[0] + ((q[0] - p[0]) * k) / EDGE_STEPS,
      p[1] + ((q[1] - p[1]) * k) / EDGE_STEPS,
    ]);
  });
  const onGround = (
    ground: readonly Point[],
    shown: (p: Vec3) => boolean,
  ): PlotPoint[][] => {
    const runs: PlotPoint[][] = [[]];
    for (const [x, y] of ground) {
      const p = groundAt(x, y);
      if (scene.field?.at(x, y) != null && shown(p)) {
        runs[runs.length - 1].push(project(p));
      } else {
        runs.push([]);
      }
    }
    return runs.filter((run) => run.length > 1);
  };
  const line = (
    id: string,
    runs: readonly PlotPoint[][],
    mark: Pick<
      Extract<PlotLayer, { kind: "series" }>,
      "tone" | "emphasis" | "dashed" | "weight"
    >,
    description: string,
  ) =>
    runs.forEach((points, i) => {
      layers.push({
        kind: "series",
        id: i === 0 ? id : `${id}-${i + 1}`,
        points,
        ...mark,
        ...(i === 0 ? { description } : {}),
      });
    });
  line(
    "frame",
    onGround([...outline, outline[0]], view.clear),
    { tone: "caution", emphasis: "bright", weight: 2 },
    `the ground inside the vessel's ${writeQuantity(value("°", scene.fov), { decimals: 0 })} field of view`,
  );
  const { zoneRadiusMeters, driftMeters } = inputs;
  if (zoneRadiusMeters != null && zoneRadiusMeters > 0) {
    line(
      "landing-zone",
      onGround(zoneRing(scene, zoneRadiusMeters, ZONE_STEPS), view.drawn),
      RING_MARK,
      `touchdown dispersion ${writeQuantity(value("m", zoneRadiusMeters), { decimals: 0 })} across the predicted point`,
    );
  }
  const site = project([0, 0, siteGround]);
  // Only when there is a displacement: over the site a zero-length line would be a mark with no fact.
  if (driftMeters != null && driftMeters > 0) {
    line(
      "drift",
      onGround(
        Array.from({ length: TRACK_STEPS }, (_, i): Point => {
          const u = 1 - i / (TRACK_STEPS - 1);
          return [eye[0] * u, eye[1] * u];
        }),
        view.drawn,
      ),
      TRACK_MARK,
      `site ${writeQuantity(roundedHeight(value("m", driftMeters)), { decimals: 0 })} downrange on bearing ${writeQuantity(value("°", headingDeg), { decimals: 0 })}`,
    );
  }
  layers.push(
    {
      kind: "marker",
      id: "site-ring",
      at: site,
      shape: "ring",
      scale: SITE_SCALE,
      tone: SITE_MARK_TONE,
      emphasis: "bright",
      description: "predicted touchdown site, ringed",
    },
    {
      kind: "marker",
      id: "site",
      at: site,
      shape: "cross",
      scale: SITE_SCALE,
      tone: seen([0, 0, siteGround]) ? SITE_MARK_TONE : "neutral",
      description: siteDescription(
        inputs.slope,
        inputs.biome,
        inputs.roughnessFootprint ?? null,
      ),
    },
  );
  const middle = (frame.y0 + frame.y1) / 2;
  for (const [id, x, bearing] of [
    ["bearing-behind", frame.x0, headingDeg + 180],
    ["bearing-ahead", frame.x1, headingDeg],
  ] as const) {
    layers.push({
      kind: "marker",
      id,
      at: { x, y: middle },
      shape: "none",
      tone: "caution",
      label: bearingLabel(bearing),
    });
  }
  return { scene, headingDeg, view, layers };
}

/** The surveyed ground along the track, right across the survey: whole where the craft sees it and dashed where it does not, each stretch beginning where the last one ended. */
function sectionLayers(scene: TouchdownScene, view: SideView): PlotLayer[] {
  const { field, seen } = scene;
  if (!field) return [];
  const runs: { visible: boolean; points: PlotPoint[] }[] = [];
  let run: (typeof runs)[number] | undefined;
  for (let i = 0; i <= SECTION_STEPS; i++) {
    const s = field.half * SECTION_REACH * ((2 * i) / SECTION_STEPS - 1);
    const x = view.along[0] * s;
    const y = view.along[1] * s;
    const z = field.at(x, y);
    if (z == null) {
      run = undefined;
      continue;
    }
    const visible = seen([x, y, z]);
    if (run?.visible !== visible) {
      run = { visible, points: run ? run.points.slice(-1) : [] };
      runs.push(run);
    }
    run.points.push(view.project([x, y, z]));
  }
  const count = { seen: 0, hidden: 0 };
  return runs
    .filter(({ points }) => points.length > 1)
    .map(({ visible, points }): PlotLayer => {
      const nth = visible ? ++count.seen : ++count.hidden;
      const id = visible ? "skyline" : "skyline-hidden";
      const description = "terrain profile along the ground track";
      return {
        kind: "series",
        id: nth === 1 ? id : `${id}-${nth}`,
        points,
        tone: "neutral",
        emphasis: "bright",
        weight: 2,
        dashed: !visible,
        ...(nth === 1
          ? {
              description: visible
                ? description
                : `${description}, hidden behind terrain`,
            }
          : {}),
      };
    });
}

/** The craft and what moves with each reading of it: its flame, its velocity, its mark and the corner readouts. */
function craftLayers(
  inputs: Readonly<SideViewInputs>,
  aglMeters: number,
  { view, scene }: Ground,
  eye: Vec3,
): PlotLayer[] {
  const { field, siteGround } = scene;
  const span = view.frame.y1 - view.frame.y0;
  const craft = view.project(eye);
  const layers: PlotLayer[] = [
    {
      kind: "series",
      id: "sight",
      points: [craft, view.project([0, 0, siteGround])],
      tone: "caution",
      emphasis: "bright",
      dashed: true,
      weight: 1.2,
    },
  ];
  const flame = burnFlame(
    inputs.burnAccel && {
      up: inputs.burnAccel.up * view.upright,
      along: inputs.burnAccel.along,
    },
    inputs.burnAccel,
    craft,
    { x: span, y: span },
  );
  if (flame) layers.push(flame);

  const down = Math.max(0, inputs.verticalSpeed ?? 0);
  const level = Math.max(0, inputs.horizontalSpeed ?? 0);
  const speed = Math.hypot(down, level);
  if (speed > 0) {
    // Ten seconds of travel on a curve that saturates, as the line is the real length while short and never crosses the picture, ended where it meets the ground.
    const most = VELOCITY_MAX_SHARE * span;
    const length = most * Math.tanh((speed * VELOCITY_LOOKAHEAD_S) / most);
    const at = (d: number): Vec3 => [
      eye[0] + ((view.along[0] * level) / speed) * d,
      eye[1] + ((view.along[1] * level) / speed) * d,
      eye[2] - (down / speed) * d,
    ];
    const buried = (d: number) => {
      const p = at(d);
      const ground = field?.at(p[0], p[1]);
      return ground != null && p[2] < ground;
    };
    let reach = length;
    if (buried(length)) {
      let lo = 0;
      for (let i = 0; i < 24; i++) {
        const mid = (lo + reach) / 2;
        if (buried(mid)) reach = mid;
        else lo = mid;
      }
      reach = lo;
    }
    if (reach > span * 1e-4) {
      layers.push({
        kind: "series",
        id: "velocity",
        points: [craft, view.project(at(reach))],
        tone: "go",
        weight: 1.8,
        description: descentDescription(down, level),
      });
    }
  }

  const offsetPx = restOffsetPx(aglMeters, span);
  const drift = Math.hypot(eye[0], eye[1]);
  const fall = (Math.atan2(eye[2] - siteGround, drift) * 180) / Math.PI;
  layers.push(
    {
      kind: "marker",
      id: "vessel",
      at: craft,
      shape: "vessel",
      markState: inputs.vesselMarkState ?? "current",
      ...(offsetPx === 0 ? {} : { offsetPx }),
      tone: "go",
      description: `vessel ${writeQuantity(value("m", aglMeters), {
        decimals: 0,
      })} above terrain`,
    },
    ...descentCaptions(down, level),
    {
      kind: "caption",
      id: "site-angle",
      anchor: "bottom-right",
      caption: "SITE",
      text: `${writeQuantity(roundedHeight(value("m", drift)), { decimals: 0 })}, ${writeQuantity(value("°", fall), { decimals: 0 })} down`,
      tone: "caution",
    },
  );
  return layers;
}
