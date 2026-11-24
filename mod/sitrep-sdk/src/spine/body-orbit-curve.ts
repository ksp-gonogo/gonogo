import type { BodyEphemeris } from "./body-ephemeris";
import type { CelestialBody } from "./celestial-facts";
import {
  arcSpan,
  bodyOrbitInput,
  type OrbitTrajectory,
  type OrbitTrajectoryInput,
  TrajectoryFrameKindLike,
  type TrajectoryPoint,
  trajectoryWith,
} from "./orbit-trajectory";
import { NO_ARC, providerSystemAt } from "./provider-arc";
import { BODY_NOT_YET_PLACED } from "./provider-declines";

const DEFAULT_SAMPLES = 128;

/**
 * A body's path from the propagation provider, as `useOrbitTrajectory`
 * answers a vessel's: a conic where the provider says the elements are the
 * curve, the arc to its horizon where it integrates, a refusal where it vouches
 * for nothing. Useful for drawing the orbits of the bodies around a parent.
 * Used by the system diagram's geometry.
 *
 * The arc's points are where `ephemeris` holds the body, so an arc not yet
 * answered across its whole span is withheld until it is, and reading it asks
 * the provider. Key a memo on `useBodyEphemerisRevision` to see the answer.
 * Null for a body with no orbit about anything, as {@link bodyOrbitInput} is.
 *
 * @category Frames of reference
 */
export function bodyOrbitCurveFrom(
  body: CelestialBody,
  parent: CelestialBody | null,
  viewUt: number,
  ephemeris: BodyEphemeris,
  options?: Pick<OrbitTrajectoryInput, "samples" | "readFrame">,
): OrbitTrajectory | null {
  const orbit = bodyOrbitInput(body, parent);
  if (orbit === null || parent === null) return null;
  return trajectoryWith(
    { orbit, viewUt, ...options },
    (elements, horizon, at, samples) => {
      const span = arcSpan(elements, horizon, at);
      if (span === null) return NO_ARC;
      const count = Math.max(2, Math.floor(samples ?? DEFAULT_SAMPLES));
      const points: TrajectoryPoint[] = [];
      for (let i = 0; i < count; i++) {
        const ut =
          i === count - 1
            ? span.toUt
            : at + ((span.toUt - at) * i) / (count - 1);
        const state = ephemeris.read(body, parent, ut);
        if (state === null) return BODY_NOT_YET_PLACED;
        const [x, y, z] = state.position;
        points.push({ x, y, z, ut });
      }
      return {
        shape: "arc",
        points,
        fromUt: at,
        toUt: span.toUt,
        frame: {
          kind: TrajectoryFrameKindLike.BodyCentredInertial,
          centreBodyIndex: parent.index,
          lengthsPulsate: false,
        },
        farEnd: span.farEnd,
      };
    },
    providerSystemAt,
  );
}
