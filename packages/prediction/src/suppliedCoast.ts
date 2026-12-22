import type { State } from "./conic";
import { add, dot, length, scale, sub, type Vec3 } from "./math";
import type { CoastSeed, SuppliedCoast } from "./types";

/** Metres apart a run's state and a supplied coast's first state may be and still be the same start. */
const SAME_PLACE = 1;

/**
 * The supplied coast that starts where `seed` does, about the same body at
 * the same run time and place, or `undefined` for none.
 */
export function coastFor(
  coasts: readonly SuppliedCoast[] | undefined,
  seed: Pick<CoastSeed, "t" | "body" | "pos">,
): SuppliedCoast | undefined {
  return coasts?.find(
    (c) =>
      c.body === seed.body &&
      Math.abs(c.t - seed.t) < 1e-6 &&
      c.states.length > 1 &&
      length(sub(c.states[0].pos, seed.pos)) <= SAME_PLACE,
  );
}

/**
 * The craft's state on a supplied coast at run time `t`, read between the
 * provider's points by the cubic through their places and velocities. This
 * reading between points is the prediction's own; the points are the
 * provider's. `undefined` outside the span the coast covers.
 */
export function stateOnCoast(
  coast: SuppliedCoast,
  t: number,
): State | undefined {
  const states = coast.states;
  const last = states.length - 1;
  if (last < 1 || t < states[0].t || t > states[last].t) return undefined;
  let lo = 0;
  let hi = last;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (states[mid].t <= t) lo = mid;
    else hi = mid;
  }
  const a = states[lo];
  const b = states[hi];
  const h = b.t - a.t;
  if (h <= 0) return { pos: a.pos, vel: a.vel };
  const s = (t - a.t) / h;
  const s2 = s * s;
  const s3 = s2 * s;
  const mix = (
    p0: Vec3,
    v0: Vec3,
    p1: Vec3,
    v1: Vec3,
    w: readonly [number, number, number, number],
  ): Vec3 =>
    add(
      add(scale(p0, w[0]), scale(v0, w[1] * h)),
      add(scale(p1, w[2]), scale(v1, w[3] * h)),
    );
  const pos = mix(a.pos, a.vel, b.pos, b.vel, [
    2 * s3 - 3 * s2 + 1,
    s3 - 2 * s2 + s,
    -2 * s3 + 3 * s2,
    s3 - s2,
  ]);
  const vel = scale(
    mix(a.pos, a.vel, b.pos, b.vel, [
      6 * s2 - 6 * s,
      3 * s2 - 4 * s + 1,
      -6 * s2 + 6 * s,
      3 * s2 - 2 * s,
    ]),
    1 / h,
  );
  return { pos, vel };
}

/** The two points of an orbit a craft turns at: the furthest from the body, and the nearest to it. */
export type Apsis = "apoapsis" | "periapsis";

/** A moment on a path, with the distance from the body's centre and the speed there. */
export interface Turn {
  t: number;
  radius: number;
  speed: number;
}

/**
 * Where a supplied coast next turns at `apsis` about the body it is relative
 * to, after run time `from`: from climbing to falling at an apoapsis, and from
 * falling to climbing at a periapsis. With `heading` the craft is already on
 * its way to it, so one at `from` itself counts. `undefined` when the coast
 * ends first.
 */
export function turnOnCoast(
  coast: SuppliedCoast,
  from: number,
  apsis: Apsis,
  heading = false,
): Turn | undefined {
  const towards = (t: number) => {
    const s = stateOnCoast(coast, t);
    if (s === undefined) return false;
    const climb = dot(s.pos, s.vel);
    return apsis === "apoapsis" ? climb > 0 : climb < 0;
  };
  let lo = from;
  let coming = heading || towards(from);
  for (const s of coast.states) {
    if (s.t < from) continue;
    const still = towards(s.t);
    if (coming && !still) {
      let hi = s.t;
      while (hi - lo > 0.05) {
        const mid = (lo + hi) / 2;
        if (towards(mid)) lo = mid;
        else hi = mid;
      }
      const at = stateOnCoast(coast, hi);
      return at
        ? { t: hi, radius: length(at.pos), speed: length(at.vel) }
        : undefined;
    }
    coming = still;
    lo = s.t;
  }
  return undefined;
}
