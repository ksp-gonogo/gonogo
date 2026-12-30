/**
 * Maneuver preset solvers: pure functions over Keplerian elements.
 *
 * All solvers return a `ManeuverPlan` with ΔV components (prograde, normal,
 * radial) in m/s, an absolute UT for the burn, and a projected post-burn
 * orbit for preview. No side effects, no data-source access; call sites
 * feed in a `CurrentOrbit` snapshot and μ (gravitational parameter).
 *
 * μ availability: KSP body μ isn't carried on BodyDefinition, so derive it
 * from live telemetry with `gravParameterFromState(v, r, a)`, the
 * vis-viva equation gives an exact answer from any point on the orbit.
 *
 * Frame convention: ΔV components are in the maneuver-node frame,
 * prograde along velocity, radial along +r̂ (outward from body), normal
 * perpendicular to the orbital plane. The projected-orbit math handles
 * arbitrary flight-path angle; plane change from a non-zero normal is
 * carried through but not reflected in the projected in-plane shape.
 */

import type { OrbitalSolve } from "@ksp-gonogo/sitrep-client";
import { type OrbitElements, type Value, value } from "@ksp-gonogo/sitrep-sdk";
import { degToRad, radToDeg } from "../utils/math";

/** Orbit snapshot of the live vessel's elements. All distances in metres. */
export interface CurrentOrbit {
  /** Semi-major axis. */
  sma: number;
  /** Eccentricity [0, 1). */
  eccentricity: number;
  /** Apoapsis distance from body centre. */
  ApR: number;
  /** Periapsis distance from body centre. */
  PeR: number;
  /** Until the vessel reaches apoapsis. */
  timeToAp: Value<"s">;
  /** Until the vessel reaches periapsis. */
  timeToPe: Value<"s">;
}

/**
 * An open (hyperbolic) orbit the vessel is still inbound on. It has a periapsis
 * and a negative semi-major axis but no apoapsis and no period.
 */
export interface OpenOrbit {
  /** Semi-major axis, negative on a hyperbola. */
  sma: number;
  /** Eccentricity, above 1. */
  eccentricity: number;
  /** Periapsis distance from body centre. */
  PeR: number;
  /** Until the vessel reaches periapsis. */
  timeToPe: Value<"s">;
}

/** Resulting orbit shape after a maneuver: for preview, not execution. */
export interface ProjectedOrbit {
  sma: number;
  eccentricity: number;
  ApR: number;
  PeR: number;
  /** Seconds. */
  period: number;
  /** Degrees. Present for plane-change presets; omitted otherwise. */
  inclination?: number;
}

/** What a plan to another body adds to its burn: where it is going and what to expect there. */
export interface BodyTransferInfo {
  /** The body the burn is aimed at. */
  target: string;
  /** From the burn to reaching the target, seconds. */
  transferTime: number;
  /** UT seconds the craft reaches the target. */
  arrivalUt: number;
  /** Periapsis altitude above the target the transfer is aimed to give, metres. */
  periapsisAltitude: number;
}

export interface ManeuverPlan {
  /** The burn's instant. */
  ut: Value<"ut">;
  /** ΔV along the velocity vector (m/s). Positive raises, negative lowers. */
  prograde: number;
  /** ΔV perpendicular to the orbital plane (m/s). */
  normal: number;
  /** ΔV along the radius (m/s). Positive is outward from the body. */
  radial: number;
  /** Magnitude `√(p² + n² + r²)`. */
  requiredDeltaV: number;
  /** In-plane projected orbit after the burn, or null if inputs are invalid. */
  projected: ProjectedOrbit | null;
  /** Present on a transfer to another body, whose burn leaves no orbit about the current body worth projecting. */
  transfer?: BodyTransferInfo;
}

/**
 * A multi-burn plan: used by Hohmann presets (transfer-to-altitude is
 * two burns; rendezvous-with-target adds an optional plane-match burn
 * up front). Each entry is a fully-formed `ManeuverPlan` so the widget
 * commits them sequentially via the same code path as single-burn
 * presets.
 */
export interface ManeuverSequence {
  burns: ManeuverPlan[];
  /** Sum of `Math.abs(burn.requiredDeltaV)` across all burns (m/s). */
  totalDeltaV: number;
  /** Orbit shape after the last burn: what the vessel ends up on. */
  finalProjected: ProjectedOrbit | null;
  /**
   * For Hohmann transfers, the elliptic orbit between burn 1 and burn 2.
   * Same shape as `burns[0].projected`, exposed separately so callers can
   * style it differently in previews.
   */
  transferEllipse: ProjectedOrbit | null;
}

export type Apsis = "apo" | "peri";

/**
 * Gravitational parameter μ (m³/s²) derived from a single point on an orbit.
 * Uses vis-viva rearranged: `μ = v²·a·r / (2a − r)`. Any point works; the
 * easiest is the current vessel position from live telemetry.
 */
export function gravParameterFromState(
  orbitalSpeed: number,
  radius: number,
  sma: number,
): number {
  // Written as v² / (2/r − 1/a) so a negative semi-major axis (a hyperbola) is as good as a positive one.
  const k = 2 / radius - 1 / sma;
  if (!(k > 0)) return 0;
  return (orbitalSpeed * orbitalSpeed) / k;
}

/** Vis-viva: speed at radius `r` on an orbit with semi-major axis `a`. */
function speedAt(mu: number, r: number, a: number): number {
  return Math.sqrt(mu * (2 / r - 1 / a));
}

/** Circular-orbit speed at radius `r`. */
function circularSpeed(mu: number, r: number): number {
  return Math.sqrt(mu / r);
}

const FULL_TURN = value("rad", 2 * Math.PI);

/** Mean motion `√(μ/a³)`: the rate the mean anomaly advances at. */
function meanMotionOf(mu: number, sma: number): Value<"rad·s⁻¹"> {
  return value("rad·s⁻¹", Math.sqrt(mu / (sma * sma * sma)));
}

function periodAt(mu: number, sma: number): number {
  if (!(sma > 0)) return 0;
  return 2 * Math.PI * Math.sqrt((sma * sma * sma) / mu);
}

/**
 * Shape of the post-burn orbit given an in-plane state at the burn point.
 * Decomposes the pre-burn velocity into horizontal + radial components
 * using the flight-path angle, adds the ΔV (prograde along velocity +
 * radial along +r̂), then derives the new sma/ecc from specific energy
 * and angular momentum. Normal components are the caller's responsibility,
 * they tilt the plane without reshaping the in-plane orbit.
 *
 * Returns null when the burn puts the vessel on an escape / parabolic
 * trajectory (non-negative specific energy): V1 previews only support
 * elliptic post-burn orbits.
 */
function projectBurn(
  r: number,
  vPre: number,
  gamma: number,
  mu: number,
  prograde: number,
  radial: number,
): ProjectedOrbit | null {
  // Pre-burn velocity in (horizontal, radial) frame. "Horizontal" is in
  // the orbital plane, perpendicular to the radius vector.
  const cosG = Math.cos(gamma);
  const sinG = Math.sin(gamma);

  // Prograde ΔV lies along the pre-burn velocity direction (cosG, sinG).
  // Radial ΔV lies along +r̂ = (0, 1) in the (h, r) frame.
  const vH = vPre * cosG + prograde * cosG;
  const vR = vPre * sinG + prograde * sinG + radial;

  const vMag = Math.hypot(vH, vR);
  if (!Number.isFinite(vMag)) return null;

  const epsilon = (vMag * vMag) / 2 - mu / r;
  if (epsilon >= 0) return null;
  const newSma = -mu / (2 * epsilon);

  // Angular momentum per unit mass = r × v; only the horizontal velocity component contributes.
  const h = r * vH;
  const e2 = 1 + (2 * epsilon * h * h) / (mu * mu);
  const newEcc = Math.sqrt(Math.max(0, e2));

  return {
    sma: newSma,
    eccentricity: newEcc,
    ApR: newSma * (1 + newEcc),
    PeR: newSma * (1 - newEcc),
    period: periodAt(mu, newSma),
  };
}

/**
 * The craft's place on its orbit at a burn instant, in the in-plane terms a
 * burn projection works from: its radius and speed, its flight-path angle from
 * the local horizontal, and its true anomaly in degrees. Used by the planner to
 * project a burn at a chosen time.
 */
export interface BurnState {
  r: number;
  speed: number;
  flightPathAngle: number;
  trueAnomalyDeg: number;
}

/**
 * Where the craft is at a burn instant, as the propagation provider's path
 * answers it, or `null` where the path does not reach that instant, the
 * provider has not answered, or the craft is on an unbound path there.
 */
export type BurnStateAt = (ut: Value<"ut">) => BurnState | null;

/**
 * The in-plane burn state of a craft at `position` and `velocity` about a body
 * of gravitational parameter `mu`, with true anomaly `trueAnomalyDeg`. `null`
 * on an unbound path, which has no ellipse to project a burn on.
 */
export function burnStateOf(
  position: readonly [number, number, number],
  velocity: readonly [number, number, number],
  mu: number,
  trueAnomalyDeg: number,
): BurnState | null {
  const r = Math.hypot(position[0], position[1], position[2]);
  const speed = Math.hypot(velocity[0], velocity[1], velocity[2]);
  if (!(r > 0) || !(speed > 0) || !(speed * speed < (2 * mu) / r)) return null;
  const radialSpeed =
    (position[0] * velocity[0] +
      position[1] * velocity[1] +
      position[2] * velocity[2]) /
    r;
  return {
    r,
    speed,
    flightPathAngle: Math.asin(Math.max(-1, Math.min(1, radialSpeed / speed))),
    trueAnomalyDeg: ((trueAnomalyDeg % 360) + 360) % 360,
  };
}

/**
 * Circularise the orbit at apoapsis. Pure prograde burn; ΔV is the
 * difference between the current apoapsis speed and the circular speed
 * at that radius.
 */
export function circularizeAtApo(
  current: CurrentOrbit,
  mu: number,
  currentUT: Value<"ut">,
): ManeuverPlan {
  const r = current.ApR;
  const vCurrent = speedAt(mu, r, current.sma);
  const vTarget = circularSpeed(mu, r);
  const prograde = vTarget - vCurrent;
  return {
    ut: currentUT.plus(current.timeToAp),
    prograde,
    normal: 0,
    radial: 0,
    requiredDeltaV: Math.abs(prograde),
    projected: {
      sma: r,
      eccentricity: 0,
      ApR: r,
      PeR: r,
      period: periodAt(mu, r),
    },
  };
}

/** Circularise at periapsis. Mirror of {@link circularizeAtApo}. */
export function circularizeAtPeri(
  current: CurrentOrbit,
  mu: number,
  currentUT: Value<"ut">,
): ManeuverPlan {
  const r = current.PeR;
  const vCurrent = speedAt(mu, r, current.sma);
  const vTarget = circularSpeed(mu, r);
  const prograde = vTarget - vCurrent;
  return {
    ut: currentUT.plus(current.timeToPe),
    prograde,
    normal: 0,
    radial: 0,
    requiredDeltaV: Math.abs(prograde),
    projected: {
      sma: r,
      eccentricity: 0,
      ApR: r,
      PeR: r,
      period: periodAt(mu, r),
    },
  };
}

/**
 * Capture burn: retrograde at the periapsis of an open orbit, leaving an orbit
 * with the approach periapsis radius as one apsis and `farRadius` as the other
 * (the periapsis radius when omitted, which is circular). A `farRadius` above
 * the periapsis puts the apoapsis there; below it, the approach periapsis
 * becomes the apoapsis and `farRadius` the periapsis. The ΔV is the speed of
 * that orbit at the burn less the hyperbolic periapsis speed, so it is
 * negative (retrograde) for any orbit that is closed.
 */
export function captureAtPeri(
  open: OpenOrbit,
  mu: number,
  currentUT: Value<"ut">,
  farRadius: number = open.PeR,
): ManeuverPlan {
  const r = open.PeR;
  const sma = (r + farRadius) / 2;
  const apoapsis = Math.max(r, farRadius);
  const periapsis = Math.min(r, farRadius);
  const prograde = speedAt(mu, r, sma) - speedAt(mu, r, open.sma);
  return {
    ut: currentUT.plus(open.timeToPe),
    prograde,
    normal: 0,
    radial: 0,
    requiredDeltaV: Math.abs(prograde),
    projected: {
      sma,
      eccentricity: (apoapsis - periapsis) / (apoapsis + periapsis),
      ApR: apoapsis,
      PeR: periapsis,
      period: periodAt(mu, sma),
    },
  };
}

/**
 * Capture into a circular orbit at `targetR` in two burns: the capture burn at
 * the approach periapsis into the ellipse that reaches `targetR`, then a burn
 * half that ellipse's period later, at `targetR`, to circularise. A target
 * above the approach periapsis circularises at the ellipse's apoapsis
 * (prograde); one below it circularises at the ellipse's periapsis
 * (retrograde).
 */
export function captureToCircular(
  open: OpenOrbit,
  mu: number,
  currentUT: Value<"ut">,
  targetR: number,
): ManeuverSequence | null {
  if (!(targetR > 0) || !(mu > 0) || !(open.PeR > 0)) return null;
  const capture = captureAtPeri(open, mu, currentUT, targetR);
  const transfer = capture.projected;
  if (!transfer) return null;
  const transferSma = transfer.sma;
  const dv2 = circularSpeed(mu, targetR) - speedAt(mu, targetR, transferSma);
  const circularise: ManeuverPlan = {
    ut: capture.ut.plus(value("s", transfer.period / 2)),
    prograde: dv2,
    normal: 0,
    radial: 0,
    requiredDeltaV: Math.abs(dv2),
    projected: {
      sma: targetR,
      eccentricity: 0,
      ApR: targetR,
      PeR: targetR,
      period: periodAt(mu, targetR),
    },
  };
  return {
    burns: [capture, circularise],
    totalDeltaV: capture.requiredDeltaV + circularise.requiredDeltaV,
    finalProjected: circularise.projected ?? null,
    transferEllipse: transfer,
  };
}

/**
 * Arbitrary ΔV components burned at the next apoapsis or periapsis.
 * All three components (prograde/normal/radial) are carried through to the
 * plan so the widget can commit them; the projected orbit reflects
 * prograde + radial only (the normal component tilts the plane and doesn't
 * reshape the in-plane orbit at an apsis).
 */
export function customAtApsis(
  current: CurrentOrbit,
  mu: number,
  currentUT: Value<"ut">,
  apsis: Apsis,
  prograde: number,
  normal: number,
  radial: number,
): ManeuverPlan {
  const r = apsis === "apo" ? current.ApR : current.PeR;
  const dt = apsis === "apo" ? current.timeToAp : current.timeToPe;
  // At an apsis γ = 0 by definition, velocity is perpendicular to radius.
  const vPre = speedAt(mu, r, current.sma);
  const projected = projectBurn(r, vPre, 0, mu, prograde, radial);
  return {
    ut: currentUT.plus(dt),
    prograde,
    normal,
    radial,
    requiredDeltaV: Math.hypot(prograde, normal, radial),
    projected,
  };
}

/**
 * Arbitrary ΔV at an arbitrary UT. The craft's place at the burn point comes
 * from `burnState`, so the projected shape reflects the real flight-path angle
 * at that point (unlike the apsis presets which assume γ = 0).
 *
 * If `burnUT <= currentUT`, projected is null, we can't plan a burn in
 * the past.
 */
export function customAtUT(
  mu: number,
  currentUT: Value<"ut">,
  burnUT: Value<"ut">,
  prograde: number,
  normal: number,
  radial: number,
  burnState: BurnStateAt,
): ManeuverPlan {
  if (burnUT.lessThanOrEqual(currentUT)) {
    return {
      ut: burnUT,
      prograde,
      normal,
      radial,
      requiredDeltaV: Math.hypot(prograde, normal, radial),
      projected: null,
    };
  }
  const state = burnState(burnUT);
  // Unknown or unbound: there is no point on this trajectory to plan a burn from, which is the same "no projection" the past-burn branch above already returns.
  const projected = state
    ? projectBurn(
        state.r,
        state.speed,
        state.flightPathAngle,
        mu,
        prograde,
        radial,
      )
    : null;
  return {
    ut: burnUT,
    prograde,
    normal,
    radial,
    requiredDeltaV: Math.hypot(prograde, normal, radial),
    projected,
  };
}

/**
 * True anomaly of the ascending / descending node for the current orbit,
 * both in degrees in [0, 360). `argumentOfPeriapsis` is the angle from the
 * ascending node to periapsis, so the an itself sits at ν = -argPe and
 * the DN at ν = 180° - argPe (mod 360°).
 */
function nodeAnomalies(argumentOfPeriapsisDeg: number): {
  an: number;
  dn: number;
} {
  const mod360 = (x: number) => ((x % 360) + 360) % 360;
  return {
    an: mod360(-argumentOfPeriapsisDeg),
    dn: mod360(180 - argumentOfPeriapsisDeg),
  };
}

/**
 * The orbit a pure normal burn leaves, from the in-plane state at the burn.
 * The burn adds speed without reshaping the in-plane velocity, so energy
 * follows `v² + n²` and the angular momentum `r·√(v_h² + n²)`. Null when the
 * burn leaves no bound orbit.
 */
function projectNormalBurn(
  state: { r: number; speed: number; flightPathAngle: number },
  mu: number,
  normal: number,
): Pick<
  ProjectedOrbit,
  "sma" | "eccentricity" | "ApR" | "PeR" | "period"
> | null {
  const { r, speed, flightPathAngle } = state;
  const vH = speed * Math.cos(flightPathAngle);
  const epsilon = (speed * speed + normal * normal) / 2 - mu / r;
  if (!(epsilon < 0)) return null;
  const sma = -mu / (2 * epsilon);
  const h = r * Math.hypot(vH, normal);
  const eccentricity = Math.sqrt(
    Math.max(0, 1 + (2 * epsilon * h * h) / (mu * mu)),
  );
  return {
    sma,
    eccentricity,
    ApR: sma * (1 + eccentricity),
    PeR: sma * (1 - eccentricity),
    period: periodAt(mu, sma),
  };
}

/** Unit angular-momentum vector of an orbit of inclination `incRad` and node `lanRad`. */
function planeNormal(incRad: number, lanRad: number): [number, number, number] {
  return [
    Math.sin(incRad) * Math.sin(lanRad),
    -Math.sin(incRad) * Math.cos(lanRad),
    Math.cos(incRad),
  ];
}

/**
 * How far ahead of a craft its target is, in radians, both read in the target's
 * plane once the craft's orbit has been turned into it about the line where the
 * two cross. Each place is an angle along its own orbit from its own ascending
 * node.
 */
function angleAheadInPlane(
  craft: { incRad: number; lanRad: number },
  craftFromNodeRad: number,
  target: { incRad: number; lanRad: number },
  targetFromNodeRad: number,
): number {
  const dLan = target.lanRad - craft.lanRad;
  const [sc, cc] = [Math.sin(craft.incRad), Math.cos(craft.incRad)];
  const [st, ct] = [Math.sin(target.incRad), Math.cos(target.incRad)];
  const [y, x] = [Math.sin(dLan), Math.cos(dLan)];
  const acrossCraft = [st * y, cc * st * x - sc * ct] as const;
  // Planes that lie together do not cross
  if (Math.hypot(...acrossCraft) < 1e-9) {
    return dLan + targetFromNodeRad - craftFromNodeRad;
  }
  const crossingOnCraft = Math.atan2(...acrossCraft);
  const crossingOnTarget = Math.atan2(sc * y, st * cc - ct * sc * x);
  return (
    targetFromNodeRad - crossingOnTarget - (craftFromNodeRad - crossingOnCraft)
  );
}

/**
 * Inclination (degrees) of the plane reached by rotating orbit 1's plane
 * `rotationRad` towards orbit 2's about their line of intersection.
 */
function inclinationAfterRotation(
  inc1Rad: number,
  lan1Rad: number,
  inc2Rad: number,
  lan2Rad: number,
  rotationRad: number,
): number {
  const h1 = planeNormal(inc1Rad, lan1Rad);
  const h2 = planeNormal(inc2Rad, lan2Rad);
  const axis = [
    h1[1] * h2[2] - h1[2] * h2[1],
    h1[2] * h2[0] - h1[0] * h2[2],
    h1[0] * h2[1] - h1[1] * h2[0],
  ];
  const len = Math.hypot(axis[0], axis[1], axis[2]);
  // Parallel planes: nothing to rotate.
  if (len < 1e-12) return radToDeg(inc1Rad);
  const [ax, ay, az] = [axis[0] / len, axis[1] / len, axis[2] / len];
  const c = Math.cos(rotationRad);
  const sn = Math.sin(rotationRad);
  // Rodrigues: h1 is perpendicular to the axis, so only the cross term survives besides h1 itself.
  const cz = ax * h1[1] - ay * h1[0];
  const hz = h1[2] * c + cz * sn;
  return radToDeg(Math.acos(Math.max(-1, Math.min(1, hz))));
}

/**
 * Time from `currentTrueAnomalyDeg` forward to `targetTrueAnomalyDeg` on
 * the same orbit. Never negative: if the target is "behind" us, we wait for
 * the next pass.
 */
function timeToTrueAnomaly(
  current: CurrentOrbit,
  currentTrueAnomalyDeg: number,
  targetTrueAnomalyDeg: number,
  mu: number,
): Value<"s"> {
  const e = current.eccentricity;
  const n = meanMotionOf(mu, current.sma);
  const period = FULL_TURN.dividedBy(n);

  const toM = (trueAnomalyDeg: number) => {
    const nu = degToRad(trueAnomalyDeg);
    const E =
      2 *
      Math.atan2(
        Math.sqrt(1 - e) * Math.sin(nu / 2),
        Math.sqrt(1 + e) * Math.cos(nu / 2),
      );
    return E - e * Math.sin(E);
  };

  const dM = toM(targetTrueAnomalyDeg) - toM(currentTrueAnomalyDeg);
  let dt = value("rad", dM).dividedBy(n);
  // Wrap forward if the target has already passed this orbit.
  while (dt.isNegative()) dt = dt.plus(period);
  return dt;
}

/** A point of an orbit a burn can be timed from, by the name a Flight Plan step gives it. */
export type OrbitMomentName =
  | "apoapsis"
  | "periapsis"
  | "ascending node"
  | "descending node";

/** Inclinations, in degrees from the equator, inside which an orbit has no node to burn at. */
const EQUATORIAL_DEG = 0.1;

/* The most orbits a moment is looked for ahead, which is far past any delay a command travels. */
const MOST_ORBITS = 100_000;

/** The orbit as it is now: its elements, and the solve of where the craft is on it. */
export interface OrbitNow {
  elements: Pick<OrbitElements, "sma" | "ecc" | "inc" | "argPe" | "mu">;
  solve: Pick<
    OrbitalSolve,
    | "apoapsisRadius"
    | "periapsisRadius"
    | "timeToAp"
    | "timeToPe"
    | "trueAnomaly"
  >;
}

/* How long from now to the moment, on an elliptical orbit. */
function untilMoment(
  moment: OrbitMomentName,
  { elements, solve }: OrbitNow,
): Value<"s"> | null {
  const { apoapsisRadius, periapsisRadius, timeToAp, timeToPe, trueAnomaly } =
    solve;
  if (
    apoapsisRadius === null ||
    periapsisRadius === null ||
    timeToAp === null ||
    timeToPe === null ||
    trueAnomaly === null
  )
    return null;
  if (moment === "apoapsis") return value("s", timeToAp);
  if (moment === "periapsis") return value("s", timeToPe);
  const inclination = radToDeg(elements.inc);
  if (inclination < EQUATORIAL_DEG || inclination > 180 - EQUATORIAL_DEG)
    return null;
  const nodes = nodeAnomalies(radToDeg(elements.argPe));
  const current: CurrentOrbit = {
    sma: elements.sma,
    eccentricity: elements.ecc,
    ApR: apoapsisRadius,
    PeR: periapsisRadius,
    timeToAp: value("s", timeToAp),
    timeToPe: value("s", timeToPe),
  };
  return timeToTrueAnomaly(
    current,
    trueAnomaly,
    moment === "ascending node" ? nodes.an : nodes.dn,
    elements.mu,
  );
}

/**
 * The first time after `after` that the craft reaches a point of its orbit,
 * counted from the orbit as it is at `now`. `null` where the orbit has no such
 * point, as an equatorial orbit has no ascending or descending node. An escape
 * path has its periapsis alone, once, while that is still ahead. Useful for placing a node where the operator planned a burn,
 * however long the craft has coasted since.
 */
export function nextOrbitMoment(
  moment: OrbitMomentName,
  orbit: OrbitNow,
  now: Value<"ut">,
  after: Value<"ut">,
): Value<"ut"> | null {
  if (orbit.elements.ecc >= 1) {
    const toPe = orbit.solve.timeToPe;
    if (moment !== "periapsis" || toPe === null || !(toPe > 0)) return null;
    const ahead = now.plus(value("s", toPe));
    return ahead.greaterThan(after) ? ahead : null;
  }
  const dt = untilMoment(moment, orbit);
  if (dt === null) return null;
  const { sma, mu } = orbit.elements;
  const period = FULL_TURN.dividedBy(meanMotionOf(mu, sma));
  let ut = now.plus(dt);
  if (!ut.isFinite() || !period.isPositive()) return null;
  for (let orbits = 0; orbits < MOST_ORBITS; orbits += 1) {
    if (ut.greaterThan(after)) return ut;
    ut = ut.plus(period);
  }
  return null;
}

/**
 * Match a target inclination by burning normal at the next ascending or
 * descending node (whichever is sooner). Preserves the in-plane orbit
 * shape: we only rotate the plane around the node line, which is the
 * cheapest kind of inclination change.
 *
 * `currentInclinationDeg` / `targetInclinationDeg` are absolute
 * inclinations from the body's equator (matching `o.inclination`). The
 * result's `normal` is signed: positive at an an burn increases
 * inclination, negative decreases it: and vice-versa at the DN, so
 * "where are we?" is folded into the sign for us here.
 */
export function matchInclination(
  current: CurrentOrbit,
  currentTrueAnomalyDeg: number,
  currentArgumentOfPeriapsisDeg: number,
  currentInclinationDeg: number,
  mu: number,
  currentUT: Value<"ut">,
  targetInclinationDeg: number,
  burnState: BurnStateAt,
): ManeuverPlan | null {
  const nodes = nodeAnomalies(currentArgumentOfPeriapsisDeg);
  const dtAN = timeToTrueAnomaly(current, currentTrueAnomalyDeg, nodes.an, mu);
  const dtDN = timeToTrueAnomaly(current, currentTrueAnomalyDeg, nodes.dn, mu);

  // Burn at whichever node arrives first. At AN a +normal burn rotates
  // the orbit's angular-momentum vector northward → higher inclination;
  // at DN the geometry is mirrored, so the sign flips.
  const useAN = dtAN.lessThanOrEqual(dtDN);
  const dt = useAN ? dtAN : dtDN;
  const nodeDirection = useAN ? 1 : -1;

  const burnUT = currentUT.plus(dt);
  const state = burnState(burnUT);

  // Unknown or unbound: the burn state has no answer, so neither has this. Returning a plan with a
  // fabricated normal component would be that same confident fiction one layer
  // up. The UI wrappers in
  // `ManeuverPlanner/planning.ts` already return `ManeuverPlan | null`.
  if (!state) {
    return null;
  }

  // Cheap plane-change formula: normal ΔV magnitude is 2·v_h·sin(Δi/2),
  // where v_h is the velocity component in the plane perpendicular to
  // the radius (i.e. horizontal). At a node γ is approximately zero for
  // circular-ish orbits, but we include the cos(γ) correction for
  // eccentric cases.
  const deltaIRad = degToRad(targetInclinationDeg - currentInclinationDeg);
  const vHorizontal = state.speed * Math.cos(state.flightPathAngle);
  const magnitude = 2 * vHorizontal * Math.sin(Math.abs(deltaIRad) / 2);
  const normal = nodeDirection * Math.sign(deltaIRad) * magnitude;

  const shape = projectNormalBurn(state, mu, normal);
  // A normal burn rotates the plane by atan(n / v_h), a hair under the angle asked for.
  const rotation = radToDeg(Math.atan2(Math.abs(normal), vHorizontal));
  return {
    ut: burnUT,
    prograde: 0,
    normal,
    radial: 0,
    requiredDeltaV: Math.abs(normal),
    projected: shape && {
      ...shape,
      inclination: currentInclinationDeg + Math.sign(deltaIRad) * rotation,
    },
  };
}

/** The next crossing of a target's plane: when it is, the craft's state there, and which way the plane turns. */
interface RelativeNode {
  ut: Value<"ut">;
  state: BurnState;
  /** The angle between the two planes, in radians. */
  relIncRad: number;
  /** 1 where a burn along the orbit normal turns the plane towards the target's, -1 where one against it does. */
  nodeDirection: 1 | -1;
}

/* Null where the craft's state at the crossing is not known, or is unbound. */
function nextRelativeNode(
  current: CurrentOrbit,
  currentTrueAnomalyDeg: number,
  currentArgumentOfPeriapsisDeg: number,
  currentInclinationDeg: number,
  currentLanDeg: number,
  targetInclinationDeg: number,
  targetLanDeg: number,
  mu: number,
  currentUT: Value<"ut">,
  burnState: BurnStateAt,
): RelativeNode | null {
  const i1 = degToRad(currentInclinationDeg);
  const i2 = degToRad(targetInclinationDeg);
  const dOmega = degToRad(targetLanDeg - currentLanDeg);

  const cosRel =
    Math.cos(i1) * Math.cos(i2) +
    Math.sin(i1) * Math.sin(i2) * Math.cos(dOmega);
  const relIncRad = Math.acos(Math.max(-1, Math.min(1, cosRel)));

  // Argument of latitude on orbit 1 where it crosses orbit 2's plane
  // going "up" relative to orbit 2. Standard spherical trig; see any
  // orbital-mechanics reference on relative AN / DN between two orbits.
  const u1Rad = Math.atan2(
    Math.sin(i2) * Math.sin(dOmega),
    Math.cos(i1) * Math.sin(i2) * Math.cos(dOmega) -
      Math.sin(i1) * Math.cos(i2),
  );
  const u1Deg = (radToDeg(u1Rad) + 360) % 360;
  // argPe is the angle from our AN to periapsis, so true anomaly at the relative node is u₁ − argPe.
  const nuAN = (((u1Deg - currentArgumentOfPeriapsisDeg) % 360) + 360) % 360;
  const nuDN = (nuAN + 180) % 360;

  const dtAN = timeToTrueAnomaly(current, currentTrueAnomalyDeg, nuAN, mu);
  const dtDN = timeToTrueAnomaly(current, currentTrueAnomalyDeg, nuDN, mu);
  const useAN = dtAN.lessThanOrEqual(dtDN);
  const dt = useAN ? dtAN : dtDN;
  const nodeDirection = useAN ? 1 : -1;

  const burnUT = currentUT.plus(dt);
  const state = burnState(burnUT);

  // Unknown or unbound: the burn state has no answer, so neither has this. Returning a plan with a
  // fabricated normal component would be that same confident fiction one layer
  // up. The UI wrappers in
  // `ManeuverPlanner/planning.ts` already return `ManeuverPlan | null`.
  if (!state) {
    return null;
  }
  return { ut: burnUT, state, relIncRad, nodeDirection };
}

/*
 * The burn at the relative node that turns the orbit into the target's plane
 * and leaves its size and shape as they are: the horizontal velocity is turned
 * through the whole angle at the speed it has, so the burn is part retrograde.
 * It costs the same 2·v_h·sin(θ/2) as a pure normal burn, which adds speed and
 * turns the plane by less than the angle.
 */
function turnIntoPlane(
  node: RelativeNode,
  targetInclinationDeg: number,
  mu: number,
): ManeuverPlan {
  const { state, relIncRad, nodeDirection } = node;
  const vHorizontal = state.speed * Math.cos(state.flightPathAngle);
  const slowed = vHorizontal * (Math.cos(relIncRad) - 1);
  const prograde = slowed * Math.cos(state.flightPathAngle);
  const radial = -slowed * Math.sin(state.flightPathAngle);
  const normal = nodeDirection * vHorizontal * Math.sin(relIncRad);
  const shape = projectNormalBurn(state, mu, 0);
  return {
    ut: node.ut,
    prograde,
    normal,
    radial,
    requiredDeltaV: Math.hypot(prograde, normal, radial),
    projected: shape && { ...shape, inclination: targetInclinationDeg },
  };
}

/**
 * Match the full orbital plane of a target, both inclination and LAN.
 * Burns at the intersection line of the two planes, which in general
 * is not the current orbit's equatorial AN/DN. Uses the relative
 * angular-momentum geometry:
 *
 *   cos(θ_rel) = cos(i₁)·cos(i₂) + sin(i₁)·sin(i₂)·cos(Ω₂ − Ω₁)
 *
 * and the standard spherical-trig formula for the argument of latitude
 * `u₁` on orbit 1 where it crosses orbit 2's plane. ΔV = 2·v_h·sin(θ_rel/2),
 * applied normal.
 *
 * Result's projected inclination is the target's, after a pure plane
 * change at the node, we lie in orbit 2's plane exactly.
 */
export function matchTargetPlane(
  current: CurrentOrbit,
  currentTrueAnomalyDeg: number,
  currentArgumentOfPeriapsisDeg: number,
  currentInclinationDeg: number,
  currentLanDeg: number,
  targetInclinationDeg: number,
  targetLanDeg: number,
  mu: number,
  currentUT: Value<"ut">,
  burnState: BurnStateAt,
): ManeuverPlan | null {
  const node = nextRelativeNode(
    current,
    currentTrueAnomalyDeg,
    currentArgumentOfPeriapsisDeg,
    currentInclinationDeg,
    currentLanDeg,
    targetInclinationDeg,
    targetLanDeg,
    mu,
    currentUT,
    burnState,
  );
  if (!node) return null;
  const { ut: burnUT, state, relIncRad, nodeDirection } = node;

  const vHorizontal = state.speed * Math.cos(state.flightPathAngle);
  const magnitude = 2 * vHorizontal * Math.sin(relIncRad / 2);
  const normal = nodeDirection * magnitude;

  const shape = projectNormalBurn(state, mu, normal);
  const rotation = Math.atan2(Math.abs(normal), vHorizontal);
  return {
    ut: burnUT,
    prograde: 0,
    normal,
    radial: 0,
    requiredDeltaV: Math.abs(normal),
    projected: shape && {
      ...shape,
      inclination: inclinationAfterRotation(
        degToRad(currentInclinationDeg),
        degToRad(currentLanDeg),
        degToRad(targetInclinationDeg),
        degToRad(targetLanDeg),
        Math.min(rotation, relIncRad),
      ),
    },
  };
}

/**
 * Two-burn Hohmann transfer to a circular orbit at radius `targetR`
 * (distance from body centre, metres).
 *
 * Burn 1 happens at the chosen apsis of the current orbit (γ = 0 there,
 * so a pure prograde burn cleanly reshapes the in-plane ellipse). It puts
 * the vessel on a transfer ellipse whose far apsis sits at `targetR`.
 *
 * Burn 2 happens half a transfer period later, when the vessel reaches
 * `targetR`. Pure prograde again, circularising the orbit.
 *
 * `fromApsis` selects which apsis to start at. Omit it for the default
 * heuristic: `peri` when the target is at or above the current SMA
 * (raising), `apo` when below (lowering). For an elliptical current orbit
 * with `targetR` between PeR and ApR the heuristic still produces a
 * valid sequence: the transfer ellipse just overlaps the current orbit.
 *
 * Returns null when `targetR <= 0`, `mu <= 0`, or the current SMA is
 * non-positive.
 */
export function hohmannToRadius(
  current: CurrentOrbit,
  mu: number,
  currentUT: Value<"ut">,
  targetR: number,
  fromApsis?: Apsis,
): ManeuverSequence | null {
  if (!(targetR > 0) || !(mu > 0) || !(current.sma > 0)) return null;

  const apsis: Apsis = fromApsis ?? (targetR >= current.sma ? "peri" : "apo");
  const r1 = apsis === "apo" ? current.ApR : current.PeR;
  const dt1 = apsis === "apo" ? current.timeToAp : current.timeToPe;
  if (!(r1 > 0)) return null;

  const transferSma = (r1 + targetR) / 2;
  if (!(transferSma > 0)) return null;

  // Burn 1: at r1, prograde adjusts to transfer-ellipse speed at that radius.
  const v1Pre = speedAt(mu, r1, current.sma);
  const v1Post = speedAt(mu, r1, transferSma);
  const dv1 = v1Post - v1Pre;
  const burn1UT = currentUT.plus(dt1);

  const transferApR = Math.max(r1, targetR);
  const transferPeR = Math.min(r1, targetR);
  const sumApPe = transferApR + transferPeR;
  const transferEcc = sumApPe > 0 ? (transferApR - transferPeR) / sumApPe : 0;
  const transferPeriod = periodAt(mu, transferSma);
  const transferEllipse: ProjectedOrbit = {
    sma: transferSma,
    eccentricity: transferEcc,
    ApR: transferApR,
    PeR: transferPeR,
    period: transferPeriod,
  };

  // Burn 2: half a transfer period later, at r2 = targetR. Circularise.
  const v2Pre = speedAt(mu, targetR, transferSma);
  const v2Post = circularSpeed(mu, targetR);
  const dv2 = v2Post - v2Pre;
  const burn2UT = burn1UT.plus(value("s", transferPeriod / 2));

  const finalProjected: ProjectedOrbit = {
    sma: targetR,
    eccentricity: 0,
    ApR: targetR,
    PeR: targetR,
    period: periodAt(mu, targetR),
  };

  const burn1: ManeuverPlan = {
    ut: burn1UT,
    prograde: dv1,
    normal: 0,
    radial: 0,
    requiredDeltaV: Math.abs(dv1),
    projected: transferEllipse,
  };
  const burn2: ManeuverPlan = {
    ut: burn2UT,
    prograde: dv2,
    normal: 0,
    radial: 0,
    requiredDeltaV: Math.abs(dv2),
    projected: finalProjected,
  };

  return {
    burns: [burn1, burn2],
    totalDeltaV: Math.abs(dv1) + Math.abs(dv2),
    finalProjected,
    transferEllipse,
  };
}

/**
 * State of the target needed for a Hohmann rendezvous calc. All angles
 * in degrees, distances in metres. Maps directly to the target's own
 * orbital elements (`sma`, `PeR` = PeA + bodyRadius, `inc`, `lan`, `argPe`,
 * `trueAnomaly`, `period`).
 */
export interface TargetOrbitState {
  sma: number;
  PeR: number;
  inclinationDeg: number;
  lanDeg: number;
  argPeDeg: number;
  trueAnomalyDeg: number;
  period: number;
}

/**
 * Two- or three-burn Hohmann transfer to rendezvous with a target.
 *
 * Burn structure:
 *   - If relative-plane mismatch > 0.5°, prepend a plane-match burn at
 *     the next relative-plane AN/DN, one that keeps the orbit's size and
 *     shape so the transfer after it starts from the orbit it is planned on.
 *   - Two prograde burns: raise/lower vessel orbit to a circle at the
 *     target's periapsis radius (`target.PeR`); time burn 1 so vessel
 *     arrives at the target's periapsis position the same UT the target
 *     reaches periapsis, offset by `standoffMeters` along-track on the
 *     target's orbit (positive = arrive that far behind the target).
 *
 * Approximations and limits:
 *   - Vessel orbit treated as approximately circular at `vessel.sma`.
 *     Burn-1 ΔV is exact only for circular orbits; for `vessel.eccentricity
 *     > ~0.05` it's approximate.
 *   - Rendezvous radius is the target's periapsis. After the second burn
 *     the vessel is on a circle at `target.PeR`; the target is on its
 *     eccentric orbit and will separate immediately. Closest approach is
 *     at the meeting moment.
 *   - Without a plane match, the angle left between the planes stays as a
 *     miss of up to that angle times the rendezvous radius.
 *
 * Returns null on degenerate inputs (μ ≤ 0, target.PeR ≤ 0, resonant
 * orbits where the synodic period is unbounded, etc.).
 */
export function hohmannRendezvous(
  vessel: CurrentOrbit,
  vesselTrueAnomalyDeg: number,
  vesselArgPeDeg: number,
  vesselInclinationDeg: number,
  vesselLanDeg: number,
  mu: number,
  currentUT: Value<"ut">,
  target: TargetOrbitState,
  standoffMeters: number,
  burnState: BurnStateAt,
): ManeuverSequence | null {
  if (!(mu > 0)) return null;
  if (!(target.PeR > 0)) return null;
  if (!(target.sma > 0)) return null;
  if (!(vessel.sma > 0)) return null;

  // 1. Plane-mismatch detection: cos(rel) formula matches nextRelativeNode.
  const i1 = degToRad(vesselInclinationDeg);
  const i2 = degToRad(target.inclinationDeg);
  const dOmegaRad = degToRad(target.lanDeg - vesselLanDeg);
  const cosRel =
    Math.cos(i1) * Math.cos(i2) +
    Math.sin(i1) * Math.sin(i2) * Math.cos(dOmegaRad);
  const relIncRad = Math.acos(Math.max(-1, Math.min(1, cosRel)));
  const relIncDeg = radToDeg(relIncRad);

  const PLANE_MATCH_THRESHOLD_DEG = 0.5;
  const burns: ManeuverPlan[] = [];
  let effectiveStartUT: Value<"ut"> = currentUT;

  if (relIncDeg > PLANE_MATCH_THRESHOLD_DEG) {
    const node = nextRelativeNode(
      vessel,
      vesselTrueAnomalyDeg,
      vesselArgPeDeg,
      vesselInclinationDeg,
      vesselLanDeg,
      target.inclinationDeg,
      target.lanDeg,
      mu,
      currentUT,
      burnState,
    );
    // Null means the vessel is unbound, and a rendezvous plan for a craft on an
    // escape trajectory is not a partial answer to give: it is no answer. This
    // function already returns null for every other input it cannot plan from.
    if (!node) return null;
    const planeMatch = turnIntoPlane(node, target.inclinationDeg, mu);
    burns.push(planeMatch);
    if (planeMatch.ut.greaterThan(effectiveStartUT)) {
      effectiveStartUT = planeMatch.ut;
    }
  }

  // 2. Phase-angle math. Treat both orbits as circular at SMA for the
  // closing-rate calc; the rendezvous *radius* is target.PeR (where the
  // target spends the most predictable moment of its orbit).
  const r1 = vessel.sma;
  const r2 = target.PeR;
  const transferSma = (r1 + r2) / 2;
  if (!(transferSma > 0)) return null;
  const transferPeriod = periodAt(mu, transferSma);
  const transferHalfPeriod = transferPeriod / 2;

  const omegaVessel = Math.sqrt(mu / (r1 * r1 * r1));
  const omegaTarget = Math.sqrt(mu / (target.sma * target.sma * target.sma));
  const dPhiDt = omegaTarget - omegaVessel;
  if (Math.abs(dPhiDt) < 1e-12) return null; // resonant; never aligns

  // Lead angle: target should be `leadAngle` ahead of vessel at burn 1
  // so it walks 180° − leadAngle while vessel transfers half an orbit
  // round to the same point. Standoff > 0 → arrive `standoffMeters`
  // behind the target → leadAngle grows by standoff arc-length / r2.
  const standoffArc = standoffMeters / r2;
  const TWO_PI = 2 * Math.PI;
  let leadAngle = Math.PI - omegaTarget * transferHalfPeriod + standoffArc;
  leadAngle = ((leadAngle % TWO_PI) + TWO_PI) % TWO_PI;

  let phiNow = angleAheadInPlane(
    { incRad: i1, lanRad: degToRad(vesselLanDeg) },
    degToRad(vesselArgPeDeg + vesselTrueAnomalyDeg),
    { incRad: i2, lanRad: degToRad(target.lanDeg) },
    degToRad(target.argPeDeg + target.trueAnomalyDeg),
  );
  phiNow = ((phiNow % TWO_PI) + TWO_PI) % TWO_PI;

  /*
   * Wait for φ to reach leadAngle, going in the direction dictated by dPhiDt.
   * The gap is taken as it stands NOW and turned into a time at the closing
   * rate; the drift up to `effectiveStartUT` (zero with no plane match) is then
   * spent out of it, and whole synodic periods are added back until the wait
   * is not in the past. That is the same wait as normalising the gap at the
   * start instant, said in time rather than angle.
   */
  const closingRate = value("rad·s⁻¹", Math.abs(dPhiDt));
  const gapNow = dPhiDt > 0 ? leadAngle - phiNow : phiNow - leadAngle;
  const gapNowNormalised = ((gapNow % TWO_PI) + TWO_PI) % TWO_PI;
  const synodicPeriod = FULL_TURN.dividedBy(closingRate);
  let waitTime = value("rad", gapNowNormalised)
    .dividedBy(closingRate)
    .minus(effectiveStartUT.minus(currentUT));
  while (waitTime.isNegative()) waitTime = waitTime.plus(synodicPeriod);
  const burn1UT = effectiveStartUT.plus(waitTime);

  // 3. Hohmann burns. Vessel as circular at r1, target circle at r2.
  const v1Pre = circularSpeed(mu, r1);
  const v1Post = speedAt(mu, r1, transferSma);
  const dv1 = v1Post - v1Pre;

  const burn2UT = burn1UT.plus(value("s", transferHalfPeriod));
  const v2Pre = speedAt(mu, r2, transferSma);
  const v2Post = circularSpeed(mu, r2);
  const dv2 = v2Post - v2Pre;

  const transferApR = Math.max(r1, r2);
  const transferPeR = Math.min(r1, r2);
  const sumApPe = transferApR + transferPeR;
  const transferEcc = sumApPe > 0 ? (transferApR - transferPeR) / sumApPe : 0;
  const transferEllipse: ProjectedOrbit = {
    sma: transferSma,
    eccentricity: transferEcc,
    ApR: transferApR,
    PeR: transferPeR,
    period: transferPeriod,
  };
  const finalProjected: ProjectedOrbit = {
    sma: r2,
    eccentricity: 0,
    ApR: r2,
    PeR: r2,
    period: periodAt(mu, r2),
  };

  burns.push({
    ut: burn1UT,
    prograde: dv1,
    normal: 0,
    radial: 0,
    requiredDeltaV: Math.abs(dv1),
    projected: transferEllipse,
  });
  burns.push({
    ut: burn2UT,
    prograde: dv2,
    normal: 0,
    radial: 0,
    requiredDeltaV: Math.abs(dv2),
    projected: finalProjected,
  });

  const totalDeltaV = burns.reduce((sum, b) => sum + b.requiredDeltaV, 0);

  return {
    burns,
    totalDeltaV,
    finalProjected,
    transferEllipse,
  };
}
