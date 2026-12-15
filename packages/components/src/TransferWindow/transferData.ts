/**
 * The Transfer Window's body geometry and porkchop grid.
 */
import {
  angleDelta,
  buildPorkchop,
  captureBurn,
  hohmannTransferTime,
  hyperbolicBurn,
  keplerTransferSolver,
  type PorkchopGrid,
  type StateLike,
  type TransferSolution,
  transferStatus,
} from "@ksp-gonogo/core";
import type { OrbitElements, SystemPoses } from "@ksp-gonogo/sitrep-client";
import { orbitGravParameterOf } from "@ksp-gonogo/sitrep-sdk";
import type { CelestialBody } from "../TrackingStation/useCelestialBodies";

const degToRad = (deg: number): number => (deg * Math.PI) / 180;
const wrap360 = (deg: number): number => ((deg % 360) + 360) % 360;

/** The parent body's μ for `body` (looked up by `referenceBody` name). */
export function parentMu(
  body: CelestialBody,
  bodies: CelestialBody[],
): number | null {
  const parent = bodies.find((b) => b.name === body.referenceBody);
  return parent?.gravParameter ?? null;
}

/** True longitude (degrees, [0,360)) of a body at its pose: (Ω + ω) + ν. Null while the pose has no anomaly, or an element is missing. */
export function bodyTrueLongitudeDeg(
  body: CelestialBody,
  poses: SystemPoses | undefined,
): number | null {
  const trueAnomaly = poses?.poseByIndex[body.index]?.trueAnomaly;
  if (
    body.lan == null ||
    body.argumentOfPeriapsis == null ||
    trueAnomaly == null
  ) {
    return null;
  }
  return wrap360(body.lan + body.argumentOfPeriapsis + trueAnomaly);
}

/**
 * Current phase angle (degrees, wrapped to (-180,180]) of `dest` relative to
 * `origin`: how far the destination leads (+) or trails (-) the origin as seen
 * from their shared parent.
 */
export function phaseAngleDeg(
  origin: CelestialBody,
  dest: CelestialBody,
  poses: SystemPoses | undefined,
): number | null {
  const lo = bodyTrueLongitudeDeg(origin, poses);
  const ld = bodyTrueLongitudeDeg(dest, poses);
  if (lo == null || ld == null) return null;
  return angleDelta(ld, lo);
}

/** Build a Keplerian `OrbitElements` (for `solve`) from a body, about its orbit's gravitational parameter. The catalogue states inclination, node and periapsis in degrees; the solver takes radians. */
export function celestialToOrbitElements(
  body: CelestialBody,
  bodies: CelestialBody[],
): OrbitElements | null {
  const mu = orbitGravParameterOf(
    body,
    bodies.find((b) => b.name === body.referenceBody),
  );
  if (
    mu == null ||
    body.semiMajorAxis == null ||
    body.eccentricity == null ||
    body.inclination == null ||
    body.lan == null ||
    body.argumentOfPeriapsis == null ||
    body.meanAnomalyAtEpoch == null ||
    body.epoch == null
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

export interface TransferComputeInput {
  /** The vessel's parent body (transfer origin, e.g. Kerbin/Earth). */
  origin: CelestialBody;
  /** The destination body (must share `origin`'s parent). */
  dest: CelestialBody;
  bodies: CelestialBody[];
  /** Where each body is now; without it the phase angle is unknown and no solution is offered. */
  poses: SystemPoses | undefined;
  /** Parking-orbit radius around the origin body (m). */
  parkingRadius: number;
  nowUt: number;
}

/**
 * The coplanar MVP transfer solution (phase/window/ejection) via
 * `keplerTransferSolver`. `null` if the required elements aren't streamed yet.
 */
export function computeTransfer(
  input: TransferComputeInput,
): TransferSolution | null {
  const { origin, dest, bodies, poses, parkingRadius, nowUt } = input;
  const muParent = parentMu(origin, bodies);
  if (
    muParent == null ||
    origin.semiMajorAxis == null ||
    dest.semiMajorAxis == null ||
    origin.period == null ||
    dest.period == null ||
    origin.gravParameter == null
  ) {
    return null;
  }
  const currentPhaseDeg = phaseAngleDeg(origin, dest, poses);
  if (currentPhaseDeg == null) return null;
  return keplerTransferSolver.solve({
    muParent,
    originRadius: origin.semiMajorAxis,
    destRadius: dest.semiMajorAxis,
    originPeriod: origin.period,
    destPeriod: dest.period,
    currentPhaseDeg,
    muOriginBody: origin.gravParameter,
    parkingRadius,
    nowUt,
  });
}

export interface PorkchopAxesInput {
  origin: CelestialBody;
  dest: CelestialBody;
  bodies: CelestialBody[];
  nowUt: number;
  /** Departure-axis samples. Default 32. */
  departureSamples?: number;
  /** Arrival-axis samples. Default 32. */
  arrivalSamples?: number;
  /** UT the grid centres its departure axis on; default `nowUt`. */
  centerDepUt?: number;
}

/** What a grid is built from: its axes' inputs and where each body is on them, as the game's propagation provider gave it. */
export interface PorkchopBuildInput extends PorkchopAxesInput {
  propagateOrigin: (ut: number) => StateLike;
  propagateDest: (ut: number) => StateLike;
}

/** The instants a grid built from this input will ask about. */
export interface PorkchopAxes {
  departureUts: number[];
  arrivalUts: number[];
  muParent: number;
}

/** Each grid axis reaches this fraction of the Hohmann transfer time either side of its centre. */
const GRID_HALF_SPAN = 0.4;

/**
 * The grid's two time axes, without solving anything on them, so a caller can
 * pre-fetch body states for exactly the instants the grid will plot.
 */
/** Seconds between successive alignments of two circular orbits about one parent, infinite when their periods match. */
function synodicPeriod(mu: number, smaA: number, smaB: number): number {
  const period = (sma: number) => 2 * Math.PI * Math.sqrt(sma ** 3 / mu);
  return 1 / Math.abs(1 / period(smaA) - 1 / period(smaB));
}

export function porkchopAxes(input: PorkchopAxesInput): PorkchopAxes | null {
  const { origin, dest, bodies, nowUt } = input;
  const muParent = parentMu(origin, bodies);
  if (
    muParent == null ||
    origin.semiMajorAxis == null ||
    dest.semiMajorAxis == null
  ) {
    return null;
  }

  const tHohmann = hohmannTransferTime(
    muParent,
    origin.semiMajorAxis,
    dest.semiMajorAxis,
  );
  // Kept within half a synodic period either side, so no grid reaches into the neighbouring window.
  const synodic = synodicPeriod(
    muParent,
    origin.semiMajorAxis,
    dest.semiMajorAxis,
  );
  const depHalf = Math.min(GRID_HALF_SPAN * tHohmann, synodic / 2);
  const arrHalf = GRID_HALF_SPAN * tHohmann;
  const centerDep = input.centerDepUt ?? nowUt;
  const centerArr = centerDep + tHohmann;

  const depStart = Math.max(nowUt, centerDep - depHalf);
  const depEnd = Math.max(depStart + 1, centerDep + depHalf);

  const linspace = (a: number, b: number, n: number): number[] =>
    Array.from({ length: n }, (_, k) => a + ((b - a) * k) / (n - 1));

  return {
    departureUts: linspace(depStart, depEnd, input.departureSamples ?? 32),
    arrivalUts: linspace(
      centerArr - arrHalf,
      centerArr + arrHalf,
      input.arrivalSamples ?? 32,
    ),
    muParent,
  };
}

/**
 * The porkchop grid for the origin to dest pair. A tight window around the
 * optimum (departure `centerDep ± 0.4·T_Hohmann`, arrival centred on
 * `centerDep + T_Hohmann`), so time of flight stays in `[0.2, 1.8]·T_Hohmann`,
 * every cell solves, and the Δv field is a single bowl. Departures are never
 * sampled before `nowUt`.
 */
export function buildTransferPorkchop(
  input: PorkchopBuildInput,
): PorkchopGrid | null {
  const { origin, dest } = input;

  const axes = porkchopAxes(input);
  if (!axes || origin.period == null || dest.period == null) {
    return null;
  }

  return buildPorkchop({
    muParent: axes.muParent,
    propagateOrigin: input.propagateOrigin,
    propagateDest: input.propagateDest,
    departureUts: axes.departureUts,
    arrivalUts: axes.arrivalUts,
  });
}

export interface TransferWindowEntry {
  /** 0 = the next window; higher = successive synodic repeats. */
  index: number;
  /** Departure UT: the porkchop optimum's, or the phase-angle date while there is no porkchop. */
  departureUt: number;
  /** Seconds from now until departure. */
  waitSeconds: number;
  /** Characteristic transfer Δv (m/s): the porkchop optimum. Null while there is no porkchop. */
  deltaV: number | null;
  /** Ejection burn Δv from the parking orbit (m/s). */
  ejectionDeltaV: number;
  /** Ejection angle from the parent's prograde (deg). */
  ejectionAngleDeg: number;
  /** Transfer time (s). */
  transferTimeSec: number;
  /** Arrival UT. */
  arrivalUt: number;
  /** True while the game has not yet answered for this window's porkchop: the figures are the phase solution's and are not shown. */
  awaiting: boolean;
}

/** The parking orbit a window's ejection burn starts from. */
export interface DepartureOrbit {
  muOrigin: number;
  parkingRadius: number;
}

/**
 * One window as the operator reads it. Its date, transfer time, Δv and ejection
 * burn come from its porkchop's optimum. With no porkchop the date and transfer
 * time are the phase solution's, the burn is the coplanar one and there is no Δv.
 */
export function windowEntry(
  index: number,
  grid: PorkchopGrid | null | undefined,
  solution: TransferSolution,
  departure: DepartureOrbit,
  nowUt: number,
): TransferWindowEntry {
  const best = grid?.best;
  const departureUt =
    best?.depUt ??
    // Window 0 takes no multiple of the synodic period, which is infinite for co-orbital bodies
    solution.departureUt +
      (index === 0 ? 0 : index * solution.synodicPeriodSec);
  const transferTimeSec = best?.tofSec ?? solution.transferTimeSec;
  const burn = best
    ? hyperbolicBurn({
        vInf: best.departureVInf,
        mu: departure.muOrigin,
        radius: departure.parkingRadius,
      })
    : {
        deltaV: solution.ejectionDeltaV,
        angleDeg: solution.ejectionAngleDeg,
      };
  return {
    index,
    departureUt,
    waitSeconds: Math.max(0, departureUt - nowUt),
    deltaV: best?.deltaV ?? null,
    ejectionDeltaV: burn.deltaV,
    ejectionAngleDeg: burn.angleDeg,
    transferTimeSec,
    arrivalUt: departureUt + transferTimeSec,
    awaiting: false,
  };
}

/** The next `count` transfer windows. `grids[k]` is window `k`'s own porkchop. */
export function upcomingWindows(
  solution: TransferSolution,
  grids: readonly (PorkchopGrid | null)[],
  departure: DepartureOrbit,
  nowUt: number,
  count: number,
): TransferWindowEntry[] {
  const synodic = solution.synodicPeriodSec;
  // Co-orbital bodies have no repeat, so only the one window means anything.
  const listed = Number.isFinite(synodic) && synodic > 0 ? count : 1;
  return Array.from({ length: listed }, (_, k) =>
    windowEntry(k, grids[k], solution, departure, nowUt),
  );
}

/**
 * The phase verdict for the date the window list shows, as the angle the two
 * bodies still have to close before it. The phase solution's own verdict stands
 * where there is no window to read.
 */
export function windowStatus(
  window: TransferWindowEntry | undefined,
  solution: TransferSolution,
): TransferSolution["status"] {
  const synodic = solution.synodicPeriodSec;
  if (!window || !Number.isFinite(synodic) || synodic <= 0) {
    return solution.status;
  }
  return transferStatus((360 * window.waitSeconds) / synodic);
}

/** The bodies eligible as transfer destinations from `origin`: its solvable siblings. */
export function transferDestinations(
  origin: CelestialBody,
  bodies: CelestialBody[],
): CelestialBody[] {
  return bodies.filter(
    (b) =>
      b.index !== origin.index &&
      b.referenceBody != null &&
      b.referenceBody === origin.referenceBody &&
      b.semiMajorAxis != null &&
      b.period != null,
  );
}

/** Metres of clearance above a destination's atmosphere (or surface) to circularise at. */
const CAPTURE_CLEARANCE_M = 10_000;

/**
 * The radius to quote a capture burn at: clear of the atmosphere if there is
 * one, clear of the ground if not. A convention stated in the widget's footer,
 * chosen to agree with the community Δv map's low-orbit figures.
 */
function captureRadiusOf(body: CelestialBody): number | null {
  if (body.radius == null || !Number.isFinite(body.radius)) return null;
  return body.radius + (body.maxAtmosphere ?? 0) + CAPTURE_CLEARANCE_M;
}

/**
 * The altitude of a low circular parking orbit round a body, clear of its
 * atmosphere (m): the same clearance the reach figures assume at the destination.
 */
export function lowParkingAltitude(body: CelestialBody): number {
  return (body.maxAtmosphere ?? 0) + CAPTURE_CLEARANCE_M;
}

/** What a transfer to one destination costs and when it can be flown. */
export interface ReachEntry {
  body: CelestialBody;
  /** Departure burn from the current parking orbit (m/s), null when unsolvable. */
  ejectionDeltaV: number | null;
  /** Orbit-insertion burn at the destination (m/s), null when unsolvable. */
  captureDeltaV: number | null;
  /** `ejectionDeltaV + captureDeltaV`, the figure a budget is compared against. */
  totalDeltaV: number | null;
}

export interface ReachComputeInput {
  origin: CelestialBody;
  bodies: CelestialBody[];
  poses: SystemPoses | undefined;
  /** Parking-orbit radius around the origin body (m). */
  parkingRadius: number;
  nowUt: number;
}

/**
 * Every sibling destination with what it costs this craft, cheapest first.
 * Closed-form throughout, on the coplanar model: {@link reachFromPorkchops}
 * replaces a destination's figures once its porkchop has answered. A
 * destination whose elements have not arrived keeps its row with null figures:
 * a missing row and an unaffordable one are not the same fact.
 */
export function reachEntries(input: ReachComputeInput): ReachEntry[] {
  const { origin, bodies, poses, parkingRadius, nowUt } = input;
  const muParent = parentMu(origin, bodies);

  const entries = transferDestinations(origin, bodies).map<ReachEntry>(
    (dest) => {
      const blank: ReachEntry = {
        body: dest,
        ejectionDeltaV: null,
        captureDeltaV: null,
        totalDeltaV: null,
      };

      const solution = computeTransfer({
        origin,
        dest,
        bodies,
        poses,
        parkingRadius,
        nowUt,
      });
      if (!solution) return blank;

      const captureRadius = captureRadiusOf(dest);
      const capture =
        muParent != null &&
        dest.gravParameter != null &&
        captureRadius != null &&
        origin.semiMajorAxis != null &&
        dest.semiMajorAxis != null
          ? captureBurn({
              muParent,
              originRadius: origin.semiMajorAxis,
              destRadius: dest.semiMajorAxis,
              muDestBody: dest.gravParameter,
              captureRadius,
            })
          : null;

      const ejectionDeltaV = Number.isFinite(solution.ejectionDeltaV)
        ? solution.ejectionDeltaV
        : null;
      const captureDeltaV = capture?.captureDeltaV ?? null;
      return {
        body: dest,
        ejectionDeltaV,
        captureDeltaV,
        totalDeltaV:
          ejectionDeltaV != null && captureDeltaV != null
            ? ejectionDeltaV + captureDeltaV
            : null,
      };
    },
  );

  return entries.sort(cheapestFirst);
}

/** Cheapest first; rows with no cost sort last, where a null cannot read as free. */
export function cheapestFirst(a: ReachEntry, b: ReachEntry): number {
  if (a.totalDeltaV == null && b.totalDeltaV == null) return 0;
  if (a.totalDeltaV == null) return 1;
  if (b.totalDeltaV == null) return -1;
  return a.totalDeltaV - b.totalDeltaV;
}

/**
 * The reach entries with each destination that has a porkchop costed from its
 * optimum's departure and arrival excess speeds, sorted again. Destinations
 * without one keep their coplanar figures.
 */
export function reachFromPorkchops(
  entries: readonly ReachEntry[],
  grids: ReadonlyMap<number, PorkchopGrid | null>,
  departure: DepartureOrbit,
): ReachEntry[] {
  return entries
    .map((entry) => {
      const best = grids.get(entry.body.index)?.best;
      if (!best || entry.totalDeltaV === null) return entry;
      const mu = entry.body.gravParameter;
      const radius = captureRadiusOf(entry.body);
      if (mu == null || radius == null) return entry;
      const ejectionDeltaV = hyperbolicBurn({
        vInf: best.departureVInf,
        mu: departure.muOrigin,
        radius: departure.parkingRadius,
      }).deltaV;
      const captureDeltaV = hyperbolicBurn({
        vInf: best.arrivalVInf,
        mu,
        radius,
      }).deltaV;
      return {
        ...entry,
        ejectionDeltaV,
        captureDeltaV,
        totalDeltaV: ejectionDeltaV + captureDeltaV,
      };
    })
    .sort(cheapestFirst);
}

/**
 * How a destination's cost sits against the budget.
 *
 * - `go`: departure and capture are both covered
 * - `one-way`: departure is covered, capture is not. A flyby is a real mission, so this is a different answer from `no`
 * - `marginal`: within a tenth of the departure threshold, since the coplanar model ignores plane change
 * - `no`: departure is not covered
 * - `null`: no budget or no cost, which is not a `no`
 */
export type ReachVerdict = "go" | "one-way" | "marginal" | "no";

/** Fraction of the ejection threshold inside which the coplanar model will not commit. */
const MARGINAL_BAND = 0.1;

export function reachVerdict(
  cost: Pick<ReachEntry, "ejectionDeltaV" | "captureDeltaV" | "totalDeltaV">,
  budgetDeltaV: number | null | undefined,
  reserveDeltaV: number,
): ReachVerdict | null {
  const { ejectionDeltaV, totalDeltaV } = cost;
  if (budgetDeltaV == null || !Number.isFinite(budgetDeltaV)) return null;
  if (ejectionDeltaV == null || totalDeltaV == null) return null;

  const spendable = budgetDeltaV - reserveDeltaV;
  if (spendable >= totalDeltaV) return "go";
  if (Math.abs(spendable - ejectionDeltaV) <= ejectionDeltaV * MARGINAL_BAND) {
    return "marginal";
  }
  return spendable >= ejectionDeltaV ? "one-way" : "no";
}

/** Fraction of the Hohmann transfer time the porkchop's UT inputs are rounded to, well below one grid sample. */
const GRID_UT_QUANTUM_FRACTION = 500;

/**
 * The quantum the porkchop's UT inputs are rounded to before they reach a memo,
 * or `null` with no transfer time. Scaled to the chart rather than a fixed
 * number of seconds, so it stays stable under high time warp.
 */
export function porkchopGridQuantum(transferTimeSec: number): number | null {
  if (!Number.isFinite(transferTimeSec) || transferTimeSec <= 0) return null;
  return transferTimeSec / GRID_UT_QUANTUM_FRACTION;
}

/** Round a UT down to `quantum`. A null quantum passes the value through unchanged. */
export function quantiseGridUt(ut: number, quantum: number | null): number {
  if (quantum === null || !Number.isFinite(ut)) return ut;
  return Math.floor(ut / quantum) * quantum;
}

/**
 * Where the next window's grid sits. Its UTs are quantised, and the present is
 * passed only while it cuts into the departure axis, so a distant window's grid
 * is not rebuilt as time passes.
 */
export function nextGridWindow(
  solution: TransferSolution,
  nowUt: number,
): { nowUt: number; centerDepUt: number } {
  const quantum = porkchopGridQuantum(solution.transferTimeSec);
  const now = quantiseGridUt(nowUt, quantum);
  const center = quantiseGridUt(solution.departureUt, quantum);
  const earliest = center - GRID_HALF_SPAN * solution.transferTimeSec;
  return { nowUt: now > earliest ? now : 0, centerDepUt: center };
}
