import { flipped } from "./frame";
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

/** A solar panel's line of sight to the star, in its part's frame as the game's own axes have it. */
export interface PanelRay {
  /** The point the game casts from, in metres. */
  origin: Vec3;
  /** Metres the start of the line is moved toward the star. */
  offset: number;
  /** The axis a tracking panel turns about, which the origin rides round. Absent for a panel with no pivot. */
  pivot?: { origin: Vec3; axis: Vec3 };
}

interface Solid {
  partId: string;
  /* Each face as an outward unit normal and its distance from the origin along it. */
  normals: Vec3[];
  distances: number[];
  centre: Vec3;
  radius: number;
}

const AXES: readonly Vec3[] = [
  [1, 0, 0],
  [0, 1, 0],
  [0, 0, 1],
];

/* A face thinner than this in metres squared gives no direction to stand a plane on. */
const NO_FACE = 1e-12;

function solidOf(
  partId: string,
  points: readonly Vec3[],
  triangles: readonly number[],
): Solid | undefined {
  if (points.length === 0) return undefined;
  let centre: Vec3 = [0, 0, 0];
  for (const p of points) centre = add(centre, p);
  centre = scale(centre, 1 / points.length);
  const normals: Vec3[] = [];
  const distances: number[] = [];
  /*
   * The box about the points bounds the solid first, so a mesh that is one
   * flat sheet, whose faces give a single plane and no inside to turn it
   * from, is a thin slab and not half of space.
   */
  for (const axis of AXES) {
    let low = Number.POSITIVE_INFINITY;
    let high = Number.NEGATIVE_INFINITY;
    for (const p of points) {
      const at = dot(p, axis);
      if (at < low) low = at;
      if (at > high) high = at;
    }
    normals.push(axis, scale(axis, -1));
    distances.push(high, 0 - low);
  }
  for (let i = 0; i + 2 < triangles.length; i += 3) {
    const a = points[triangles[i]];
    const b = points[triangles[i + 1]];
    const c = points[triangles[i + 2]];
    if (!a || !b || !c) continue;
    const raw = cross(sub(b, a), sub(c, a));
    if (dot(raw, raw) < NO_FACE) continue;
    /* The solid is convex, so its middle is behind every face, whichever way the triangle winds. */
    const facing = dot(raw, sub(centre, a)) > 0 ? scale(raw, -1) : raw;
    const normal = normalize(facing);
    normals.push(normal);
    distances.push(dot(normal, a));
  }
  let radius = 0;
  for (const p of points) radius = Math.max(radius, length(sub(p, centre)));
  return { partId, normals, distances, centre, radius };
}

/**
 * The craft's solid parts in the craft's own frame, for asking whether one of
 * them stands between a solar panel and the star.
 */
export class CraftSolids {
  private readonly solids: Solid[] = [];
  private readonly placed = new Map<string, CraftPart>();

  /** `parts` in the frame a run is flown in; each part's solids and a panel's ray are in the game's axes, which that frame mirrors. */
  constructor(parts: readonly CraftPart[]) {
    for (const part of parts) {
      this.placed.set(part.id, part);
      for (const solid of part.colliders ?? []) {
        const points: Vec3[] = [];
        for (let i = 0; i + 2 < solid.points.length; i += 3)
          points.push(
            this.inCraft(part, [
              solid.points[i],
              solid.points[i + 1],
              solid.points[i + 2],
            ]),
          );
        const made = solidOf(part.id, points, solid.triangles);
        if (made) this.solids.push(made);
      }
    }
  }

  /** True when the craft's solids are known, so a panel's line can be tested at all. */
  get known(): boolean {
    return this.solids.length > 0;
  }

  private inCraft(part: CraftPart, local: Vec3): Vec3 {
    return add(part.position, rotate(part.rotation, flipped(local)));
  }

  /**
   * Whether a solid of a part that is aboard, other than the panel's own,
   * lies on the line from the panel toward the star, as the game tests it: one
   * line from the ray's origin moved its offset toward the star. A solid the
   * line starts inside does not stop it, which is the game's rule for a ray
   * cast from within a collider. `toStar` is a unit vector in the craft's
   * frame, and `turned` is how far a tracking panel has turned about its pivot
   * from where the ray's origin was read, in radians.
   */
  shaded(
    partId: string,
    ray: PanelRay,
    toStar: Vec3,
    turned: number,
    aboard: (partId: string) => boolean,
  ): boolean {
    const part = this.placed.get(partId);
    if (!part) return false;
    let origin = ray.origin;
    if (ray.pivot && turned !== 0) {
      const axis = normalize(ray.pivot.axis);
      const arm = sub(origin, ray.pivot.origin);
      const cos = Math.cos(turned);
      const sin = Math.sin(turned);
      origin = add(
        ray.pivot.origin,
        add(
          add(scale(arm, cos), scale(cross(axis, arm), sin)),
          scale(axis, dot(axis, arm) * (1 - cos)),
        ),
      );
    }
    const from = add(this.inCraft(part, origin), scale(toStar, ray.offset));
    for (const solid of this.solids) {
      if (solid.partId === partId || !aboard(solid.partId)) continue;
      const to = sub(solid.centre, from);
      const along = dot(to, toStar);
      if (along < 0 - solid.radius) continue;
      if (dot(to, to) - along * along > solid.radius * solid.radius) continue;
      let enter = Number.NEGATIVE_INFINITY;
      let leave = Number.POSITIVE_INFINITY;
      for (let i = 0; i < solid.normals.length && enter <= leave; i++) {
        const closing = dot(solid.normals[i], toStar);
        const outside = dot(solid.normals[i], from) - solid.distances[i];
        if (Math.abs(closing) < 1e-9) {
          if (outside > 0) enter = Number.POSITIVE_INFINITY;
          continue;
        }
        const at = (0 - outside) / closing;
        if (closing < 0) enter = Math.max(enter, at);
        else leave = Math.min(leave, at);
      }
      if (enter > 0 && enter <= leave) return true;
    }
    return false;
  }
}
