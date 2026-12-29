import { clamp, DEG, dot, length, type Vec3 } from "./math";

/** Degrees the nose moves back away from the attitude asked for at which the craft counts as not holding it. */
const STRAYED = 40;
/** Degrees the attitude asked for changes by at once for the craft to be starting a new turn. */
const NEW_TURN = 10;

const between = (a: Vec3, b: Vec3): number =>
  Math.acos(clamp(dot(a, b) / (length(a) * length(b)), -1, 1)) / DEG;

/** How a craft has followed the attitude its pilot asks for, since that last changed at once. */
export interface AttitudeFollowed {
  asked: Vec3;
  /** The fewest degrees the nose has been from `asked`. */
  closest: number;
  /** True while the nose is well further from `asked` than it has been. */
  strayed: boolean;
}

/**
 * Takes the next look at a craft whose nose points along `nose` while its pilot
 * asks for `asked`, both in the same frame. `before` is the look before, or
 * `undefined` when the pilot was asking for nothing.
 *
 * A turn asked for all at once starts far from its attitude and closes on it,
 * so the craft has strayed only once it goes back the other way by more than a
 * turn that swings past does. An attitude that moves a little at a time, as one
 * along the path does, is one attitude throughout.
 */
export function followAttitude(
  before: AttitudeFollowed | undefined,
  asked: Vec3,
  nose: Vec3,
): AttitudeFollowed {
  const off = between(nose, asked);
  const turning = !before || between(before.asked, asked) > NEW_TURN;
  const closest = turning ? off : Math.min(before.closest, off);
  return { asked, closest, strayed: off - closest > STRAYED };
}
