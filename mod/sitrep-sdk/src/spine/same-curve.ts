import type { Vec3Tuple } from "./kepler";
import type { CoastAsk, PathState } from "./path-source";
import { vecCross as cross, vecNorm as norm, vecSub as sub } from "./vector";

/**
 * How far apart two asks may put the craft's orbit and the craft on it, as a
 * share of the orbit's size, and still be one curve on screen. A craft whose
 * orbit a model works out gets new elements with every reading though it
 * coasts on, and these stay within this share of the first for minutes; under
 * thrust they leave it within a second.
 */
export const SAME_CURVE = 5e-4;

/**
 * How far an orbit may move from one reading to the next and still be the same
 * craft's, as a share of its size. Thrust moves it a few hundredths a second at
 * most; a change of craft or of body moves it further.
 */
const SAME_CRAFT = 0.1;

/** How far one place is from another, in metres, or one velocity from another in m/s. */
export const apart = (a: Vec3Tuple, b: Vec3Tuple): number => norm(sub(a, b));

/**
 * What a state keeps all the way round its orbit: its angular momentum, which
 * fixes the orbit's plane and with the other its size, and the vector from the
 * body towards the low point as long as the eccentricity, which fixes its
 * shape and which way it lies. Both stay well defined on a circle, where the
 * low point's own angle does not.
 */
function kept(ask: CoastAsk): { momentum: Vec3Tuple; lowPoint: Vec3Tuple } {
  const momentum = cross(ask.pos, ask.vel);
  const far = norm(ask.pos);
  const swept = cross(ask.vel, momentum);
  return {
    momentum,
    lowPoint: [
      swept[0] / ask.mu - ask.pos[0] / far,
      swept[1] / ask.mu - ask.pos[1] / far,
      swept[2] / ask.mu - ask.pos[2] / far,
    ],
  };
}

/** Whether two asks are for orbits about one body within `tolerance` of each other in plane, size and shape. */
export function sameShape(
  was: CoastAsk,
  now: CoastAsk,
  tolerance: number,
): boolean {
  if (was.mu !== now.mu || was.bodyIndex !== now.bodyIndex) return false;
  const [a, b] = [kept(was), kept(now)];
  return (
    apart(a.momentum, b.momentum) <= tolerance * norm(b.momentum) &&
    apart(a.lowPoint, b.lowPoint) <= tolerance
  );
}

/** Whether the orbit `now` asks about can be the one `was` asked about a reading earlier, moved on by thrust at most. */
export function followsOn(was: CoastAsk, now: CoastAsk): boolean {
  return sameShape(was, now, SAME_CRAFT);
}

/** Where the answered path has the craft at `ut`, read between the two answered points either side, or null outside them. */
export function placeOn(
  points: readonly Pick<PathState, "ut" | "pos">[],
  ut: number,
): Vec3Tuple | null {
  if (
    points.length < 2 ||
    ut < points[0].ut ||
    ut > points[points.length - 1].ut
  )
    return null;
  let i = 0;
  while (i + 2 < points.length && points[i + 1].ut <= ut) i++;
  const a = points[i];
  const b = points[i + 1];
  const along = b.ut > a.ut ? (ut - a.ut) / (b.ut - a.ut) : 0;
  /* The distance and the direction are each drawn between the two points, so the chord of the orbit is not cut. */
  const chord: Vec3Tuple = [
    a.pos[0] + along * (b.pos[0] - a.pos[0]),
    a.pos[1] + along * (b.pos[1] - a.pos[1]),
    a.pos[2] + along * (b.pos[2] - a.pos[2]),
  ];
  const far = norm(a.pos) + along * (norm(b.pos) - norm(a.pos));
  const scale = far / norm(chord);
  return [chord[0] * scale, chord[1] * scale, chord[2] * scale];
}
