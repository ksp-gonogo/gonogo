import { stateOn } from "./conic";
import { DEG, type Vec3 } from "./math";
import type { SystemBody } from "./types";

/**
 * A flying craft's orbit as the game reports it: the semi-major axis in
 * metres, the inclination, longitude of the ascending node and argument of
 * periapsis in degrees, the mean anomaly in radians at `epoch`, a UT, and the
 * gravitational parameter of the body it is about, in m³/s².
 */
export interface FlightOrbit {
  sma: number;
  ecc: number;
  inc: number;
  lan: number;
  argPe: number;
  meanAnomalyAtEpoch: number;
  epoch: number;
  mu: number;
}

/**
 * Where a craft on `orbit` is at the game time `ut`, and how fast it moves,
 * relative to the centre of `body`, the body it is about, on the axes a run
 * starting at `ut` flies on: +Z along the body's pole and +X through its
 * prime meridian at `ut`. Metres and m/s.
 */
export function flightState(
  orbit: FlightOrbit,
  body: SystemBody,
  ut: number,
): { position: Vec3; velocity: Vec3 } {
  const s = stateOn(
    {
      sma: orbit.sma,
      ecc: orbit.ecc,
      inc: orbit.inc * DEG,
      lan: orbit.lan * DEG,
      argPe: orbit.argPe * DEG,
      meanAnomalyAtEpoch: orbit.meanAnomalyAtEpoch,
      epoch: orbit.epoch,
      mu: orbit.mu,
    },
    ut,
  );
  /* The body's prime meridian lies this far east of the game's reference direction at `ut`. */
  const turn = body.rotationPeriod
    ? ((body.initialRotation ?? 0) + (360 * ut) / body.rotationPeriod) * DEG
    : 0;
  const c = Math.cos(-turn);
  const sn = Math.sin(-turn);
  const spin = (v: Vec3): Vec3 => [
    v[0] * c - v[1] * sn,
    v[0] * sn + v[1] * c,
    v[2],
  ];
  return { position: spin(s.pos), velocity: spin(s.vel) };
}
