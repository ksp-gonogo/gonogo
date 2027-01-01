import {
  deriveTrueAnomalyDeg,
  trueAnomalyOfStateDeg,
} from "./body-derivations";
import { BODY_EPHEMERIS, type BodyEphemeris } from "./body-ephemeris";
import {
  elementsOf,
  finite,
  horizonUt,
  MAX_PARENT_DEPTH,
  parentOf,
  placedUntil,
} from "./catalogue-elements";
import {
  CELESTIAL_FACTS,
  type CelestialBody,
  type CelestialFacts,
  orbitGravParameterOf,
} from "./celestial-facts";
import { solve, type Vec3Tuple } from "./kepler";
import { CORE_UPLINK_CLIENT } from "./uplink-clients";
import { SYSTEM_UPLINK_HEALTH, type SystemUplinkHealth } from "./uplink-health";

/**
 * How well a body's position is known:
 *
 * - `exact`: the body rides a fixed orbit, so its place at this instant is a
 *   fact, however old the catalogue is
 * - `modelled`: the catalogue's elements carried forward to this instant, inside
 *   the horizon their provider states
 * - `held`: the instant is past what the elements vouch for, or the catalogue
 *   stopped arriving; the body is placed where it was at `asOfUt`, not advanced
 * - `withdrawn`: there is no place to draw it, because its elements or its
 *   parent's are missing
 *
 * Useful for drawing a body differently when the operator's picture of it is
 * modelled or out of date. Held by {@link BodyPose}; used by the system view.
 *
 * @category Solar system and fleet
 */
export type BodyPoseCurrency = "exact" | "modelled" | "held" | "withdrawn";

/**
 * Where one body is at the instant on screen, and how that is known. Positions
 * and velocities are relative to the root body, in metres and m/s, in the
 * catalogue's axes. Useful for drawing a body on a solar system diagram or
 * measuring the angle between two bodies. Held by {@link SystemPoses}.
 *
 * @category Solar system and fleet
 */
export interface BodyPose {
  /** The body's index in the game. */
  index: number;
  /** How well the position is known. */
  currency: BodyPoseCurrency;
  /** The instant the body is placed at: the view instant, or `asOfUt` when held. Null when withdrawn. */
  atUt: number | null;
  /** When held, the last instant the position is known for; otherwise null. */
  asOfUt: number | null;
  /** The last UT the body's own elements hold for, or null when its provider states no limit. */
  untilUt: number | null;
  /** Root-centred position, metres. Null when withdrawn. */
  position: Vec3Tuple | null;
  /** Root-centred velocity, m/s. Null when withdrawn. */
  velocity: Vec3Tuple | null;
  /** Degrees from 0 to 360 along the body's orbit about its parent at `atUt`. Null for the root star and when withdrawn. */
  trueAnomaly: number | null;
}

/**
 * Every body's {@link BodyPose} at the instant on screen. Useful for drawing the
 * whole solar system at once. Returned by {@link systemPosesFrom}; used by the
 * system view, the transfer window planner and the kit's ephemeris figure.
 *
 * @category Solar system and fleet
 */
export interface SystemPoses {
  /** The instant on screen, as a UT. */
  ut: number;
  /** Each body's pose by its index. */
  poseByIndex: Record<number, BodyPose>;
}

const ZERO: Vec3Tuple = [0, 0, 0];

function withdrawnPose(body: CelestialBody): BodyPose {
  return {
    index: body.index,
    currency: "withdrawn",
    atUt: null,
    asOfUt: null,
    untilUt: horizonUt(body),
    position: null,
    velocity: null,
    trueAnomaly: null,
  };
}

/** A body's state relative to its parent at `atUt`, with its true anomaly there, or null when it has none. */
type RelativeStateOf = (
  body: CelestialBody,
  parent: CelestialBody,
  atUt: number,
) => {
  position: Vec3Tuple;
  velocity: Vec3Tuple;
  trueAnomaly: number | null;
} | null;

function posesWith(
  facts: CelestialFacts,
  ut: number,
  catalogueAsOfUt: number | null,
  relativeStateOf: RelativeStateOf,
  holdsUntil: (body: CelestialBody) => number | null,
): SystemPoses {
  const poseByIndex: Record<number, BodyPose> = {};
  if (!Number.isFinite(ut)) {
    for (const body of facts.bodies)
      poseByIndex[body.index] = withdrawnPose(body);
    return { ut, poseByIndex };
  }

  const placeBody = (body: CelestialBody, depth: number): BodyPose => {
    const placed = poseByIndex[body.index];
    if (placed !== undefined) return placed;

    const parent = parentOf(facts, body);
    let parentPose: BodyPose | null = null;
    if (parent !== null) {
      parentPose =
        depth >= MAX_PARENT_DEPTH
          ? withdrawnPose(parent)
          : placeBody(parent, depth + 1);
    }
    const pose = poseOfBody(body, parent, parentPose);
    poseByIndex[body.index] = pose;
    return pose;
  };

  const poseOfBody = (
    body: CelestialBody,
    parent: CelestialBody | null,
    parentPose: BodyPose | null,
  ): BodyPose => {
    let atUt = ut;
    if (parentPose !== null) {
      if (
        parentPose.position === null ||
        parentPose.velocity === null ||
        parentPose.atUt === null
      ) {
        return withdrawnPose(body);
      }
      atUt = parentPose.atUt;
    }
    const holds = holdsUntil(body);
    if (holds !== null && holds < atUt) atUt = holds;
    if (
      !body.deterministic &&
      catalogueAsOfUt !== null &&
      catalogueAsOfUt < atUt
    ) {
      atUt = catalogueAsOfUt;
    }
    const held = atUt < ut;
    const currency: BodyPoseCurrency = held
      ? "held"
      : body.deterministic
        ? "exact"
        : "modelled";
    const shared = {
      index: body.index,
      currency,
      atUt,
      asOfUt: held ? atUt : null,
      untilUt: horizonUt(body),
    };

    if (parent === null || parentPose === null) {
      return {
        ...shared,
        position: ZERO,
        velocity: ZERO,
        trueAnomaly: null,
      };
    }
    const state = relativeStateOf(body, parent, atUt);
    const parentPosition = parentPose.position;
    const parentVelocity = parentPose.velocity;
    if (state === null || parentPosition === null || parentVelocity === null) {
      return withdrawnPose(body);
    }
    return {
      ...shared,
      position: [
        parentPosition[0] + state.position[0],
        parentPosition[1] + state.position[1],
        parentPosition[2] + state.position[2],
      ],
      velocity: [
        parentVelocity[0] + state.velocity[0],
        parentVelocity[1] + state.velocity[1],
        parentVelocity[2] + state.velocity[2],
      ],
      trueAnomaly: state.trueAnomaly,
    };
  };

  for (const body of facts.bodies) placeBody(body, 0);
  return { ut, poseByIndex };
}

/**
 * Places every body at `ut`, from the catalogue's elements.
 *
 * A body is never advanced past what vouches for it. Its instant is the view
 * instant, cut back to the end of its own horizon, to its parent's instant (a
 * moon hangs off wherever its planet is placed), and, for a body whose position
 * is not a fixed fact, to the instant the catalogue was last current:
 * `catalogueAsOfUt`, which is null while the catalogue is arriving. Useful for
 * placing the bodies of the solar system for the operator at one instant. Used
 * by the system view and by the phase angle hook.
 *
 * @category Solar system and fleet
 *
 * @deprecated Moves every body's orbit in the browser rather than asking the
 * propagation provider. Use {@link systemPosesFrom} with
 * {@link BODY_EPHEMERIS}, or read {@link SYSTEM_POSES}.
 */
export function systemPosesAt(
  facts: CelestialFacts,
  ut: number,
  catalogueAsOfUt: number | null,
): SystemPoses {
  return posesWith(
    facts,
    ut,
    catalogueAsOfUt,
    (body, parent, atUt) => {
      const elements = elementsOf(body, parent);
      if (elements === null || !(elements.ecc >= 0 && elements.ecc < 1)) {
        return null;
      }
      const state = solve(elements, atUt);
      return {
        position: state.position,
        velocity: state.velocity,
        trueAnomaly: deriveTrueAnomalyDeg({
          semiMajorAxis: body.semiMajorAxis,
          eccentricity: body.eccentricity,
          meanAnomalyAtEpoch: body.meanAnomalyAtEpoch,
          epoch: body.epoch,
          parentGravParameter: orbitGravParameterOf(body, parent),
          ut: atUt,
        }),
      };
    },
    horizonUt,
  );
}

/**
 * Places every body at `ut`, from where the propagation provider placed it.
 *
 * A body is never placed past what vouches for it. Its instant is the view
 * instant, cut back to its parent's instant (a moon hangs off wherever its
 * planet is placed), for a body on a fixed orbit to the end of its own horizon,
 * and, for a body whose position is not a fixed fact, to the instant the
 * catalogue was last current:
 * `catalogueAsOfUt`, which is null while the catalogue is arriving. A body the
 * provider has not answered for at its instant, or has refused, is withdrawn,
 * and so is everything orbiting it; reading it asks the provider, so a later
 * read places it. Useful for placing the bodies of the solar system for the
 * operator at one instant. Used by the system view and the patch chain.
 *
 * @category Solar system and fleet
 */
export function systemPosesFrom(
  facts: CelestialFacts,
  ephemeris: BodyEphemeris,
  ut: number,
  catalogueAsOfUt: number | null,
): SystemPoses {
  return posesWith(
    facts,
    ut,
    catalogueAsOfUt,
    (body, parent, atUt) => {
      const { inclination, lan, argumentOfPeriapsis } = body;
      if (
        !finite(inclination) ||
        !finite(lan) ||
        !finite(argumentOfPeriapsis)
      ) {
        return null;
      }
      const state = ephemeris.read(body, parent, atUt);
      if (state === null) return null;
      return {
        position: state.position,
        velocity: state.velocity,
        trueAnomaly: trueAnomalyOfStateDeg(state.position, {
          inc: inclination,
          lan,
          argPe: argumentOfPeriapsis,
        }),
      };
    },
    placedUntil,
  );
}

/**
 * Returns the pose of the body with this index, or `null` when the instant has
 * none for it. Useful for finding one body on a solar system diagram. Used by
 * the system view and the kit's ephemeris figure.
 *
 * @category Solar system and fleet
 */
export function poseAtIndex(
  poses: SystemPoses | undefined,
  index: number | null | undefined,
): BodyPose | null {
  if (!poses || index == null) return null;
  return poses.poseByIndex[index] ?? null;
}

/** Each Uplink's health as last heard, so a provider that changes state is noticed once. */
let heardHealth: string | undefined;

/**
 * Drops the bodies' answers when any Uplink's health changes, since the provider
 * that gave them may be the one that failed; the next read asks again. The first
 * health heard drops nothing, as nothing was asked before it.
 */
function forgetAnswersOnHealthChange(
  health: SystemUplinkHealth | null | undefined,
): void {
  const now = health?.uplinks.map((u) => `${u.id}:${u.health.state}`).join();
  if (now === heardHealth) return;
  if (heardHealth !== undefined) BODY_EPHEMERIS.clear();
  heardHealth = now;
}

const NO_POSES: SystemPoses = { ut: Number.NaN, poseByIndex: {} };

/**
 * Where every body is at the instant on screen, computed once per frame and
 * shared by every reader. Read it with {@link useSystemInstant} or
 * `useProcessor(SYSTEM_POSES)`. Do not register a processor with the same id.
 * Useful for drawing the solar system with every body where it is now.
 *
 * The catalogue's orbits are facts, so a body on a fixed orbit is `exact` at
 * any instant. Where the elements are only the conic tangent to an integrated
 * path, a pose says so and says how far it holds.
 *
 * @category Solar system and fleet
 */
export const SYSTEM_POSES = CORE_UPLINK_CLIENT.registerProcessor({
  id: "system-poses",
  deps: [CELESTIAL_FACTS, SYSTEM_UPLINK_HEALTH] as const,
  compute: ([reading, health], frame): SystemPoses => {
    forgetAnswersOnHealthChange(health);
    const facts =
      reading.state === "observed" || reading.state === "held"
        ? reading.value
        : undefined;
    if (facts === undefined) return NO_POSES;
    const catalogueAsOfUt =
      reading.state === "held" && reading.asOfUt !== undefined
        ? reading.asOfUt.valueOf()
        : null;
    return systemPosesFrom(
      facts,
      BODY_EPHEMERIS,
      frame.viewUt,
      catalogueAsOfUt,
    );
  },
});
