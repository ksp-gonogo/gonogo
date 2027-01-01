/**
 * The geometry of the side view: a viewpoint beside the way the craft travels, looking down across its path at the ground, and which of that ground the craft has in its line of sight.
 * Ground is in metres east, north and up of the predicted site, as the view from the vessel has it; the picture is in metres with the craft at its origin, true to scale at the craft's own distance.
 */

import type { PlotPoint } from "@ksp-gonogo/sitrep-sdk";
import {
  cellCentre,
  type DotFrame,
  footprintAcross,
  frameFootprint,
  type GroundLattice,
  groundLattice,
  type HeightField,
  latticePitch,
  type TouchdownScene,
  VEIL_EMPTY,
  VEIL_NONE,
  type Vec3,
} from "./vesselView";

const DEG = Math.PI / 180;

/** How far down the viewpoint looks, degrees below the level: one angle for every descent, so a height on the picture always reads the same way. Steeper than the slopes a craft could land on, whose near side would otherwise hide the site, and level enough that most of a height is left on the picture. */
export const SIDE_VIEW_TILT_DEG = 40;
/** The picture's width as a multiple of its height. */
export const SIDE_VIEW_ASPECT = 2;
/** Cells up the picture, and as many across each half of it: the relief layer's own resolution, so no cell is blended with the one beside it. */
export const SIDE_VIEW_CELLS = 56;

/** How far off the viewpoint stands, as a multiple of the longest of the craft's height over the site and most of its distance to it: far enough that near and far ground differ little in size. */
const STAND_OFF = 3;
const STAND_OFF_DRIFT_SHARE = 0.8;
/** The least height the picture spans, metres: a craft on the ground still has ground about it. */
const MIN_SPAN_M = 12;
/** The share of the picture's height and width that the craft, the site and the ground it looks at fill. */
const FILL_UP = 0.76;
const FILL_ACROSS = 0.84;
/** Room over the craft, as a share of the picture's height, for the corner readouts. */
const HEADROOM = 0.14;
/** The most empty picture under the lowest ground before it is centred instead, as a share of the height. */
const FOOTROOM = 0.1;
/** The nearest a point is taken to be, as a share of the stand-off, so one behind the viewpoint does not turn over. */
const NEAREST = 0.05;
/** The share of the surveyed ground the craft's view is followed out to: the grid's last half cell carries no height. */
const SURVEY_REACH = 0.98;
/** How far a sight line moves at the least each step, as a share of a survey cell. */
const LEAST_STEP = 0.12;

/** The picture of one moment: how ground and sky are placed on it, and what ground shows. */
export interface SideView {
  frame: DotFrame;
  /** Where a point lands on the picture. */
  project(p: Vec3): PlotPoint;
  /** How much of a height is left on the picture beside the craft, as a share: the cosine of the tilt. */
  upright: number;
  /** The unit direction of travel, east and north. */
  along: readonly [number, number];
  /** The corners of the ground the craft's own view frames. */
  footprint: [number, number][];
  lattice: GroundLattice;
  /** Whether a point of ground is drawn: seen by the craft, and not behind other ground that is. */
  drawn(p: Vec3): boolean;
  /** Whether a point of ground is clear of the ground drawn in front of it, seen by the craft or not. */
  clear(p: Vec3): boolean;
  /** The two square halves of the picture, left then right: the height of the ground in each cell, and whether the cell has any. */
  halves: { x0: number; x1: number; values: number[]; veil: number[] }[];
}

/** The side view of a touchdown, or null where no ground about the site was surveyed. */
export function sideView(
  scene: Readonly<TouchdownScene>,
  headingDeg: number,
  tiltDeg: number = SIDE_VIEW_TILT_DEG,
): SideView | null {
  const { eye: craft, field, siteGround, groundAt, seen } = scene;
  if (!field) return null;
  const heading = headingDeg * DEG;
  const along = [Math.sin(heading), Math.cos(heading)] as const;
  const tilt = tiltDeg * DEG;
  const upright = Math.cos(tilt);
  const fall = Math.sin(tilt);
  const forward: Vec3 = [-along[1] * upright, along[0] * upright, -fall];
  const up: Vec3 = [-along[1] * fall, along[0] * fall, upright];
  const drift = Math.hypot(craft[0], craft[1]);
  const off =
    STAND_OFF *
    Math.max(craft[2] - siteGround, drift * STAND_OFF_DRIFT_SHARE, MIN_SPAN_M);
  const from: Vec3 = [
    craft[0] - forward[0] * off,
    craft[1] - forward[1] * off,
    craft[2] - forward[2] * off,
  ];
  const project = (p: Vec3): PlotPoint => {
    const x = p[0] - from[0];
    const y = p[1] - from[1];
    const z = p[2] - from[2];
    const depth = x * forward[0] + y * forward[1] + z * forward[2];
    const k = off / Math.max(off * NEAREST, depth);
    return {
      x: (x * along[0] + y * along[1]) * k,
      y: (x * up[0] + y * up[1] + z * up[2]) * k,
    };
  };

  const footprint = frameFootprint(scene, field.half * SURVEY_REACH);
  const frame = frameAbout([
    { x: 0, y: 0 },
    project([0, 0, siteGround]),
    ...footprint.map(([x, y]) => project(groundAt(x, y))),
  ]);
  const span = frame.y1 - frame.y0;

  const hit = (x: number, y: number) =>
    groundMet(
      from,
      [
        forward[0] * off + along[0] * x + up[0] * y,
        forward[1] * off + along[1] * x + up[1] * y,
        forward[2] * off + up[2] * y,
      ],
      field,
      seen,
    );
  const across = footprintAcross(footprint, headingDeg);
  const pitch = latticePitch(across);
  const reach = { x0: Infinity, x1: -Infinity, y0: Infinity, y1: -Infinity };
  const n = SIDE_VIEW_CELLS;
  const halves = [0, 1].map((half) => {
    const x0 = frame.x0 + half * span;
    const values: number[] = [];
    const veil: number[] = [];
    for (let row = 0; row < n; row++) {
      for (let col = 0; col < n; col++) {
        const q = hit(
          x0 + ((col + 0.5) / n) * span,
          frame.y0 + ((row + 0.5) / n) * span,
        );
        if (!q) {
          values.push(field.min);
          veil.push(VEIL_EMPTY);
          continue;
        }
        reach.x0 = Math.min(reach.x0, q[0]);
        reach.x1 = Math.max(reach.x1, q[0]);
        reach.y0 = Math.min(reach.y0, q[1]);
        reach.y1 = Math.max(reach.y1, q[1]);
        // The height at the middle of the ground's own cell, as the other plots of it are coloured.
        values.push(
          field.at(cellCentre(q[0], pitch), cellCentre(q[1], pitch)) ?? q[2],
        );
        veil.push(VEIL_NONE);
      }
    }
    return { x0, x1: x0 + span, values, veil };
  });

  /* Ground a little in front of the point is the point's own slope, not something standing before it. */
  const slack = Math.max(field.half / 24, span * 0.03);
  const clear = (p: Vec3) => {
    const at = project(p);
    const met = hit(at.x, at.y + span * 0.006);
    if (!met) return true;
    const nearer = (p[0] - met[0]) * forward[0] + (p[1] - met[1]) * forward[1];
    return nearer < slack;
  };
  return {
    frame,
    project,
    upright,
    along,
    footprint,
    lattice: groundLattice(across, reach.x0, reach.x1, reach.y0, reach.y1),
    clear,
    drawn: (p) => seen(p) && clear(p),
    halves,
  };
}

/** The picture that holds these points with room about them, twice as wide as tall. */
function frameAbout(points: readonly PlotPoint[]): DotFrame {
  const xs = points.map((p) => p.x);
  const ys = points.map((p) => p.y);
  const lo = Math.min(...ys);
  const hi = Math.max(...ys);
  const left = Math.min(...xs);
  const right = Math.max(...xs);
  const span = Math.max(
    (hi - lo) / FILL_UP,
    (right - left) / SIDE_VIEW_ASPECT / FILL_ACROSS,
    MIN_SPAN_M,
  );
  const topped = hi + span * HEADROOM;
  const y1 =
    lo > topped - span * (1 - FOOTROOM) ? (hi + lo + span) / 2 : topped;
  const x0 = (left + right - SIDE_VIEW_ASPECT * span) / 2;
  return { x0, x1: x0 + SIDE_VIEW_ASPECT * span, y0: y1 - span, y1 };
}

/**
 * The first ground a line of the picture meets that is `shown`, or null for none. Ground that is not shown is passed through, and so is the cut edge of the survey, which is not a surface.
 * The line moves by what the steepest slope in the survey allows before it could reach the ground, so it crosses clear air in few steps.
 */
function groundMet(
  from: Vec3,
  way: Vec3,
  field: HeightField,
  shown: (p: Vec3) => boolean,
): Vec3 | null {
  const level = Math.hypot(way[0], way[1]);
  const inside = span(from, way, field.half);
  if (!inside || level === 0) return null;
  const closing = field.steepest * level - way[2];
  const least = (LEAST_STEP * field.half) / 12 / level;
  const gap = (t: number) => {
    const g = field.at(from[0] + way[0] * t, from[1] + way[1] * t);
    return g == null ? null : from[2] + way[2] * t - g;
  };
  let above: number | null = null;
  let t = inside[0];
  while (t <= inside[1]) {
    const over = gap(t);
    if (over == null) {
      t += least;
      continue;
    }
    if (over > 0) {
      // A line climbing faster than any slope meets nothing.
      if (closing <= 0) return null;
      if (way[2] >= 0 && from[2] + way[2] * t > field.max) return null;
      above = t;
      t += Math.max(least, over / closing);
      continue;
    }
    if (above != null) {
      let lo = above;
      let hi = t;
      for (let i = 0; i < 10; i++) {
        const mid = (lo + hi) / 2;
        if ((gap(mid) ?? 1) > 0) lo = mid;
        else hi = mid;
      }
      const x = from[0] + way[0] * hi;
      const y = from[1] + way[1] * hi;
      const met: Vec3 = [x, y, field.at(x, y) ?? from[2] + way[2] * hi];
      if (shown(met)) return met;
    }
    above = null;
    t += least;
  }
  return null;
}

/** Where a line enters and leaves the square of half width `half` about the site, or null when it misses it. */
function span(from: Vec3, way: Vec3, half: number): [number, number] | null {
  let enters = 0;
  let leaves = Infinity;
  for (const axis of [0, 1] as const) {
    if (way[axis] === 0) {
      if (Math.abs(from[axis]) > half) return null;
      continue;
    }
    const a = (-half - from[axis]) / way[axis];
    const b = (half - from[axis]) / way[axis];
    enters = Math.max(enters, Math.min(a, b));
    leaves = Math.min(leaves, Math.max(a, b));
  }
  return enters < leaves ? [enters, leaves] : null;
}
