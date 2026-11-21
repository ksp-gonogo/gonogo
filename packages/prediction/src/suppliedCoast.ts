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

/**
 * Where a supplied coast comes closest to the body it is relative to, at or
 * after run time `from`: the moment, the distance from the body's centre and
 * the speed there. `undefined` when the path is still closing at its end.
 */
export function closestOnCoast(
  coast: SuppliedCoast,
  from: number,
): { t: number; radius: number; speed: number } | undefined {
  const closing = (t: number) => {
    const s = stateOnCoast(coast, t);
    return s !== undefined && dot(s.pos, s.vel) < 0;
  };
  const after = coast.states.filter((s) => s.t >= from);
  let lo = from;
  for (const s of after) {
    if (!closing(s.t)) {
      let hi = s.t;
      while (hi - lo > 0.05) {
        const mid = (lo + hi) / 2;
        if (closing(mid)) lo = mid;
        else hi = mid;
      }
      const at = stateOnCoast(coast, hi);
      return at
        ? { t: hi, radius: length(at.pos), speed: length(at.vel) }
        : undefined;
    }
    lo = s.t;
  }
  return undefined;
}
