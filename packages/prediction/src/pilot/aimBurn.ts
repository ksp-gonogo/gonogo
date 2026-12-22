import { orbitSpeedAt } from "@ksp-gonogo/sitrep-sdk/maths";
import { nextTurn, type PathedState, type TurnAbout } from "../flightPaths";
import { length, scale } from "../math";
import type { Apsis } from "../suppliedCoast";

/** Metres of the radius asked for within which a path's turn is taken as at it. */
const AT_IT = 100;
/** The most paths asked for in aiming one burn. */
const TRIES = 16;

/** The energy a kilogram of craft has at `speed` and `r` metres from a body of parameter `mu`. */
export const energyAt = (speed: number, r: number, mu: number): number =>
  (speed * speed) / 2 - mu / r;

/** The speed at `r` metres from a body of parameter `mu` that a kilogram of craft with `energy` moves at. */
export const speedAtEnergy = (energy: number, r: number, mu: number): number =>
  orbitSpeedAt(mu, r, -mu / (2 * energy)) ?? 0;

/**
 * The energy a burn along the craft's motion or against it must leave the craft
 * with, per kilogram, for its path to turn at `apsis` `wanted` metres from the
 * body's centre. `guess` is the speed to try first. `"conic"` where the
 * provider's path is the conic of the craft's state, and `undefined` where no
 * path it gives turns there.
 */
export async function aimAtTurn(
  s: PathedState,
  apsis: Apsis,
  wanted: number,
  guess: number,
  about: TurnAbout,
): Promise<number | "conic" | undefined> {
  const r = length(s.position);
  const speed = length(s.velocity);
  if (speed <= 0) return undefined;
  /*
   * On a conic at an apsis, 1 / (r + turn) is straight in the speed squared, so
   * a line through two tries lands close to the answer on a path bent by other
   * bodies too. A path that never turns is one with too much speed.
   */
  const goal = 1 / (r + wanted);
  let slowest: number | undefined;
  let escaping: number | undefined;
  let last: { x: number; y: number } | undefined;
  let best: { speed: number; miss: number } | undefined;
  let x = guess * guess;
  for (let n = 0; n < TRIES; n++) {
    const tried = Math.sqrt(x);
    const vel = scale(s.velocity, tried / speed);
    const turn = await nextTurn(s, apsis, about, vel);
    if (turn === "conic") return "conic";
    if (!turn) {
      escaping = Math.min(escaping ?? x, x);
      x = (x + (slowest ?? x * 0.9)) / 2;
      continue;
    }
    slowest = Math.max(slowest ?? x, x);
    const miss = Math.abs(turn.radius - wanted);
    if (!best || miss < best.miss) best = { speed: tried, miss };
    if (miss < AT_IT) break;
    const y = 1 / (r + turn.radius);
    /* The slope between the last two tries, and the conic's own for the first. */
    const slope =
      last && last.x !== x ? (y - last.y) / (x - last.x) : -1 / (2 * about.mu);
    last = { x, y };
    if (slope === 0) break;
    const next = Math.max(0, x + (goal - y) / slope);
    x = escaping !== undefined && next >= escaping ? (x + escaping) / 2 : next;
  }
  return best && energyAt(best.speed, r, about.mu);
}
