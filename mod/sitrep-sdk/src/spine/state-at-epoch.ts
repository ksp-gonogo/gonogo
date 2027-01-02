import { type OrbitElements, solve } from "./kepler";
import type { PathState } from "./path-source";

/**
 * Where a craft on these elements is at the elements' own epoch, relative to
 * the body it orbits, or null when they place it nowhere finite or are
 * parabolic, which is what the game states for a craft at rest on the ground.
 * Nothing moves through time: this is the state the elements describe, as the
 * seed a {@link CoastAsk} starts from.
 */
export function seedAtEpoch(elements: OrbitElements): PathState | null {
  if (!Number.isFinite(elements.epoch) || elements.ecc === 1) return null;
  const { position, velocity } = solve(elements, elements.epoch);
  if (!Number.isFinite(position[0] + position[1] + position[2])) return null;
  if (!Number.isFinite(velocity[0] + velocity[1] + velocity[2])) return null;
  return { ut: elements.epoch, pos: position, vel: velocity };
}

/**
 * Where a craft on `orbit` is at the orbit's own epoch, and how fast it moves,
 * relative to the centre of the body it orbits, on the game's non-rotating axes.
 * Lengths in metres, angles in degrees, the mean anomaly in radians at `epoch`,
 * and `mu` the body's gravitational parameter in m³/s². Useful as the state to
 * ask the propagation provider to carry a craft on from, with
 * {@link usePathSource}. Null when the orbit places the craft nowhere finite,
 * including a parabolic orbit.
 *
 * @category Orbits and trajectories
 */
export function stateAtEpoch(orbit: {
  sma: number;
  ecc: number;
  inc: number;
  lan: number;
  argPe: number;
  meanAnomalyAtEpoch: number;
  epoch: number;
  mu: number;
}): PathState | null {
  if (!(orbit.mu > 0)) return null;
  const rad = Math.PI / 180;
  return seedAtEpoch({
    sma: orbit.sma,
    ecc: orbit.ecc,
    inc: orbit.inc * rad,
    lan: orbit.lan * rad,
    argPe: orbit.argPe * rad,
    meanAnomalyAtEpoch: orbit.meanAnomalyAtEpoch,
    epoch: orbit.epoch,
    mu: orbit.mu,
  });
}
