import {
  conjugate,
  dot,
  normalize,
  type Quat,
  rotate,
  type Vec3,
} from "./math";
import type { CraftPart } from "./types";

/** What a part's contact with the ground depends on. */
export type ContactPart = Pick<
  CraftPart,
  "position" | "size" | "rotation" | "crashTolerance"
>;

/** Metres within which two parts count as meeting the ground together. */
const SAME_HEIGHT = 0.05;

/**
 * The speed over the ground a craft survives touching down at, as the game has
 * it: it destroys a part that meets the ground faster than that part's crash
 * tolerance, so the craft's limit is the smallest tolerance among the parts that
 * meet the ground first. Those are the lowest part along the craft's up axis at
 * the attitude it arrives in, and any part whose lowest point is at the same
 * height. `undefined` when one of them has no tolerance recorded.
 *
 * @param parts the parts still on the craft
 * @param attitude the craft's turn from its own frame to the body's, at touchdown
 * @param up the direction away from the body's centre at the touchdown place
 */
export function touchdownLimit(
  parts: readonly ContactPart[],
  attitude: Quat,
  up: Vec3,
): number | undefined {
  const upInCraft = normalize(rotate(conjugate(attitude), up));
  const lowest = parts.map((part) => {
    const upInPart = rotate(conjugate(part.rotation), upInCraft);
    const reach =
      (Math.abs(upInPart[0]) * part.size[0] +
        Math.abs(upInPart[1]) * part.size[1] +
        Math.abs(upInPart[2]) * part.size[2]) /
      2;
    return { part, bottom: dot(part.position, upInCraft) - reach };
  });
  if (lowest.length === 0) return undefined;
  const floor = Math.min(...lowest.map((l) => l.bottom));
  const touching = lowest.filter((l) => l.bottom <= floor + SAME_HEIGHT);
  const limits = touching.map((l) => l.part.crashTolerance);
  if (limits.some((l) => l === undefined)) return undefined;
  return Math.min(...(limits as number[]));
}
