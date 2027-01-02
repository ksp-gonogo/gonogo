import type { PlotEntry, PlotLayer } from "@ksp-gonogo/sitrep-sdk";
import { value } from "@ksp-gonogo/sitrep-sdk";
import { writeQuantity } from "@ksp-gonogo/ui-kit";
import { slopeBand } from "./hazardVerdict";
import { roundedHeight } from "./readouts";
import { siteWorthPlotting } from "./siteGate";
import {
  registerTouchdownPlot,
  siteDescription,
  type TouchdownInputs,
} from "./touchdownInputs";
import {
  awayFrom,
  bearingLabel,
  type Camera,
  circleOnGround,
  courseOf,
  footprintAcross,
  groundDots,
  groundLattice,
  northTurnOf,
  RING_MARK,
  renderTerrain,
  SITE_MARK_SCALE,
  SITE_MARK_TONE,
  skylineAt,
  TERRAIN_BAND_METRES,
  TERRAIN_BANDS,
  TERRAIN_CELLS,
  TRACK_MARK,
  touchdownScene,
  type Vec3,
  zoneRing,
} from "./vesselView";

/**
 * The view from the vessel as a contributed plot: what the craft sees looking at its predicted touchdown site, in perspective from its own position. The field of view narrows as the craft comes down, and terrain hides what lies behind it: the mod's grid of the ground between the craft and the site hides the ring and the site where a ridge stands in the way, and the horizon profile draws the relief beyond the grid as a skyline over far ground.
 *
 * The ring, the site and the ground track lie on the terrain, and the parts of them behind terrain are drawn faint instead of left out.
 */

/** Points along the ring and along the track. */
const ZONE_STEPS = 72;
const TRACK_STEPS = 64;

type Point = readonly [number, number];

/** The view from the vessel as a whole plot, or null when there is no predicted site or no height to see it from. */
export function buildVesselViewPlot(
  inputs: Readonly<TouchdownInputs>,
): PlotEntry | null {
  const { driftMeters, driftBearingDeg, zoneRadiusMeters, slope, biome } =
    inputs;
  const course = courseOf(inputs);
  if (driftMeters == null || driftBearingDeg == null || course == null)
    return null;
  const northTurn = northTurnOf(inputs);
  if (!siteWorthPlotting(inputs.hasAtmosphere, inputs.aglMeters)) return null;
  const scene = touchdownScene(inputs);
  if (!scene) return null;
  const { camera, eye, siteGround, fov, skyline, groundAt, seen, unhidden } =
    scene;

  // A reference fixed to the ground, laid over it: as the craft moves it slides across the view, which the colours alone do not show.
  const { around: footprint, rim } = circleOnGround(scene);
  const xs = footprint.map(([x]) => x);
  const ys = footprint.map(([, y]) => y);
  const reference = groundLattice(
    footprintAcross(footprint, course),
    Math.min(...xs),
    Math.max(...xs),
    Math.min(...ys),
    Math.max(...ys),
  );
  const layers: PlotLayer[] = [];
  const terrain = renderTerrain(scene, TERRAIN_CELLS, reference.pitch);
  if (terrain) {
    layers.push({
      kind: "relief",
      id: "terrain",
      values: terrain.values,
      veil: terrain.veil,
      bandMetres: TERRAIN_BAND_METRES,
      size: terrain.size,
      bounds: { x0: -1, y0: -1, x1: 1, y1: 1 },
      bands: TERRAIN_BANDS,
      description: `the ground seen from the vessel looking at the predicted site, ${writeQuantity(
        value("°", fov),
        { decimals: 0 },
      )} field of view`,
    });
  }
  // The circle the craft looks through is an edge only where it falls on ground: against the sky the view has none.
  rim.forEach((run, n) => {
    layers.push({
      kind: "series",
      id: n === 0 ? "frame" : `frame-${n + 1}`,
      points: run.map(([x, y]) => ({ x, y })),
      tone: "caution",
      emphasis: "bright",
      weight: 2,
      ...(n === 0
        ? {
            description: `the vessel's ${writeQuantity(value("°", fov), { decimals: 0 })} field of view`,
          }
        : {}),
    });
  });
  if (skyline) layers.push(...skylineLayers(camera, skyline, northTurn));

  const drawn = (
    id: string,
    ground: readonly Point[],
    mark: {
      tone: "warn" | "info" | "neutral";
      dashed: boolean;
      weight: number;
    },
    description: string,
  ) =>
    lineLayers(
      id,
      camera,
      ground.map(([x, y]) => groundAt(x, y)),
      unhidden,
      mark,
      description,
    );

  const dots = groundDots(
    reference,
    { x0: -1, x1: 1, y0: -1, y1: 1 },
    (x, y) => camera.project(groundAt(x, y)),
    (x, y) => seen(groundAt(x, y)),
  );
  if (dots) layers.push(dots);

  if (zoneRadiusMeters != null && zoneRadiusMeters > 0) {
    layers.push(
      ...drawn(
        "landing-zone",
        zoneRing(scene, zoneRadiusMeters, ZONE_STEPS),
        RING_MARK,
        `touchdown dispersion ${writeQuantity(value("m", zoneRadiusMeters), {
          decimals: 0,
        })} across the predicted point`,
      ),
    );
  }

  // Only when there is a displacement: over the site a zero-length line would be a mark with no fact.
  if (Math.abs(driftMeters) > 0) {
    layers.push(
      ...drawn(
        "drift",
        Array.from({ length: TRACK_STEPS }, (_, i): Point => {
          const u = i / (TRACK_STEPS - 1);
          return [eye[0] * (1 - u), eye[1] * (1 - u)];
        }),
        TRACK_MARK,
        `site ${writeQuantity(roundedHeight(value("m", driftMeters)), {
          decimals: 0,
        })} downrange on bearing ${writeQuantity(value("°", driftBearingDeg), {
          decimals: 0,
        })}`,
      ),
    );
  }

  const siteAt = camera.project([0, 0, siteGround]);
  if (siteAt) {
    // A ring about the cross makes the landmark that matches the two plots stand clear of the terrain.
    layers.push({
      kind: "marker",
      id: "site-ring",
      at: { x: siteAt.x, y: siteAt.y },
      shape: "ring",
      scale: SITE_MARK_SCALE,
      tone: SITE_MARK_TONE,
      emphasis: "bright",
      description: "predicted touchdown site, ringed",
    });
    layers.push({
      kind: "marker",
      id: "site",
      at: { x: siteAt.x, y: siteAt.y },
      shape: "cross",
      scale: SITE_MARK_SCALE,
      tone: unhidden([0, 0, siteGround]) ? SITE_MARK_TONE : "neutral",
      description: siteDescription(
        slope,
        biome,
        inputs.roughnessFootprint ?? null,
      ),
    });
  }

  const impact = inputs.impact;
  if (impact) {
    const [x, y] = awayFrom(eye, impact, northTurn);
    layers.push(
      ...drawn(
        "unknown-path",
        Array.from({ length: TRACK_STEPS }, (_, i): Point => {
          const u = i / (TRACK_STEPS - 1);
          return [eye[0] + (x - eye[0]) * u, eye[1] + (y - eye[1]) * u];
        }),
        TRACK_MARK,
        "the path from the last reading to the crash site is unknown",
      ),
    );
    const at = camera.project(groundAt(x, y));
    if (at && Math.hypot(at.x, at.y) <= 1) {
      layers.push({
        kind: "marker",
        id: "impact",
        at: { x: at.x, y: at.y },
        shape: "cross",
        tone: "nogo",
        description: "crash site",
      });
    }
  }

  // Close to the ground every ray meets ground of one colour: the craft is looking at the surface, and says so rather than leaving a blank square.
  const bandOf = (v: number) => Math.floor(v / TERRAIN_BAND_METRES);
  // Only a site the verdict itself calls safe is captioned flat: a view whose heights all fall in one colour band can still be a marginal slope.
  const slopeAllowsFlat = !slope?.isFinite() || slopeBand(slope) === "SAFE";
  const onlySea =
    terrain?.allSea === true &&
    !(
      skyline &&
      landOnSkyline(camera, skyline, northTurn, inputs.bodyRadiusMeters)
    );
  /*
   * Never over sea: not with only water on the ground and land far off, nor
   * coming down in water with a sliver of low coast at the rim, which one
   * height band holds together with the sea.
   */
  const overSea =
    terrain?.allSea === true ||
    (inputs.hasOcean === true && (inputs.siteElevation ?? 0) < 0);
  if (
    terrain &&
    (onlySea || (slopeAllowsFlat && !overSea)) &&
    new Set(terrain.values.filter((_, i) => terrain.veil[i] === 0).map(bandOf))
      .size < 2
  ) {
    layers.push({
      kind: "caption",
      id: "surface",
      anchor: "bottom-left",
      text: onlySea ? "WATER" : "FLAT GROUND",
      tone: "neutral",
    });
  }
  layers.push({
    kind: "caption",
    id: "heading",
    anchor: "top-right",
    text: `HDG ${bearingLabel(driftBearingDeg)}`,
    tone: "neutral",
  });
  layers.push({
    kind: "caption",
    id: "fov",
    anchor: "top-left",
    text: `FOV ${writeQuantity(value("°", fov), { decimals: 0 })}`,
    tone: "neutral",
  });

  return {
    subject: "vessel-view",
    title: "Touchdown view",
    frame: {
      // The screen of a camera: equal scale both ways and no tick ladder.
      kind: "spatial",
      xDomain: [-1, 1],
      xUnit: "",
      yDomain: [-1, 1],
      yUnit: "",
    },
    layers,
  };
}

/** The stretches of a line that lie in the circle, each ended on the circle where the line crosses it. A null is a break in the line. */
function insideCircle(
  line: readonly (ScreenPoint | null)[],
): { x: number; y: number }[][] {
  const runs: { x: number; y: number }[][] = [[]];
  for (let i = 0; i < line.length; i++) {
    const a = i > 0 ? line[i - 1] : null;
    const b = line[i];
    if (!b) {
      runs.push([]);
      continue;
    }
    if (!a) {
      if (Math.hypot(b.x, b.y) <= 1) runs[runs.length - 1].push(b);
      continue;
    }
    // Where the line through the two points crosses the circle, as shares of the way from one to the other.
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const long = dx * dx + dy * dy;
    const half = a.x * dx + a.y * dy;
    const root = half * half - long * (a.x * a.x + a.y * a.y - 1);
    if (long === 0 || root <= 0) continue;
    const enters = (-half - Math.sqrt(root)) / long;
    const leaves = (-half + Math.sqrt(root)) / long;
    if (leaves <= 0 || enters >= 1) continue;
    const on = (u: number) => ({ x: a.x + dx * u, y: a.y + dy * u });
    if (enters > 0) runs.push([on(enters)]);
    if (leaves < 1) {
      runs[runs.length - 1].push(on(leaves));
      runs.push([]);
    } else {
      runs[runs.length - 1].push({ x: b.x, y: b.y });
    }
  }
  return runs.filter((run) => run.length > 1);
}

type ScreenPoint = { x: number; y: number };

/**
 * A line on the ground as the marks it draws: the parts the vessel sees, drawn as asked, and the parts behind terrain, drawn faint and thin, so a hidden ring is known to be there.
 */
function lineLayers(
  id: string,
  camera: Camera,
  ground: readonly Vec3[],
  unhidden: (p: Vec3) => boolean,
  mark: { tone: "warn" | "info" | "neutral"; dashed: boolean; weight: number },
  description: string,
): PlotLayer[] {
  return [true, false].flatMap((visible) =>
    insideCircle(
      ground.map((p) => (unhidden(p) === visible ? camera.project(p) : null)),
    ).map((points, n): PlotLayer => {
      const name = visible ? id : `${id}-hidden`;
      return {
        kind: "series",
        id: n === 0 ? name : `${name}-${n + 1}`,
        points,
        tone: visible ? mark.tone : "neutral",
        dashed: visible ? mark.dashed : true,
        weight: visible ? mark.weight : 0.6,
        ...(n === 0 && description
          ? {
              description: visible
                ? description
                : `${description}, hidden behind terrain`,
            }
          : {}),
      };
    }),
  );
}

/** Where the skyline at a whole bearing from the craft falls on the screen, or null behind the craft. */
function onSkyline(
  camera: Camera,
  angles: readonly number[],
  northTurnDeg: number,
  deg: number,
) {
  const e = (skylineAt(angles, deg) ?? 0) * (Math.PI / 180);
  const az = ((deg + northTurnDeg) * Math.PI) / 180;
  const { eye } = camera;
  return camera.project([
    eye[0] + Math.sin(az) * Math.cos(e) * 1e6,
    eye[1] + Math.cos(az) * Math.cos(e) * 1e6,
    eye[2] + Math.sin(e) * 1e6,
  ]);
}

/** How far the skyline may stand over the sea's own horizon and still be the sea, degrees: what the last profile sent can be out by while the craft descends. */
const SEA_HORIZON_SLACK_DEG = 0.1;

/**
 * Whether any of the skyline inside the circle stands over the sea's own horizon, which is land beyond the surveyed ground. On a body of unknown radius the sea's horizon is not known, so all of it may be.
 */
function landOnSkyline(
  camera: Camera,
  angles: readonly number[],
  northTurnDeg: number,
  radiusMeters: number | null | undefined,
): boolean {
  const up = Math.max(0, camera.eye[2]);
  const seaHorizon = radiusMeters
    ? -Math.acos(radiusMeters / (radiusMeters + up)) * (180 / Math.PI)
    : Number.NEGATIVE_INFINITY;
  return Array.from({ length: 360 }, (_, deg) => deg).some((deg) => {
    const angle = skylineAt(angles, deg);
    if (angle == null || angle <= seaHorizon + SEA_HORIZON_SLACK_DEG) {
      return false;
    }
    const at = onSkyline(camera, angles, northTurnDeg, deg);
    return at != null && Math.hypot(at.x, at.y) <= 1;
  });
}

/** The skyline as a line across the circle, where the profile's bearings fall inside it. */
function skylineLayers(
  camera: Camera,
  angles: readonly number[],
  northTurnDeg: number,
): PlotLayer[] {
  // A bearing every degree, interpolated, so the line is not a polygon of the profile's own steps.
  const line = Array.from({ length: 361 }, (_, deg) =>
    onSkyline(camera, angles, northTurnDeg, deg),
  );
  return insideCircle(line).map(
    (points, n): PlotLayer => ({
      kind: "series",
      id: n === 0 ? "skyline" : `skyline-${n + 1}`,
      points,
      tone: "neutral",
      weight: 1,
      ...(n === 0
        ? {
            description:
              "the skyline the vessel sees: the highest terrain at each bearing",
          }
        : {}),
    }),
  );
}

registerTouchdownPlot("vessel-view", buildVesselViewPlot);
