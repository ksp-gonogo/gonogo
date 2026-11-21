import {
  add,
  cross,
  dot,
  length,
  normalize,
  rotate,
  scale,
  sub,
  type Vec3,
} from "./math";
import type { CraftPart } from "./types";

/**
 * Where a craft on its wheels turns and what stops it turning, in the craft's
 * own frame. Positions along the craft are `along` metres forward on the
 * level and `height` metres up, both measured from the craft's origin.
 */
export interface RollGeometry {
  /** The craft's up, a unit vector in its frame. */
  up: Vec3;
  /** The way the craft rolls, a unit vector in its frame level with the ground. */
  level: Vec3;
  /** The lateral axis, a unit vector in its frame: a nose-up turn is a positive turn about it. */
  lateral: Vec3;
  /** The height of the ground contact points above the craft's origin. */
  ground: number;
  /** Where the main wheels meet the ground along the level. */
  mainAlong: number;
  /** Where the nose wheel meets the ground along the level. */
  noseAlong: number;
  /** The nose-up angle at which a point of the craft behind the main wheels meets the ground, in radians. Infinite when none does. */
  tailStrike: number;
}

/** Why a craft has no roll geometry. */
export type NoRoll =
  /** No wheel is down. */
  | "no-wheels"
  /** The wheels are not a nose wheel ahead of the centre of mass and main wheels behind it. */
  | "gear-layout";

const UP: Vec3 = [0, 1, 0];

/** The craft's forward axis laid level with the ground, or `undefined` for a craft that points straight up or down. */
export function levelForward(forward: Vec3, up: Vec3 = UP): Vec3 | undefined {
  const flat = sub(forward, scale(up, dot(forward, up)));
  return length(flat) < 1e-6 ? undefined : normalize(flat);
}

/** The eight corners of a part's bounding box, in the craft's frame. */
function corners(part: CraftPart): Vec3[] {
  const [hx, hy, hz] = [part.size[0] / 2, part.size[1] / 2, part.size[2] / 2];
  const out: Vec3[] = [];
  for (const sx of [-1, 1])
    for (const sy of [-1, 1])
      for (const sz of [-1, 1])
        out.push(
          add(
            part.position,
            rotate(part.rotation, [sx * hx, sy * hy, sz * hz]),
          ),
        );
  return out;
}

/**
 * Works out how a craft rolls and turns on its wheels from where they meet
 * the ground. The craft stands with its up along `up` (the editor's up, +Y,
 * unless the craft's frame turns it) and its nose along `forward`. The main wheels are those the centre of mass is
 * ahead of, and the nose wheel is the one ahead of it.
 */
export function rollGeometry(
  parts: readonly CraftPart[],
  centreOfMass: Vec3,
  forward: Vec3,
  turnedUp: Vec3 = UP,
): RollGeometry | NoRoll {
  /* A turn leaves rounding dust on an axis-aligned vector, which would shift contact heights a hair. */
  const settled = (c: number) => (Math.abs(c) < 1e-9 ? 0 : c);
  const up = normalize([
    settled(turnedUp[0]),
    settled(turnedUp[1]),
    settled(turnedUp[2]),
  ]);
  const contacts = parts.flatMap((part) => {
    const wheel = part.wheel;
    if (!wheel?.deployed) return [];
    const centre = add(part.position, rotate(part.rotation, wheel.centre));
    return [sub(centre, scale(up, wheel.radius))];
  });
  if (contacts.length === 0) return "no-wheels";

  const level = levelForward(forward, up);
  if (!level) return "gear-layout";
  const lateral = normalize(cross(level, up));
  const along = (p: Vec3) => dot(p, level);
  const height = (p: Vec3) => dot(p, up);

  const centreAlong = along(centreOfMass);
  const aft = contacts.filter((c) => along(c) < centreAlong);
  const fore = contacts.filter((c) => along(c) > centreAlong);
  if (aft.length === 0 || fore.length === 0) return "gear-layout";
  const mean = (list: readonly Vec3[]) =>
    list.reduce((sum, c) => sum + along(c), 0) / list.length;
  const mainAlong = mean(aft);
  const noseAlong = mean(fore);
  const ground = Math.min(...contacts.map(height));

  let tailStrike = Number.POSITIVE_INFINITY;
  for (const part of parts) {
    if (part.wheel) continue;
    for (const corner of corners(part)) {
      const back = mainAlong - along(corner);
      if (back <= 1e-6) continue;
      const up = Math.max(0, height(corner) - ground);
      tailStrike = Math.min(tailStrike, Math.atan2(up, back));
    }
  }

  return {
    up,
    level,
    lateral,
    ground,
    mainAlong,
    noseAlong,
    tailStrike,
  };
}

/** How far the centre of mass stands above the ground contact points of a craft on its wheels, in metres. */
export function standingOnWheels(
  geometry: RollGeometry,
  centreOfMass: Vec3,
): number {
  return dot(centreOfMass, geometry.up) - geometry.ground;
}
