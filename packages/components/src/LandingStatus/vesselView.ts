/**
 * The geometry of the view from the vessel: a camera at the craft aimed at the predicted site, the ground seen through it as a height field, and what is hidden behind what.
 * Positions are metres east, north and up of the predicted site's ground, the frame the mod's terrain grid is in.
 */

import type { PlotLayer, PlotPoint } from "@ksp-gonogo/sitrep-sdk";
import { value } from "@ksp-gonogo/sitrep-sdk";
import { writeQuantity } from "@ksp-gonogo/ui-kit";

export type Vec3 = readonly [number, number, number];

const DEG = Math.PI / 180;

/** The field of view when the craft is at the ground, degrees. */
export const VIEW_FOV_FLOOR_DEG = 20;
/** How much wider the view is, degrees, for a craft far above the ground. */
export const VIEW_FOV_SPAN_DEG = 50;
/** The height, metres, at which the view has opened half of its span: the field narrows as the craft comes down. */
export const VIEW_FOV_KNEE_M = 1500;

/** The field of view, degrees, of a craft this high above the ground. */
export function viewFovDegrees(heightMeters: number): number {
  const h = Math.max(0, heightMeters);
  return VIEW_FOV_FLOOR_DEG + (VIEW_FOV_SPAN_DEG * h) / (h + VIEW_FOV_KNEE_M);
}

const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: Vec3, b: Vec3): Vec3 => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
const unit = (a: Vec3): Vec3 => {
  const l = Math.hypot(a[0], a[1], a[2]);
  return l > 0 ? [a[0] / l, a[1] / l, a[2] / l] : [0, 0, -1];
};

/** What is seen at a point of the screen, whose x and y both run from -1 to 1 across the field of view. */
export interface Camera {
  eye: Vec3;
  fovDegrees: number;
  /** Screen position of a point and its distance along the view, or null behind the eye. */
  project(p: Vec3): { x: number; y: number; depth: number } | null;
  /** The unit direction seen at a screen position. */
  ray(x: number, y: number): Vec3;
}

/**
 * A camera at `eye` looking at `target`, with the way the craft travels (`headingDeg`, clockwise from north) up the screen when it looks straight down, and the level horizon kept level otherwise.
 */
export function cameraAt(
  eye: Vec3,
  target: Vec3,
  headingDeg: number,
  fovDegrees: number,
): Camera {
  const forward = unit(sub(target, eye));
  const heading = headingDeg * DEG;
  const right: Vec3 = [Math.cos(heading), -Math.sin(heading), 0];
  const up = cross(right, forward);
  const tan = Math.tan((fovDegrees * DEG) / 2);
  return {
    eye,
    fovDegrees,
    project(p) {
      const d = sub(p, eye);
      const depth = dot(d, forward);
      if (depth < 1) return null;
      return {
        x: dot(d, right) / (depth * tan),
        y: dot(d, up) / (depth * tan),
        depth,
      };
    },
    ray(x, y) {
      return unit([
        forward[0] + tan * (x * right[0] + y * up[0]),
        forward[1] + tan * (x * right[1] + y * up[1]),
        forward[2] + tan * (x * right[2] + y * up[2]),
      ]);
    },
  };
}

/** How the ground falls away below the craft's level with distance, as the body is round. Every height a plot places on its picture passes through this; the colours are of elevations, which do not. */
export interface BodyCurve {
  /** How far the ground at a point, east and north of the site, lies below where flat ground would put it, metres. */
  fallAt(x: number, y: number): number;
  /** The fall per square metre of distance from the craft. */
  perSquareMetre: number;
  /** Where the craft stands, east and north of the site. */
  centre: readonly [number, number];
}

/** The curve of a body of this radius under a craft at `centre`; a body of unknown radius is flat. The fall is `distance² / (2 * radius)`, as the skyline's angles have it. */
export function bodyCurve(
  centre: readonly [number, number],
  radiusMeters: number | null | undefined,
): BodyCurve {
  const perSquareMetre =
    radiusMeters != null && radiusMeters > 0 ? 1 / (2 * radiusMeters) : 0;
  return {
    centre,
    perSquareMetre,
    fallAt: (x, y) =>
      perSquareMetre * ((x - centre[0]) ** 2 + (y - centre[1]) ** 2),
  };
}

const FLAT = bodyCurve([0, 0], null);

/** The mod's terrain heights, as a surface that can be read anywhere a grid holds them: one grid, or two that overlap. */
export interface HeightField {
  /** The rectangle that holds all of it, metres east and north of the site. */
  bounds: DotFrame;
  /** The spacing of the closest heights, metres. */
  cell: number;
  /** The spacing of the heights about a point, metres. */
  cellAt(x: number, y: number): number;
  /** Where a line enters the first grid it crosses and leaves the last, as multiples of `way`, or null when it misses them all. */
  across(from: Vec3, way: Vec3): [number, number] | null;
  /** Where the ground at a point lies, up from the craft's level of zero elevation, bilinear, or null outside the grid. */
  at(x: number, y: number): number | null;
  /** The ground's elevation at a point, whatever the body's curve does to where it lies, or null outside the grid. */
  elevationAt(x: number, y: number): number | null;
  /** Whether the ground at a point is under the sea, where its elevation here is the surface's; false outside the grid. */
  wetAt(x: number, y: number): boolean;
  /** The lowest elevation in the grid. */
  lowest: number;
  /** No ground lies lower than this. */
  min: number;
  /** No ground lies higher than this. */
  max: number;
  /** The most the surface rises or falls per metre across it, anywhere: no point a metre away is further up or down than this. */
  steepest: number;
}

/**
 * The grid as a height field: `size` by `size` values row by row, the northern row first, covering `extentMeters` centred on `middle`, metres east and north of the site. Over open water `flatSea` holds the ground at the surface, which is what is seen.
 */
export function heightField(
  heights: readonly number[],
  size: number,
  extentMeters: number,
  flatSea: boolean,
  curve: BodyCurve = FLAT,
  middle: readonly [number, number] = [0, 0],
): HeightField | null {
  if (size < 2 || heights.length < size * size) return null;
  if (!Number.isFinite(extentMeters) || extentMeters <= 0) return null;
  const values = heights.slice(0, size * size);
  for (const v of values) if (!Number.isFinite(v)) return null;
  const grid = flatSea ? values.map((v) => Math.max(v, 0)) : values;
  const half = extentMeters / 2;
  const cell = extentMeters / size;
  let east = 0;
  let north = 0;
  for (let i = 0; i < grid.length; i++) {
    if ((i + 1) % size !== 0) {
      east = Math.max(east, Math.abs(grid[i + 1] - grid[i]));
    }
    if (i + size < grid.length) {
      north = Math.max(north, Math.abs(grid[i + size] - grid[i]));
    }
  }
  const lowest = Math.min(...grid);
  const furthest = Math.hypot(
    half + Math.abs(curve.centre[0] - middle[0]),
    half + Math.abs(curve.centre[1] - middle[1]),
  );
  const bounds = {
    x0: middle[0] - half,
    x1: middle[0] + half,
    y0: middle[1] - half,
    y1: middle[1] + half,
  };
  const sampled = (
    from: readonly number[],
    x: number,
    y: number,
  ): number | null => {
    const fc = (x - bounds.x0) / cell - 0.5;
    const fr = (bounds.y1 - y) / cell - 0.5;
    if (fc < 0 || fr < 0 || fc > size - 1 || fr > size - 1) return null;
    const c0 = Math.floor(fc);
    const r0 = Math.floor(fr);
    const c1 = Math.min(size - 1, c0 + 1);
    const upper = r0 * size;
    const lower = Math.min(size - 1, r0 + 1) * size;
    const tc = fc - c0;
    const tr = fr - r0;
    return (
      (from[upper + c0] * (1 - tc) + from[upper + c1] * tc) * (1 - tr) +
      (from[lower + c0] * (1 - tc) + from[lower + c1] * tc) * tr
    );
  };
  return {
    bounds,
    cell,
    cellAt: () => cell,
    across: (from, way) => acrossRectangle(from, way, bounds),
    steepest:
      Math.hypot(east, north) / cell + 2 * curve.perSquareMetre * furthest,
    lowest,
    min: lowest - curve.perSquareMetre * furthest ** 2,
    max: Math.max(...grid),
    at(x, y) {
      const elevation = this.elevationAt(x, y);
      return elevation == null ? null : elevation - curve.fallAt(x, y);
    },
    elevationAt: (x, y) => sampled(grid, x, y),
    wetAt(x, y) {
      const floor = flatSea ? sampled(values, x, y) : null;
      return floor != null && floor < 0;
    },
  };
}

/** Two grids as one surface: the one with the closer heights is read wherever it holds a point, and the other everywhere else. */
export function joinedField(a: HeightField, b: HeightField): HeightField {
  const [fine, wide] = a.cell <= b.cell ? [a, b] : [b, a];
  return {
    bounds: {
      x0: Math.min(wide.bounds.x0, fine.bounds.x0),
      x1: Math.max(wide.bounds.x1, fine.bounds.x1),
      y0: Math.min(wide.bounds.y0, fine.bounds.y0),
      y1: Math.max(wide.bounds.y1, fine.bounds.y1),
    },
    cell: Math.min(wide.cell, fine.cell),
    cellAt: (x, y) => (fine.at(x, y) == null ? wide : fine).cell,
    across(from, way) {
      const one = wide.across(from, way);
      const other = fine.across(from, way);
      if (!one || !other) return one ?? other;
      return [Math.min(one[0], other[0]), Math.max(one[1], other[1])];
    },
    at: (x, y) => fine.at(x, y) ?? wide.at(x, y),
    elevationAt: (x, y) => fine.elevationAt(x, y) ?? wide.elevationAt(x, y),
    wetAt: (x, y) => (fine.at(x, y) == null ? wide : fine).wetAt(x, y),
    lowest: Math.min(wide.lowest, fine.lowest),
    min: Math.min(wide.min, fine.min),
    max: Math.max(wide.max, fine.max),
    steepest: Math.max(wide.steepest, fine.steepest),
  };
}

/** The skyline at a bearing, degrees above the level, interpolated between the profile's entries; null with no profile. */
export function skylineAt(
  angles: readonly number[] | null,
  azimuthDeg: number,
): number | null {
  if (!angles || angles.length < 2) return null;
  const n = angles.length;
  const f = ((((azimuthDeg % 360) + 360) % 360) / 360) * n;
  const i = Math.floor(f);
  const t = f - i;
  return angles[i % n] * (1 - t) + angles[(i + 1) % n] * t;
}

/** The bearing of a direction, degrees clockwise from north. */
export function bearingOf(d: Vec3): number {
  return (Math.atan2(d[0], d[1]) / DEG + 360) % 360;
}

/** The angle of a direction above the level, degrees. */
export function elevationOf(d: Vec3): number {
  return Math.atan2(d[2], Math.hypot(d[0], d[1])) / DEG;
}

/** How far ground may stand over a line of sight before it hides what the line ends on, metres. */
const GRAZE_M = 0.5;

/**
 * Whether a line from the eye, `way` times 0 to `reach`, keeps clear of the body itself: of ground at `level` all the way, falling with the body's curve. What lies past the horizon is hidden by this where no survey holds the ground between.
 */
function clearOfBody(
  eye: Vec3,
  way: Vec3,
  reach: number,
  level: number,
  curve: BodyCurve,
): boolean {
  const bend = curve.perSquareMetre * (way[0] ** 2 + way[1] ** 2);
  if (bend === 0 || way[2] >= 0) return true;
  // Where the line comes closest to the ground: short of its end, or the end is on the near side of the horizon.
  const closest = -way[2] / (2 * bend);
  if (closest >= reach) return true;
  return eye[2] - level + (way[2] * closest) / 2 >= -GRAZE_M;
}

/**
 * Whether the ground at `point` is seen from the eye: nothing in the grid stands above the line between them.
 * The grid holds the vessel and the site and the ground between, so whatever can hide a point of the plot from the craft is in it; the skyline lies beyond, behind everything the plot marks.
 */
export function groundPointVisible(
  eye: Vec3,
  point: Vec3,
  field: HeightField | null,
): boolean {
  if (!field) return true;
  const steps = 96;
  // Nothing hides the part of the line above the highest ground.
  const drop = eye[2] - point[2];
  const over = eye[2] - field.max;
  const first =
    over > 0 && drop > 0 ? Math.max(1, Math.floor((steps * over) / drop)) : 1;
  for (let i = first; i < steps; i++) {
    const t = i / steps;
    const x = eye[0] + (point[0] - eye[0]) * t;
    const y = eye[1] + (point[1] - eye[1]) * t;
    const z = eye[2] + (point[2] - eye[2]) * t;
    const g = field.at(x, y);
    if (g != null && g > z + GRAZE_M) return false;
  }
  return true;
}

/** Cells across the terrain raster of the view and of the map: the same, so the two read at one pixelation. */
export const TERRAIN_CELLS = 44;

/** Elevation bands both terrain reliefs are drawn in. */
export const TERRAIN_BANDS = 9;

/** A cell of a plot whose ground the craft sees. */
export const VEIL_NONE = 0;
/** A cell with nothing drawn in it: the plot's background shows. */
export const VEIL_EMPTY = 4;
/** The sea's surface: one flat colour. */
export const VEIL_WATER = 5;

/** Metres of height in one colour band, the same in the view and in the map: a height is one colour whatever the grid around it holds, so descending never invents new colours. */
export const TERRAIN_BAND_METRES = 25;

/** The centre of the ground cell a point of ground falls in, cells being `pitch` metres across and centred on the lattice's points. */
export function cellCentre(v: number, pitch: number): number {
  return Math.round(v / pitch) * pitch + 0;
}

/**
 * The marks the view and the map draw the same way, so the site's cross is the landmark that matches them: the ring is a dashed warn line, the track a solid info line, each of one weight.
 */
export const RING_MARK = { tone: "warn", dashed: true, weight: 2.2 } as const;
export const TRACK_MARK = { tone: "info", dashed: false, weight: 2.2 } as const;
export const SITE_MARK_TONE = "info";
/** The ground reference is a field of dots at the lattice crossings; the scatter mark carries its own dark outline so it reads on light ground and dark. */
const LATTICE_DOT = {
  tone: "neutral",
  dashed: false,
  weight: 1.4,
} as const;
/** A lattice dot's radius as a share of the plot's height, so a small plot shows small dots rather than a few large ones. */
const LATTICE_DOT_SHARE = 0.0082;
/** The closest two dots are drawn, as a multiple of their radius: nearer, and they read as a texture over the ground rather than marks on it. */
const LATTICE_DOT_APART = 5;
/** The lines of the lattice across a footprint. */
const LATTICE_ACROSS = 9;
/** The site cross is the landmark that matches the two plots, so it is drawn larger than a plain mark. */
export const SITE_MARK_SCALE = 2.8;

/** A terrain raster: the height in each cell, and whether the cell shows ground. */
export interface TerrainRaster {
  /** One height per cell, row by row from the bottom of the screen: the relief layer's first row is its lowest. */
  values: number[];
  veil: number[];
  size: number;
  /** Whether every cell that shows ground shows the sea. */
  allSea: boolean;
}

/**
 * The ground as the camera sees it, on a `size` by `size` raster of the screen, each cell the height of the ground cell (`cellMeters` across, centred on the lattice's points) its ray first meets: a boundary between heights lies on the lattice's lines. A cell outside the circle, or whose ray meets no surveyed ground, is empty.
 * Null when no ground is seen.
 */
export function renderTerrain(
  scene: Readonly<TouchdownScene>,
  size: number,
  cellMeters: number,
): TerrainRaster | null {
  const { camera, field, seen, meets } = scene;
  if (!field) return null;
  const values: number[] = [];
  const veil: number[] = [];
  let allSea = true;
  for (let row = 0; row < size; row++) {
    // The relief layer reads its first row as the bottom of the plot, so the raster starts at the foot of the screen.
    const sy = -1 + ((row + 0.5) / size) * 2;
    for (let col = 0; col < size; col++) {
      const sx = ((col + 0.5) / size) * 2 - 1;
      const hit = Math.hypot(sx, sy) <= 1 ? meets(camera.ray(sx, sy)) : null;
      const shown = hit != null && seen(hit);
      if (shown && !field.wetAt(hit[0], hit[1])) allSea = false;
      values.push(
        shown
          ? (field.elevationAt(
              cellCentre(hit[0], cellMeters),
              cellCentre(hit[1], cellMeters),
            ) ??
              field.elevationAt(hit[0], hit[1]) ??
              field.lowest)
          : field.lowest,
      );
      veil.push(shown ? VEIL_NONE : VEIL_EMPTY);
    }
  }
  return veil.includes(VEIL_NONE) ? { size, values, veil, allSea } : null;
}

/** Where a line enters and leaves a rectangle of ground, as multiples of `way`, or null when it misses it. */
export function acrossRectangle(
  from: Vec3,
  way: Vec3,
  { x0, x1, y0, y1 }: Readonly<DotFrame>,
): [number, number] | null {
  let enters = 0;
  let leaves = Infinity;
  for (const [axis, low, high] of [
    [0, x0, x1],
    [1, y0, y1],
  ] as const) {
    if (way[axis] === 0) {
      if (from[axis] < low || from[axis] > high) return null;
      continue;
    }
    const a = (low - from[axis]) / way[axis];
    const b = (high - from[axis]) / way[axis];
    enters = Math.max(enters, Math.min(a, b));
    leaves = Math.min(leaves, Math.max(a, b));
  }
  return enters < leaves ? [enters, leaves] : null;
}

/** The steps taken in looking for a crest along a ray, as a share of a survey cell. */
const CREST_STEP = 0.04;

/** The first surveyed ground along a ray from the eye, or null if it meets none. The cut edge of the survey is not a surface, so a ray that comes in under it meets nothing there. */
function marchGround(eye: Vec3, d: Vec3, field: HeightField): Vec3 | null {
  const inside = field.across(eye, d);
  if (!inside) return null;
  const { cell } = field;
  const over = (t: number) => {
    const g = field.at(eye[0] + d[0] * t, eye[1] + d[1] * t);
    return g == null ? null : eye[2] + d[2] * t - g;
  };
  // A ray straight down never leaves the survey: it ends under the lowest ground.
  const end =
    d[2] < 0
      ? Math.min(inside[1], (eye[2] - field.min) / -d[2] + cell)
      : inside[1];
  // How fast the ray and the ground can close on each other.
  const closing = field.steepest * Math.hypot(d[0], d[1]) - d[2];
  /** Where the ray goes into a crest and out again between two places along it, or null. */
  const crestBetween = (from: number, to: number): [number, number] | null => {
    const least = Math.max(
      field.cellAt(eye[0] + d[0] * from, eye[1] + d[1] * from) * CREST_STEP,
      1,
    );
    let into: [number, number] | null = null;
    let last = from;
    let clear = over(from);
    while (clear != null) {
      const t = last + Math.max(least, Math.abs(clear) / closing);
      if (t >= to) break;
      clear = over(t);
      const under = clear != null && clear <= 0;
      if (into && !under) return into;
      if (under) into ??= [last, t];
      last = t;
    }
    const out = into && over(to);
    return out != null && out > 0 ? into : null;
  };
  let above: number | null = null;
  let clearance = 0;
  // Stepped by the spacing of the ground it is over, so a fine grid about the site costs nothing out over a coarse one.
  const step = (t: number) =>
    Math.max(
      field.cellAt(eye[0] + d[0] * t, eye[1] + d[1] * t) / 3,
      t * 0.01,
      1,
    );
  for (let t = inside[0]; t <= end; t += step(t)) {
    const gap = over(t);
    if (gap == null) {
      above = null;
      continue;
    }
    if (gap > 0) {
      // A ray climbing clear of the highest ground never meets it.
      if (d[2] >= 0 && eye[2] + d[2] * t > field.max) return null;
    }
    const from = above;
    // Only a step this close to the ground at its ends can have gone through a crest.
    const crest =
      from != null && clearance + gap <= closing * (t - from)
        ? crestBetween(from, t)
        : null;
    if (gap > 0) {
      above = t;
      clearance = gap;
      if (!crest) continue;
    }
    if (from == null) continue;
    let [lo, hi] = crest ?? [from, t];
    for (let k = 0; k < 10; k++) {
      const mid = (lo + hi) / 2;
      if ((over(mid) ?? 1) > 0) lo = mid;
      else hi = mid;
    }
    const x = eye[0] + d[0] * hi;
    const y = eye[1] + d[1] * hi;
    return [x, y, field.at(x, y) ?? eye[2] + d[2] * hi];
  }
  return null;
}

/** Where a ray from the eye meets ground at `level` all the way, falling with the body's curve, or null where it passes over the horizon. */
function meetLevel(
  eye: Vec3,
  d: Vec3,
  level: number,
  curve: BodyCurve,
): Vec3 | null {
  const over = eye[2] - level;
  const bend = curve.perSquareMetre * (d[0] ** 2 + d[1] ** 2);
  const root = d[2] ** 2 - 4 * bend * over;
  if (d[2] >= 0 || root < 0) return null;
  const t = (2 * over) / (-d[2] + Math.sqrt(root));
  return [eye[0] + d[0] * t, eye[1] + d[1] * t, eye[2] + d[2] * t];
}

/** What the camera needs of a touchdown: where the craft is, where the site is, and the ground between. */
export interface SceneInputs {
  /** Ground distance from the vessel to the predicted site, metres. */
  driftMeters: number | null;
  /** Bearing from the vessel to the site, degrees clockwise from north. */
  driftBearingDeg: number | null;
  /** The same way as it lies on the ground about the site, degrees clockwise from the site's own north. Absent, it is taken to be the bearing at the vessel, which near the equator it is. */
  courseAtSiteDeg?: number | null;
  /** The vessel's altitude above sea level, metres. */
  altitudeAsl: number | null;
  /** The predicted site's ground elevation above sea level, metres. */
  siteElevation: number | null;
  /** Terrain elevations around the predicted site, row-major NxN from the northern row, metres. */
  siteHeights?: readonly number[] | null;
  /** The N of the NxN grid. */
  siteHeightsSize?: number | null;
  /** Ground width the whole grid spans, metres. */
  siteHeightsExtentMeters?: number | null;
  /** The middle of that grid, metres east and north of the predicted site. About the site without them. */
  siteHeightsEastMeters?: number | null;
  siteHeightsNorthMeters?: number | null;
  /** Terrain elevations over the ground inside the circle the craft looks through, laid out as `siteHeights` is, where the mod sends them. */
  viewHeights?: readonly number[] | null;
  /** The N of that NxN grid. */
  viewHeightsSize?: number | null;
  /** Ground width that grid spans, metres. */
  viewHeightsExtentMeters?: number | null;
  /** The middle of that grid, metres east and north of the predicted site. */
  viewHeightsEastMeters?: number | null;
  viewHeightsNorthMeters?: number | null;
  /** The skyline the vessel sees: its highest terrain angle at each of evenly spaced bearings from north. */
  horizonAngles?: readonly number[] | null;
  /** Whether the ground is held at the sea's surface, which is what is seen over an ocean. */
  hasOcean?: boolean;
  /** The body's own liquid colour, when its registry entry has one. */
  liquidColor?: string;
  /** Height above terrain, metres: sets the field of view. */
  aglMeters: number | null;
  /** The body's radius, metres: how soon the ground curves out of sight. Without it the ground is flat. */
  bodyRadiusMeters?: number | null;
}

/** The touchdown as the craft sees it, worked out once for the view and for the map that is its projection. */
export interface TouchdownScene {
  eye: Vec3;
  camera: Camera;
  field: HeightField | null;
  /** Where the site's ground lies, up from the craft's level of zero elevation: below its elevation by the body's curve. */
  siteGround: number;
  /** The site's ground elevation, metres. */
  siteElevation: number;
  height: number;
  fov: number;
  skyline: readonly number[] | null;
  /** A point of the ground at an east and north from the site. */
  groundAt(x: number, y: number): Vec3;
  /** Whether the craft sees a point of ground: in the circle it looks through, surveyed, and with nothing standing in the way. Every plot of the ground draws a point by this and nothing else. */
  seen(p: Vec3): boolean;
  /** The first ground a line of sight from the camera meets, or null for the sky, ground past the horizon and ground not surveyed. */
  meets(way: Vec3): Vec3 | null;
  /** Where a line of sight from the camera leaves the ground that is known, or passes the horizon if that is nearer, as a multiple of `way`; null when it crosses no known ground. */
  leaves(way: Vec3): number | null;
  /** Whether nothing stands between the craft and a point, in its circle or out of it: how a mark on the ground is drawn. */
  unhidden(p: Vec3): boolean;
}

/** The lowest the camera stands over the ground under the craft, metres. */
const LEAST_EYE_HEIGHT_M = 2;
/** The circle the craft looks through, in the screen's own units, with room for a point that lies on it. */
const CIRCLE_EDGE = 1 + 1e-6;

/** The way from the craft to the site on the ground the plots draw, whose north is the site's; null without one. */
export function courseOf(
  i: Pick<SceneInputs, "driftBearingDeg" | "courseAtSiteDeg">,
): number | null {
  return i.driftBearingDeg == null
    ? null
    : (i.courseAtSiteDeg ?? i.driftBearingDeg);
}

/** What a bearing taken at the craft gains to be one on the ground the plots draw, whose north is the site's, degrees. */
export function northTurnOf(
  i: Pick<SceneInputs, "driftBearingDeg" | "courseAtSiteDeg">,
): number {
  return (courseOf(i) ?? 0) - (i.driftBearingDeg ?? 0);
}

/** The point of the ground a distance from `from` on a bearing taken at the craft, metres east and north of the site. */
export function awayFrom(
  from: Vec3,
  way: { distanceMeters: number; bearingDeg: number },
  northTurnDeg: number,
): [east: number, north: number] {
  const bearing = (way.bearingDeg + northTurnDeg) * DEG;
  return [
    from[0] + way.distanceMeters * Math.sin(bearing),
    from[1] + way.distanceMeters * Math.cos(bearing),
  ];
}

/** Where the craft is, with the site as the origin: back from it along the way it came, at `altitude`. */
export function craftFrom(
  driftMeters: number,
  courseDeg: number,
  altitude: number,
): Vec3 {
  const bearing = courseDeg * DEG;
  return [
    -driftMeters * Math.sin(bearing),
    -driftMeters * Math.cos(bearing),
    altitude,
  ];
}

/** The ground the mod sent: the grid about the site, joined with the one over the circle's ground where there is one. */
function surveyed(
  i: Readonly<SceneInputs>,
  curve: BodyCurve,
): HeightField | null {
  const flatSea = i.hasOcean === true;
  const site =
    i.siteHeights != null &&
    i.siteHeightsSize != null &&
    i.siteHeightsExtentMeters != null
      ? heightField(
          i.siteHeights,
          i.siteHeightsSize,
          i.siteHeightsExtentMeters,
          flatSea,
          curve,
          [i.siteHeightsEastMeters ?? 0, i.siteHeightsNorthMeters ?? 0],
        )
      : null;
  const view =
    i.viewHeights != null &&
    i.viewHeightsSize != null &&
    i.viewHeightsExtentMeters != null &&
    i.viewHeightsEastMeters != null &&
    i.viewHeightsNorthMeters != null
      ? heightField(
          i.viewHeights,
          i.viewHeightsSize,
          i.viewHeightsExtentMeters,
          flatSea,
          curve,
          [i.viewHeightsEastMeters, i.viewHeightsNorthMeters],
        )
      : null;
  return site && view ? joinedField(site, view) : (site ?? view);
}

/** How far level ground is followed from the site where none was surveyed, metres: as a multiple of the craft's distance, and at the least. */
const LEVEL_REACH_DRIFTS = 4;
const LEAST_LEVEL_REACH_M = 1000;

/** The scene, or null without a site to look at or a height to look from. */
export function touchdownScene(
  i: Readonly<SceneInputs>,
): TouchdownScene | null {
  const { driftMeters } = i;
  const course = courseOf(i);
  if (
    driftMeters == null ||
    !Number.isFinite(driftMeters) ||
    course == null ||
    !Number.isFinite(course)
  ) {
    return null;
  }
  const height = Math.max(0, i.aglMeters ?? 0);
  const [craftEast, craftNorth] = craftFrom(driftMeters, course, 0);
  const curve = bodyCurve([craftEast, craftNorth], i.bodyRadiusMeters);
  const field = surveyed(i, curve);
  const siteElevation =
    field?.elevationAt(0, 0) ??
    (i.hasOcean === true
      ? 0
      : (i.siteElevation ??
        (i.altitudeAsl != null ? i.altitudeAsl - height : null)));
  const eyeAltitude =
    i.altitudeAsl ?? (siteElevation != null ? siteElevation + height : null);
  if (siteElevation == null || eyeAltitude == null) return null;
  const siteGround = siteElevation - curve.fallAt(0, 0);
  const eye: Vec3 = [craftEast, craftNorth, eyeAltitude];
  const fov = viewFovDegrees(height);
  // A survey read between its samples can put the ground over a craft that stands on it, and a view from under the ground shows none.
  const lens: Vec3 = [
    eye[0],
    eye[1],
    Math.max(
      eye[2],
      (field?.at(eye[0], eye[1]) ?? siteElevation) + LEAST_EYE_HEIGHT_M,
    ),
  ];
  const camera = cameraAt(lens, [0, 0, siteGround], course, fov);
  // Ground nobody surveyed is taken to lie as low as any that is known, so it hides only what the body itself does.
  const underCraft = Math.max(
    eyeAltitude - height,
    i.hasOcean === true ? 0 : Number.NEGATIVE_INFINITY,
  );
  const level = field ? Math.min(field.lowest, underCraft) : siteElevation;
  const clear = (way: Vec3, reach: number) =>
    clearOfBody(lens, way, reach, level, curve);
  const unhidden = (p: Vec3) =>
    clear(sub(p, lens), 1) && groundPointVisible(lens, p, field);
  const reach = Math.max(
    LEAST_LEVEL_REACH_M,
    LEVEL_REACH_DRIFTS * Math.abs(driftMeters),
  );
  const open = { x0: -reach, x1: reach, y0: -reach, y1: reach };
  return {
    eye,
    camera,
    field,
    siteGround,
    siteElevation,
    height,
    fov,
    skyline: i.horizonAngles ?? null,
    groundAt: (x, y) => [
      x,
      y,
      field?.at(x, y) ?? siteElevation - curve.fallAt(x, y),
    ],
    meets(way) {
      const met = field
        ? marchGround(lens, way, field)
        : meetLevel(lens, way, level, curve);
      if (!met) return null;
      if (!field && Math.max(Math.abs(met[0]), Math.abs(met[1])) > reach) {
        return null;
      }
      const length = Math.hypot(...sub(met, lens)) / Math.hypot(...way);
      return clear(way, length) ? met : null;
    },
    leaves(way) {
      const known = field
        ? field.across(lens, way)
        : acrossRectangle(lens, way, open);
      if (!known) return null;
      const toHorizon =
        Math.sqrt(Math.max(0, lens[2] - level) / curve.perSquareMetre) /
        Math.hypot(way[0], way[1]);
      return Math.min(known[1], toHorizon);
    },
    unhidden,
    seen(p) {
      const at = camera.project(p);
      return (
        at != null &&
        Math.hypot(at.x, at.y) <= CIRCLE_EDGE &&
        (field == null || field.at(p[0], p[1]) != null) &&
        unhidden(p)
      );
    },
  };
}

/** Rays round the circle, and how many times the turn between two of them is halved to follow ground that runs away. */
const EDGE_RAYS = 96;
const EDGE_HALVINGS = 8;
/** The longest stretch of the edge drawn as one line, as a share of the circle's width on the ground: a longer one that no ray between its ends shortens is a gap. */
const EDGE_STRETCH = 1 / 24;

/** Where the circle the craft looks through falls on the ground, east and north of the site. */
export interface CircleOnGround {
  /** The ground each ray round the circle meets, one after another; a ray that meets none ends at the horizon, or where it leaves the ground that is known if that is nearer, so a picture framed about these moves smoothly as the horizon comes into view. */
  around: [number, number][];
  /** The edge itself: an unbroken run of ground for each stretch of the circle that falls on any, closed when it is whole. It breaks where a ridge cuts the view off and where the circle looks at the sky or past the survey. */
  edge: [number, number][][];
  /** The same runs, point for point, where they lie on the circle in the craft's own view, whose radius is 1. */
  rim: [number, number][][];
}

/** The circle followed along its rays to the ground. Beyond the survey nothing is known; with no survey the ground is level. */
export function circleOnGround(
  scene: Readonly<TouchdownScene>,
): CircleOnGround {
  const { camera } = scene;
  const { eye } = camera;
  const onCircle = (turn: number): [number, number] => {
    const a = turn * 2 * Math.PI;
    return [Math.cos(a), Math.sin(a)];
  };
  const ray = (turn: number) => camera.ray(...onCircle(turn));
  const meets = (turn: number) => scene.meets(ray(turn));
  const leaves = (turn: number): [number, number] => {
    const d = ray(turn);
    const t = scene.leaves(d) ?? 0;
    return [eye[0] + d[0] * t, eye[1] + d[1] * t];
  };
  const turns = Array.from({ length: EDGE_RAYS + 1 }, (_, i) => i / EDGE_RAYS);
  const hits = turns.map((turn) => meets(turn % 1));
  const around = hits
    .slice(0, EDGE_RAYS)
    .map((hit, i): [number, number] =>
      hit ? [hit[0], hit[1]] : leaves(turns[i]),
    );

  const met = hits.flatMap((hit) => (hit ? [hit] : []));
  const extent = (axis: 0 | 1) =>
    Math.max(...met.map((p) => p[axis])) - Math.min(...met.map((p) => p[axis]));
  const stretch =
    met.length > 1 ? Math.max(extent(0), extent(1)) * EDGE_STRETCH : 0;
  const runs: { turn: number; at: Vec3 }[][] = [[]];
  const add = (turn: number, at: Vec3) =>
    runs[runs.length - 1].push({ turn, at });
  const follow = (
    from: number,
    a: Vec3 | null,
    to: number,
    b: Vec3 | null,
    halvings: number,
  ) => {
    if (!a && !b) return;
    if (a && b && Math.hypot(a[0] - b[0], a[1] - b[1]) <= stretch) {
      add(to, b);
      return;
    }
    if (halvings === 0) {
      runs.push([]);
      if (b) add(to, b);
      return;
    }
    const mid = (from + to) / 2;
    const m = meets(mid);
    follow(from, a, mid, m, halvings - 1);
    follow(mid, m, to, b, halvings - 1);
  };
  if (hits[0]) add(0, hits[0]);
  for (let i = 0; i < EDGE_RAYS; i++) {
    follow(turns[i], hits[i], turns[i + 1], hits[i + 1], EDGE_HALVINGS);
  }
  // The circle has no beginning: the run it was started in goes on from the run it ended in.
  if (runs.length > 1 && hits[0]) {
    const last = runs.pop() ?? [];
    runs[0] = [...last, ...runs[0].slice(1)];
  }
  const drawn = runs.filter((run) => run.length > 1);
  return {
    around,
    edge: drawn.map((run) => run.map(({ at }) => [at[0], at[1]])),
    rim: drawn.map((run) => run.map(({ turn }) => onCircle(turn % 1))),
  };
}

/**
 * The ring of ground that lies `radiusMeters` from the site in space, east and north of it: on level ground the circle of that radius, drawn smaller along a slope the way the distance to a point on the ground really is. Ground the grid does not hold counts as level.
 */
export function zoneRing(
  scene: TouchdownScene,
  radiusMeters: number,
  steps: number,
): [number, number][] {
  const { field, siteElevation } = scene;
  const out: [number, number][] = [];
  for (let i = 0; i <= steps; i++) {
    const a = (i / steps) * 2 * Math.PI;
    const sx = Math.sin(a);
    const sy = Math.cos(a);
    const gap = (d: number) =>
      Math.hypot(
        d,
        (field?.elevationAt(sx * d, sy * d) ?? siteElevation) - siteElevation,
      ) - radiusMeters;
    let lo = 0;
    let hi = radiusMeters;
    for (let k = 0; k < 24; k++) {
      const mid = (lo + hi) / 2;
      if (gap(mid) < 0) lo = mid;
      else hi = mid;
    }
    const d = (lo + hi) / 2;
    out.push([sx * d, sy * d]);
  }
  return out;
}

/** The lattice's pitch for a footprint this wide: the 1, 2 or 5 times a power of ten that gives about nine lines across it, never finer than a metre. */
export function latticePitch(
  acrossMeters: number,
  across: number = LATTICE_ACROSS,
): number {
  const raw = Math.max(1, acrossMeters) / across;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const f = raw / mag;
  return Math.max(1, (f < 1.5 ? 1 : f < 3.5 ? 2 : f < 7.5 ? 5 : 10) * mag);
}

/** The sign a navball heading carries after its three digits. */
const BEARING_SIGN = "°";

/** A bearing the way the navball writes a heading: three digits, clockwise from north. */
export function bearingLabel(degrees: number): string {
  const d = Math.round(((degrees % 360) + 360) % 360) % 360;
  return [String(d).padStart(3, "0"), BEARING_SIGN].join("");
}

/** How wide a footprint is across the way the craft looks, metres: the extent of its corners rotated so the heading is up. */
export function footprintAcross(
  footprint: readonly (readonly [number, number])[],
  headingDeg: number,
): number {
  const h = headingDeg * DEG;
  const us = footprint.map(([x, y]) => x * Math.cos(h) - y * Math.sin(h));
  const vs = footprint.map(([x, y]) => x * Math.sin(h) + y * Math.cos(h));
  return Math.max(
    Math.max(...us) - Math.min(...us),
    Math.max(...vs) - Math.min(...vs),
  );
}

/** The points where the ground lattice's lines cross over a square of ground, and their pitch. */
export interface GroundLattice {
  pitch: number;
  points: [number, number][];
}

/** The crossings of the lattice for a footprint this wide, over a rectangle of ground. */
export function groundLattice(
  acrossMeters: number,
  x0: number,
  x1: number,
  y0: number,
  y1: number,
): GroundLattice {
  const pitch = latticePitch(acrossMeters);
  const points: [number, number][] = [];
  for (let i = Math.ceil(x0 / pitch); i * pitch <= x1; i++) {
    for (let j = Math.ceil(y0 / pitch); j * pitch <= y1; j++) {
      points.push([i * pitch + 0, j * pitch + 0]);
    }
  }
  return { pitch, points };
}

/** The frame a plot of the ground draws its dots in, in its own units. */
export interface DotFrame {
  x0: number;
  x1: number;
  y0: number;
  y1: number;
}

/**
 * The dots that mark the ground at the lattice's crossings, by the one rule every plot of the ground draws them by: fixed to the ground, at the pitch the view's footprint sets, one size for the plot's height, and only where the plot draws the ground the crossing is on.
 * Where the ground runs away from the eye and dots would touch, every second crossing is kept, then every fourth, so the ones left are still the same marks on the ground. The description names the spacing of the closest ones drawn. Null with none to draw.
 */
export function groundDots(
  lattice: Readonly<GroundLattice>,
  frame: Readonly<DotFrame>,
  project: (x: number, y: number) => PlotPoint | null,
  drawn: (x: number, y: number) => boolean,
): PlotLayer | null {
  const { pitch } = lattice;
  const radius = (frame.y1 - frame.y0) * LATTICE_DOT_SHARE;
  let closest = Number.POSITIVE_INFINITY;
  const points = lattice.points.flatMap(([x, y]) => {
    const at = project(x, y);
    if (!at || at.x <= frame.x0 || at.x >= frame.x1) return [];
    if (at.y <= frame.y0 || at.y >= frame.y1) return [];
    const apart = Math.min(
      ...[project(x + pitch, y), project(x, y + pitch)].map((next) =>
        next ? Math.hypot(next.x - at.x, next.y - at.y) : Infinity,
      ),
    );
    const every =
      2 **
      Math.max(
        0,
        Math.ceil(
          Math.log2((LATTICE_DOT_APART * radius) / Math.max(apart, 1e-9)),
        ),
      );
    const kept =
      Math.round(x / pitch) % every === 0 &&
      Math.round(y / pitch) % every === 0;
    if (!kept || !drawn(x, y)) return [];
    closest = Math.min(closest, every);
    return [at];
  });
  if (points.length === 0) return null;
  return {
    kind: "series",
    id: "lattice-dots",
    points,
    style: "scatter",
    ...LATTICE_DOT,
    radius,
    description: `marks on the ground every ${writeQuantity(value("m", pitch * closest), { decimals: 0 })}`,
  };
}
