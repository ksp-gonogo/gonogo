import type { PilotAttitude } from "./providers";

/** The velocity the navball shows, and so the one SAS's prograde and retrograde follow. */
export type NavballSpeed = "orbit" | "surface";

/** The navball as the game keeps it: what it shows, and the side of the switch the game last put the craft on. */
export interface Navball {
  shown: NavballSpeed;
  side: NavballSpeed;
}

/* The share of a body's radius a craft climbs past for the navball to go to orbit speed, and falls below for it to go to surface speed. These are the game's own defaults, which every stock body has. */
const ORBIT_ABOVE = 0.06;
const SURFACE_BELOW = 0.055;

/**
 * The navball at `altitude` over a body of `radius`, both in metres, from what
 * it was the look before. `first` is what it showed at the start of the run.
 *
 * The game changes what the navball shows only as the craft crosses, so a
 * speed the operator picked by hand stays until then. Between the two heights
 * the side is the one the craft came from.
 */
export function navballAt(
  before: Navball | undefined,
  first: NavballSpeed,
  altitude: number,
  radius: number,
): Navball {
  let side = before?.side ?? first;
  if (altitude > radius * ORBIT_ABOVE) side = "orbit";
  if (altitude < radius * SURFACE_BELOW) side = "surface";
  if (!before) return { shown: first, side };
  return side === before.side ? before : { shown: side, side };
}

/** `attitude` along the velocity the navball shows, where it follows one at all. */
export const alongNavball = (
  attitude: PilotAttitude,
  navball: Navball | undefined,
): PilotAttitude =>
  navball && (attitude.kind === "prograde" || attitude.kind === "retrograde")
    ? { ...attitude, frame: navball.shown }
    : attitude;
