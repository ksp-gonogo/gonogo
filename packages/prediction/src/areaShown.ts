import { flipped } from "./frame";
import {
  add,
  cross,
  dot,
  normalize,
  type Quat,
  rotate,
  type Vec3,
} from "./math";

/** One part of a craft as the game shades it: where it stands, how it is turned, the box it fills and what its six faces show. The place and the turn are in the run's frame, and the box and the faces along the part's own axes as the game has them. */
export interface ShadedPart {
  /** The part's place on the craft, in metres. */
  at: Vec3;
  /** How the part is turned on the craft. */
  turn: Quat;
  /** The centre and the size of the box the game takes the part to fill, along the part's own axes, in metres. */
  boxCentre: readonly [number, number, number];
  boxSize: readonly [number, number, number];
  /** The area of the faces toward the part's +x, -x, +y, -y, +z and -z that no part joined to it covers, in m². */
  faces: readonly number[];
  /** The share of the light on the part that it absorbs, from 0 to 1. */
  absorptivity: number;
}

/** A part as it is seen from one direction: what it absorbs with nothing shading it, how near the viewer it reaches, and its corners across the line of sight. */
interface Seen {
  area: number;
  front: number;
  corners: readonly (readonly [number, number])[];
}

/* The game flattens each box onto axes of its own scene, whose turn about the line of sight the run does not know, so the area is the mean over a quarter turn of them, after which the shading repeats. */
const ROLLS = 8;

const CORNERS: readonly Vec3[] = [-0.5, 0.5].flatMap((x) =>
  [-0.5, 0.5].flatMap((y) => [-0.5, 0.5].map((z): Vec3 => [x, y, z])),
);

/**
 * The absorbing area `parts` show a viewer in the unit direction `toward`, in
 * m², shaded as the game shades a craft in flight
 * (`FlightIntegrator.UpdateOcclusionBody`): each part's box is taken as the
 * upright rectangle around it across the line of sight, and from the part
 * nearest the viewer back, a part loses the share of its rectangle that each
 * nearer one covers.
 */
export function areaShown(parts: readonly ShadedPart[], toward: Vec3): number {
  const across = normalize(
    Math.abs(toward[0]) < 0.9
      ? [0, toward[2], -toward[1]]
      : [toward[1], -toward[0], 0],
  );
  const other = cross(toward, across);
  const seen = parts
    .map((part) => seenFrom(part, toward, across, other))
    .sort((a, b) => b.front - a.front);
  let sum = 0;
  for (let i = 0; i < ROLLS; i++)
    sum += shaded(seen, (i * Math.PI) / 2 / ROLLS);
  return sum / ROLLS;
}

function seenFrom(
  part: ShadedPart,
  toward: Vec3,
  across: Vec3,
  other: Vec3,
): Seen {
  const [right, left, up, down, forward, back] = part.faces;
  const facing = (axis: Vec3, positive: number, negative: number) => {
    const along = dot(rotate(part.turn, flipped(axis)), toward);
    return along > 0 ? along * positive : -along * negative;
  };
  const area =
    part.absorptivity *
    (facing([1, 0, 0], right, left) +
      facing([0, 1, 0], up, down) +
      facing([0, 0, 1], forward, back));
  let front = Number.NEGATIVE_INFINITY;
  const corners = CORNERS.map((c) => {
    const [x, y, z] = part.boxCentre;
    const [wide, high, deep] = part.boxSize;
    const corner: Vec3 = [x + c[0] * wide, y + c[1] * high, z + c[2] * deep];
    const place = add(part.at, rotate(part.turn, flipped(corner)));
    front = Math.max(front, dot(place, toward));
    return [dot(place, across), dot(place, other)] as const;
  });
  return { area, front, corners };
}

/** The area of `seen`, nearest first, with the rectangles' sides turned `roll` radians about the line of sight. */
function shaded(seen: readonly Seen[], roll: number): number {
  const cos = Math.cos(roll);
  const sin = Math.sin(roll);
  const covering: { u0: number; u1: number; v0: number; v1: number }[] = [];
  let total = 0;
  for (const part of seen) {
    const box = {
      u0: Number.POSITIVE_INFINITY,
      u1: Number.NEGATIVE_INFINITY,
      v0: Number.POSITIVE_INFINITY,
      v1: Number.NEGATIVE_INFINITY,
    };
    for (const [a, b] of part.corners) {
      const u = a * cos + b * sin;
      const v = b * cos - a * sin;
      box.u0 = Math.min(box.u0, u);
      box.u1 = Math.max(box.u1, u);
      box.v0 = Math.min(box.v0, v);
      box.v1 = Math.max(box.v1, v);
    }
    const whole = (box.u1 - box.u0) * (box.v1 - box.v0);
    let lit = 1;
    if (whole > 0)
      for (const near of covering) {
        const wide = Math.min(near.u1, box.u1) - Math.max(near.u0, box.u0);
        const high = Math.min(near.v1, box.v1) - Math.max(near.v0, box.v0);
        if (wide > 0 && high > 0) lit -= (wide * high) / whole;
        /* The game takes a part left with a thousandth or less as wholly shaded, and one wholly shaded covers nothing. */
        if (lit <= 0.001) {
          lit = 0;
          break;
        }
      }
    total += part.area * lit;
    if (lit > 0) covering.push(box);
  }
  return total;
}

/* The directions the area is worked out at: this many steps along each side of a cube around the craft, 3.75 degrees apart at the middle of a side. */
const STEPS = 24;

/**
 * {@link areaShown} for one craft, quick enough to ask at every step of a
 * flight: each direction takes the area between the four nearest of a fixed set
 * of directions, each worked out the first time it is needed.
 */
export function areaByDirection(
  parts: readonly ShadedPart[],
): (toward: Vec3) => number {
  const known = new Map<number, number>();
  const at = (side: number, sign: number, i: number, j: number) => {
    const key = ((side * 2 + (sign > 0 ? 1 : 0)) * 64 + i) * 64 + j;
    let area = known.get(key);
    if (area === undefined) {
      const point: [number, number, number] = [0, 0, 0];
      point[side] = sign;
      point[(side + 1) % 3] = (2 * i) / STEPS - 1;
      point[(side + 2) % 3] = (2 * j) / STEPS - 1;
      area = areaShown(parts, normalize(point));
      known.set(key, area);
    }
    return area;
  };
  return (toward) => {
    const [x, y, z] = toward.map(Math.abs);
    const side = x >= y && x >= z ? 0 : y >= z ? 1 : 2;
    const reach = Math.abs(toward[side]);
    const along = (axis: number) =>
      ((toward[axis % 3] / reach + 1) * STEPS) / 2;
    const u = along(side + 1);
    const v = along(side + 2);
    const i = Math.min(STEPS - 1, Math.floor(u));
    const j = Math.min(STEPS - 1, Math.floor(v));
    const sign = Math.sign(toward[side]);
    const row = (across: number) =>
      at(side, sign, across, j) * (1 - v + j) +
      at(side, sign, across, j + 1) * (v - j);
    return row(i) * (1 - u + i) + row(i + 1) * (u - i);
  };
}
