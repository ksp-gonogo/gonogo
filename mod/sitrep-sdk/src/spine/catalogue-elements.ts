import { PropagationHorizonKind } from "../__generated__/contract";
import {
  type CelestialBody,
  type CelestialFacts,
  orbitGravParameterOf,
} from "./celestial-facts";
import type { OrbitElements } from "./kepler";

/**
 * How far up a parent chain a walk goes before giving up. Star, planet, moon,
 * submoon is four. Useful for placing moons of moons on a solar system diagram
 * without looping on a bad catalogue. Used by the body poses.
 */
export const MAX_PARENT_DEPTH = 8;

export function finite(x: number | null | undefined): x is number {
  return typeof x === "number" && Number.isFinite(x);
}

function degToRad(deg: number): number {
  return (deg * Math.PI) / 180;
}

/**
 * A body's elements against its parent, in the radians-and-metres shape the
 * solver wants, or null when the catalogue has not filled them.
 *
 * The root star has no elements and is not a failure: it is the origin of
 * everything here, and null is how it says so. Useful for placing a body on its
 * orbit around its parent. Used by the body poses.
 */
export function elementsOf(
  body: CelestialBody,
  parent: CelestialBody | null,
): OrbitElements | null {
  if (parent === null) return null;
  const mu = orbitGravParameterOf(body, parent);
  if (
    !finite(body.semiMajorAxis) ||
    !finite(body.eccentricity) ||
    !finite(body.inclination) ||
    !finite(body.lan) ||
    !finite(body.argumentOfPeriapsis) ||
    !finite(body.meanAnomalyAtEpoch) ||
    !finite(body.epoch) ||
    !finite(mu)
  ) {
    return null;
  }
  return {
    sma: body.semiMajorAxis,
    ecc: body.eccentricity,
    inc: degToRad(body.inclination),
    lan: degToRad(body.lan),
    argPe: degToRad(body.argumentOfPeriapsis),
    meanAnomalyAtEpoch: body.meanAnomalyAtEpoch,
    epoch: body.epoch,
    mu,
  };
}

export function parentOf(
  facts: CelestialFacts,
  body: CelestialBody,
): CelestialBody | null {
  if (body.referenceBody === null) return null;
  const parent = facts.bodies.find((b) => b.name === body.referenceBody);
  // A body listed as its own parent is the root saying so, not a cycle.
  return parent === undefined || parent.index === body.index ? null : parent;
}

/**
 * The last UT a body's elements answer for, or null when its provider claimed
 * no limit.
 *
 * Only a stated `Until` bounds anything. `Unspecified` does not withdraw the
 * body, and that is a deliberate reading of a genuinely awkward arm: it is what
 * a host sends when its horizon resolver faulted, and refusing every body on a
 * fault empties the system diagram rather than making it honest. A caller that
 * wants to know the shape has `body.horizon.trajectoryKind` beside this and can
 * refuse a conic renderer on it; what this function will not do is invent a
 * number nobody stated, in either direction. Useful for telling the operator how
 * far ahead a body's position can be trusted. Used by the body poses.
 */
export function horizonUt(body: CelestialBody): number | null {
  const horizon = body.horizon;
  if (horizon.kind !== PropagationHorizonKind.Until) return null;
  return finite(horizon.untilUt) ? horizon.untilUt : null;
}

/**
 * The last instant the provider's own answer for `body` holds, or `null` when
 * it has no such end. A body on a fixed orbit is placed by the analytic answer,
 * which holds as long as the catalogue entry says. Any other is placed by the
 * accurate one, which does not rest on the entry's elements and so outlasts
 * them. Used by the body poses and the instants the ephemeris asks for.
 */
export function placedUntil(body: CelestialBody): number | null {
  return body.deterministic ? horizonUt(body) : null;
}
