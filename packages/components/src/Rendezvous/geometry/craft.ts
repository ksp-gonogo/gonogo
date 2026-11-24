import { PerfBudget } from "@ksp-gonogo/core";
import { type SuppliedCoast, stateOnCoast } from "@ksp-gonogo/prediction";
import { crossProduct, dot, norm, sub, unitVector, type Vec3 } from "./kepler";

export type Point2 = readonly [number, number];

/** The closest approach the provider reports: when and how near, plain numbers. */
export interface Approach {
  /** Universal time of the minimum separation, seconds. */
  time: number;
  /** The separation then, metres. */
  distance: number;
}

/** What the Far and Approach circles of a craft or port target are drawn from. */
export interface CraftGeometry {
  /** Both orbits and both craft projected into the target's orbital plane, metres, with the body at the origin. */
  plane: {
    chaserOrbit: Point2[];
    targetOrbit: Point2[];
    chaser: Point2;
    target: Point2;
    /** Where the target will be at closest approach, when the provider reports one. */
    targetAtApproach: Point2 | null;
  };
  /** Whether the two orbit lines are far enough apart to draw as two. */
  apart: boolean;
  bodyRadius: number | undefined;
  /** The target's distance from the body's centre, metres. */
  targetRadius: number;
  /** The angle at the body from you to the target, degrees. */
  phase: number | null;
  relativeInclination: number | null;
  /** You relative to the target, in the target's frame: x outward, y along its track, z along its normal. */
  relative: Vec3;
  range: number;
  /** Your predicted track relative to the target up to the closest approach. */
  track: Vec3[] | null;
  /** The closest-approach point in the same frame. */
  approachRelative: Vec3 | null;
  approach: Approach | null;
}

/** The largest gap between two orbit lines, as a share of the larger orbit's radius, above which they read as two. */
export const APART_SHARE = 0.03;
/** How far ahead the predicted track runs when no closest approach is reported, seconds. */
const DEFAULT_HORIZON_S = 600;
const MAX_HORIZON_S = 900;
const MIN_HORIZON_S = 5;
/** Points the predicted track is drawn with. */
const TRACK_POINTS = 60;
/** Radians in a degree. */
const RAD = Math.PI / 180;

/**
 * Orbit figures built per second. One is built when either craft's orbit
 * changes, a few a second at most; building one every frame is the regression.
 */
const ORBIT_FIGURE_BUDGET = new PerfBudget({
  name: "craftOrbitFigure builds/sec",
  threshold: 20,
  windowMs: 1000,
  unit: "builds",
});

function project(points: readonly Vec3[], e1: Vec3, e2: Vec3): Point2[] {
  return points.map((p) => [dot(p, e1), dot(p, e2)] as const);
}

/** A craft's place and velocity at `ut` on the provider's path, or null outside it. */
function on(path: SuppliedCoast, ut: number): { r: Vec3; v: Vec3 } | null {
  const s = stateOnCoast(path, ut);
  return s ? { r: s.pos, v: s.vel } : null;
}

/** The largest distance from a point of `a` to the nearest point of `b`, over the larger radius of the two. */
export function orbitSpread(
  a: readonly Point2[],
  b: readonly Point2[],
): number {
  let worst = 0;
  let radius = 0;
  for (const p of a) {
    let nearest = Number.POSITIVE_INFINITY;
    for (const q of b)
      nearest = Math.min(nearest, Math.hypot(p[0] - q[0], p[1] - q[1]));
    worst = Math.max(worst, nearest);
    radius = Math.max(radius, Math.hypot(p[0], p[1]));
  }
  for (const q of b) radius = Math.max(radius, Math.hypot(q[0], q[1]));
  return radius === 0 ? 0 : worst / radius;
}

/** The parts of the craft circles that depend on the two paths and not on the instant. */
export interface CraftOrbitFigure {
  e1: Vec3;
  e2: Vec3;
  chaserOrbit: Point2[];
  targetOrbit: Point2[];
  apart: boolean;
}

/* The target's orbital plane at `ut`: x toward its ascending node, or the reference direction on an equatorial orbit, y ninety degrees on, the normal out of the screen. */
function planeOf(t: { r: Vec3; v: Vec3 }): { e1: Vec3; e2: Vec3 } {
  const normal = unitVector(crossProduct(t.r, t.v));
  const node = crossProduct([0, 0, 1], normal);
  /* An equatorial plane has no ascending node, so x is the game's own reference direction. */
  const e1: Vec3 = norm(node) < 1e-9 ? [1, 0, 0] : unitVector(node);
  return { e1, e2: unitVector(crossProduct(normal, e1)) };
}

/* One lap of a path from `ut`, or as much of it as the path holds, as `count` points. */
function lap(
  path: SuppliedCoast,
  ut: number,
  period: number | null,
  count: number,
): Vec3[] {
  const end = path.states.at(-1)?.t ?? ut;
  const span = Math.min(period ?? end - ut, end - ut);
  const points: Vec3[] = [];
  for (let k = 0; k <= count; k++) {
    const s = on(path, ut + (span * k) / count);
    if (s) points.push(s.r);
  }
  return points;
}

/**
 * Both orbit outlines in the target's orbital plane, one lap of each
 * provider path from `ut`, and whether they read as two. Null while either
 * path does not reach `ut`.
 */
export function craftOrbitFigure(
  chaser: SuppliedCoast,
  target: SuppliedCoast,
  ut: number,
  periods: { chaser: number | null; target: number | null },
): CraftOrbitFigure | null {
  const t = on(target, ut);
  if (!t) return null;
  ORBIT_FIGURE_BUDGET.record();
  const { e1, e2 } = planeOf(t);
  const chaserOrbit = project(lap(chaser, ut, periods.chaser, 120), e1, e2);
  const targetOrbit = project(lap(target, ut, periods.target, 120), e1, e2);
  return {
    e1,
    e2,
    chaserOrbit,
    targetOrbit,
    apart: orbitSpread(chaserOrbit, targetOrbit) > APART_SHARE,
  };
}

/** The chaser's place in the target's local frame at `ut`: `x` outward along the target's radius, `y` along its track, `z` along its orbit normal. */
function relativeAt(
  chaser: SuppliedCoast,
  target: SuppliedCoast,
  ut: number,
): Vec3 | null {
  const c = on(chaser, ut);
  const t = on(target, ut);
  if (c === null || t === null) return null;
  return relativeOf(c, t);
}

/* The chaser at `c` relative to the target at `t`, in the target's local frame. */
function relativeOf(c: { r: Vec3; v: Vec3 }, t: { r: Vec3; v: Vec3 }): Vec3 {
  const radial = unitVector(t.r);
  const normal = unitVector(crossProduct(t.r, t.v));
  const along = crossProduct(normal, radial);
  const d = sub(c.r, t.r);
  return [dot(d, radial), dot(d, along), dot(d, normal)];
}

/**
 * Everything the craft circles need from the two craft's provider paths at
 * one instant. Null while either path does not reach the instant.
 */
export function craftGeometry(input: {
  chaser: SuppliedCoast;
  target: SuppliedCoast;
  ut: number;
  approach?: Approach | null;
  bodyRadius?: number;
  /**
   * Where you are relative to the target in the target's frame, measured
   * between the two ports. It stands in for the figure the two paths give,
   * which is centre of mass to centre of mass, and the predicted track moves
   * with it so it still starts at your mark.
   */
  relative?: Vec3 | null;
  /** The figure for these two paths, when the caller holds it across instants. */
  figure: CraftOrbitFigure;
  /** Both craft at the closest approach, from the provider, where it lies beyond the paths. */
  atApproach?: {
    chaser: { pos: Vec3; vel: Vec3 };
    target: { pos: Vec3; vel: Vec3 };
  };
}): CraftGeometry | null {
  const { chaser, target, ut } = input;
  const c = on(chaser, ut);
  const t = on(target, ut);
  const fromPaths = relativeAt(chaser, target, ut);
  if (c === null || t === null || fromPaths === null) return null;
  const relative = input.relative ?? fromPaths;
  const shift = (p: Vec3): Vec3 =>
    input.relative
      ? [
          p[0] + relative[0] - fromPaths[0],
          p[1] + relative[1] - fromPaths[1],
          p[2] + relative[2] - fromPaths[2],
        ]
      : p;
  const { e1, e2, chaserOrbit, targetOrbit, apart } = input.figure;
  const approach = input.approach ?? null;
  const approachAhead =
    approach !== null && Number.isFinite(approach.time) && approach.time > ut
      ? approach
      : null;
  const atApproach = input.atApproach;
  const targetAtApproach = approachAhead
    ? (on(target, approachAhead.time) ??
      (atApproach
        ? { r: atApproach.target.pos, v: atApproach.target.vel }
        : null))
    : null;
  const horizon = approachAhead
    ? Math.min(Math.max(approachAhead.time - ut, MIN_HORIZON_S), MAX_HORIZON_S)
    : DEFAULT_HORIZON_S;
  const track: Vec3[] = [];
  for (let k = 0; k <= TRACK_POINTS; k++) {
    const p = relativeAt(chaser, target, ut + (horizon * k) / TRACK_POINTS);
    if (p === null) break;
    track.push(shift(p));
  }
  const chaserNormal = unitVector(crossProduct(c.r, c.v));
  const targetNormal = unitVector(crossProduct(t.r, t.v));
  const approachAt = approachAhead
    ? (relativeAt(chaser, target, approachAhead.time) ??
      (atApproach
        ? relativeOf(
            { r: atApproach.chaser.pos, v: atApproach.chaser.vel },
            { r: atApproach.target.pos, v: atApproach.target.vel },
          )
        : null))
    : null;
  return {
    plane: {
      chaserOrbit,
      targetOrbit,
      chaser: [dot(c.r, e1), dot(c.r, e2)],
      target: [dot(t.r, e1), dot(t.r, e2)],
      targetAtApproach: targetAtApproach
        ? [dot(targetAtApproach.r, e1), dot(targetAtApproach.r, e2)]
        : null,
    },
    apart,
    bodyRadius: input.bodyRadius,
    targetRadius: norm(t.r),
    phase:
      Math.atan2(dot(crossProduct(c.r, t.r), chaserNormal), dot(c.r, t.r)) /
      RAD,
    relativeInclination:
      Math.atan2(
        norm(crossProduct(chaserNormal, targetNormal)),
        dot(chaserNormal, targetNormal),
      ) / RAD,
    relative,
    range: norm(relative),
    track: track.length > 1 ? track : null,
    approachRelative: approachAt === null ? null : shift(approachAt),
    approach: approachAhead,
  };
}
