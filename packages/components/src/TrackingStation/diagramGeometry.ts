import {
  BODY_EPHEMERIS,
  bodyOrbitCurveFrom,
  type OrbitTrajectory,
  type SystemPoses,
  TrajectoryFrameKindLike,
} from "@ksp-gonogo/sitrep-client";
import { type DepthGradientAxis, depthGradientAxis } from "./depthCues";
import {
  openOrbitArcOf,
  openOrbitReach,
  orbitPointAt,
  orbitRingOf,
} from "./orbitGeometry";
import type { Placement } from "./projection";
import type { CelestialBody } from "./useCelestialBodies";

export interface VesselOrbit {
  parentName: string;
  sma: number;
  ecc: number;
  /** Longitude of the ascending node, degrees. */
  lan: number;
  /** Argument of periapsis, degrees. */
  argPe: number;
  /** Inclination in degrees: drives the inclination gradient. */
  inclination: number;
  /** True anomaly, degrees. */
  trueAnomaly: number;
  /** Radius of the sphere of influence of the body the orbit is about, metres, which is as far as an open orbit is drawn. Null or absent where that body states none. */
  soi?: number | null;
}

/** One drawn thing, in plot units, with the depth the projection dropped. */
export interface PlacedPoint {
  x: number;
  y: number;
  /**
   * Distance out of the projection's reference plane, plot units. Multiply by
   * the live zoom for screen pixels, which is what a depth cue is read from.
   */
  depthUnits: number;
}

export interface PlacedBody extends PlacedPoint, PlacedRing {
  body: CelestialBody;
  /** Whether the body is placed from a held pose, the last place known for it rather than where it is now. */
  held: boolean;
}

/** Where an open arc stops, in plot units, and the way it was heading there. */
export interface PlacedRingEnd {
  x: number;
  y: number;
  headingX: number;
  headingY: number;
}

export interface PlacedRing {
  ring: string | null;
  ringDepth: DepthGradientAxis | null;
  /** Set for an open arc only; a closed ring has no end. */
  ringEnd: PlacedRingEnd | null;
}

/** A position in metres, parent-centred inertial axes. */
type Metres = readonly [number, number, number];

const ORIGIN: Metres = [0, 0, 0];

/** `point` moved by `origin`: where an orbit about another body sits against the frame body. */
function shifted(point: Metres, origin: Metres): [number, number, number] {
  return [point[0] + origin[0], point[1] + origin[1], point[2] + origin[2]];
}

const NO_RING: PlacedRing = { ring: null, ringDepth: null, ringEnd: null };

export interface PlacedDiagram {
  /** The frame body. At the origin under the inertial projection, elsewhere otherwise. */
  parent: PlacedPoint;
  bodies: PlacedBody[];
  vessel: (PlacedPoint & PlacedRing) | null;
}

/**
 * Every position the diagram draws, from orbital elements in three dimensions, projected and scaled into plot units.
 *
 * Body positions are the wire's measurement while a rotating frame is a Kepler model at the same instant, so any disagreement shows as a small rotation of the frame rather than moving every body.
 */
export function placeDiagram({
  parent,
  children,
  poses,
  vessel,
  parentName,
  placement,
  plotScale,
}: {
  parent: CelestialBody | null;
  children: readonly CelestialBody[];
  poses: SystemPoses | undefined;
  vessel: VesselOrbit | null | undefined;
  parentName: string;
  placement: Placement;
  plotScale: number;
}): PlacedDiagram {
  const vesselHere =
    vessel && nameMatches(vessel.parentName, parentName) ? vessel : null;
  return {
    ...placeBodies({ parent, children, poses, placement, plotScale }),
    vessel:
      vesselHere === null
        ? null
        : {
            ...placeVesselPoint(vesselHere, placement, plotScale),
            ...placeVesselRing(vesselHere, placement, plotScale),
          },
  };
}

function placedPointOf(
  placement: Placement,
  plotScale: number,
  point: readonly [number, number, number],
): PlacedPoint {
  const p = placement.place([point[0], point[1], point[2]]);
  return {
    x: p[0] * plotScale,
    y: p[1] * plotScale,
    depthUnits: p[2] * plotScale,
  };
}

function placedRingOf(
  placement: Placement,
  plotScale: number,
  sma: number,
  ecc: number,
  lan: number,
  argPe: number,
  inclination: number,
  origin: Metres = ORIGIN,
): PlacedRing {
  if (!(sma > 0)) return NO_RING;
  const points = orbitRingOf(sma, ecc, lan, argPe, inclination).map((p) =>
    placement.place(shifted(p, origin)),
  );
  return {
    ring: closedPath(points, plotScale),
    ringDepth: depthGradientAxis(points, plotScale),
    ringEnd: null,
  };
}

/**
 * A body's path as its provider answered it: the closed ring for a conic, the open arc to its horizon for an integrating provider, nothing for a refusal.
 * An arc is already in the parent's inertial metres, so it goes through the placement like any other point.
 */
function placedBodyRing(
  placement: Placement,
  plotScale: number,
  body: CelestialBody,
  parent: CelestialBody | null,
  viewUt: number,
  origin: Metres = ORIGIN,
): PlacedRing {
  const curve = bodyOrbitCurveFrom(body, parent, viewUt, BODY_EPHEMERIS);
  if (curve === null || curve.shape === "withheld") return NO_RING;
  if (curve.shape === "conic") {
    const { lan, argumentOfPeriapsis, inclination } = body;
    if (lan === null || argumentOfPeriapsis === null || inclination === null) {
      return NO_RING;
    }
    return placedRingOf(
      placement,
      plotScale,
      body.semiMajorAxis ?? 0,
      body.eccentricity ?? 0,
      lan,
      argumentOfPeriapsis,
      inclination,
      origin,
    );
  }
  const metres = arcMetres(curve);
  if (metres === null) return NO_RING;
  const points = metres.map((p) => placement.place(shifted(p, origin)));
  return {
    ring: openPath(points, plotScale),
    ringDepth: depthGradientAxis(points, plotScale),
    ringEnd: ringEndOf(points, plotScale),
  };
}

function ringEndOf(
  points: readonly (readonly [number, number, number])[],
  plotScale: number,
): PlacedRingEnd | null {
  if (points.length < 2) return null;
  const end = points[points.length - 1];
  const before = points[points.length - 2];
  const dx = (end[0] - before[0]) * plotScale;
  const dy = (end[1] - before[1]) * plotScale;
  const length = Math.hypot(dx, dy);
  if (!(length > 0)) return null;
  return {
    x: end[0] * plotScale,
    y: end[1] * plotScale,
    headingX: dx / length,
    headingY: dy / length,
  };
}

/**
 * Each drawn child's ring, in `children` order.
 *
 * A ring is a path, not a place: it depends on the catalogue, the projection and, for an integrated body's open arc, the instant the arc is read from. It does not move with each frame's pose, so a caller holds it across them and asks again only when `viewUt` is allowed to have moved.
 */
export function placeBodyRings({
  parent,
  children,
  placement,
  plotScale,
  viewUt,
}: {
  parent: CelestialBody | null;
  children: readonly CelestialBody[];
  placement: Placement;
  plotScale: number;
  viewUt: number;
}): PlacedRing[] {
  return children.map((c) =>
    placedBodyRing(placement, plotScale, c, parent, viewUt),
  );
}

/**
 * The path the frame body itself travels about the body it orbits, drawn in the frame centred on it: the same path a frame centred on that body draws for it, moved by where that body now sits from the frame body.
 * Nothing when the catalogue gives no path for it.
 */
export function placeFrameBodyRing({
  frameBody,
  planet,
  planetAt,
  placement,
  plotScale,
  viewUt,
}: {
  frameBody: CelestialBody;
  planet: CelestialBody;
  /** Where the planet is from the frame body, metres, as the diagram places the frame's bodies. */
  planetAt: Metres;
  placement: Placement;
  plotScale: number;
  viewUt: number;
}): PlacedRing {
  return placedBodyRing(
    placement,
    plotScale,
    frameBody,
    planet,
    viewUt,
    planetAt,
  );
}

/** The frame body and every drawn child with its ring: independent of the vessel, so a vessel tick does not re-place them. */
export function placeBodies({
  parent: parentBody,
  children,
  poses,
  placement,
  plotScale,
  rings = placeBodyRings({
    parent: parentBody,
    children,
    placement,
    plotScale,
    viewUt: poses?.ut ?? 0,
  }),
}: {
  parent: CelestialBody | null;
  children: readonly CelestialBody[];
  poses: SystemPoses | undefined;
  placement: Placement;
  plotScale: number;
  /** Rings placed earlier, which a caller that re-places on every pose passes so only the points move. */
  rings?: readonly PlacedRing[];
}): { parent: PlacedPoint; bodies: PlacedBody[] } {
  return {
    parent: placedPointOf(placement, plotScale, [0, 0, 0]),
    // A body with no pose or no orbit to be placed on is left out: a missing anomaly or semi-major axis put it at periapsis or on its parent, which claims a place it was never given.
    bodies: children.flatMap((c, i) => {
      const anomaly = poses?.poseByIndex[c.index]?.trueAnomaly;
      if (
        anomaly == null ||
        c.semiMajorAxis == null ||
        c.eccentricity == null ||
        c.lan == null ||
        c.argumentOfPeriapsis == null ||
        c.inclination == null
      ) {
        return [];
      }
      return [
        {
          body: c,
          held: poses?.poseByIndex[c.index]?.currency === "held",
          ...placedPointOf(
            placement,
            plotScale,
            orbitPointAt(
              c.semiMajorAxis,
              c.eccentricity,
              c.lan,
              c.argumentOfPeriapsis,
              c.inclination,
              anomaly,
            ),
          ),
          ...rings[i],
        },
      ];
    }),
  };
}

/**
 * An open orbit's arc inside the sphere of influence it is in: both ends stand on that sphere, so the path is never closed and nothing is drawn beyond where the orbit holds.
 * It carries no far-end mark, because an end here is a sphere-of-influence crossing and not the limit of what a provider vouched for.
 */
function placedOpenArcOf(
  placement: Placement,
  plotScale: number,
  vessel: Pick<
    VesselOrbit,
    "sma" | "ecc" | "lan" | "argPe" | "inclination" | "soi"
  >,
  origin: Metres,
): PlacedRing {
  const reach = openOrbitReach(vessel.sma, vessel.ecc, vessel.soi);
  if (reach === null) return NO_RING;
  const points = openOrbitArcOf(
    vessel.sma,
    vessel.ecc,
    vessel.lan,
    vessel.argPe,
    vessel.inclination,
    reach,
  ).map((p) => placement.place(shifted(p, origin)));
  if (points.length < 2) return NO_RING;
  return {
    ring: openPath(points, plotScale),
    ringDepth: depthGradientAxis(points, plotScale),
    ringEnd: null,
  };
}

/** The vessel's ring, or for an open orbit its arc, which depends on its elements and not on where it is along them. `origin` is where the body it orbits sits against the frame body, in metres. */
export function placeVesselRing(
  vessel: Pick<
    VesselOrbit,
    "sma" | "ecc" | "lan" | "argPe" | "inclination" | "soi"
  >,
  placement: Placement,
  plotScale: number,
  origin: Metres = ORIGIN,
): PlacedRing {
  if (vessel.ecc >= 1) {
    return placedOpenArcOf(placement, plotScale, vessel, origin);
  }
  return placedRingOf(
    placement,
    plotScale,
    vessel.sma,
    vessel.ecc,
    vessel.lan,
    vessel.argPe,
    vessel.inclination,
    origin,
  );
}

/** The vessel's own position, the only vessel placement that moves with the true anomaly. */
export function placeVesselPoint(
  vessel: VesselOrbit,
  placement: Placement,
  plotScale: number,
  origin: Metres = ORIGIN,
): PlacedPoint {
  return placedPointOf(
    placement,
    plotScale,
    shifted(
      orbitPointAt(
        vessel.sma,
        vessel.ecc,
        vessel.lan,
        vessel.argPe,
        vessel.inclination,
        vessel.trueAnomaly,
      ),
      origin,
    ),
  );
}

/** A closed polyline through placed points, in plot units. */
export function closedPath(
  points: readonly (readonly [number, number, number])[],
  plotScale: number,
): string | null {
  if (points.length < 2) return null;
  let d = "";
  for (let i = 0; i < points.length; i++) {
    d += `${i === 0 ? "M" : "L"}${points[i][0] * plotScale},${points[i][1] * plotScale}`;
    if (i < points.length - 1) d += " ";
  }
  return `${d} Z`;
}

/** An open polyline through placed points, in plot units: a bounded arc is never closed. */
export function openPath(
  points: readonly (readonly [number, number, number])[],
  plotScale: number,
): string {
  return points
    .map(
      (p, i) => `${i === 0 ? "M" : "L"}${p[0] * plotScale},${p[1] * plotScale}`,
    )
    .join(" ");
}

/**
 * A sampled arc's points as parent-centred inertial metres, or null when it arrived in any other frame: this diagram places metres, and an arc already moved into a read frame is not.
 */
export function arcMetres(
  trajectory: Extract<OrbitTrajectory, { shape: "arc" }>,
): (readonly [number, number, number])[] | null {
  if (trajectory.frame.kind !== TrajectoryFrameKindLike.BodyCentredInertial) {
    return null;
  }
  return trajectory.points.map((p) => [p.x, p.y, p.z]);
}

export function organise(
  bodies: readonly CelestialBody[],
  parentName: string,
): {
  parent: CelestialBody | null;
  children: CelestialBody[];
  maxRadius: number;
} {
  // Case- and whitespace-insensitive: body names arrive with inconsistent casing and padding.
  const target = parentName.trim().toLowerCase();
  const norm = (s: string | null) => (s ? s.trim().toLowerCase() : null);
  const parent = bodies.find((b) => norm(b.name) === target) ?? null;
  const children = bodies.filter((b) => norm(b.referenceBody) === target);
  return { parent, children, maxRadius: maxApoapsis(children) };
}

/** The furthest any of `children` swings from the parent, metres, with eccentricity capped short of an open orbit. */
export function maxApoapsis(children: readonly CelestialBody[]): number {
  let maxRadius = 0;
  for (const c of children) {
    const ecc = Math.min(Math.max(c.eccentricity ?? 0, 0), 0.999);
    const apo = (c.semiMajorAxis ?? 0) * (1 + ecc);
    if (apo > maxRadius) maxRadius = apo;
  }
  return maxRadius;
}

/** Room the auto-fit view keeps between the outermost orbit and the viewBox edge, px. */
const DIAGRAM_PAD = 20;

/** The furthest the vessel's drawn path reaches from the body it orbits, metres: its apoapsis, or for an open orbit the end of its arc. Zero where neither exists. */
function vesselPathExtent(
  vessel: Pick<VesselOrbit, "sma" | "ecc" | "soi">,
): number {
  if (vessel.ecc >= 1) {
    return openOrbitReach(vessel.sma, vessel.ecc, vessel.soi) ?? 0;
  }
  return vessel.sma * (1 + vessel.ecc);
}

/**
 * Metres to SVG user units at zoom 1: the projection's fixed half-extent when
 * it states one, otherwise the outermost body orbit or the vessel's own path
 * in the frame, whichever reaches further. A body with neither is scaled to
 * `frameSoi`, its sphere of influence.
 */
export function diagramPlotScale({
  width,
  height,
  extent,
  maxRadius,
  vessel,
  parentName,
  frameSoi,
}: {
  width: number;
  height: number;
  extent: Placement["extent"];
  maxRadius: number;
  vessel:
    | { parentName: string; sma: number; ecc: number; soi?: number | null }
    | null
    | undefined;
  parentName: string;
  frameSoi?: number | null;
}): number {
  const baseRadius = Math.min(width, height) / 2 - DIAGRAM_PAD;
  if (extent.kind === "fixed-units") {
    return extent.units > 0 ? baseRadius / extent.units : 1;
  }
  const effectiveMax = Math.max(
    maxRadius,
    vessel && nameMatches(vessel.parentName, parentName)
      ? vesselPathExtent(vessel)
      : 0,
  );
  const reach = effectiveMax > 0 ? effectiveMax : (frameSoi ?? 0);
  return reach > 0 ? baseRadius / reach : 1;
}

export function nameMatches(a: string, b: string): boolean {
  return a.trim().toLowerCase() === b.trim().toLowerCase();
}
