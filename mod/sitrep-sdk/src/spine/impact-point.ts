/**
 * Where a descending craft will meet the surface, answered by the shape of the
 * trajectory the elected propagation provider vouches for.
 *
 * The descent itself (terrain below, falling toward it, a finite gravity) is
 * measured off `vessel.flight` and `vessel.orbit.mu`. Where it ends is a
 * propagation, and a propagation is the provider's to authorise: the answer
 * comes from `orbitTrajectory` on the same `vessel.orbit` sample, and each of
 * its three shapes gets its own treatment rather than a Kepler walk run
 * regardless of what the provider said.
 *
 * - conic: the vacuum-ballistic walk over the patch chain, stopped where the
 *   provider's horizon stops, so an impact past its reach is not answered
 * - arc: the first surface crossing on the provider's own sampled points
 * - withheld: no impact point, because there is no trajectory to find one on
 *
 * Vacuum throughout, ignoring drag, so on an atmospheric body the point is
 * where a craft with no air would land.
 */

import {
  type OrbitPatch,
  type OrbitPayloadMeta,
  PathSpacing,
  Quality,
} from "../__generated__/contract";
import { magnitudeOr, type Quantityish } from "../magnitude";
import { canPropagate, solve, type Vec3Tuple } from "./kepler";
import { buildElements } from "./kepler-reckoning";
import {
  groundTrackSamples,
  type PatchSpan,
  type PredictionRef,
  wrap180,
} from "./orbit-patches";
import {
  type OrbitTrajectoryInput,
  orbitTrajectory,
  type TrajectoryArcAnswer,
  TrajectoryFrameKindLike,
  type TrajectoryPoint,
} from "./orbit-trajectory";
import { type BodyRadiusTable, bodyRadiusOf } from "./orbital-solve";
import type { CoastAnswer, CoastAsk } from "./path-source";
import { seedAtEpoch } from "./state-at-epoch";

function radToDeg(rad: number): number {
  return (rad * 180) / Math.PI;
}

/**
 * A body-fixed-longitude converter calibrated against the vessel's observed
 * ground position: the inertial longitude it has at `ref.ut` is `ref.lon`, and
 * the surface turns under it at the body's sidereal rate from there.
 */
function calibratedLongitude(
  inertialLonAtRef: number,
  ref: PredictionRef,
  rotationPeriod: number,
): (inertialLon: number, ut: number) => number {
  const rotationOffsetAtRef = inertialLonAtRef - ref.lon;
  const omega = 360 / rotationPeriod;
  return (inertialLon: number, ut: number): number =>
    wrap180(inertialLon - rotationOffsetAtRef - omega * (ut - ref.ut));
}

/** Altitude below which a point counts as at or below the surface, the same threshold `predictGroundTrack` uses. */
const MIN_IMPACT_ALT_M = -100;

export interface ImpactPoint {
  lat: number;
  lon: number;
}

/**
 * Walks the orbit patches forward from `ref.ut` and returns the last sample
 * before altitude drops below `MIN_IMPACT_ALT_M`: the predicted surface impact
 * point. Useful for marking where a descending vessel will land. Used by
 * `predictImpactPoint`.
 *
 * `null` when the walk never dips below the surface within `horizonSec`. The
 * walk takes `horizonSec / stepSec` steps with no internal cap, so bound both
 * tightly at the call site.
 *
 * @deprecated Walks the patches by moving their orbits in the browser rather
 * than asking the propagation provider. Use {@link impactPointOnPath}.
 */
export function findImpactPoint(
  patches: readonly PatchSpan[],
  bodyId: string,
  bodyRadius: number,
  rotationPeriod: number,
  ref: PredictionRef,
  horizonSec: number,
  stepSec: number,
): ImpactPoint | null {
  let last: ImpactPoint | null = null;
  for (const sample of groundTrackSamples(
    patches,
    bodyId,
    bodyRadius,
    rotationPeriod,
    ref,
    horizonSec,
    stepSec,
  )) {
    if (sample.alt < MIN_IMPACT_ALT_M) return last;
    last = { lat: sample.lat, lon: sample.lon };
  }
  return null;
}

/**
 * The sidereal rotation period in seconds of each stock body, keyed by body
 * name. Useful for turning an inertial impact position into a longitude on a
 * rotating body. Used by `predictImpactPoint`.
 *
 * It is only a fallback for a stock game whose `trackingStation.bodies` stream reports no
 * rotation period. A body in neither gets no impact point.
 */
export const ROTATION_PERIOD_SECONDS: Readonly<Record<string, number>> = {
  Kerbol: 432000,
  Moho: 1210000,
  Eve: 80500,
  Gilly: 28255,
  Kerbin: 21549.425,
  Mun: 138984.38,
  Minmus: 40400,
  Duna: 65517.859,
  Ike: 65517.862,
  Dres: 34800,
  Jool: 36000,
  Laythe: 52980.879,
  Vall: 105962.09,
  Tylo: 211926.36,
  Bop: 544507.43,
  Pol: 901902.62,
  Eeloo: 19460,
};

/**
 * Bound on how far ahead the impact is looked for: 1.5x the closed-form
 * vertical fall time, capped at 20 minutes. The margin is there because the
 * vertical-only fall and the full three-dimensional path do not reach the
 * surface at exactly the same instant; the cap keeps a bad closed-form estimate
 * from turning into an unbounded walk.
 */
const IMPACT_WALK_HORIZON_MULTIPLIER = 1.5;
const IMPACT_WALK_MAX_HORIZON_SEC = 1200;
/** ~60 samples across the bounded horizon: precise enough for a landing-site marker, cheap enough to run on every frame of a descent. */
const IMPACT_WALK_MIN_STEPS = 60;

/**
 * The `trackingStation.bodies` fields the impact point reads: each body's index, radius
 * and rotation period. Useful for placing a predicted landing on the right body.
 * Taken by `predictImpactPoint`.
 */
export interface ImpactBodyTable extends BodyRadiusTable {
  bodies: readonly {
    index: number;
    radius?: Quantityish;
    rotationPeriod?: Quantityish;
  }[];
}

export interface ImpactPointInput {
  /**
   * The `vessel.orbit` sample, whole, in wire units. Whole for the reason
   * `orbitTrajectory` takes it whole: the horizon, the arc and the patch chain
   * that answer for one instant have to come from one sample.
   */
  orbit: OrbitTrajectoryInput["orbit"] & {
    referenceBodyIndex?: number;
    patches?: readonly OrbitPatch[] | null;
    meta?: OrbitPayloadMeta | null;
  };
  /** The `vessel.flight` sample at the same instant. */
  flight: {
    latitude: Quantityish;
    longitude: Quantityish;
    altitudeAsl: Quantityish;
    altitudeTerrain: Quantityish;
    verticalSpeed: Quantityish;
  };
  bodies: ImpactBodyTable | null | undefined;
  /** The instant the answer is for. */
  viewUt: number;
}

/**
 * A wire quantity's magnitude, or `NaN` when the field is absent, so an absent
 * field falls through every `> 0` and `Number.isFinite` guard below rather than
 * reading as zero.
 */
function mag(v: Quantityish): number {
  return magnitudeOr(v, Number.NaN);
}

/**
 * The sidereal rotation period `trackingStation.bodies` reports for the body at
 * `index`, or `undefined` when it reports none a walk could divide by.
 */
function rotationPeriodOf(
  bodies: ImpactBodyTable | null | undefined,
  index: number | undefined,
): number | undefined {
  if (index == null || bodies == null) return undefined;
  const seconds = mag(
    bodies.bodies.find((b) => b.index === index)?.rotationPeriod,
  );
  return Number.isFinite(seconds) && seconds > 0 ? seconds : undefined;
}

/**
 * The predicted point where the vessel will touch the surface, as a latitude and
 * longitude, or `null` when there is none to give. Useful for marking the
 * operator's predicted landing site on a map. Used by the ground track widget's telemetry
 * hook.
 *
 * `null` unless the vessel is descending (`verticalSpeed < 0`) toward terrain
 * still below it (`altitudeTerrain > 0`), the body's radius and a finite,
 * positive gravity `mu/(radius+altitudeAsl)^2` resolve, and something reports
 * the body's rotation period. Beyond those, the trajectory's shape decides, as
 * the module doc lays out.
 *
 * The figure is from measurements: `null` while the orbit's own `meta.quality`
 * is `OnRails`, which is the basis the envelope carries too. A sample with no
 * payload meta names no basis and is answered on the measurements alone.
 *
 * The answer holds for the instant it is handed and no other. A caller wanting
 * it for a later instant hands it that instant's samples.
 *
 * @deprecated Walks the orbit's patches in the browser rather than asking the
 * propagation provider. Ask {@link impactPathAsk} of `usePathSource().paths`
 * and read the answer with {@link impactPointOnPath}.
 */
export function predictImpactPoint(
  input: ImpactPointInput,
): ImpactPoint | null {
  const setting = impactSetting(input);
  if (setting === null) return null;
  const { orbit, viewUt } = input;
  const patches = orbit.patches ?? [];
  const { radius, rotationPeriod, ref, walkSec } = setting;
  const trajectory = orbitTrajectory({ orbit, viewUt });
  switch (trajectory.shape) {
    case "withheld":
      return null;
    case "conic":
      return conicImpact(
        patches,
        orbit.horizon,
        radius,
        rotationPeriod,
        ref,
        walkSec,
      );
    case "arc":
      return arcImpact(trajectory, orbit, radius, rotationPeriod, ref, walkSec);
  }
}

/**
 * The patch walk, out to the nearer of the fall bound and the provider's
 * horizon. The step is set by the fall bound alone, so a horizon that does not
 * bite leaves the samples, and so the point, exactly where they would be with
 * no horizon at all.
 */
function conicImpact(
  patches: readonly PatchSpan[],
  horizon: ImpactPointInput["orbit"]["horizon"],
  bodyRadius: number,
  rotationPeriod: number,
  ref: PredictionRef,
  walkSec: number,
): ImpactPoint | null {
  if (patches.length === 0) return null;
  const reach = canPropagate(horizon, ref.ut, ref.ut + walkSec);
  const reachSec = reach.propagatable
    ? walkSec
    : reach.reason === "past-horizon"
      ? reach.horizonUt - ref.ut
      : 0;
  if (!(reachSec > 0)) return null;
  return findImpactPoint(
    patches,
    patches[0].referenceBody,
    bodyRadius,
    rotationPeriod,
    ref,
    reachSec,
    Math.max(1, walkSec / IMPACT_WALK_MIN_STEPS),
  );
}

function lerpPoint(
  a: TrajectoryPoint,
  b: TrajectoryPoint,
  f: number,
): TrajectoryPoint {
  return {
    x: a.x + (b.x - a.x) * f,
    y: a.y + (b.y - a.y) * f,
    z: a.z + (b.z - a.z) * f,
    ut: a.ut + (b.ut - a.ut) * f,
  };
}

/**
 * Where a walk along `points` begins, and the body-fixed longitude converter it
 * is read with.
 *
 * With a point at or before `ref.ut` and one at or after it, the walk begins at
 * the craft's place between them. A path whose first point falls after `ref.ut`
 * (a provider answers on its own steps, so its first state follows the instant
 * asked from) begins at that first point: nothing is placed before it, so the
 * stretch from `ref.ut` to it is not walked, and a crossing inside that stretch
 * is not found. The craft's inertial longitude at `ref.ut`, which the converter
 * is calibrated on, then comes from the orbit's own elements at that instant.
 * Null when the points do not reach `ref.ut`, or the elements place the craft
 * nowhere finite there.
 */
function beginWalk(
  points: readonly TrajectoryPoint[],
  orbit: ImpactPointInput["orbit"],
  ref: PredictionRef,
  rotationPeriod: number,
): {
  previous: { at: Vec3Tuple; ut: number };
  nextIndex: number;
  toBodyLon: (inertialLon: number, ut: number) => number;
} | null {
  const lift = (p: TrajectoryPoint): Vec3Tuple => [p.x, p.y, p.z];
  if (points.length === 0) return null;
  if (points[0].ut > ref.ut) {
    let inertialAtRef: Vec3Tuple;
    try {
      inertialAtRef = solve(buildElements(orbit), ref.ut).position;
    } catch {
      return null;
    }
    if (!Number.isFinite(inertialAtRef[0] + inertialAtRef[1])) return null;
    return {
      previous: { at: lift(points[0]), ut: points[0].ut },
      nextIndex: 1,
      toBodyLon: calibratedLongitude(
        radToDeg(Math.atan2(inertialAtRef[1], inertialAtRef[0])),
        ref,
        rotationPeriod,
      ),
    };
  }
  const startAt = points.findIndex(
    (p, i) => i > 0 && points[i - 1].ut <= ref.ut && p.ut >= ref.ut,
  );
  if (startAt < 0) return null;
  const before = points[startAt - 1];
  const after = points[startAt];
  const span = after.ut - before.ut;
  const start = lift(
    lerpPoint(before, after, span > 0 ? (ref.ut - before.ut) / span : 0),
  );
  return {
    previous: { at: start, ut: ref.ut },
    nextIndex: startAt,
    toBodyLon: calibratedLongitude(
      radToDeg(Math.atan2(start[1], start[0])),
      ref,
      rotationPeriod,
    ),
  };
}

/**
 * The first surface crossing on the provider's sampled arc, inside the fall
 * bound.
 *
 * A latitude and longitude need the point in a frame whose z axis is the
 * body's spin axis and whose centre is the body itself. The one frame an arc
 * can arrive in that gives that is the body-centred inertial frame the elements
 * are measured in. Any other frame, a
 * different centre, or lengths that are not metres answers no impact rather
 * than a guess, and never falls back to a conic the provider did not offer.
 *
 * The longitude is calibrated the same way as the conic walk's: the craft's
 * inertial longitude at the view instant, read off the arc itself, is its
 * observed longitude, and the surface turns under the path at the body's
 * sidereal rate from there to the crossing instant. An arc that ends before
 * the view instant gives no point, and one that starts after it is walked from
 * its first point, as {@link beginWalk} lays out.
 */
function arcImpact(
  arc: TrajectoryArcAnswer,
  orbit: ImpactPointInput["orbit"],
  bodyRadius: number,
  rotationPeriod: number,
  ref: PredictionRef,
  walkSec: number,
): ImpactPoint | null {
  const { frame } = arc;
  if (frame.lengthsPulsate) return null;
  if (
    frame.centreBodyIndex !== undefined &&
    frame.centreBodyIndex !== orbit.referenceBodyIndex
  ) {
    return null;
  }
  if (frame.kind !== TrajectoryFrameKindLike.BodyCentredInertial) return null;
  const lift = (p: TrajectoryPoint): Vec3Tuple => [p.x, p.y, p.z];

  const surface = bodyRadius + MIN_IMPACT_ALT_M;
  const endUt = ref.ut + walkSec;
  const points = arc.points;
  const begun = beginWalk(points, orbit, ref, rotationPeriod);
  if (begun === null) return null;
  const { toBodyLon } = begun;

  let previous = begun.previous;
  for (let i = begun.nextIndex; i < points.length; i++) {
    const next = { at: lift(points[i]), ut: points[i].ut };
    if (next.ut <= previous.ut) continue;
    const rPrev = Math.hypot(...previous.at);
    const rNext = Math.hypot(...next.at);
    if (rPrev < surface) return null;
    if (rNext < surface) {
      const f = (rPrev - surface) / (rPrev - rNext);
      const ut = previous.ut + (next.ut - previous.ut) * f;
      if (ut > endUt) return null;
      const at: Vec3Tuple = [
        previous.at[0] + (next.at[0] - previous.at[0]) * f,
        previous.at[1] + (next.at[1] - previous.at[1]) * f,
        previous.at[2] + (next.at[2] - previous.at[2]) * f,
      ];
      const r = Math.hypot(...at);
      const lat = radToDeg(Math.asin(at[2] / r));
      const lon = toBodyLon(radToDeg(Math.atan2(at[1], at[0])), ut);
      return Number.isFinite(lat) && Number.isFinite(lon) ? { lat, lon } : null;
    }
    if (next.ut > endUt) return null;
    previous = next;
  }
  return null;
}

/** What an impact needs before any path is asked: a descent, the body's size and spin, and how far to look. */
function impactSetting(input: ImpactPointInput): {
  radius: number;
  rotationPeriod: number;
  ref: PredictionRef;
  walkSec: number;
} | null {
  const { orbit, flight, bodies, viewUt } = input;
  if (orbit.meta?.quality === Quality.OnRails) return null;
  const h = mag(flight.altitudeTerrain);
  const vDown = -mag(flight.verticalSpeed);
  if (!(h > 0) || !(vDown > 0)) return null;
  const radius = bodyRadiusOf(bodies, orbit.referenceBodyIndex);
  if (radius == null) return null;
  const alt = mag(flight.altitudeAsl);
  const g = mag(orbit.mu) / ((radius + alt) * (radius + alt));
  if (!(g > 0) || !Number.isFinite(g)) return null;
  const timeToImpact = (-vDown + Math.sqrt(vDown * vDown + 2 * g * h)) / g;
  if (!(timeToImpact > 0) || !Number.isFinite(timeToImpact)) return null;
  const walkSec = Math.min(
    timeToImpact * IMPACT_WALK_HORIZON_MULTIPLIER,
    IMPACT_WALK_MAX_HORIZON_SEC,
  );
  const patches = orbit.patches ?? [];
  const rotationPeriod =
    rotationPeriodOf(bodies, orbit.referenceBodyIndex) ??
    (patches.length > 0
      ? ROTATION_PERIOD_SECONDS[patches[0].referenceBody]
      : undefined);
  if (rotationPeriod == null) return null;
  return {
    radius,
    rotationPeriod,
    walkSec,
    ref: { ut: viewUt, lat: mag(flight.latitude), lon: mag(flight.longitude) },
  };
}

/**
 * The path to ask the propagation provider for, to find where a descending
 * craft meets the surface: the craft at its orbit's own epoch, its points from
 * the view instant out to the fall bound, stopped where the provider's horizon
 * stops. Null where {@link predictImpactPoint} would have no point before any
 * path is walked. Useful for marking the operator's predicted landing site from
 * the provider's own path. Used by the ground track widget's telemetry hook.
 *
 * @category Orbits and trajectories
 */
export function impactPathAsk(input: ImpactPointInput): CoastAsk | null {
  const setting = impactSetting(input);
  const { orbit, viewUt } = input;
  if (setting === null || orbit.referenceBodyIndex == null) return null;
  const reach = canPropagate(orbit.horizon, viewUt, viewUt + setting.walkSec);
  const toUt = reach.propagatable
    ? viewUt + setting.walkSec
    : reach.reason === "past-horizon"
      ? reach.horizonUt
      : viewUt;
  const elements = buildElements(orbit);
  const seed = seedAtEpoch(elements);
  if (seed === null || seed.ut > viewUt || !(toUt > viewUt)) return null;
  return {
    bodyIndex: orbit.referenceBodyIndex,
    mu: elements.mu,
    ut: seed.ut,
    toUt,
    fromUt: viewUt > seed.ut ? viewUt : undefined,
    pos: seed.pos,
    vel: seed.vel,
    maxPoints: IMPACT_WALK_MIN_STEPS * 2,
    analytic: true,
    spacing: PathSpacing.EvenTime,
  };
}

/**
 * Where a descending craft meets the surface on the path the provider answered
 * for {@link impactPathAsk}, as a latitude and longitude, or `null` when the
 * path does not reach the surface inside the fall bound, or there is no path.
 * Useful for marking the operator's predicted landing site. Used by the ground
 * track widget's telemetry hook.
 *
 * Vacuum throughout, ignoring drag, so on an atmospheric body the point is
 * where a craft with no air would land.
 *
 * @category Orbits and trajectories
 */
export function impactPointOnPath(
  input: ImpactPointInput,
  answer: CoastAnswer | undefined,
): ImpactPoint | null {
  const setting = impactSetting(input);
  if (setting === null || answer === undefined || answer.kind === "refused") {
    return null;
  }
  if (answer.centreBodyIndex !== input.orbit.referenceBodyIndex) return null;
  const points = answer.states.map((s) => ({
    x: s.pos[0],
    y: s.pos[1],
    z: s.pos[2],
    ut: s.ut,
  }));
  if (points.length < 2) return null;
  return arcImpact(
    {
      shape: "arc",
      points,
      fromUt: points[0].ut,
      toUt: points[points.length - 1].ut,
      frame: {
        kind: TrajectoryFrameKindLike.BodyCentredInertial,
        centreBodyIndex: answer.centreBodyIndex,
        lengthsPulsate: false,
      },
      farEnd: "horizon",
    },
    input.orbit,
    setting.radius,
    setting.rotationPeriod,
    setting.ref,
    setting.walkSec,
  );
}
