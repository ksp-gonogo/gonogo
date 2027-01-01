import {
  type FlightSource,
  type FlightSourceState,
  orbitsBySentence,
  type PilotOrbit,
  type PilotPart,
  type PilotStageDeltaV,
  type PilotLink as SourceLink,
} from "@ksp-gonogo/sitrep-sdk";
import {
  elementsFromState,
  localGravity,
  STANDARD_GRAVITY,
  solveAnomalies,
} from "@ksp-gonogo/sitrep-sdk/maths";
import { cubeBoxKnown } from "./aero/stock";
import { type AttitudeFollowed, followAttitude } from "./attitudeLoss";
import { biomeAt, biomeKnownAt } from "./biomeMap";
import { type Air, airAt, KPA_PER_ATM, warmed } from "./body";
import { orbitPeriod } from "./bodyTransfer";
import { hasBounds, mergeBounds, modelsAt, modelsLinked } from "./bounded";
import { canopyAir, chuteSafeSpeeds } from "./chuteSafe";
import { closingRun } from "./closing";
import {
  keepsToItsConic,
  periapsisRadius,
  SolarSystem,
  type State,
  secondsToTurn,
  sphereAt,
  timeToPeriapsis,
} from "./conic";
import { craftControl } from "./controlFigures";
import { deepCopy, sharedWith } from "./copy";
import {
  type ApsisTurns,
  type CoastSource,
  FlightPaths,
  type FlownPath,
  NO_PROVIDER,
  type PathedState,
  PathReader,
  PathRefused,
  type PathStart,
  type PointWindow,
  rememberedPaths,
} from "./flightPaths";
import { flipped, flippedTurn, inRunFrame } from "./frame";
import {
  type GimbalSwings,
  gimbalAuthority,
  steeredEngine,
  steeredThrust,
} from "./gimbal";
import { type RollGeometry, rollGeometry } from "./ground";
import {
  HEATING,
  HeatingModel,
  type HeatingMoment,
  peakHeatOf,
  solarAirFactor,
} from "./heating";
import { changesModeForSpace, stageDvInSpace } from "./inSpaceDv";
import { lastMomentBeforeLightChanges } from "./lightChange";
import { LiveCraft } from "./liveCraft";
import {
  add,
  advanceRate,
  clamp,
  conjugate,
  cross,
  DEG,
  dot,
  integrateBodyRate,
  invertSymmetric,
  length,
  type Mat3,
  mulMatVec,
  multiply,
  normalize,
  normalizeQuat,
  perpendicular,
  type Quat,
  quatFromAxes,
  rotate,
  scale,
  sub,
  turnFreely,
  type Vec3,
  ZERO,
} from "./math";
import { ModelRun, type ModelStep, type UnheardDevice } from "./models";
import { alongNavball, type Navball, navballAt } from "./navball";
import { fallFor, type Orbit, orbitOf } from "./orbit";
import {
  ACTION_GROUP_KIND,
  actionGroupOf,
  type WatchingCommand,
} from "./pilot/actionGroupSteps";
import { withFigures } from "./pilot/figures";
import type { LeftToScript, ScriptSteered } from "./pilot/handOver";
import { amount, text } from "./pilot/inputs";
import type { HearsTouchdown } from "./pilot/planPilot";
import { runsWithin } from "./pilot/stepChain";
import { CORE_STEPS, waitUntil } from "./pilot/stepVocabulary";
import { timedHold } from "./pilot/wait";
import type {
  AeroConfiguration,
  AeroModel,
  HandSlack,
  Pilot,
  PilotAttitude,
  PilotCommand,
  PilotLink,
  PilotNode,
  PilotRun,
  PilotTarget,
  PilotTargetOrbit,
} from "./providers";
import {
  holdAttitude,
  newHold,
  newScriptHold,
  scriptHoldAttitude,
  scriptInertia,
} from "./steering";
import { type Apsis, stateOnCoast } from "./suppliedCoast";
import { bodyThermalStats } from "./thermal";
import { touchdownLimit } from "./touchdown";
import type {
  Arrival,
  BurnSeed,
  BurnWindow,
  CoastSeed,
  ParachuteMark,
  PilotEvent,
  PlanStep,
  PredictedSample,
  PredictedStageDv,
  PredictionBody,
  PredictionInput,
  PredictionRun,
  PredictionVessel,
  ReportsBurnStarts,
  RunConditions,
  RunOutcome,
  StageMark,
  StepOrbit,
  SuppliedCoast,
  SystemBody,
  Takeoff,
  TakeoffPoint,
  TrackPoint,
} from "./types";
import { declinedCorrectionOf, transferBurnOf } from "./types";
import { freeFallPerturbation } from "./ullage";

/** The air pressure above which a crew can breathe it, in kPa. */
const BREATHABLE_KPA = 25;

/** Whether a crew can breathe `air` about `body` with no supplies: the air holds oxygen and is thick enough. */
const breathableIn = (
  body: PredictionInput["body"],
  air: Pick<Air, "pressure">,
): boolean =>
  body.atmosphere?.hasOxygen === true && air.pressure > BREATHABLE_KPA;

/** A flight source as a run is handed it: the loaded source, what its runs begin with and the way to the page for one whose registration has a relay. */
export interface FlightSourceRule {
  provider: FlightSource;
  settings?: unknown;
  link?: SourceLink;
}

export interface SimulateOptions {
  /** The flight sources Uplinks add, each begun afresh for every flight and asked at every step of it. */
  flightSources?: readonly FlightSourceRule[];
  aero: AeroModel;
  /** What the aero model's registration built for this craft. */
  aeroData?: unknown;
  /** The parachutes the aero model opens, by part id, where the craft's own part data has none. */
  chutes?: ReadonlyMap<string, { minPressure: number; deployAltitude: number }>;
  pilot: Pilot;
  /** What the pilot's registration built from the Topics it reads, handed to each run it begins. */
  pilotSettings?: unknown;
  /** The way to the page for a pilot whose registration has a relay. */
  link?: PilotLink;
  /** True once the prediction the flight is part of was cancelled. The flight then stops at its next step, by throwing. */
  cancelled?: () => boolean;
  /** The kinds of the plan's steps that a wait-end rule ends, each of which may hold the craft for as long as a coast may go. */
  waitKinds?: ReadonlySet<string>;
  /** What the run flies at in place of the model's own figures. A multiple left out is 1. */
  conditions?: Partial<RunConditions>;
  /** The pilot's slack at the controls, handed to a pilot that flies by hand. */
  hand?: HandSlack;
  /** `"track"` leaves the run's samples empty and records its track alone. Absent records both. */
  record?: "full" | "track";
  /** True records every entry of the resource series, not only its turns, for a test that compares the two. */
  wholeSeries?: boolean;
  /** Seconds per step while the craft is under thrust or in air. */
  dt?: number;
  /** Seconds of flight after which a run that has neither come down nor settled into orbit ends as still flying. */
  maxTime?: number;
  /** Seconds between samples. */
  sampleInterval?: number;
  /**
   * Radians of true anomaly between two samples of a coast that keeps to its
   * conic, in place of the spacing by height, with each step of that coast
   * running as far as the next sample. Absent spaces every coast by height.
   */
  coastTurn?: number;
  /**
   * Called as the run flies, with its seconds of flight so far and its track
   * to that moment, once for each {@link FLOWN_EVERY} seconds it passes. The
   * track is the run's own, which goes on growing, so a caller that keeps it
   * takes a copy. A flight of one end of a model's bounds reports no track.
   */
  onFlown?: (seconds: number, track?: readonly TrackPoint[]) => void;
  /**
   * The height of the ground where the craft comes down on the launch body,
   * in metres above sea level. The run ends when the craft falls to it, and
   * parachutes open by their height above it. Absent is sea level.
   */
  ground?: number;
  /**
   * `"dynamic"` turns the craft by the torques on it. `"commanded"` points it
   * wherever the pilot asks at once and models no rotation, which leaves out
   * every loss from a craft that does not hold its heading.
   */
  attitude?: "dynamic" | "commanded";
  /** The run's draw of the ullage error source, from 0 to 1. Absent is the main run, which takes the middle at every light. */
  ullage?: number;
  /** The propagation provider, asked at each coast and burn in vacuum. With none, the run ends at the first of them. */
  paths?: CoastSource;
}

/** Whether `next` asks for anything the command a coast step flies under does not already give. */
const asksForMore = (next: PilotCommand, under: PilotCommand): boolean =>
  next.throttle !== under.throttle ||
  (next.stage ?? 0) > 0 ||
  next.parachutes === true ||
  [
    next.actionGroups,
    next.groups,
    next.switches,
    next.ownSwitches,
    next.partActions,
    next.unknown,
  ].some((asked) => (asked?.length ?? 0) > 0) ||
  (next.attitude !== under.attitude &&
    JSON.stringify(next.attitude) !== JSON.stringify(under.attitude));

/** The most seconds a run from flight goes on past its last burn: 72 hours. */
export const FLIGHT_COAST_LIMIT = 72 * 3_600;

/** The least a coast step is cut to at a change of light, so the step that lands on a boundary does not stop short of it again and again. */
const LIGHT_STEP_LEAST = 0.05;
/** The most of its speed through the air a craft loses to drag in one step, as a share of that speed. */
const STIFF_DRAG = 0.1;
/** The most seconds a step takes while a canopy is opening, over which its drag changes by a small share of itself. */
const CANOPY_STEP = 0.05;
/** The shortest a step is cut to for drag, as a share of the step it would have been. */
const SHORTEST_STEP = 1e-3;
/** Seconds within which a moment of the run and the end of a provider's path are the same moment. */
const PATH_END_SLACK = 1e-6;
/** Seconds a run without control first goes before looking at whether control is back, and the most it goes between looks as the loss goes on. */
const UNCONTROLLED_LOOK = 30;
const UNCONTROLLED_LOOK_MOST = 300;
/** Seconds of a burn in vacuum gathered into one window for a provider to fly. */
const BURN_WINDOW = 2;
/** The most seconds of a burn in vacuum whose windows go to a provider in one ask. */
const BURN_STRETCH_MOST = 64;
/** Seconds between the points of a run's track. */
const TRACK_INTERVAL = 1;
/** Seconds between two steps of the models' coast past the end of a flight. */
const RESOURCE_COAST_STEP = 10;
/** Seconds after which a coast through rates that follow the craft's place stops. */
const COAST_HORIZON = 6 * 3_600;
/** Orbits after which a coast through rates that follow the craft's place stops. */
const COAST_ORBITS = 4;
/** The shortest hop a coast takes to the next thing that changes what the models run at, in seconds. */
const MIN_COAST_HOP = 1e-3;
/** The most moments a coast past the end of a flight goes through before it says no more. */
const MAX_COAST_EVENTS = 10_000;

/** How a coast past the end of a flight ended: at a failure, with nothing left to change, at the end of the path it could be given, or at the most moments it goes through. */
type CoastEnd = "none" | "failed" | "steady" | "horizon" | "events";
/** The most seconds a coast is carried forward in one go, short enough that no sphere of influence is crossed whole. */
const LONGEST_COAST = 60;
/** The most seconds of a coast asked of the provider at once. */
const COAST_LOOK_AHEAD = 3_600;
/** The m/s still to give a node below which it is read from the provider at every look. */
const NODE_NEARLY_FLOWN = 5;
/**
 * The seconds between two samples of a coast, at most: a coast is sampled
 * about four times while the craft travels its own height, so a long transfer
 * is not tens of thousands of samples and a pass close over a body is still
 * drawn smoothly.
 */
export const COAST_SAMPLE_LIMIT = 60;

/** The share of a wheel's load that resists the craft's roll, before a run draws its own. */
const ROLLING_RESISTANCE = 0.015;
/** Degrees of nose-up turn on the ground that count as rotating. */
const ROTATED = 1;
/** Seconds a craft rolls at its lift-off speed without its nose coming up before it is called unable to rotate. */
const NOT_ROTATING = 3;
/** Seconds after lift-off for which the pilot eases the nose up to its pitch by hand, in place of the attitude hold. */
const EASING = 6;
/** Degrees of nose-up still wanted at which a pilot on the ground has the control fully back. */
const PULL_RANGE = 4;
/** Radians a second of nose-up turn at which a pilot on the ground has eased the control off entirely. */
const PULL_DAMPING = 0.15;
/** The nose-up angle the speed a wing lifts the craft's weight at is worked out for, in degrees at most. */
const LIFT_OFF_PITCH = 10;
/** The speed, in m/s, the lift of the wings is read at to scale it to the lift-off speed. */
const LIFT_PROBE = 50;

/** The share of the nose that must lie along the horizon for a compass heading to be read from it: below it the nose is straight up or down to within a fifth of an arcsecond. */
const LEVEL_ENOUGH = 1e-6;
/** Degrees short of 360 that a heading read from the craft's underside counts as due north. */
const NORTH_AGAIN = 1e-9;

/** Seconds between two points of a take-off's speed and height profile. */
const PROFILE_INTERVAL = 0.25;

/** The compass heading the underside of a craft faces on the Kerbal Space Center's launch pad, in degrees. */
const PAD_HEADING = 0.357;

/** Dynamic pressure, in kPa, above which the air is taken to press on the craft for judging whether it holds its path. */
const PRESSING = 5;
/** Degrees off its path at which a craft counts as having left it. */
const DEPARTED = 30;

/** Units of each resource on the craft now, by resource name. */
function craftResourcesOf(live: LiveCraft): Record<string, number> {
  const out: Record<string, number> = {};
  for (const [name, { current }] of Object.entries(live.resourceTotals()))
    out[name] = current;
  return out;
}

const wrapDegrees = (radians: number) => (((radians / DEG) % 360) + 360) % 360;

const APSIDES: readonly Apsis[] = ["apoapsis", "periapsis"];
/** The reading an Action group waits on for the time to apoapsis. */
const TIME_TO_AP = "vessel.orbit.timeToAp";

/** The craft's orbit as a pilot reads it, from the same elements `orbitOf` gives at `t`. */
function pilotOrbitOf(
  pos: Vec3,
  vel: Vec3,
  orbit: Orbit,
  mu: number,
  t: number,
): PilotOrbit {
  const elements = elementsFromState({ position: pos, velocity: vel }, mu, t);
  const { trueAnomaly, meanAnomaly } = solveAnomalies(elements, t);
  return {
    sma: orbit.sma,
    ecc: orbit.ecc,
    inc: orbit.inc,
    lan: orbit.lan,
    argPe: orbit.argPe,
    trueAnomaly: wrapDegrees(trueAnomaly),
    meanAnomaly: orbit.ecc < 1 ? wrapDegrees(meanAnomaly) : meanAnomaly / DEG,
    ...(orbit.ecc < 1 && orbit.sma > 0
      ? { period: orbitPeriod(orbit.sma, mu) }
      : {}),
  };
}

/** The first moment in 0 to `end` at which `crossed` holds, to within `within`, for a `crossed` that holds at `end` and, once it holds, holds after. */
function firstTrue(
  crossed: (at: number) => boolean,
  end: number,
  within: number,
): number {
  let lo = 0;
  let hi = end;
  while (hi - lo > within) {
    const mid = (lo + hi) / 2;
    if (crossed(mid)) hi = mid;
    else lo = mid;
  }
  return hi;
}

/**
 * The first representable moment in `lo` to `hi` at which `holds` does, for a
 * `holds` that is false at `lo`, true at `hi` and changes once between them.
 */
function firstMoment(
  holds: (at: number) => boolean,
  lo: number,
  hi: number,
): number {
  for (;;) {
    const mid = (lo + hi) / 2;
    if (mid <= lo || mid >= hi) return hi;
    if (holds(mid)) hi = mid;
    else lo = mid;
  }
}

/** The shortest rotation that turns the unit vector `from` onto `to`. */
/** Radians a second a craft holding a direction turns at through a coast: a half turn in the 30 seconds a plan allows for a turn. */
const COAST_TURN_RATE = Math.PI / 30;

function rotationBetween(
  from: Vec3,
  to: Vec3,
  /** The largest angle to turn, in radians: short of `to` when it is further. */
  most = Math.PI,
): Quat {
  const axis = cross(from, to);
  const sine = length(axis);
  const cosine = dot(from, to);
  if (sine < 1e-12) {
    if (cosine > 0) return [0, 0, 0, 1];
    const any = perpendicular(from);
    if (most >= Math.PI) return [any[0], any[1], any[2], 0];
    const h = most / 2;
    return normalizeQuat([
      any[0] * Math.sin(h),
      any[1] * Math.sin(h),
      any[2] * Math.sin(h),
      Math.cos(h),
    ]);
  }
  const half = Math.min(Math.atan2(sine, cosine), most) / 2;
  const s = Math.sin(half) / sine;
  return normalizeQuat([axis[0] * s, axis[1] * s, axis[2] * s, Math.cos(half)]);
}

const quadratic = (m: Mat3, v: Vec3) => dot(v, mulMatVec(m, v));

/* The picked target about `to` at run time `t`: a body by its name, and otherwise a craft of `vessels` on its orbit, on rails. */
function placeOf(
  system: SolarSystem,
  picked: string,
  vessels: readonly PredictionVessel[],
  to: string,
  t: number,
):
  | { state: State; kind: PilotTarget["kind"]; orbit?: PilotTargetOrbit }
  | undefined {
  const body = system.body(picked);
  if (body) {
    const parent = body.parent ? system.body(body.parent) : undefined;
    const orbit = body.orbit && parent && closedOrbit(body.orbit, parent);
    return {
      state: system.transform({ pos: ZERO, vel: ZERO }, picked, to, t),
      kind: "body",
      ...(orbit ? { orbit } : {}),
    };
  }
  const vessel = vessels.find((v) => v.name === picked);
  const about = vessel && system.body(vessel.about);
  const there = vessel && system.craftAbout(vessel.about, t, vessel.name);
  if (!vessel || !about || !there) return undefined;
  const orbit = closedOrbit(vessel.orbit, about);
  return {
    state: system.transform(there, vessel.about, to, t),
    kind: "vessel",
    ...(orbit ? { orbit } : {}),
  };
}

/* The frame a node's Δv is given in, on an orbit at `s`: prograde, normal and radial out. */
function nodeFrame(s: State): { prograde: Vec3; normal: Vec3; radial: Vec3 } {
  const prograde = normalize(s.vel);
  const normal = normalize(cross(s.pos, s.vel));
  return { prograde, normal, radial: normalize(cross(prograde, normal)) };
}

/* An orbit as the game lists it, with its heights above `about` and its period; `undefined` for one that does not close. */
function closedOrbit(
  o: NonNullable<SystemBody["orbit"]>,
  about: SystemBody,
): PilotTargetOrbit | undefined {
  if (o.ecc >= 1 || o.sma <= 0) return undefined;
  return {
    body: about.name,
    sma: o.sma,
    ecc: o.ecc,
    inc: o.inc,
    lan: o.lan,
    argPe: o.argPe,
    apoapsis: o.sma * (1 + o.ecc) - about.radius,
    periapsis: o.sma * (1 - o.ecc) - about.radius,
    period: 2 * Math.PI * Math.sqrt(o.sma ** 3 / about.mu),
  };
}

/** When a run left to a never-ending script stops: one orbit on from the first moment it is left to it on a closed orbit clear of the air. */
function lastOrbitEnd(
  set: number | undefined,
  leftToScript: boolean,
  at: {
    t: number;
    orbit: ReturnType<typeof orbitOf>;
    clearOfAir: boolean;
    mu: number;
  },
): number | undefined {
  if (!leftToScript) return undefined;
  if (set !== undefined) return set;
  const { t, orbit, clearOfAir, mu } = at;
  if (orbit.ecc >= 1 || !clearOfAir) return undefined;
  return t + 2 * Math.PI * Math.sqrt((orbit.sma * orbit.sma * orbit.sma) / mu);
}

/** Seconds a step waits on a script that is still running, while the craft coasts about one body on a closed orbit clear of the air, before the run ends. One orbit where that is longer. */
export const SCRIPT_WAIT_LIMIT = 6 * 3_600;

/** The Δv left at one moment, in vacuum and in m/s. */
interface DvLeft {
  dv: number;
  /** What the propellant aboard would give if every engine could light. */
  aboard: number;
  /** What jets that stopped counting as breathing air have taken off the figure so far, less what ones that started to have added. */
  switched: number;
}

/** What would be left had no jet changed how it counts, which falls only as propellant is burnt or dropped. */
const unswitched = ({ aboard, switched }: DvLeft) => aboard + switched;

/** A step waiting on a running script, and since when the craft has coasted through the wait about one body. */
interface ScriptWait {
  step: string;
  body: string;
  since: number;
}

/* The wait on a running script as of this look, begun again by thrust, by another body, or by leaving a closed orbit clear of the air. */
function scriptWaitAt(
  was: ScriptWait | undefined,
  step: string | undefined,
  at: {
    t: number;
    body: string;
    thrusting: boolean;
    orbit: ReturnType<typeof orbitOf>;
    clearOfAir: boolean;
  },
): ScriptWait | undefined {
  const { t, body, thrusting, orbit, clearOfAir } = at;
  if (step === undefined || thrusting) return undefined;
  if (orbit.ecc >= 1 || !clearOfAir) return undefined;
  return was?.step === step && was.body === body
    ? was
    : { step, body, since: t };
}

const waitedOut = (wait: ScriptWait, t: number, sma: number, mu: number) =>
  t - wait.since >= Math.max(SCRIPT_WAIT_LIMIT, orbitPeriod(sma, mu));

/* A run that ends in the air or in space with a step still waited on from a running script says so. */
const scriptStillRunning = (
  outcome: RunOutcome,
  waiting: boolean,
): RunOutcome =>
  waiting && outcome.kind === "flying"
    ? { ...outcome, scriptRunning: true }
    : outcome;

/** Seconds of flight between two reports a run makes of how far it has flown. */
export const FLOWN_EVERY = 5;

/**
 * One run of the prediction. Where a model names the two ends of a figure it
 * cannot read, the plan is flown three times, with the models as they are and
 * with each end, and merged by {@link mergeBounds}, so each time is a range
 * and each amount a band. A run flown for its track alone has no events or
 * amounts to merge and is flown once.
 */
export async function simulate(
  given: PredictionInput,
  options: SimulateOptions,
): Promise<PredictionRun> {
  const input =
    given.linkRate === undefined
      ? given
      : { ...given, models: modelsLinked(given.models) };
  if (options.record === "track" || !hasBounds(input.models))
    return simulateOnce(input, options);
  /* The three flights start from the same state, so they ask the provider the same paths. */
  const paths = options.paths && rememberedPaths(options.paths);
  const { onFlown } = options;
  const at = (end: "nominal" | "least" | "most") =>
    simulateOnce(
      { ...input, models: modelsAt(input.models, end) },
      {
        ...options,
        paths,
        ...(onFlown && end !== "nominal"
          ? { onFlown: (seconds: number) => onFlown(seconds) }
          : {}),
      },
    );
  const nominal = await at("nominal");
  const least = await at("least");
  const most = await at("most");
  return mergeBounds(nominal, least, most);
}

async function simulateOnce(
  input: PredictionInput,
  options: SimulateOptions,
): Promise<PredictionRun> {
  const flight: { run?: () => PilotRun } = {};
  try {
    return await flyOnce(input, options, (run) => {
      flight.run = run;
    });
  } finally {
    /* Closed however the flight ended, so a run that threw or was cancelled lets go of what it holds too. */
    closingRun.now = true;
    try {
      flight.run?.().close?.();
    } finally {
      closingRun.now = false;
    }
  }
}

async function flyOnce(
  input: PredictionInput,
  options: SimulateOptions,
  /* Given the way to read the pilot's run as it stands, once it has begun. */
  began: (run: () => PilotRun) => void,
): Promise<PredictionRun> {
  const { body: home, launch, plan } = input;
  const craft = inRunFrame(input.craft);
  const system = SolarSystem.of(input);
  const dtFlight = options.dt ?? 0.02;
  const sampleEvery = options.sampleInterval ?? 0.5;
  /* Seconds between the samples of a coast, closer the lower and faster the craft. */
  const coastSpacing = (altitude: number, vel: Vec3) =>
    clamp(
      altitude / Math.max(1, length(vel)) / 4,
      sampleEvery,
      COAST_SAMPLE_LIMIT,
    );
  const aeroScale = options.conditions?.aero ?? 1;
  const thrustScale = options.conditions?.thrust ?? 1;
  const flowScale = thrustScale / (options.conditions?.isp ?? 1);
  const temperatureScale = options.conditions?.temperature ?? 1;
  const rollingScale = options.conditions?.rolling ?? 1;
  const full = options.record !== "track";
  const dynamic = (options.attitude ?? "dynamic") === "dynamic";
  const homeSpin = (2 * Math.PI) / home.rotationPeriod;
  /*
   * The body the craft is about, its air's top and its turn: the launch
   * body's until the craft leaves its sphere of influence. Only the launch
   * body's air has figures to fly in, so about any other body with air
   * `airKnown` is false and `depth` is where the run must stop, infinite when
   * even the top of the air is not known.
   */
  let body: PredictionBody = home;
  let depth = home.atmosphere?.depth ?? 0;
  let airKnown = true;
  let spinRate = homeSpin;
  let spin: Vec3 = [0, 0, spinRate];
  const enter = (name: string) => {
    const b = name === home.name ? undefined : system?.body(name);
    body = b
      ? {
          name: b.name,
          radius: b.radius,
          mu: b.mu,
          rotationPeriod: b.rotationPeriod ?? Number.POSITIVE_INFINITY,
        }
      : home;
    airKnown = !b || b.atmosphere === null;
    depth = !b
      ? (home.atmosphere?.depth ?? 0)
      : b.atmosphere === null
        ? 0
        : (b.atmosphere?.depth ?? Number.POSITIVE_INFINITY);
    spinRate = (2 * Math.PI) / body.rotationPeriod;
    spin = [0, 0, spinRate];
  };

  let error: string | undefined;
  const flying = input.start;
  /* The one ground height is the landing place's, so it is the launch body's alone, and a craft climbing past it from a lower pad has not met it. */
  const floor = () => (body === home ? (options.ground ?? 0) : 0);

  /* The steps the flight waits for. An Action group step carries on, so no later step is held up by it. */
  const awaited = plan.steps.filter((s) => s.kind !== ACTION_GROUP_KIND);
  let live = new LiveCraft(craft, options.chutes);
  const statesDvInSpace = changesModeForSpace(craft);
  /*
   * Parts heat and cool only where the game's figures for it were all heard:
   * the star's output, the temperature of space, the launch body's air
   * multipliers when it has air, and the box of every heated part's drag cube,
   * without which a part cannot be placed behind the shock of the parts ahead
   * of it and would heat as if nothing shielded it.
   */
  const heatAir = home.atmosphere;
  const solarLuminosity = input.system?.solarLuminosity;
  const spaceTemperature = input.system?.spaceTemperature;
  const heats =
    system !== undefined &&
    solarLuminosity !== undefined &&
    spaceTemperature !== undefined &&
    input.craft.parts.every((p) => !p.thermal || cubeBoxKnown(p)) &&
    (!heatAir ||
      (heatAir.convectionMultiplier !== undefined &&
        heatAir.shockTemperatureMultiplier !== undefined &&
        heatAir.reentryHeatScale !== undefined));
  let heating = heats ? new HeatingModel() : undefined;
  /* The game reads the star's light through the air against the home world's sea-level density, which the launch body stands in for. */
  const homeDensity = heatAir ? airAt(home, 0).density : 1.225;
  if (flying) live.resumeAt(flying.stage, flying.chutes);
  const unopened = full ? live.unopenedChutes() : [];
  /*
   * A craft at rest whose plan opens with a launch, after any waits for a
   * time, has that launch still ahead of it. Its pilot is given the plan from
   * the start, as from the pad, where a craft in flight has it left behind.
   */
  const waitsForATime = (s: PlanStep) => {
    const until = waitUntil(s);
    return until === "time elapsed" || until === "game time";
  };
  const launchAhead =
    flying?.resting === true &&
    plan.steps.find((s) => !waitsForATime(s))?.kind === CORE_STEPS.launch.id;
  let run = options.pilot.begin(
    plan.steps,
    options.hand,
    !!flying && !launchAhead,
    options.pilotSettings,
    options.link,
  );
  began(() => run);
  let models = new ModelRun(
    input.models ?? [],
    craft.parts,
    options.ullage,
    full && options.wholeSeries ? "whole" : full,
    plan.steps,
    input.resourceNames,
    input.system?.ut,
  );
  live.outOfIgnitions = models.outOfIgnitions();
  if (system && solarLuminosity !== undefined && spaceTemperature !== undefined)
    models.heatFrom((step) => {
      const figures = system.body(step.body)?.thermal;
      const star = step.star;
      if (!figures || !star || star.circled || !step.up) return undefined;
      /* GetAtmoThermalStats measures the star's light at the body's centre, not at the craft. */
      const toStar = add(
        scale(star.direction, star.distance),
        scale(step.up, figures.radius + step.altitude),
      );
      return bodyThermalStats(figures, {
        sunDirection: star.direction,
        up: step.up,
        spinAxis: [0, 0, 1],
        altitude: step.altitude,
        starDistance: length(toStar),
        solarLuminosity,
        spaceTemperature,
        stefanBoltzmann: HEATING.stefanBoltzmann,
        starOrbit: system.starOrbit(step.body, step.t),
      });
    }, spaceTemperature);
  let effects = models.effects();
  /* The acceleration the craft felt at the last step, gravity aside, and the time the models were last run to. */
  let lastFelt = 0;
  /* What the craft felt and how it turned over the last step, in its own frame. */
  let lastFeltBody: Vec3 = ZERO;
  let lastTurn: Vec3 = ZERO;
  let modelledTo = 0;
  let untilCondition = Number.POSITIVE_INFINITY;
  /** The models' view of the craft at the last pass of the flight, which a coast past the end of the flight starts from. */
  let lastModelStep: ModelStep | undefined;
  /* A run whose pilot flies a transfer may coast for as long as the target takes to go once round. */
  const transferTime = plan.steps
    .filter((step) => step.kind === "transfer" && run.covers.has(step.id))
    .reduce((most, step) => {
      const to = system?.body(text(step, "to") ?? "");
      const parent = to?.parent ? system?.body(to.parent) : undefined;
      if (!to?.orbit || !parent) return most;
      return Math.max(
        most,
        orbitPeriod(to.orbit.sma, to.orbit.mu ?? parent.mu),
      );
    }, 0);
  /* A run from flight lasts past its last burn by as long as the pilot coasts on after it. */
  const lastBurn = plan.steps.reduce((latest, step) => {
    const at = step.kind === "burn" ? amount(step, "at", "s") : undefined;
    return at === undefined ? latest : Math.max(latest, at);
  }, 0);
  /*
   * Each wait of the plan adds the time it holds the craft: its length, its
   * game time, or as long as a coast may go for a condition. A craft on the
   * pad takes only the first two, as a condition it waits on has no end to
   * bound and the cap is what stops it.
   */
  const waited = plan.steps.reduce((sum, step) => {
    const hold = timedHold(step);
    if (hold && "duration" in hold) return sum + hold.duration;
    if (hold) return Math.max(sum, hold.ut - (input.system?.ut ?? 0));
    if (step.kind === CORE_STEPS.manual.id) return sum;
    return flying && step.kind === CORE_STEPS.wait.id
      ? sum + FLIGHT_COAST_LIMIT
      : sum;
  }, 0);
  const ruled = plan.steps.filter((s) => options.waitKinds?.has(s.kind)).length;
  const waitsOnly = plan.steps.length > 0 && plan.steps.every(waitsForATime);
  let maxTime =
    options.maxTime ??
    3_600 +
      transferTime +
      ruled * FLIGHT_COAST_LIMIT +
      (flying ? lastBurn + waited + FLIGHT_COAST_LIMIT : waited);
  const given = new Map(input.craft.parts.map((p) => [p.id, p]));
  /** The parts still on the craft, in the game's frame, which the aero models and the heating work in. */
  const givenParts = () =>
    live
      .aeroParts()
      .map((s) => ({ ...s, part: given.get(s.part.id) ?? s.part }));
  const configured = (): AeroConfiguration => {
    const inGame = options.aero.configure(givenParts(), options.aeroData);
    return {
      pitchControl: inGame.pitchControl,
      loads(flow) {
        const loads = inGame.loads({
          ...flow,
          velocity: flipped(flow.velocity),
          angularVelocity: flippedTurn(flow.angularVelocity),
          centreOfMass: flipped(flow.centreOfMass),
          ...(flow.pitchAxis ? { pitchAxis: flippedTurn(flow.pitchAxis) } : {}),
        });
        return (
          loads && {
            force: flipped(loads.force),
            torque: flippedTurn(loads.torque),
          }
        );
      },
    };
  };
  let config = configured();
  let shape = live.shapeVersion;

  const root = craft.parts.find((p) => p.id === craft.rootPartId);
  const rootRotation: Quat = root?.rotation ?? [0, 0, 0, 1];
  const forward = rotate(rootRotation, [0, 1, 0]);
  /* The craft's top, where the editor puts it, and its underside. */
  const top = rotate(rootRotation, [0, 0, 1]);
  const belly = scale(top, -1);
  const runway = flying ? undefined : launch.runway;
  const geometry: RollGeometry | string | undefined = runway
    ? rollGeometry(
        craft.parts,
        live.massProperties().centreOfMass,
        forward,
        top,
      )
    : undefined;
  const roll = typeof geometry === "object" ? geometry : undefined;
  if (typeof geometry === "string")
    error =
      "the craft has no wheels to roll on, fore and aft of its centre of mass";
  const elevators = config.pitchControl === true;
  /*
   * Elevators turn a craft about the line across it. A launch from a pad holds
   * its nose about any line square to it, which gives a craft with elevators on
   * one side only less pitch than it has.
   */
  const across =
    flying && elevators ? cross(forward, top) : perpendicular(forward);
  const axisA = roll ? roll.lateral : across;
  const axisB = cross(forward, axisA);

  const frameAt = (p: Vec3) => {
    const up = normalize(p);
    const east = normalize(cross([0, 0, 1], up));
    const north = cross(up, east);
    return { up, east, north };
  };
  /** Where the craft is for a step of the heating, in the game's frame of the craft. */
  const heatingAt = (
    airVel: Vec3,
    air: Air,
    mach: number,
    up: Vec3,
    altitude: number,
  ): HeatingMoment => {
    const toCraft = conjugate(attitude);
    const space = spaceTemperature ?? 4;
    const luminosity = solarLuminosity ?? 0;
    const star = system?.star(body.name, pos, t);
    const inHomeAir = body === home && heatAir && air.density > 0;
    let sun: HeatingMoment["sun"];
    if (star && !star.shadowed) {
      const distance = star.distance - (system?.starRadius ?? 0);
      let flux = luminosity / (4 * Math.PI * distance * distance);
      if (inHomeAir)
        flux *= solarAirFactor(
          dot(star.direction, up),
          air.density,
          (body.radius / heatAir.depth) * -Math.log(1e-6),
          homeDensity,
        );
      sun = { direction: flipped(rotate(toCraft, star.direction)), flux };
    }
    const figures = star?.circled
      ? undefined
      : system?.body(body.name)?.thermal;
    const stats =
      star && figures
        ? bodyThermalStats(figures, {
            sunDirection: star.direction,
            up,
            spinAxis: [0, 0, 1],
            altitude,
            starDistance: star.distance,
            solarLuminosity: luminosity,
            spaceTemperature: space,
            stefanBoltzmann: HEATING.stefanBoltzmann,
            starOrbit: system?.starOrbit(body.name, t),
          })
        : undefined;
    return {
      velocity: flipped(rotate(toCraft, airVel)),
      ...(inHomeAir
        ? {
            air: {
              speed: length(airVel),
              mach,
              density: air.density,
              temperature: air.temperature,
              adiabaticIndex: heatAir.adiabaticIndex,
              convectionMultiplier: heatAir.convectionMultiplier ?? 1,
              shockTemperatureMultiplier:
                heatAir.shockTemperatureMultiplier ?? 1,
              reentryHeatScale: heatAir.reentryHeatScale ?? 1,
            },
          }
        : {}),
      ...(sun ? { sun } : {}),
      down: flipped(rotate(toCraft, scale(up, -1))),
      bodyFlux: stats ? stats.emissive + stats.albedo : 0,
      spaceTemperature: space,
    };
  };
  /* The craft stands on the pad with its root part's up along the local vertical and its underside to the pad's heading. */
  const padAttitude = (p: Vec3): Quat => {
    const { up, east, north } = frameAt(p);
    const right = sub(
      scale(east, Math.cos(PAD_HEADING * DEG)),
      scale(north, Math.sin(PAD_HEADING * DEG)),
    );
    return multiply(
      quatFromAxes(right, up, cross(right, up)),
      conjugate(rootRotation),
    );
  };
  /* The launch body's prime meridian lies along +X at the start; another body's is placed by the system. */
  const meridian = (time: number) =>
    body === home || !system
      ? homeSpin * time
      : system.meridian(body.name, time);
  const geo = (p: Vec3, time: number) => {
    const r = length(p);
    const lon = Math.atan2(p[1], p[0]) / DEG - meridian(time) / DEG;
    return {
      latitude: Math.asin(p[2] / r) / DEG,
      longitude: ((((lon + 180) % 360) + 360) % 360) - 180,
      altitude: r - body.radius,
    };
  };

  /* The biome and latitude at a place on the body the craft is about, where the body's biome map is known. */
  const placeFacts = (here: { latitude: number; longitude: number }) => {
    const map = input.biomeMaps?.[body.name];
    const known = input.biomeKnown?.[body.name];
    const learnt =
      known === undefined ||
      (known !== null && biomeKnownAt(known, here.latitude, here.longitude));
    return {
      latitude: here.latitude,
      longitude: here.longitude,
      ...(map && learnt
        ? { biome: biomeAt(map, here.latitude, here.longitude) }
        : {}),
    };
  };

  /* The link's rate at a moment of the flight, from the entry that holds then: nothing before the first entry or past the last, where it is not known. */
  const link = input.linkRate;
  let linkAt = 0;
  const linkFacts = (time: number): { linkRate?: number | null } => {
    if (!link || link.length === 0) return {};
    if (time < link[0].t || time > link[link.length - 1].t) return {};
    if (link[linkAt].t > time) linkAt = 0;
    while (linkAt + 1 < link.length && link[linkAt + 1].t <= time) linkAt++;
    return { linkRate: link[linkAt].megabytesPerSecond };
  };

  /* Each flight source is begun for this flight alone, so the three flights of a model's two ends do not share what one has made. */
  const sourceRuns = (options.flightSources ?? []).map((r) =>
    r.provider.begin(r.settings, r.link),
  );
  let preparedFor: string | undefined;
  const prepareSources = async () => {
    if (sourceRuns.length === 0 || preparedFor === body.name) return;
    preparedFor = body.name;
    for (const source of sourceRuns) await source.prepare?.(body.name);
  };
  /** The step with what the flight's sources make over the `seconds` that end at it. `placed` is false where the craft's place in the step is not where it is. */
  const sourcedOver = (
    step: ModelStep,
    seconds: number,
    placed: boolean,
  ): ModelStep => {
    if (sourceRuns.length === 0) return step;
    const state: FlightSourceState = {
      t: step.t,
      body: step.body,
      altitude: step.altitude,
      ...(placed && step.latitude !== undefined && step.longitude !== undefined
        ? {
            place: { latitude: step.latitude, longitude: step.longitude },
            ...(step.up ? { up: step.up } : {}),
          }
        : {}),
      ...(step.star ? { sunDirection: step.star.direction } : {}),
      on: (id) => models.deviceOn(id),
    };
    const sourced: Record<string, number | null> = {};
    for (const source of sourceRuns)
      for (const [resource, units] of Object.entries(
        source.step(state, seconds),
      ))
        sourced[resource] =
          units === null || sourced[resource] === null
            ? null
            : (sourced[resource] ?? 0) + units;
    return { ...step, sourced };
  };

  const r0 = body.radius + launch.altitude;
  let pos: Vec3 = flying
    ? flying.position
    : [
        r0 * Math.cos(launch.latitude * DEG) * Math.cos(launch.longitude * DEG),
        r0 * Math.cos(launch.latitude * DEG) * Math.sin(launch.longitude * DEG),
        r0 * Math.sin(launch.latitude * DEG),
      ];
  let vel: Vec3 =
    flying && !flying.resting ? flying.velocity : cross(spin, pos);
  /* A flying craft's own attitude is not read, so it starts pointed along its path. */
  /* The craft's own pointing as the game states it: the nose along the compass heading and pitch, the craft turned about it by its roll from the level reading, which has the craft's right horizontal. */
  const statedAttitude = (
    p: Vec3,
    a: { heading: number; pitch: number; roll: number },
  ): Quat => {
    const { up, east, north } = frameAt(p);
    const h = a.heading * DEG;
    const pitch = a.pitch * DEG;
    const bank = a.roll * DEG;
    const nose = normalize(
      add(
        scale(
          add(scale(north, Math.cos(h)), scale(east, Math.sin(h))),
          Math.cos(pitch),
        ),
        scale(up, Math.sin(pitch)),
      ),
    );
    const level = normalize(
      sub(scale(east, Math.cos(h)), scale(north, Math.sin(h))),
    );
    const top = cross(level, nose);
    const right = sub(scale(level, Math.cos(bank)), scale(top, Math.sin(bank)));
    const roof = add(scale(top, Math.cos(bank)), scale(level, Math.sin(bank)));
    return multiply(quatFromAxes(right, nose, roof), conjugate(rootRotation));
  };
  let attitude =
    flying && !flying.resting
      ? flying.attitude
        ? statedAttitude(pos, flying.attitude)
        : rotationBetween(forward, normalize(vel))
      : padAttitude(pos);
  /* The start's turn about the nose, the right and the top of the craft, as a right-handed turn about the craft's own axes. */
  const startTurn = flying && !flying.resting ? flying.turn : undefined;
  let rate: Vec3 = startTurn
    ? rotate(rootRotation, [startTurn.pitch, startTurn.roll, -startTurn.yaw])
    : ZERO;
  /*
   * True while the craft turns as it did at the start with nothing pointing
   * it, so its coasts carry the turn on. A run that starts with no turn stated,
   * or that has pointed the craft since, holds it still through a coast.
   */
  let adrift = startTurn !== undefined;
  /* The attitude SAS holds a craft steady at, which the game takes where SAS takes hold and keeps against its scene, so it is carried on with the body's turn where the scene turns and still elsewhere, through burns and air as through a coast. */
  let locked: Quat | undefined;
  let t = 0;
  let onPad = (!flying && !roll) || flying?.resting === true;

  /*
   * What the craft survives touching down at, from the attitude it arrives in.
   * A flying craft's own attitude is not read, so its roll is a guess and no
   * limit is given for it.
   */
  const limitAt = (turn: Quat, at: Vec3): { touchdownLimit?: number } => {
    if (flying) return {};
    const limit = touchdownLimit(
      live.aeroParts().map((a) => a.part),
      turn,
      normalize(at),
    );
    return limit === undefined ? {} : { touchdownLimit: limit };
  };

  /*
   * A craft on a runway rolls on its wheels until its lift carries its
   * weight. Its place is the point its main wheels meet the ground, a
   * distance along the runway's great circle, and its one turn is nose-up
   * about those wheels.
   */
  let rolling = !!roll;
  let along = 0;
  let groundSpeed = 0;
  let pitchUp = 0;
  let pitchRate = 0;
  let pivot: Vec3 = pos;
  let ahead: Vec3 = ZERO;
  let rollUp: Vec3 = ZERO;
  const rollRadius = roll
    ? length(pos) -
      (dot(live.massProperties().centreOfMass, roll.up) - roll.ground)
    : 0;
  const rollStart = frameAt(pos);
  const course = runway ? runway.heading * DEG : 0;
  const rollAhead: Vec3 = normalize(
    add(
      scale(rollStart.north, Math.cos(course)),
      scale(rollStart.east, Math.sin(course)),
    ),
  );
  const rollFrom = normalize(pos);
  const craftFrame = roll
    ? quatFromAxes(roll.lateral, roll.up, cross(roll.lateral, roll.up))
    : ([0, 0, 0, 1] as Quat);
  /* Puts the craft where the roll state says it is at run time `time`. */
  const placeRoll = (time: number) => {
    if (!roll) return;
    const turn = spinRate * time;
    const spun = (v: Vec3): Vec3 => [
      v[0] * Math.cos(turn) - v[1] * Math.sin(turn),
      v[0] * Math.sin(turn) + v[1] * Math.cos(turn),
      v[2],
    ];
    const angle = along / rollRadius;
    const there = add(
      scale(rollFrom, Math.cos(angle)),
      scale(rollAhead, Math.sin(angle)),
    );
    pivot = scale(spun(there), rollRadius);
    ahead = spun(
      add(scale(rollFrom, -Math.sin(angle)), scale(rollAhead, Math.cos(angle))),
    );
    rollUp = normalize(pivot);
    const right = normalize(cross(ahead, rollUp));
    const base = multiply(
      quatFromAxes(right, rollUp, cross(right, rollUp)),
      conjugate(craftFrame),
    );
    attitude = integrateBodyRate(base, scale(roll.lateral, pitchUp), 1);
    const centre = live.massProperties().centreOfMass;
    const offset = add(
      scale(roll.level, dot(centre, roll.level) - roll.mainAlong),
      scale(roll.up, dot(centre, roll.up) - roll.ground),
    );
    pos = add(pivot, rotate(attitude, offset));
    rate = scale(roll.lateral, pitchRate);
    vel = add(
      add(cross(spin, pos), scale(ahead, groundSpeed)),
      cross(rotate(attitude, rate), sub(pos, pivot)),
    );
  };
  placeRoll(0);
  const groundEvents: PilotEvent[] = [];
  let maxPitchUp = 0;
  let tailStruck = false;
  /* Seconds the craft has rolled at or above the speed its wings lift its weight at. */
  let fastFor = 0;
  /* Metres the craft has covered along the runway's line, on the ground and after lift-off, and the points of its speed and height against it. */
  let travelled = 0;
  let nextProfile = 0;
  const profile: TakeoffPoint[] = [];
  let liftedAt: number | undefined;
  let liftedSpeed: number | undefined;
  let liftOffSpeed: number | undefined;
  /* The speed at which the wings lift the craft's weight at the pitch the roll allows, read from the lift at a probe speed since lift grows with its square. */
  if (roll) {
    const mass = live.massProperties();
    const pitch = Math.min(LIFT_OFF_PITCH * DEG, roll.tailStrike * 0.9);
    const tipped = integrateBodyRate(
      [0, 0, 0, 1],
      scale(roll.lateral, pitch),
      1,
    );
    const air = airAt(body, launch.altitude);
    const loads = config.loads({
      velocity: rotate(conjugate(tipped), scale(roll.level, LIFT_PROBE)),
      angularVelocity: ZERO,
      centreOfMass: mass.centreOfMass,
      density: air.density,
      pressure: air.pressure,
      mach: air.soundSpeed > 0 ? LIFT_PROBE / air.soundSpeed : 0,
      partMass: mass.partMass,
    });
    const lift = loads ? dot(rotate(tipped, loads.force), roll.up) : 0;
    const weight = mass.mass * (localGravity(body.mu, length(pos)) ?? 0);
    if (lift > 0 && weight > 0)
      liftOffSpeed = LIFT_PROBE * Math.sqrt(weight / lift);
  }
  let command: PilotCommand = { throttle: 0 };
  /* The throttle the last step flew, which a hold keeps: from the pad nothing has been set, and in flight the craft's own, or undefined where that is not known. */
  let flownThrottle: number | undefined = flying
    ? flying.throttle === undefined
      ? undefined
      : clamp(flying.throttle, 0, 1)
    : 0;
  /* The throttle a hold keeps while it lasts, null with no hold, undefined while the setting it keeps is not known. */
  let heldThrottle: number | null | undefined = null;
  let nextAsk = 0;
  let nextSample = 0;
  let nextTrack = 0;
  const track: TrackPoint[] = [];
  /*
   * The vacuum Δv the craft has left at each sample. A step's figure is read
   * from the craft when the pass that reports it is the moment it was reached,
   * and from here when a pilot answered ahead of time reports it on a later one.
   */
  const vacuumDv = (rows: readonly PredictedStageDv[]) =>
    rows.reduce((sum, row) => sum + row.dvVac, 0);
  const dvTotal = () => vacuumDv(live.remainingDv(0));
  /*
   * What the propellant aboard would give if every engine could light. The Δv
   * a step used is read from this, since an engine that runs out of ignitions
   * takes what it can no longer burn off the Δv left without burning it.
   */
  const dvAboard = (left = dvTotal()) =>
    live.outOfIgnitions.size > 0 ? vacuumDv(live.remainingDv(0, true)) : left;
  /*
   * A jet's fuel stops counting as a jet's when the engine changes to its own
   * oxidizer or the air is too thin for it, and starts to when it is lit in
   * thick air. The same propellant is then worth another Δv with none of it
   * burnt, so what each such change took off the figure is kept apart from what
   * the steps used.
   */
  let breathing: ReadonlySet<string> = new Set();
  let jetsAsOf: string | undefined;
  let dvSwitched = 0;
  const noteJets = () => {
    if (!live.hasJets) return;
    const relit = live.outOfIgnitions.size > 0;
    const now = live.breathing(relit);
    if (
      now.size === breathing.size &&
      [...now].every((id) => breathing.has(id))
    )
      return;
    dvSwitched += vacuumDv(live.remainingDv(0, relit, breathing)) - dvAboard();
    breathing = now;
  };
  /* Notes how the jets count now, where the stage, a mode or the air has changed. The first time is what the craft starts with. */
  const followJets = () => {
    if (!live.hasJets) return;
    const as = `${live.stage}:${live.modeVersion}:${live.fed}`;
    if (as === jetsAsOf) return;
    if (jetsAsOf === undefined) {
      breathing = live.breathing(live.outOfIgnitions.size > 0);
      dvStart = dvAboard();
    } else noteJets();
    jetsAsOf = as;
  };
  const dvNow = (): DvLeft => {
    noteJets();
    const dv = dvTotal();
    return { dv, aboard: dvAboard(dv), switched: dvSwitched };
  };
  let dvStart = dvAboard();
  const dvHistory: ({ t: number } & DvLeft)[] = [];
  const dvAt = (time: number): DvLeft => {
    for (let i = dvHistory.length - 1; i >= 0; i--)
      if (dvHistory[i].t <= time) return dvHistory[i];
    return dvNow();
  };
  const dvLeftAt = new Map<string, number>();
  const dvAboardAt = new Map<string, number>();
  const dvUsedAt = new Map<string, number>();
  const dvSwitchedTotals = new Map<string, number>();
  /* Steps that landed under parachutes. What the craft lost over one after its burn is propellant that went with a dropped stage, which is not Δv the step used. */
  const underParachutes = new Set<string>();
  const dvDroppedAt = new Map<string, number>();
  const dvSwitchedAt = new Map<string, number>();
  /* What the craft had left as the burn down to the parachutes ended, read from the craft then: a stage may be dropped in the same moment, and a drawn run keeps no samples to read it from later. */
  let landingBurn: { endedAt: number; left: number } | undefined;
  const noteLandingBurn = () => {
    let endedAt: number | undefined;
    for (const within of runsWithin(run))
      endedAt ??= (within as Partial<HearsTouchdown>).landingBurnEndedAt;
    if (endedAt === undefined) {
      landingBurn = undefined;
      return;
    }
    if (endedAt <= t && landingBurn?.endedAt !== endedAt)
      landingBurn = { endedAt, left: unswitched(dvNow()) };
  };
  const noteReached = (final = false) => {
    noteLandingBurn();
    for (const id of [...dvLeftAt.keys()])
      if (!run.reached.has(id)) {
        dvLeftAt.delete(id);
        dvAboardAt.delete(id);
        dvUsedAt.delete(id);
        dvSwitchedTotals.delete(id);
        dvSwitchedAt.delete(id);
      }
    for (const [id, at] of [...run.reached].sort((x, y) => x[1] - y[1])) {
      if (dvLeftAt.has(id)) continue;
      /* A pilot answered ahead of time can report a step reached at a moment the run has not flown to, so it waits until the run is there. */
      if (!final && at > t) break;
      /* The craft is as it was at this moment. An earlier one is read from the samples. */
      const then = at >= t ? dvNow() : dvAt(at);
      const left = unswitched(then);
      const before = Math.min(dvStart, ...dvAboardAt.values());
      const switchedBefore = [...dvSwitchedTotals.values()].at(-1) ?? 0;
      dvLeftAt.set(id, then.dv);
      dvSwitchedTotals.set(id, then.switched);
      dvAboardAt.set(id, left);
      const burned = underParachutes.has(id)
        ? (landingBurn?.left ?? before)
        : left;
      dvUsedAt.set(id, Math.max(0, before - burned));
      const change = then.switched - switchedBefore;
      if (change !== 0) dvSwitchedAt.set(id, change);
      if (burned > left) dvDroppedAt.set(id, burned - left);
    }
  };
  const point = (time: number, at: ReturnType<typeof geo>): TrackPoint =>
    body === home ? { t: time, ...at } : { t: time, ...at, body: body.name };
  const encounters: PilotEvent[] = [];
  let arrival: Arrival | undefined;
  /* Where each coast in vacuum began, and the one under way with the supplied path it rides, if one was given for it. */
  const coastSeeds: CoastSeed[] = [];
  /* `asked` is how many seconds ahead the coast's last path was asked for, and `ahead` the paths on from it asked with it. */
  let coast:
    | {
        seed: CoastSeed;
        path?: SuppliedCoast;
        asked?: number;
        ahead?: readonly SuppliedCoast[];
      }
    | undefined;
  /* The paths asked ahead of a coast, which nothing changes, so a saved run shares them rather than copying them. */
  const pathsAhead = new WeakSet<object>();
  /* Whether each analytic path flown keeps clear of the air, the ground and every sphere of influence but its body's own, worked once for each path. */
  const clearPaths = new WeakMap<object, boolean>();
  /* False once a coast has been answered under physics, or the paths asked ahead were not given, so a coast is asked a stretch at a time. */
  let asksAhead = true;
  /* Each burn in vacuum, with the window being gathered and the supplied path it rides, if one was given for it. */
  const burnSeeds: BurnSeed[] = [];
  let burnFlown:
    | {
        seed: BurnSeed & { windows: BurnWindow[] };
        /* Where the craft stood at the first window the provider has not flown, and how many windows it has yet to fly. */
        unflown?: { t: number; pos: Vec3; vel: Vec3; windows: number };
        /* Seconds of windows gathered before the provider is next asked to fly them. */
        stretch: number;
        window?: {
          t: number;
          impulse: Vec3;
          span: number;
          mass: number;
          pos: Vec3;
          vel: Vec3;
        };
      }
    | undefined;
  const flightPaths = system
    ? new FlightPaths(options.paths, system, undefined, options.cancelled)
    : undefined;
  /*
   * When the craft, falling free, next turns at each apsis on a path the
   * provider integrates, kept until it gets there or stops falling free.
   * `undefined` while the orbit's own times are to be read: on a conic they
   * are exact, and under thrust or in air the orbit changes at every step.
   */
  let turns: ApsisTurns | undefined;
  /* A run that keeps no samples reads the times only for a plan that waits on one, or while it has an orbit still to reach. */
  const timesRead =
    full || plan.steps.some((s) => actionGroupOf(s)?.reading === TIME_TO_AP);
  const readTurns = async (
    from: PathStart,
    apsides: readonly Apsis[],
  ): Promise<void> => {
    if (!flightPaths) return;
    const known = turns;
    const stale = apsides.filter((apsis) => {
      const at = known?.[apsis]?.t;
      return at === undefined || (at !== null && at <= from.t);
    });
    if (stale.length === 0) return;
    const found = await flightPaths.turns(from, stale);
    turns = found === "conic" ? undefined : { ...known, ...found };
  };
  /* Ends the run where it is, in the provider's own words. */
  let refusal: string | undefined;
  const refused = (words: string) => {
    refusal = words;
    error = words;
    outcome = { kind: "flying", t };
  };
  /* Ends the run where the pilot read something the prediction does not carry: the flight up to here stands, and nothing past it is known. */
  let notPredicted: { t: number; text: string } | undefined;
  /* What a pilot asks the provider through its state. A refusal it hears is the flight's too. */
  const askPath = async (
    from: PathStart,
    until: number,
    points?: PointWindow,
  ): Promise<FlownPath> => {
    if (refusal !== undefined) return { kind: "refused", refusal };
    const answer = flightPaths
      ? await flightPaths.coast(from, until, false, points)
      : ({ kind: "refused", refusal: NO_PROVIDER } as const);
    if (answer.kind === "refused") refusal ??= answer.refusal;
    return answer;
  };
  const askAnalytic = async (
    from: PathStart,
    until: number,
    points?: PointWindow,
  ): Promise<FlownPath> => {
    if (refusal !== undefined) return { kind: "refused", refusal };
    const answer = flightPaths
      ? await flightPaths.coast(from, until, true, points)
      : ({ kind: "refused", refusal: NO_PROVIDER } as const);
    if (answer.kind === "refused") refusal ??= answer.refusal;
    return answer;
  };
  const askOutline = async (
    from: PathStart,
    until: number,
    count: number,
  ): Promise<FlownPath> => {
    if (refusal !== undefined || !flightPaths)
      return { kind: "refused", refusal: refusal ?? NO_PROVIDER };
    return flightPaths.coast(from, until, true, undefined, count);
  };
  /* The ends of the paths asked on past a coast's path that ends at `from` plus `reach`: each twice as long as the one before, as the coast would ask them, to the pilot's next look or the end of the run. */
  const boundsAhead = (from: number, reach: number): number[] => {
    let end = from + reach;
    let span = reach;
    const bounds = [end];
    while (end < Math.min(nextAsk, maxTime)) {
      span = Math.min(2 * span, COAST_LOOK_AHEAD);
      end += span;
      bounds.push(end);
    }
    return bounds;
  };
  /* The craft's mass at the start of the last step flown. */
  let massNow = 0;
  /* The throttle the craft flew at last step, and the one it is held at while a model takes the throttle from the pilot. */
  /*
   * The window just gathered joins those the provider has yet to fly. The
   * provider flies them in one ask, and the craft goes on from where it says,
   * before the pilot next looks at the craft, once they span the stretch, and
   * where `burnEnds` says the burn ends here; until then the craft goes on
   * from where the steps put it. So a pilot that looks at every step has each
   * window flown as it closes, and one holding its controls has a stretch
   * flown at once, each twice the one before as the paths of a coast are,
   * which costs the provider a few asks however long the burn lasts. False
   * when the provider refused.
   * `massEnd` is the craft's mass at `end`, which is `massNow` only when the
   * step that ends there is behind.
   */
  const closeWindow = async (
    end: number,
    massEnd = massNow,
    burnEnds = false,
  ): Promise<boolean> => {
    const flying = burnFlown;
    const w = flying?.window;
    if (refusal !== undefined) return false;
    if (!flying || !flightPaths) return true;
    if (w && w.span > 0) {
      flying.seed.windows.push({
        t: w.t,
        force: scale(w.impulse, 1 / w.span),
        mass: w.mass,
        massFlow: Math.max(0, (w.mass - massEnd) / w.span),
      });
      flying.window = undefined;
      flying.unflown ??= { t: w.t, pos: w.pos, vel: w.vel, windows: 0 };
      flying.unflown.windows += 1;
    }
    const unflown = flying.unflown;
    if (!unflown) return true;
    const held = nextAsk > end && end - unflown.t < flying.stretch - 1e-9;
    if (!burnEnds && held) return true;
    flying.unflown = undefined;
    flying.stretch = Math.min(2 * flying.stretch, BURN_STRETCH_MOST);
    const from = {
      t: unflown.t,
      body: flying.seed.body,
      pos: unflown.pos,
      vel: unflown.vel,
    };
    const answer = await flightPaths.burn(
      from,
      flying.seed.windows.slice(-unflown.windows),
      end,
    );
    if (answer.kind === "refused") {
      refused(answer.refusal);
      return false;
    }
    const last = answer.path.states.at(-1);
    if (!last || last.t < end - 1e-6) {
      refused(`${orbitsBySentence()}'s path ends before the burn does.`);
      return false;
    }
    const there =
      flying.seed.body === body.name || !system
        ? last
        : system.transform(last, flying.seed.body, body.name, end);
    pos = there.pos;
    vel = there.vel;
    return true;
  };
  const endBurn = async (end: number): Promise<boolean> => {
    const flown = await closeWindow(end, massNow, true);
    burnFlown = undefined;
    return flown;
  };
  /* The run time of the periapsis the craft is falling to on arriving at a body, until it passes it. */
  let periapsisDue: number | undefined;
  /* The same periapsis where the provider integrates the path, for the pilot to go by. */
  let approach: PathedState["approach"];
  let hold = newHold();
  let scriptHold = newScriptHold();
  let swings: GimbalSwings = {};
  let control: Vec3 = ZERO;

  const samples: PredictedSample[] = [];
  const stages: StageMark[] = [];
  const parachutes: ParachuteMark[] = [];
  let apex = {
    t: 0,
    altitude: flying ? length(pos) - body.radius : launch.altitude,
  };
  let departedAt: number | undefined;
  let following: AttitudeFollowed | undefined;
  let maxAngleOfAttack = 0;
  /* What the navball shows, for a craft whose SAS follows it. */
  let navball: Navball | undefined;
  let outcome: RunOutcome | undefined;
  let dvCache: { key: string; rows: PredictedStageDv[] } | undefined;
  /* A pilot's figures are the same from look to look while the craft coasts, so each is kept against what it is worked out from. */
  const figuresKept: {
    stageDeltaV?: { key: string; rows: PilotStageDeltaV[] };
    parts?: { key: string; modules: object; parts: PilotPart[] };
  } = {};

  const direction = (
    want: PilotAttitude,
    p: Vec3,
    airVel: Vec3,
  ): Vec3 | undefined => {
    if (want.kind === "direction") return normalize(want.direction);
    if (want.kind === "heading") {
      const { up, east, north } = frameAt(p);
      const pitch = want.pitch * DEG;
      const heading = want.heading * DEG;
      return normalize(
        add(
          scale(up, Math.sin(pitch)),
          add(
            scale(north, Math.cos(pitch) * Math.cos(heading)),
            scale(east, Math.cos(pitch) * Math.sin(heading)),
          ),
        ),
      );
    }
    const along = want.frame === "surface" ? airVel : vel;
    if (length(along) < 1) return undefined;
    return scale(normalize(along), want.kind === "prograde" ? 1 : -1);
  };

  /** The attitude `dt` seconds on of a craft SAS holds steady at `altitude`: turned with the body where the game's scene turns with it, and otherwise still. */
  const steadyFor = (from: Quat, altitude: number, dt: number): Quat =>
    body.name === input.body.name &&
    altitude < (flying?.sceneTurnsBelow ?? Number.NEGATIVE_INFINITY)
      ? integrateBodyRate(from, rotate(conjugate(from), spin), dt)
      : from;

  /* Radians a script rolls the craft about its nose to bring it level. With no roll the craft's top points away from the body or, for a compass heading, which a nose straight up has too, where its nose would a quarter turn further up. */
  const rollTo = (want: PilotAttitude, airVel: Vec3): number => {
    const level =
      want.kind === "heading"
        ? direction({ ...want, pitch: want.pitch + 90 }, pos, airVel)
        : normalize(pos);
    if (!level) return 0;
    const roof = rotate(attitude, top);
    return Math.atan2(
      dot(cross(roof, level), rotate(attitude, forward)),
      dot(roof, level),
    );
  };

  /*
   * A pilot whose answers come from outside the app flies in windows: the
   * prediction flies ahead on its provisional answers, then asks it how many
   * of them stand, and goes back to the first that does not. `save` lists
   * every piece of state the loop changes, so a run that goes back flies on
   * exactly as it first did.
   */
  /* By the input's own fields, which every run shares even where a run is given its own copy of the input object. */
  const inputs = sharedWith(
    ...Object.values(input),
    craft,
    options.aero,
    options.aeroData,
    options.pilotSettings,
  );
  const shared = (o: object) =>
    inputs(o) || o instanceof SolarSystem || pathsAhead.has(o);
  const save = () => ({
    ...{
      adrift,
      locked,
      t,
      pos,
      vel,
      attitude,
      rate,
      onPad,
      command,
      control,
      apex,
      arrival,
    },
    ...{ nextAsk, nextSample, nextTrack, body, depth, airKnown },
    ...{ spinRate, spin },
    ...{ navball },
    ...{
      lastFelt,
      lastFeltBody,
      lastTurn,
      modelledTo,
      untilCondition,
      config,
      shape,
      periapsisDue,
      approach,
    },
    ...{ departedAt, following, maxAngleOfAttack, outcome, error, dvCache },
    ...{
      rolling,
      along,
      groundSpeed,
      pitchUp,
      pitchRate,
      pivot,
      ahead,
      rollUp,
    },
    ...{ maxPitchUp, tailStruck, fastFor, travelled, nextProfile },
    ...{ flownThrottle, heldThrottle, lastOrbitTo, scriptWait },
    ...{ liftedAt, liftedSpeed, liftOffSpeed, massNow },
    effects: new Set(effects),
    aims: new Map(aims),
    nodeAhead: new Map(nodeAhead),
    ...{ pushedSoFar, offPathAt },
    dvLeft: new Map(dvLeftAt),
    dvAboard: new Map(dvAboardAt),
    dvUsed: new Map(dvUsedAt),
    dvSwitchedBy: new Map(dvSwitchedTotals),
    ...{ breathing, jetsAsOf, dvSwitched, dvStart },
    ...{ thrusting, turns },
    lengths: [
      track.length,
      samples.length,
      stages.length,
      encounters.length,
      groundEvents.length,
      profile.length,
      dvHistory.length,
    ],
    parachutes: [...parachutes],
    /* Copied together so the burn under way stays the same object as its entry in the list of burns. */
    state: deepCopy(
      {
        live,
        models,
        hold,
        scriptHold,
        swings,
        coast,
        burnFlown,
        coastSeeds,
        burnSeeds,
        heating,
      },
      shared,
    ),
    run: run.snapshot ? run.snapshot() : deepCopy(run, shared),
  });
  const restore = (saved: ReturnType<typeof save>) => {
    ({ t, pos, vel, attitude, rate, onPad, command, control, apex } = saved);
    ({ adrift, locked } = saved);
    ({ arrival, nextAsk, nextSample, nextTrack, body, depth, airKnown } =
      saved);
    ({
      spinRate,
      spin,
      lastFelt,
      lastFeltBody,
      lastTurn,
      modelledTo,
      untilCondition,
    } = saved);
    ({ config, shape, periapsisDue, approach } = saved);
    ({ departedAt, following, maxAngleOfAttack } = saved);
    ({ outcome, error, dvCache, effects, run, thrusting, turns } = saved);
    navball = saved.navball;
    aims.clear();
    for (const [id, aim] of saved.aims) aims.set(id, aim);
    dvLeftAt.clear();
    for (const [id, dv] of saved.dvLeft) dvLeftAt.set(id, dv);
    dvAboardAt.clear();
    for (const [id, dv] of saved.dvAboard) dvAboardAt.set(id, dv);
    dvUsedAt.clear();
    for (const [id, dv] of saved.dvUsed) dvUsedAt.set(id, dv);
    dvSwitchedTotals.clear();
    for (const [id, dv] of saved.dvSwitchedBy) dvSwitchedTotals.set(id, dv);
    ({ breathing, jetsAsOf, dvSwitched, dvStart } = saved);
    ({ rolling, along, groundSpeed, pitchUp, pitchRate } = saved);
    ({ pivot, ahead, rollUp, maxPitchUp, tailStruck } = saved);
    ({ fastFor, travelled, nextProfile, liftedAt } = saved);
    ({ flownThrottle, heldThrottle, lastOrbitTo, scriptWait } = saved);
    ({ liftedSpeed, liftOffSpeed, massNow } = saved);
    nodeAhead.clear();
    for (const [id, read] of saved.nodeAhead) nodeAhead.set(id, read);
    ({ pushedSoFar, offPathAt } = saved);
    midCoast = undefined;
    ({ live, models, hold, coast, burnFlown, heating } = saved.state);
    ({ scriptHold, swings } = saved.state);
    coastSeeds.splice(0, coastSeeds.length, ...saved.state.coastSeeds);
    burnSeeds.splice(0, burnSeeds.length, ...saved.state.burnSeeds);
    const [tracked, sampled, staged, met, grounded, profiled, dvKept] =
      saved.lengths;
    parachutes.splice(0, parachutes.length, ...saved.parachutes);
    dvHistory.length = dvKept;
    track.length = tracked;
    samples.length = sampled;
    stages.length = staged;
    encounters.length = met;
    groundEvents.length = grounded;
    profile.length = profiled;
  };
  let window:
    | { saved: ReturnType<typeof save>; until: number; asks: number }
    | undefined;
  /* Seconds the pilot's last answer may be flown ahead on, or 0 when it is to be asked each step. */
  let flownAhead = 0;
  /* The answer a pilot reviewed later gave part way through a coast step, which the step ends at: the next look is its answer, already given. */
  let midCoast: PilotCommand | undefined;
  /* True once a review or an answer could not be had. The flight ends there: flown on, it would hold a command the pilot may have left, and ask for a review at every window with none to wait for. */
  let unreviewed = false;
  /* The pilot's answer to a step, or nothing when it could not be had, which ends the flight at that step with why. */
  const answered = async (
    answer: PilotCommand | Promise<PilotCommand>,
  ): Promise<PilotCommand | undefined> => {
    try {
      return answer instanceof Promise ? await answer : answer;
    } catch (e) {
      /* A cancelled prediction stops by throwing, and what stopped its pilot's wait is that. */
      if (options.cancelled?.()) throw e;
      error = e instanceof Error ? e.message : String(e);
      outcome = { kind: "flying", t };
      unreviewed = true;
      window = undefined;
      return undefined;
    }
  };
  /* Asks the pilot whether the window's answers stand, and goes back if they do not. True when the run went back. */
  const rewound = async (): Promise<boolean> => {
    const open = window;
    window = undefined;
    if (!open || !run.review || refusal !== undefined) return false;
    let held: number;
    try {
      ({ held } = await run.review());
    } catch (e) {
      error = e instanceof Error ? e.message : String(e);
      outcome = { kind: "flying", t };
      unreviewed = true;
      return false;
    }
    if (held >= open.asks) return false;
    restore(open.saved);
    flownAhead = 0;
    return true;
  };

  /* The target the plan picked last, of the steps reached, placed against the craft. */
  const targetOf = (p: Vec3, v: Vec3): { target?: PilotTarget } => {
    const picked = plan.steps
      .filter((s) => s.kind === "target" && run.reached.has(s.id))
      .at(-1)?.inputs.target;
    if (typeof picked !== "string" || !system) return {};
    const there = placeOf(system, picked, input.vessels ?? [], body.name, t);
    if (!there) return {};
    const position = sub(there.state.pos, p);
    return {
      target: {
        name: picked,
        kind: there.kind,
        position,
        velocity: sub(there.state.vel, v),
        distance: length(position),
        ...(there.orbit ? { orbit: there.orbit } : {}),
      },
    };
  };

  /*
   * The plan's burns as manoeuvre nodes. A node is made once the plan
   * reaches its step and the craft coasts on an orbit clear of the air: at
   * once for flight's own nodes at the head of the plan, and after whatever a
   * step before it does, such as a script's own burn. It aims for the
   * velocity the craft would have at its time on that orbit, plus its Δv; made
   * while an engine still burns, it would aim from an orbit the craft is about
   * to leave. The aim then stays as planned: as in the game, a burn made
   * anywhere, by any pilot, changes the Δv the node still asks for, not the
   * orbit it aims for.
   */
  const burnSteps = plan.steps.filter(
    (step) => step.kind === "burn" && amount(step, "at", "s") !== undefined,
  );
  const aims = new Map<string, { body: string; vel: Vec3 }>();
  /* Whether the plan has reached the step: every step before it that the flight waits for is reached. */
  const planReaches = (id: string) => {
    const at = awaited.findIndex((step) => step.id === id);
    return awaited.slice(0, at).every((step) => run.reached.has(step.id));
  };
  /* Whether an engine burned over the last step. */
  let thrusting = false;
  /* Where the provider puts the craft at each node still ahead, read again once a burn has moved it. */
  const nodeAhead = new Map<
    string,
    { t: number; state: State; pushed: Vec3 }
  >();
  /* The velocity the engines have given so far, and when the craft last left the path a read was made on. */
  let pushedSoFar: Vec3 = ZERO;
  let offPathAt = Number.NEGATIVE_INFINITY;
  const readNodes = async (
    p: Vec3,
    v: Vec3,
    orbiting: boolean,
  ): Promise<boolean> => {
    for (const step of burnSteps) {
      if (run.reached.has(step.id)) continue;
      const at = amount(step, "at", "s") ?? 0;
      if (at <= t) continue;
      const had = nodeAhead.get(step.id);
      const aimed = aims.get(step.id);
      /* A node is aimed only from an orbit, so nothing asks where it is before then. */
      if (!aimed && (!orbiting || thrusting)) continue;
      /* Close to done, a burn toward a node reads it at every look, so it stops where the node says. */
      const nearlyThere =
        had &&
        aimed &&
        length(
          sub(aimed.vel, add(had.state.vel, sub(pushedSoFar, had.pushed))),
        ) < NODE_NEARLY_FLOWN;
      if (
        had &&
        (had.t >= offPathAt || (!nearlyThere && t - had.t < BURN_WINDOW))
      )
        continue;
      if (!flightPaths) {
        refused(NO_PROVIDER);
        return false;
      }
      const along = new PathReader({ t, body: body.name, pos: p, vel: v });
      try {
        const state = await along.at({ askPath } as PathedState, at);
        if (state) nodeAhead.set(step.id, { t, state, pushed: pushedSoFar });
        else nodeAhead.delete(step.id);
      } catch (e) {
        if (!(e instanceof PathRefused)) throw e;
        refused(e.message);
        return false;
      }
    }
    return true;
  };
  const nodesOf = (
    p: Vec3,
    v: Vec3,
    orbiting: boolean,
  ): { nodes?: PilotNode[] } => {
    const nodes = burnSteps.flatMap((step): PilotNode[] => {
      if (run.reached.has(step.id)) return [];
      const at = amount(step, "at", "s") ?? 0;
      /* Between two reads under thrust, the place at the node stands and its velocity takes what the engines have given since. */
      const read = nodeAhead.get(step.id);
      const there = read
        ? {
            pos: read.state.pos,
            vel: add(read.state.vel, sub(pushedSoFar, read.pushed)),
          }
        : at > t
          ? undefined
          : { pos: p, vel: v };
      if (!there) return [];
      const frame = nodeFrame(there);
      let aim = aims.get(step.id);
      if (!aim && (!orbiting || thrusting || !planReaches(step.id))) return [];
      if (!aim) {
        const dv = add(
          scale(frame.prograde, amount(step, "prograde", "m/s") ?? 0),
          add(
            scale(frame.normal, amount(step, "normal", "m/s") ?? 0),
            scale(frame.radial, amount(step, "radial", "m/s") ?? 0),
          ),
        );
        aim = { body: body.name, vel: add(there.vel, dv) };
        aims.set(step.id, aim);
      }
      if (aim.body !== body.name) return [];
      const burnVector = sub(aim.vel, there.vel);
      return [
        {
          id: step.id,
          at,
          burnVector,
          prograde: dot(burnVector, frame.prograde),
          normal: dot(burnVector, frame.normal),
          radial: dot(burnVector, frame.radial),
        },
      ];
    });
    nodes.sort((a, b) => a.at - b.at);
    return nodes.length > 0 ? { nodes } : {};
  };

  /* What a pilot is shown `after` seconds into a coast step that began with the look `from`. */
  const coastTick = (
    from: PathedState,
    { pos: p, vel: v }: State,
    after: number,
    time: number,
  ): PathedState => {
    const there = geo(p, time);
    const airVel = sub(v, cross(spin, p));
    const soon = (seconds: number | undefined) =>
      seconds === undefined ? undefined : seconds - after;
    const targetAt =
      from.target &&
      add(from.target.position, scale(from.target.velocity, after));
    return {
      ...from,
      t: time,
      position: p,
      velocity: v,
      surfaceVelocity: airVel,
      timeToApoapsis: soon(from.timeToApoapsis),
      timeToPeriapsis: soon(from.timeToPeriapsis),
      altitude: there.altitude,
      latitude: there.latitude,
      longitude: there.longitude,
      verticalSpeed: dot(v, p) / length(p),
      surfaceSpeed: length(airVel),
      orbitalSpeed: length(v),
      ...(from.target && targetAt
        ? {
            target: {
              ...from.target,
              position: targetAt,
              distance: length(targetAt),
            },
          }
        : {}),
    };
  };

  const orbitSteps = plan.steps
    .filter((step) => step.kind === CORE_STEPS.reachOrbit.id)
    .map((step) => step.id);
  let followed = false;
  /* When a run left to a script alone ends, if it has not by then. */
  let lastOrbitTo: number | undefined;
  let scriptWait: ScriptWait | undefined;
  /* A millisecond: an epoch closer than this to the run's start is the same moment. */
  const SAME_INSTANT = 1e-3;
  const uncarried =
    flying?.epoch !== undefined &&
    system !== undefined &&
    flying.epoch < system.ut - SAME_INSTANT;
  if (uncarried)
    refused(
      `${orbitsBySentence()} has not carried the craft from its orbit's epoch to the run's start.`,
    );
  let uncontrolledLook = UNCONTROLLED_LOOK;
  let flownNext = FLOWN_EVERY;
  while (
    !uncarried &&
    !unreviewed &&
    ((t < maxTime && typeof geometry !== "string") || (await rewound()))
  ) {
    if (options.cancelled?.()) throw new Error("the prediction was cancelled");
    if (options.onFlown && t >= flownNext) {
      options.onFlown(t, track);
      flownNext = t + FLOWN_EVERY;
    }
    if (!midCoast && window && t >= window.until && (await rewound())) continue;
    /* A plan that has made its orbit is followed on along it. */
    if (!followed && system && orbitSteps.some((id) => run.reached.has(id))) {
      followed = true;
      maxTime = Math.max(maxTime, t + FLIGHT_COAST_LIMIT);
    }
    if (!midCoast && !window && flownAhead > 0)
      window = { saved: save(), until: t + flownAhead, asks: 0 };
    /*
     * A position or speed that is not a number never meets the ground, so
     * nothing else would end the run. A mass that is not known is left to
     * fly on: a resource whose amount is not known makes it so, and the run
     * still reports what that resource does to the steps after it.
     */
    if (![...pos, ...vel].every(Number.isFinite)) {
      error = "the craft's position or speed could not be worked out";
      outcome = { kind: "flying", t };
      if (await rewound()) continue;
      break;
    }
    const here = geo(pos, t);
    if (!airKnown && here.altitude < depth) {
      error = `the air of ${body.name} is not known`;
      outcome = { kind: "flying", t };
      if (await rewound()) continue;
      break;
    }
    const { up, east, north } = frameAt(pos);
    const air = warmed(airAt(body, here.altitude), temperatureScale);
    const pressureAtm = air.pressure / KPA_PER_ATM;
    const airVel = sub(vel, cross(spin, pos));
    const airSpeed = length(airVel);
    const q = 0.0005 * air.density * airSpeed * airSpeed;
    const mach = air.soundSpeed > 0 ? airSpeed / air.soundSpeed : 0;
    const mass = live.massProperties();
    const orbit = orbitOf(pos, vel, body.mu, body.radius, t);
    const fallsFree = () =>
      !onPad && !thrusting && lastFelt === 0 && air.density === 0;
    const fallingFree = fallsFree();
    if (!fallingFree) turns = undefined;
    if (
      fallingFree &&
      orbit.timeToApoapsis !== undefined &&
      (timesRead || orbitSteps.some((id) => !run.reached.has(id)))
    )
      await readTurns(
        { t, body: body.name, pos, vel },
        full ? APSIDES : ["apoapsis"],
      );
    /* The time to an apsis on the path the craft flies, where that is not its conic. */
    const timeTo = (apsis: Apsis, onOrbit: number | undefined) => {
      const at = turns?.[apsis]?.t;
      if (at === undefined) return onOrbit;
      return at === null ? undefined : at - t;
    };
    /*
     * Whether the craft, left to fall from here, stays above the air for as
     * long as it is about this body: by the low point of the path the provider
     * integrates, kept until the craft gets there, and by its orbit's own
     * where the path is that conic. A path that stops short of a low point
     * does not say, so the craft is flown on to where it stops. An orbit under
     * thrust or in air is still being changed, and is read as it stands.
     */
    const staysClear = async (): Promise<boolean> => {
      if (fallsFree())
        await readTurns({ t, body: body.name, pos, vel }, ["periapsis"]);
      const low = turns?.periapsis;
      if (!low) return orbit.periapsis > depth;
      return low.radius !== null && low.radius - body.radius > depth;
    };
    /*
     * A craft held on the ground has no speed up or down for as long as it is
     * held, so it stands at an apsis of the path its velocity gives: the
     * apoapsis below the speed of a circular orbit there, the periapsis above
     * it. The time to that apsis is nothing, where the path's own figure is
     * the rounding either side of it, nothing or a whole period from step to step.
     */
    const heldLow = onPad && dot(vel, vel) < body.mu / length(pos);
    const heldHigh = onPad && !heldLow;
    const toApoapsis =
      heldLow && orbit.timeToApoapsis !== undefined
        ? 0
        : timeTo("apoapsis", orbit.timeToApoapsis);
    const toPeriapsis =
      heldHigh && orbit.timeToPeriapsis !== undefined
        ? 0
        : timeTo("periapsis", orbit.timeToPeriapsis);
    const nose = rotate(attitude, forward);
    const pitchNow = Math.asin(clamp(dot(nose, up), -1, 1)) / DEG;
    /*
     * A nose straight up or down has no compass heading of its own, and read
     * from the rounding left along the horizon it swings between east and west
     * from step to step. The heading is then where the craft's underside faces
     * under a nose straight up, and where its top faces under a nose straight
     * down: the heading a nose tipped a little off the vertical reads with no roll.
     */
    const level = Math.hypot(dot(nose, east), dot(nose, north)) > LEVEL_ENOUGH;
    const underside = rotate(attitude, belly);
    const pointer = level
      ? nose
      : dot(nose, up) > 0
        ? underside
        : scale(underside, -1);
    const bearing =
      (((Math.atan2(dot(pointer, east), dot(pointer, north)) / DEG) % 360) +
        360) %
      360;
    /* Due north read from rounding is a hair either side of it, which is 0 and not a hair under 360. */
    const headingNow = !level && 360 - bearing < NORTH_AGAIN ? 0 : bearing;
    /* Level has the craft's right along the horizon. A nose straight up or down takes its heading from the underside, which leaves it no roll. */
    const right = cross(nose, up);
    const roof = rotate(attitude, top);
    const rollNow = level
      ? Math.atan2(
          dot(roof, normalize(right)),
          dot(roof, normalize(cross(right, nose))),
        ) / DEG
      : 0;
    const verticalSpeed = dot(vel, up);
    if (roll && t >= nextProfile) {
      nextProfile = t + PROFILE_INTERVAL;
      profile.push({
        t,
        along: rolling ? along : travelled,
        speed: airSpeed,
        height: here.altitude - launch.altitude,
      });
    }
    const { reached } = run;
    const nextStep = awaited.find((s) => !reached.has(s.id));
    const modelStep: ModelStep = {
      t,
      body: body.name,
      altitude: here.altitude,
      ...(models.any ? placeFacts(here) : {}),
      ...linkFacts(t),
      star: models.any ? system?.star(body.name, pos, t) : undefined,
      attitude,
      steering:
        Math.abs(control[0]) + Math.abs(control[1]) + Math.abs(control[2]),
      ...(models.followsPlan ? { planKind: nextStep?.kind } : {}),
      onPad,
      landed: onPad,
      zeroG: !onPad && !(depth > here.altitude),
      breathable: breathableIn(body, air),
      clamped: live.clamped,
      felt: lastFelt,
      onRails: coast !== undefined && !onPad,
      up,
      bodyRadius: body.radius,
      ...(air.temperature > 0 ? { airTemperature: air.temperature } : {}),
      burnAcceleration: 0,
      pushed: onPad ? ZERO : rotate(attitude, lastFeltBody),
      lag: onPad ? ZERO : freeFallPerturbation(pos, vel, body.mu),
      rate: lastTurn,
      mass: massNow,
      inFlight: nextStep?.id,
      atmosphereDepth: depth,
      airSpeed,
      verticalSpeed,
      dynamicPressure: q,
      staticPressure: air.pressure,
      density: air.density,
      orbit: {
        inclination: orbit.inc,
        eccentricity: orbit.ecc,
        argumentOfPeriapsis: orbit.argPe,
      },
    };
    lastModelStep = modelStep;
    if (models.any) {
      await prepareSources();
      models.advance(
        live,
        sourcedOver(modelStep, t - modelledTo, true),
        t - modelledTo,
        t - modelledTo >= untilCondition - 1e-9 ? "change" : false,
      );
      modelledTo = t;
      effects = models.effects();
      /* Only a craft held on the ground or coasting out of the air hops to the next change in what the models run at, so a craft off the ground in moving air is not asked when that is. */
      if (onPad || !(air.density > 0 && airSpeed > 0.01))
        untilCondition = models.untilNextCondition(live, modelStep);
    }
    const intake = { density: air.density, mach };
    live.breathe(intake);
    followJets();
    const atFull = live.burns(1, pressureAtm, intake);
    const available = atFull.reduce((s, b) => s + b.thrust, 0) * thrustScale;
    const fullFlow = atFull.reduce((s, b) => s + b.massFlow, 0) * flowScale;

    /* With no control the pilot has nothing to act with, so the last command stands. A plan of timed waits asks nothing of the craft, so its waits end by time whatever the craft can do. */
    const controlled = !effects.has("no-control") || waitsOnly;
    /*
     * With control lost the pilot is not asked, so no ask is ever due and the
     * run would take every second step of a flight that can last days. It is
     * looked at again after a short while, to see whether control is back, and
     * a craft that is only coasting meanwhile rides its path between looks.
     */
    /* A pilot that holds for good is not asked again, so a craft nobody touches coasts on its path rather than asking at every sample. */
    if (controlled) uncontrolledLook = UNCONTROLLED_LOOK;
    if (!controlled && nextAsk <= t) {
      nextAsk = t + uncontrolledLook;
      uncontrolledLook = Math.min(uncontrolledLook * 2, UNCONTROLLED_LOOK_MOST);
    }
    /* A script that never ends is followed one orbit past the end of the plan, or past the moment the plan stalls on it. */
    const { leftToScript, heldOnScript } = run as Partial<LeftToScript>;
    const clearOfAir =
      leftToScript === true || heldOnScript !== undefined
        ? await staysClear()
        : false;
    lastOrbitTo = lastOrbitEnd(lastOrbitTo, leftToScript === true, {
      t,
      orbit,
      clearOfAir,
      mu: body.mu,
    });
    scriptWait = scriptWaitAt(scriptWait, heldOnScript, {
      t,
      body: body.name,
      thrusting,
      orbit,
      clearOfAir,
    });
    if (scriptWait && waitedOut(scriptWait, t, orbit.sma, body.mu)) {
      outcome = { kind: "flying", t };
      if (await rewound()) continue;
      break;
    }
    let looked: PathedState | undefined;
    let stagedNow = false;
    if (t >= nextAsk && !run.finished && !run.error && controlled) {
      const orbiting = !onPad && here.altitude >= depth && (await staysClear());
      if (burnSteps.length > 0 && !(await readNodes(pos, vel, orbiting))) {
        if (await rewound()) continue;
        break;
      }
      const facts: PathedState = {
        askPath,
        askAnalytic,
        askOutline,
        approach,
        t,
        body: body.name,
        bodyMu: body.mu,
        bodyRadius: body.radius,
        atmosphereDepth: depth,
        rotationPeriod: Number.isFinite(body.rotationPeriod)
          ? body.rotationPeriod
          : undefined,
        position: pos,
        velocity: vel,
        surfaceVelocity: airVel,
        timeToPeriapsis: turns
          ? toPeriapsis
          : (toPeriapsis ?? timeToPeriapsis({ pos, vel }, body.mu)),
        altitude: here.altitude,
        apoapsis: orbit.apoapsis,
        periapsis: orbit.periapsis,
        timeToApoapsis: toApoapsis,
        verticalSpeed,
        surfaceSpeed: airSpeed,
        orbitalSpeed: length(vel),
        latitude: here.latitude,
        longitude: here.longitude,
        mass: mass.mass,
        availableThrust: available,
        ...(fullFlow > 0
          ? {
              exhaustVelocity: available / fullFlow,
              burnoutMass: mass.mass - live.litPropellantMass(),
            }
          : {}),
        dryMass: mass.dryMass,
        ...(flownThrottle === undefined
          ? {}
          : {
              thrust:
                live
                  .burns(flownThrottle, pressureAtm, intake)
                  .reduce((s, b) => s + b.thrust, 0) * thrustScale,
            }),
        heightAboveGround: here.altitude - floor(),
        stage: live.stage,
        stageResources: live.stageResources(),
        craftResources: craftResourcesOf(live),
        enginesAhead: live.enginesAhead,
        parachutesAhead: live.parachutesAhead,
        ...(live.parachutesNext ? { parachutesNext: true } : {}),
        clampsAhead: live.clampsAhead,
        spentAhead: live.spentAhead,
        pressure: air.pressure,
        dynamicPressure: q,
        heading: headingNow,
        pitch: pitchNow,
        onGround: rolling,
        liftOffSpeed,
        effects: [...effects],
        ...(models.devices.any ? { devices: models.devices.snapshot() } : {}),
        ...(models.groupsNowOn() ? { actionGroups: models.groupsNowOn() } : {}),
        ...targetOf(pos, vel),
        ...nodesOf(pos, vel, orbiting),
        status: onPad
          ? "prelaunch"
          : here.altitude < depth
            ? "flying"
            : orbiting
              ? "orbiting"
              : "sub-orbital",
      };
      /* The craft's conditions scale thrust and mass flow as the flight does, so Δv follows their ratio and burn time their flow. */
      const ispScale = thrustScale / flowScale;
      const { state, endLook } = withFigures(facts, {
        orbit: () => pilotOrbitOf(pos, vel, orbit, body.mu, t),
        wetMass: () => live.wetMass(),
        stageDeltaV: (): PilotStageDeltaV[] => {
          const key = `${live.stage}:${live.modeVersion}:${live.fed}:${mass.mass.toFixed(6)}:${pressureAtm.toFixed(4)}:${[...live.outOfIgnitions].join()}`;
          if (figuresKept.stageDeltaV?.key === key)
            return figuresKept.stageDeltaV.rows;
          if (dvCache?.key !== key)
            dvCache = { key, rows: live.remainingDv(pressureAtm) };
          const seaLevel = live.remainingDv(
            airAt(body, 0).pressure / KPA_PER_ATM,
          );
          const rows = dvCache.rows.map((row) => ({
            stage: row.stage,
            vacuum: row.dvVac * ispScale,
            current: row.dvActual * ispScale,
            seaLevel:
              (seaLevel.find((r) => r.stage === row.stage)?.dvActual ?? 0) *
              ispScale,
            duration: row.burnTime / flowScale,
          }));
          figuresKept.stageDeltaV = { key, rows };
          return rows;
        },
        parts: (): PilotPart[] => {
          const modules = live.modules();
          const key = `${live.stage}:${mass.mass.toFixed(6)}:${live.amountsVersion}:${pressureAtm.toFixed(4)}:${flownThrottle}:${intake.density.toFixed(6)}:${intake.mach.toFixed(4)}`;
          if (
            figuresKept.parts?.key === key &&
            figuresKept.parts.modules === modules
          )
            return figuresKept.parts.parts;
          const parts = live
            .pilotParts(flownThrottle, pressureAtm, intake)
            .map((part) =>
              part.engine && (thrustScale !== 1 || flowScale !== 1)
                ? {
                    ...part,
                    engine: {
                      ...part.engine,
                      thrust: part.engine.thrust * thrustScale,
                      availableThrust:
                        part.engine.availableThrust * thrustScale,
                      maxThrust: part.engine.maxThrust * thrustScale,
                      massFlow: part.engine.massFlow * flowScale,
                      isp: part.engine.isp * ispScale,
                      ispVacuum: part.engine.ispVacuum * ispScale,
                      ispSeaLevel: part.engine.ispSeaLevel * ispScale,
                    },
                  }
                : part,
            );
          figuresKept.parts = { key, modules, parts };
          return parts;
        },
      });
      /*
       * A group the pilot fires in this look can be reached by a step that began
       * in the same look, whose rule has then read the devices as they stood
       * before the group. The pilot is asked once more at the same moment, with
       * the devices as the group left them, so a rule that keeps the state it
       * began from keeps the right one.
       */
      looked = state;
      let flightStopped = false;
      let looksTaken = 0;
      let stagedFirst = 0;
      for (;;) {
        const given = midCoast;
        midCoast = undefined;
        const answer = await answered(given ?? run.step(state));
        if (!answer) {
          flightStopped = true;
          break;
        }
        command = answer;
        noteReached();
        if (run.notPredicted !== undefined && refusal === undefined) {
          notPredicted = { t, text: run.notPredicted };
          outcome = { kind: "flying", t };
          flightStopped = true;
          break;
        }
        const stopped = run.cannotFollow ?? refusal;
        if (stopped !== undefined) {
          refused(refusal ?? stopped);
          flightStopped = true;
          break;
        }
        nextAsk = t + (command.holdFor ?? 0);
        /* A pilot watching a reading is asked at each sample the run would take on a coast, so a hold never carries past one. */
        if ((command as WatchingCommand).watching)
          nextAsk = Math.min(
            nextAsk,
            t + (onPad ? COAST_SAMPLE_LIMIT : coastSpacing(here.altitude, vel)),
          );
        for (const change of command.switches ?? [])
          models.devices.set(change.id, change.on);
        for (const change of command.ownSwitches ?? [])
          models.devices.setOwn(change.id, change.on);
        /* A device that had stopped itself did not hear the group: the step that fired it says so. */
        const unheard = (group: number, devices: readonly UnheardDevice[]) => {
          const stepId = plan.steps.find(
            (s) =>
              actionGroupOf(s)?.group === group && run.reached.get(s.id) === t,
          )?.id;
          for (const d of devices)
            models.events.push({
              t,
              kind: "note",
              tone: "caution",
              text: `Action group ${group} is not heard by ${d.label}: halted${d.because === undefined ? "" : ` (${d.because})`}`,
              ...(stepId === undefined ? {} : { step: stepId }),
            });
        };
        for (const group of command.actionGroups ?? [])
          unheard(group, models.fireGroup(group));
        for (const set of command.groups ?? [])
          unheard(set.group, models.setGroup(set.group, set.on));
        for (const action of command.partActions ?? [])
          models.devices.act(action.partId, action.label, action.on);
        for (const id of command.unknown ?? []) models.devices.forgetDevice(id);
        if (window && !given) window.asks++;
        flownAhead = run.review ? (command.ahead ?? 0) : 0;
        if (looksTaken++ > 0) {
          command = { ...command, stage: stagedFirst };
          break;
        }
        if (
          (command.actionGroups?.length ?? 0) === 0 ||
          !models.devices.any ||
          run.finished ||
          run.error
        )
          break;
        stagedFirst = command.stage ?? 0;
        state.devices = models.devices.snapshot();
        state.actionGroups = models.groupsNowOn();
      }
      endLook();
      if (flightStopped) break;
      const staging = effects.has("no-staging") ? 0 : (command.stage ?? 0);
      for (let i = 0; i < staging; i++) {
        const fired = live.fireStage();
        if (fired) stages.push(live.mark(t, here, fired));
        stagedNow ||= !!fired;
      }
      if (stagedNow) followJets();
      if (command.parachutes) live.armParachutes();
    }
    if (run.error && !error) error = run.error;
    /*
     * While a model holds the throttle it keeps the setting the last step flew;
     * while one leaves only full and cut, a setting between them is read as the
     * nearer of the two.
     */
    const asked = clamp(command.throttle, 0, 1);
    if (!models.throttleHeld) heldThrottle = null;
    if (models.throttleHeld && heldThrottle === null)
      heldThrottle = flownThrottle;
    if (heldThrottle === undefined && !run.error && !run.finished) {
      error = "the throttle the game holds is not known";
      outcome = { kind: "flying", t };
      if (await rewound()) continue;
      break;
    }
    const throttle =
      run.error || run.finished
        ? 0
        : heldThrottle !== null && heldThrottle !== undefined
          ? heldThrottle
          : models.throttleFullOrCut
            ? Math.round(asked)
            : asked;
    flownThrottle = throttle;
    /* A plan stalled with the craft still on the pad and nothing to move it has nothing left to show. An open throttle moves nothing where no engine is lit to answer it, and a lit solid motor burns whatever the throttle is. */
    if (
      onPad &&
      live.wanting(throttle).length === 0 &&
      (run as Partial<LeftToScript>).stuck === true
    ) {
      outcome = { kind: "flying", t };
      if (await rewound()) continue;
      break;
    }
    if (runway && (run.finished || run.error)) {
      outcome = { kind: "flying", t };
      break;
    }

    for (const opened of live.updateParachutes(
      pressureAtm,
      here.altitude - floor(),
      {
        ...canopyAir(body, air, airSpeed),
        descending: verticalSpeed <= 0,
      },
      t,
    ))
      parachutes.push({
        t,
        ...opened,
        altitude: here.altitude,
        speed: airSpeed,
      });
    if (live.shapeVersion !== shape) {
      shape = live.shapeVersion;
      config = configured();
    }

    if (models.any)
      models.ignite(live, throttle, {
        ...modelStep,
        mass: mass.mass,
        burnAcceleration:
          mass.mass > 0
            ? (live
                .wanting(throttle)
                .reduce(
                  (sum, part) =>
                    sum +
                    (part.engine?.maxThrust ?? 0) *
                      (part.engine?.thrustLimiter ?? 1) *
                      (part.engine?.throttleLocked ? 1 : throttle),
                  0,
                ) *
                thrustScale) /
              mass.mass
            : 0,
      });
    live.spool(throttle, dtFlight);
    const burns = live.burns(throttle, pressureAtm, intake);
    thrusting = burns.length > 0;
    /* A craft whose throttle is held, with nothing burning and no engine left to light, has no choice to make, so it is asked as seldom as a coast is sampled and rides the coast. */
    if (thrustScale !== 1 || flowScale !== 1) {
      for (const burn of burns) {
        burn.thrust *= thrustScale;
        burn.massFlow *= flowScale;
      }
    }
    const thrustNow = burns.reduce((s, b) => s + b.thrust, 0);
    const flowNow = burns.reduce((s, b) => s + b.massFlow, 0);

    const firstShown = (command as ScriptSteered).navball;
    navball = firstShown
      ? navballAt(navball, firstShown, here.altitude, body.radius)
      : undefined;
    const inAir = air.density > 0 && airSpeed > 0.01;
    const coasting = !inAir && burns.length === 0;
    const steady = (command as ScriptSteered).steady === true;
    const pointed = !run.error && controlled && !effects.has("no-steering");
    const stated = command.attitude && alongNavball(command.attitude, navball);
    const held = steady && pointed && !onPad && stated ? stated : undefined;
    if (!held) locked = undefined;
    if (held && !locked) {
      const to = direction(held, pos, airVel);
      locked = to
        ? normalizeQuat(
            multiply(rotationBetween(rotate(attitude, forward), to), attitude),
          )
        : attitude;
    }
    const aim: PilotAttitude | undefined = locked
      ? { kind: "direction", direction: rotate(locked, forward) }
      : stated;
    const steered = pointed ? aim : undefined;
    const steadyCoast = steered !== undefined && steady && coasting && !onPad;
    const wanted =
      steered && !steadyCoast ? direction(steered, pos, airVel) : undefined;
    if (steered) adrift = false;
    /* Turns the craft on over `dt` seconds of a coast that points it nowhere. */
    const turnOn = (dt: number) => {
      if (adrift)
        ({ attitude, rate } = turnFreely(attitude, rate, mass.inertia, dt));
      if (!steadyCoast) return;
      attitude = steadyFor(locked ?? attitude, here.altitude, dt);
      rate = ZERO;
    };

    /* The controls: an attitude hold on the craft's own control torque. */
    let gimbalA = 0;
    let gimbalB = 0;
    const engines = burns.map((burn) => {
      const engine = steeredEngine(
        burn.part,
        burn.thrust,
        mass.centreOfMass,
        forward,
        axisA,
        axisB,
      );
      gimbalA += gimbalAuthority(engine, axisA);
      gimbalB += gimbalAuthority(engine, axisB);
      return engine;
    });
    let wheelA = 0;
    let wheelB = 0;
    let wheelRoll = 0;
    const wheels =
      controlled && !effects.has("no-sas") && !effects.has("no-steering");
    for (const s of live.aeroParts()) {
      const wheel = s.part.reactionWheel;
      if (!wheel || !wheels) continue;
      wheelA += wheel.pitch;
      wheelB += wheel.yaw;
      wheelRoll += wheel.roll;
    }
    /* A control surface's pitch authority is the torque a full pitch command adds at the air the craft is in now. */
    let elevatorA = 0;
    const airFlow = {
      velocity: rotate(conjugate(attitude), airVel),
      angularVelocity: rate,
      centreOfMass: mass.centreOfMass,
      density: air.density,
      pressure: air.pressure,
      mach,
      partMass: mass.partMass,
    };
    if (elevators && inAir) {
      const neutral = config.loads({
        ...airFlow,
        pitchControl: 0,
        pitchAxis: axisA,
      });
      const full = config.loads({
        ...airFlow,
        pitchControl: 1,
        pitchAxis: axisA,
      });
      if (neutral && full)
        elevatorA =
          Math.abs(dot(sub(full.torque, neutral.torque), axisA)) * aeroScale;
    }
    if (dynamic && !onPad && !coasting) {
      const inertia = {
        a: quadratic(mass.inertia, axisA),
        b: quadratic(mass.inertia, axisB),
        roll: quadratic(mass.inertia, forward),
      };
      const authority = {
        a: gimbalA + wheelA + elevatorA,
        b: gimbalB + wheelB,
        roll: wheelRoll,
      };
      const target = wanted ? rotate(conjugate(attitude), wanted) : undefined;
      const scripted =
        (command as ScriptSteered).steeredByScript ??
        !options.pilot.flownByHand;
      if (!scripted || !target || scriptHold.set !== command.steeringSet)
        scriptHold = newScriptHold(command.steeringSet);
      control =
        scripted && target && aim
          ? scriptHoldAttitude(
              scriptHold,
              forward,
              axisA,
              axisB,
              target,
              rollTo(aim, airVel),
              rate,
              scriptInertia(mass, forward, top, axisA, axisB),
              authority,
              dtFlight,
            )
          : holdAttitude(
              hold,
              forward,
              axisA,
              axisB,
              target,
              rate,
              inertia,
              authority,
              dtFlight,
            );
      if (!wanted) control = ZERO;
      /*
       * On the wheels the craft turns about its main wheels, which the hold
       * does not know of, so a pilot who wants the nose up pulls the control
       * fully back until it is, then eases it as the nose comes up and for a
       * few seconds after lift-off.
       */
      const easing = liftedAt !== undefined && t < liftedAt + EASING;
      if (roll && (rolling || easing)) {
        const want = aim;
        const short = want?.kind === "heading" ? want.pitch - pitchNow : 0;
        const turning = rolling ? pitchRate : dot(rate, axisA);
        const pull = clamp(
          short / PULL_RANGE - turning / PULL_DAMPING,
          rolling ? 0 : -1,
          1,
        );
        if (rolling)
          control = [
            short > ROTATED ? Math.max(control[0], pull) : control[0],
            0,
            0,
          ];
        else control = [pull, control[1], control[2]];
      }
    } else {
      control = ZERO;
    }

    /* Forces and torques in the craft's frame, in kN and kN·m. */
    let force: Vec3 = ZERO;
    let torque: Vec3 = add(
      add(scale(axisA, control[0] * wheelA), scale(axisB, control[1] * wheelB)),
      scale(forward, control[2] * wheelRoll),
    );
    const turnAsked = add(scale(axisA, control[0]), scale(axisB, control[1]));
    for (const engine of engines) {
      const pushed = steeredThrust(engine, turnAsked, swings, dtFlight);
      force = add(force, pushed);
      /* The nozzle swings round its pivot with the thrust, so the thrust keeps the moment about the pivot it has undeflected. */
      const nozzle = sub(sub(engine.at, mass.centreOfMass), engine.arm);
      torque = add(torque, cross(engine.arm, pushed));
      torque = add(
        torque,
        cross(nozzle, scale(engine.straight, engine.thrust)),
      );
    }
    const angleOfAttack =
      airSpeed > 1
        ? Math.acos(clamp(dot(nose, airVel) / airSpeed, -1, 1)) / DEG
        : 0;
    /*
     * The angle in the plane of the craft's nose and its top, positive when the
     * nose is above the airflow. Absent while the craft is not moving through the air.
     */
    const signedAngle =
      airSpeed > 0.01
        ? Math.atan2(
            dot(airFlow.velocity, belly),
            dot(airFlow.velocity, forward),
          ) / DEG
        : null;
    const askedNose = wanted ?? (aim && direction(aim, pos, airVel));
    following = askedNose && followAttitude(following, askedNose, nose);
    /* How fast the air alone is taking speed off the craft, in m/s². */
    let slowing = 0;
    if (inAir) {
      const loads = config.loads(
        elevators
          ? { ...airFlow, pitchControl: control[0], pitchAxis: axisA }
          : airFlow,
      );
      if (!loads) {
        error = "the aero model has no answer for this flight";
        outcome = { kind: "flying", t };
        if (await rewound()) continue;
        break;
      }
      let airForce = loads.force;
      let airTorque = loads.torque;
      for (const { part, area } of live.canopyDrag(t)) {
        const drag = scale(
          airFlow.velocity,
          (-air.density * area * airSpeed) / 2_000,
        );
        airForce = add(airForce, drag);
        airTorque = add(
          airTorque,
          cross(sub(part.position, mass.centreOfMass), drag),
        );
      }
      force = add(force, scale(airForce, aeroScale));
      torque = add(torque, scale(airTorque, aeroScale));
      slowing =
        (-dot(airForce, airFlow.velocity) * aeroScale) / (airSpeed * mass.mass);
      if (!onPad && q > PRESSING) {
        if (angleOfAttack > maxAngleOfAttack) maxAngleOfAttack = angleOfAttack;
        /* A craft nobody is steering follows its aerodynamics, which is what its model says, so only a craft the pilot is holding to an attitude can lose control of it. One turned off its path because the pilot asked for that is under control. */
        if (
          following?.strayed &&
          angleOfAttack > DEPARTED &&
          departedAt === undefined
        )
          departedAt = t;
      }
    }

    const pushedWorld = rotate(attitude, force);
    massNow = mass.mass;
    const pull = localGravity(body.mu, length(pos)) ?? 0;
    const gravity = scale(up, -pull);
    const felt = scale(pushedWorld, 1 / mass.mass);
    lastFelt = length(felt);
    lastFeltBody = scale(force, 1 / mass.mass);
    /* Read at every step: a canopy opening fast loads the craft and lets go again between two samples. */
    const lastOpening = parachutes.at(-1);
    const load = lastFelt / STANDARD_GRAVITY;
    if (
      lastOpening &&
      burns.length === 0 &&
      load > (lastOpening.peakLoad?.load ?? 0)
    )
      parachutes.forEach((mark, i) => {
        if (mark.t === lastOpening.t)
          parachutes[i] = { ...mark, peakLoad: { t, load } };
      });
    lastTurn = coasting ? ZERO : rate;

    /* A coast handed over by the pilot is sampled less often, the more so the higher the craft. */
    /* A craft held on the pad through a wait the pilot handed over asks nothing of the physics: it is carried from one thing that wants a look to the next. */
    const groundWait =
      onPad &&
      coasting &&
      nextAsk - t > sampleEvery &&
      !run.finished &&
      !run.error;
    const longCoast =
      groundWait ||
      (!!system &&
        coasting &&
        !onPad &&
        nextAsk > t &&
        !run.finished &&
        !run.error);
    /* Where the run asks it, a coast that keeps to its conic meets no air, ground or sphere of influence, so it is sampled and stepped by how far it turns along the conic. */
    const turnEvery =
      options.coastTurn !== undefined &&
      longCoast &&
      !groundWait &&
      system &&
      keepsToItsConic(system, body.name, { pos, vel })
        ? secondsToTurn({ pos, vel }, body.mu, body.radius, options.coastTurn)
        : undefined;
    const coastEvery = groundWait
      ? COAST_SAMPLE_LIMIT
      : turnEvery !== undefined
        ? Math.max(turnEvery, sampleEvery)
        : longCoast
          ? coastSpacing(here.altitude, vel)
          : 0;
    if (t >= nextTrack) {
      nextTrack = longCoast
        ? Math.min(t + Math.max(TRACK_INTERVAL, coastEvery), nextAsk)
        : nextTrack + TRACK_INTERVAL;
      track.push(point(t, here));
    }
    /* The run ends on this pass once it is in orbit with nothing left to burn or fly, and its last moment is sampled whenever it falls. */
    const waiting = nextAsk > t && !run.finished && !run.error;
    /*
     * A stage that held only a decoupler leaves no engine lit for the moments
     * until the pilot presses again, with the plan still under way. The thrust
     * read on this pass was measured before a stage pressed on it, so an
     * engine that press lit is counted from the next pass.
     */
    const engineToCome = controlled && (live.enginesAhead || stagedNow);
    const inOrbit =
      !inAir &&
      here.altitude > depth &&
      (orbit.ecc < 1 || run.finished || run.error !== undefined) &&
      (run.finished ||
        run.error !== undefined ||
        (available <= 0 && !waiting && !engineToCome) ||
        (lastOrbitTo !== undefined && t >= lastOrbitTo)) &&
      (await staysClear());
    if (full && (t >= nextSample || inOrbit)) {
      nextSample = longCoast
        ? Math.min(t + coastEvery, nextAsk)
        : nextSample + sampleEvery;
      const key = `${live.stage}:${live.modeVersion}:${live.fed}:${mass.mass.toFixed(6)}:${pressureAtm.toFixed(4)}:${[...live.outOfIgnitions].join()}`;
      if (dvCache?.key !== key)
        dvCache = { key, rows: live.remainingDv(pressureAtm) };
      const rows = dvCache.rows;
      const dv = vacuumDv(rows);
      noteJets();
      dvHistory.push({
        t,
        dv,
        aboard: dvAboard(dv),
        switched: dvSwitched,
      });
      samples.push({
        t,
        body: body.name,
        state: {
          position: [pos[0], pos[1], pos[2]],
          velocity: [vel[0], vel[1], vel[2]],
        },
        flight: {
          latitude: here.latitude,
          longitude: here.longitude,
          altitudeAsl: here.altitude,
          verticalSpeed,
          surfaceSpeed: airSpeed,
          orbitalSpeed: length(vel),
          gForce: onPad || rolling ? 1 : length(felt) / STANDARD_GRAVITY,
          dynamicPressureKPa: q,
          mach,
          atmDensity: air.density,
          atmosphericTemperature:
            air.temperature > 0 ? air.temperature : undefined,
        },
        orbit: {
          sma: orbit.sma,
          ecc: orbit.ecc,
          inc: orbit.inc,
          lan: orbit.lan,
          argPe: orbit.argPe,
          meanAnomalyAtEpoch: orbit.meanAnomalyAtEpoch,
          timeToAp: toApoapsis,
          timeToPe: toPeriapsis,
          apoapsis: orbit.apoapsis,
          periapsis: orbit.periapsis,
          mu: body.mu,
        },
        propulsion: {
          totalMass: mass.mass,
          dryMass: mass.dryMass,
          currentThrust: thrustNow,
          availableThrust: available,
          massFlow: flowNow,
        },
        control: {
          throttle,
          ...craftControl([control[0], control[1]], axisA, axisB, forward, top),
          roll: control[2],
        },
        attitude: {
          heading: headingNow,
          pitch: pitchNow,
          roll: rollNow,
          angleOfAttack: signedAngle,
        },
        structure: { currentStage: live.stage, partCount: live.partCount },
        modules: live.modules(),
        ...(heating?.figures ? { thermal: heating.figures } : {}),
        resources: live.resourceTotals(),
        tanks: live.tanks(),
        dv: {
          stages: rows,
          summary: {
            stageCount: rows.length,
            totalDvVac: rows.reduce((s, r) => s + r.dvVac, 0),
            totalDvActual: rows.reduce((s, r) => s + r.dvActual, 0),
          },
          ...(statesDvInSpace
            ? {
                inSpace: [...stageDvInSpace(live)].map(([stage, dvVac]) => ({
                  stage,
                  dvVac,
                })),
              }
            : {}),
        },
      });
    }
    if (here.altitude > apex.altitude) apex = { t, altitude: here.altitude };

    if (rolling && roll && runway) {
      const weight = mass.mass * pull;
      const normal = weight - dot(pushedWorld, rollUp);
      if (normal <= 0 && groundSpeed > 0) {
        rolling = false;
        liftedAt = t;
        liftedSpeed = airSpeed;
        travelled = along;
        groundEvents.push({
          t,
          kind: "condition",
          text: "Lift-off",
          passing: true,
        });
      } else {
        const lateral = rotate(attitude, roll.lateral);
        const arm = sub(pos, pivot);
        const moment =
          dot(rotate(attitude, torque), lateral) +
          dot(cross(arm, add(pushedWorld, scale(rollUp, -weight))), lateral);
        const reach2 = dot(arm, arm) - dot(arm, lateral) ** 2;
        const turning =
          quadratic(mass.inertia, roll.lateral) + mass.mass * reach2;
        if (pitchUp <= 0 && moment <= 0) {
          pitchUp = 0;
          pitchRate = 0;
        } else {
          pitchRate += (moment / turning) * dtFlight;
          pitchUp += pitchRate * dtFlight;
          if (pitchUp < 0) {
            pitchUp = 0;
            pitchRate = 0;
          }
          if (pitchUp >= roll.tailStrike) {
            pitchUp = roll.tailStrike;
            pitchRate = Math.min(pitchRate, 0);
            if (!tailStruck) {
              tailStruck = true;
              groundEvents.push({ t, kind: "condition", text: "Tail scrapes" });
            }
          }
        }
        maxPitchUp = Math.max(maxPitchUp, pitchUp);
        fastFor =
          groundSpeed >= (liftOffSpeed ?? Number.POSITIVE_INFINITY)
            ? fastFor + dtFlight
            : 0;
        const drive =
          dot(pushedWorld, ahead) -
          ROLLING_RESISTANCE * rollingScale * Math.max(normal, 0);
        groundSpeed = Math.max(0, groundSpeed + (drive / mass.mass) * dtFlight);
        along += groundSpeed * dtFlight;
        live.consume(burns, dtFlight);
        t += dtFlight;
        placeRoll(t);
        if (along > runway.length) {
          groundEvents.push({
            t,
            kind: "condition",
            text: "Runs out of runway",
          });
          outcome = { kind: "off-runway", t, speed: groundSpeed };
          break;
        }
        continue;
      }
    }

    if (onPad) {
      const lift = dot(pushedWorld, up) / mass.mass;
      if (!live.clamped && lift > pull) {
        onPad = false;
      } else {
        /*
         * Held on the pad through a wait, the craft goes on to the next
         * moment that wants a look: the pilot, a sample, a point of the track,
         * a change in what the models run at, or, where a rate follows the sun
         * as the body turns, the next coast step.
         */
        const hop = groundWait
          ? Math.max(
              Math.min(
                nextAsk,
                full ? nextSample : Number.POSITIVE_INFINITY,
                nextTrack,
                t + Math.max(untilCondition, MIN_COAST_HOP),
                maxTime,
                models.any && models.varyingOnTheGround
                  ? t + RESOURCE_COAST_STEP
                  : Number.POSITIVE_INFINITY,
              ) - t,
              dtFlight,
            )
          : dtFlight;
        live.consume(burns, hop);
        t += hop;
        const turn = spinRate * hop;
        pos = [
          pos[0] * Math.cos(turn) - pos[1] * Math.sin(turn),
          pos[0] * Math.sin(turn) + pos[1] * Math.cos(turn),
          pos[2],
        ];
        vel = cross(spin, pos);
        attitude = padAttitude(pos);
        if (run.finished || run.error) {
          outcome = flying?.resting
            ? { kind: "resting", t }
            : { kind: "flying", t };
          if (await rewound()) continue;
          break;
        }
        continue;
      }
    }

    if (inOrbit) {
      outcome = {
        kind: "orbit",
        t,
        ...(body === home ? {} : { body: body.name }),
        apoapsis: orbit.apoapsis,
        periapsis: orbit.periapsis,
        inclination: orbit.inc,
      };
      if (await rewound()) continue;
      break;
    }

    /*
     * A coast the pilot has handed over is carried along the conic, as far as
     * the next thing that wants a look: the pilot, a sample, a point of the
     * track, a periapsis, or a sphere of influence. The craft is taken to
     * have turned to where the pilot points it while it coasted.
     */
    if (coasting && !onPad && waiting && system) {
      if (burnFlown && !(await endBurn(t))) {
        if (await rewound()) continue;
        break;
      }
      if (!coast) {
        const seed = { t, body: body.name, pos, vel, until: t };
        coastSeeds.push(seed);
        coast = { seed };
      }
      if (wanted) {
        attitude = normalizeQuat(
          multiply(
            rotationBetween(rotate(attitude, forward), wanted),
            attitude,
          ),
        );
        rate = ZERO;
      }
      const due = Math.min(
        nextAsk,
        full ? nextSample : Number.POSITIVE_INFINITY,
        nextTrack,
        periapsisDue ?? Number.POSITIVE_INFINITY,
        t + Math.max(untilCondition, 1),
        maxTime,
        t + (turnEvery === undefined ? LONGEST_COAST : coastEvery),
      );
      const wantedEnd = Math.max(due, t + 1e-3);
      if (!flightPaths) {
        refused(NO_PROVIDER);
        if (await rewound()) continue;
        break;
      }
      const held = coast.path?.states.at(-1);
      if (!coast.path || !held || held.t <= t + PATH_END_SLACK) {
        /*
         * A coast that has outlived a path is asked on from that path's own
         * last point, the provider's, never from a state read between its
         * points. The craft rides each path to its end before the next is
         * asked, so the paths a coast is flown on are the same however often
         * the run stops along them to record.
         */
        const start =
          held && Math.abs(t - held.t) <= PATH_END_SLACK
            ? { t: held.t, body: body.name, pos: held.pos, vel: held.vel }
            : { t, body: body.name, pos, vel };
        /*
         * A path is asked as far as the pilot's next look, past which the
         * craft may burn. A coast that has outlived a path is asked twice as
         * far as the last, so a pilot that holds a long coast in short looks
         * costs the provider a request an hour of flight, not one a look.
         */
        const reach = Math.max(
          wantedEnd - start.t,
          Math.min(
            Math.max(nextAsk - start.t, 2 * (coast.asked ?? 0)),
            COAST_LOOK_AHEAD,
          ),
        );
        const ahead = coast.ahead?.[0];
        if (
          ahead &&
          Math.abs(ahead.t - start.t) <= PATH_END_SLACK &&
          (ahead.states.at(-1)?.t ?? start.t) >= wantedEnd - PATH_END_SLACK
        ) {
          coast.asked = (ahead.states.at(-1)?.t ?? start.t) - start.t;
          coast.path = ahead;
          coast.ahead = coast.ahead?.slice(1);
        } else {
          coast.asked = reach;
          /*
           * A coast on rails that keeps to its conic is the same conic however
           * far it is read, so the paths on past this one are asked with it from
           * the same state, in one request, over the stretches the coast would
           * ask them in one after another. They are kept only where this path is
           * analytic: a coast under physics is asked a stretch at a time, each
           * from where the last one ends.
           */
          const bounds =
            asksAhead && keepsToItsConic(system, body.name, start)
              ? boundsAhead(start.t, reach)
              : [];
          const [answer, along] = await Promise.all([
            flightPaths.coast(start, start.t + reach),
            bounds.length > 1
              ? flightPaths.coastAlong(start, bounds)
              : Promise.resolve([]),
          ]);
          if (answer.kind === "refused") {
            refused(answer.refusal);
            if (await rewound()) continue;
            break;
          }
          coast.path = answer.path;
          const given = along.indexOf(undefined);
          coast.ahead = answer.path.integrated
            ? []
            : (given < 0 ? along : along.slice(0, given)).filter(
                (path) => path !== undefined,
              );
          for (const path of coast.ahead) pathsAhead.add(path);
          if (answer.path.integrated || given === 0) asksAhead = false;
        }
      }
      const supplied = coast.path;
      const pathEnd = supplied.states.at(-1)?.t ?? t;
      if (pathEnd <= t + PATH_END_SLACK) {
        refused(`${orbitsBySentence()}'s path ends here.`);
        if (await rewound()) continue;
        break;
      }
      /* The step ends where the craft passes into or out of its body's shadow, so what depends on the light is stepped to exactly there. */
      const lightChange = models.any
        ? lastMomentBeforeLightChanges(
            system,
            body.name,
            supplied,
            t,
            wantedEnd,
          )
        : undefined;
      /* The step ends at a moment of the run's clock, which the craft is placed at exactly, so the moment it lands on does not depend on where the step began. */
      const endAt = Math.min(
        wantedEnd <= pathEnd + PATH_END_SLACK ? wantedEnd : pathEnd,
        lightChange === undefined
          ? Number.POSITIVE_INFINITY
          : Math.max(lightChange, t + LIGHT_STEP_LEAST),
      );
      const step = endAt - t;
      /* The craft rides the provider's path, and the last point stands for a step that lands on its end. */
      const ride = (at: number): State =>
        stateOnCoast(
          supplied,
          Math.min(at === step ? endAt : t + at, pathEnd),
        ) ?? { pos, vel };
      /*
       * A path on the conic of a craft that keeps to it never leaves its
       * body's sphere, meets the air or the ground, or passes into another
       * body's sphere, so none of those is looked for along it.
       */
      let clear = clearPaths.get(supplied);
      if (clear === undefined) {
        const first = supplied.states[0];
        clear =
          !supplied.integrated &&
          !supplied.about &&
          first !== undefined &&
          keepsToItsConic(system, body.name, first) &&
          periapsisRadius(first, body.mu) >
            body.radius + Math.max(depth, floor());
        clearPaths.set(supplied, clear);
      }
      const entering = clear
        ? body.name
        : sphereAt(system, body.name, ride(step), t + step);
      if (
        !supplied.about &&
        entering !== body.name &&
        system.body(entering)?.parent === body.name
      ) {
        const first = supplied.states[0];
        const read = await flightPaths.about(
          { t: first.t, body: body.name, pos: first.pos, vel: first.vel },
          pathEnd,
          entering,
        );
        if (read.kind === "refused") {
          refused(read.refusal);
          if (await rewound()) continue;
          break;
        }
        coast.path = {
          ...supplied,
          about: {
            body: entering,
            states: read.path.states,
            feelsBody: read.path.integrated === true,
          },
        };
      }
      const into = (coast.path ?? supplied).about;
      /*
       * With the same coast read about the body it falls towards, the craft
       * passes into that body's sphere where the provider's path about it
       * says, and the provider's positions decide it.
       */
      const intoCoast = into && {
        t: supplied.t,
        body: into.body,
        states: into.states,
      };
      const intoSoi = into ? system.body(into.body)?.soi : undefined;
      const intoAt = (at: number) =>
        intoCoast ? stateOnCoast(intoCoast, t + at) : undefined;
      const inside = (at: number) => {
        const s = intoAt(at);
        return (
          s !== undefined && intoSoi !== undefined && length(s.pos) < intoSoi
        );
      };
      const ownSoi = system.body(body.name)?.soi ?? Number.POSITIVE_INFINITY;
      /* The step ends where the craft first leaves the sphere of influence or meets the ground, if it does either within it. */
      const leaves = (at: number) =>
        intoCoast
          ? inside(at) || length(ride(at).pos) > ownSoi
          : sphereAt(system, body.name, ride(at), t + at) !== body.name;
      const lands = (at: number) =>
        length(ride(at).pos) <= body.radius + floor();
      /* In air by the test every pass makes of where it starts. */
      const inAirAt = (at: number) => {
        const there = ride(at);
        const altitude = geo(there.pos, t + at).altitude;
        if (!airKnown) return altitude < depth;
        return (
          airAt(body, altitude).density > 0 &&
          length(sub(there.vel, cross(spin, there.pos))) > 0.01
        );
      };
      /*
       * Where the craft first meets the air in this step, if it does. It comes
       * lowest at the step's end, or at a periapsis within it where it stops
       * falling, and falls all the way to that point, so if it is in air there
       * it entered at the one moment before it where `inAirAt` turns true.
       */
      const intoAir = (): number | undefined => {
        if (depth <= 0 || inAirAt(0)) return undefined;
        const rising = (at: number) => {
          const there = ride(at);
          return dot(there.pos, there.vel) > 0;
        };
        const lowest =
          !rising(0) && rising(step) ? firstMoment(rising, 0, step) : step;
        return inAirAt(lowest) ? firstMoment(inAirAt, 0, lowest) : undefined;
      };
      const leaving = !clear && leaves(step);
      const entersAir = clear || leaving ? undefined : intoAir();
      const dt = leaving
        ? firstTrue(leaves, step, 0.05)
        : entersAir !== undefined
          ? entersAir
          : !clear && lands(step)
            ? firstTrue(lands, step, 0.01)
            : step;
      const crossedInto = intoCoast && inside(dt) ? intoAt(dt) : undefined;
      const next = crossedInto ?? ride(dt);
      const entered = crossedInto
        ? (into?.body ?? body.name)
        : clear
          ? body.name
          : sphereAt(system, body.name, next, t + dt);
      pos = next.pos;
      vel = next.vel;
      turnOn(dt);
      t = dt === step ? endAt : t + dt;
      if (locked) locked = steadyFor(locked, here.altitude, dt);
      coast.seed.until = t;
      /* The moment the craft meets the air is sampled, and the samples in air run on from it. */
      if (entersAir !== undefined) {
        nextSample = t;
        nextTrack = t;
      }
      if (entered !== body.name) coast.seed.entered = entered;
      if (periapsisDue !== undefined && t >= periapsisDue - 1e-6)
        periapsisDue = undefined;
      if (entered !== body.name) {
        const left = body.name;
        if (crossedInto && intoCoast && into?.feelsBody) {
          /* Already about the body entered, on the provider's path, which the craft rides on from here. */
          coast = {
            seed: { t, body: entered, pos, vel, until: t },
            path: intoCoast,
          };
        } else {
          /* An analytic path about the body entered is the old conic seen from it, so it places the crossing and the provider is asked afresh from there. */
          coast = undefined;
          if (!crossedInto) {
            const moved = system.transform({ pos, vel }, left, entered, t);
            pos = moved.pos;
            vel = moved.vel;
          }
        }
        enter(entered);
        periapsisDue = undefined;
        approach = undefined;
        turns = undefined;
        const inward = system.body(entered)?.parent === left;
        encounters.push({
          t,
          kind: "encounter",
          text: inward ? `Enter ${entered} SOI` : `Leave ${left} SOI`,
        });
        /* Where the craft comes closest to the body entered: on the provider's path where it integrates one, however far that has to be read, and on the conic where its answer is one. */
        const closestApproach = async (): Promise<
          Omit<Arrival, "body"> | undefined
        > => {
          if (supplied.integrated) {
            const onPath = await flightPaths.closest(
              { t, body: entered, pos, vel },
              crossedInto && into?.feelsBody ? intoCoast : undefined,
            );
            return (
              onPath && {
                t: onPath.t,
                periapsis: onPath.radius - body.radius,
                speed: onPath.speed,
              }
            );
          }
          const toPe = timeToPeriapsis({ pos, vel }, body.mu);
          if (toPe === undefined) return undefined;
          const closest = periapsisRadius({ pos, vel }, body.mu);
          const energy = dot(vel, vel) / 2 - body.mu / length(pos);
          return {
            t: t + toPe,
            periapsis: closest - body.radius,
            speed: Math.sqrt(2 * energy + (2 * body.mu) / closest),
          };
        };
        const closest = inward ? await closestApproach() : undefined;
        if (closest) {
          periapsisDue = closest.t;
          arrival ??= { body: entered, ...closest };
        }
        if (inward && supplied.integrated)
          approach = closest ? { body: entered, ...closest } : "unknown";
        /* The pilot looks again on the far side, and the moment is sampled. */
        nextAsk = t;
        nextSample = t;
        nextTrack = t;
      }
      const after = geo(pos, t);
      if (after.altitude <= floor()) {
        outcome = {
          kind: "impact",
          t,
          latitude: after.latitude,
          longitude: after.longitude,
          speed: length(sub(vel, cross(spin, pos))),
          ...(body === home ? {} : { body: body.name }),
          ...limitAt(attitude, pos),
        };
        if (await rewound()) continue;
        break;
      }
      continue;
    }

    /* A step flown here, burning, in air or with the pilot looking, ends the coast under way. */
    coast = undefined;
    let dt = coasting ? Math.max(dtFlight, 0.5) : dtFlight;
    if (live.canopyOpening) dt = Math.min(dt, Math.max(dtFlight, CANOPY_STEP));
    /*
     * Drag goes with the square of the speed and is worked out at the speed the
     * step starts with. Held there through a step in which it takes off more
     * than twice the speed the craft has (a parachute opening fast), it sends
     * the craft back the other way faster than it came, and faster again at
     * every step. So a step is cut to the time in which drag changes the speed
     * by a small share of it. The floor only keeps a load without limit from
     * stopping the clock.
     */
    if (slowing * dt > STIFF_DRAG * airSpeed)
      dt = Math.max((STIFF_DRAG * airSpeed) / slowing, dt * SHORTEST_STEP);
    /*
     * A pilot reviewed later is shown every tick of a coast step, as a script
     * reads the craft every tick in the game, and the step ends at the tick it
     * asks for something else. A tick of a coast is its conic alone, so showing
     * it one costs little.
     */
    if (
      run.review &&
      looked &&
      coasting &&
      !onPad &&
      lastFelt === 0 &&
      nextAsk <= t &&
      !run.finished &&
      !run.error
    ) {
      /* The window its next answers are reviewed in opens at the next step, so nothing is shown before it. */
      if (!window && flownAhead > 0) dt = dtFlight;
      let place = { pos, vel };
      for (let tick = 1; tick * dtFlight < dt - PATH_END_SLACK; tick++) {
        place = fallFor(place.pos, place.vel, body.mu, dtFlight);
        const next = await answered(
          run.step(
            coastTick(looked, place, tick * dtFlight, t + tick * dtFlight),
          ),
        );
        if (!next) break;
        if (window) window.asks++;
        if (
          !asksForMore(next, command) &&
          !run.finished &&
          !run.error &&
          run.cannotFollow === undefined &&
          run.notPredicted === undefined
        )
          continue;
        dt = tick * dtFlight;
        midCoast = next;
        break;
      }
    }
    if (unreviewed) break;
    /* A burn in vacuum is gathered into windows for a provider to fly, and rides the path it flew when one was supplied. */
    const burningInVacuum = burns.length > 0 && !inAir && !!system;
    if (!burningInVacuum && burnFlown && !(await endBurn(t))) {
      if (await rewound()) continue;
      break;
    }
    if (burningInVacuum && !flightPaths) {
      refused(NO_PROVIDER);
      if (await rewound()) continue;
      break;
    }
    if (burningInVacuum && !burnFlown) {
      const seed = { t, body: body.name, pos, vel, until: t, windows: [] };
      burnSeeds.push(seed);
      burnFlown = { seed, stretch: BURN_WINDOW };
    }
    if (burnFlown) {
      burnFlown.window ??= {
        t,
        impulse: ZERO,
        span: 0,
        mass: mass.mass,
        pos,
        vel,
      };
      burnFlown.window.impulse = add(
        burnFlown.window.impulse,
        scale(pushedWorld, dt),
      );
      burnFlown.window.span += dt;
    }
    /* A coast holds the parts' temperatures where they were, as the run takes its long steps there. */
    if (heating && !coasting) {
      const heated = heating.step(
        givenParts(),
        live.tanks(),
        heatingAt(airVel, air, mach, up, here.altitude),
        dt,
      );
      for (const a of heated.ablated) live.drain(a.partId, a.resource, a.units);
      for (const p of heated.overheated)
        groundEvents.push({
          t,
          kind: "condition",
          text: `${p.title} overheats`,
          condition: "overheat",
          subject: p.title,
          critical: true,
          /* The game destroys a part past either limit, so this is a failure, not a caution. */
          tone: "no-go",
        });
    }
    live.consume(burns, dt);
    pushedSoFar = add(pushedSoFar, scale(felt, dt));
    offPathAt = t + dt;
    /* With nothing acting on the craft but gravity the step keeps to its conic, so a long coast taken a step at a time does not wander off it. */
    if (coasting && lastFelt === 0) {
      ({ pos, vel } = fallFor(pos, vel, body.mu, dt));
    } else {
      vel = add(vel, scale(add(felt, gravity), dt));
      pos = add(pos, scale(vel, dt));
    }
    if (burnFlown) {
      burnFlown.seed.until = t + dt;
      if (
        (burnFlown.window?.span ?? 0) >= BURN_WINDOW - 1e-9 &&
        !(await closeWindow(t + dt, live.massProperties().mass))
      ) {
        if (await rewound()) continue;
        break;
      }
    }
    if (dynamic && !coasting) {
      rate = advanceRate(
        rate,
        mass.inertia,
        invertSymmetric(mass.inertia),
        torque,
        dt,
      );
      attitude = integrateBodyRate(attitude, rate, dt);
    }
    if (!dynamic && wanted && !coasting) {
      attitude = normalizeQuat(
        multiply(rotationBetween(rotate(attitude, forward), wanted), attitude),
      );
      rate = ZERO;
    }
    if (coasting && !onPad) turnOn(dt);
    if (locked) locked = steadyFor(locked, here.altitude, dt);
    /* A craft holding a direction through a coast turns to it as it coasts, as it does in the game, at no more than a turn the plan allows for. */
    if (wanted && coasting && !onPad) {
      attitude = normalizeQuat(
        multiply(
          rotationBetween(
            rotate(attitude, forward),
            wanted,
            COAST_TURN_RATE * dt,
          ),
          attitude,
        ),
      );
      rate = ZERO;
    }
    t += dt;
    if (roll && !rolling)
      travelled +=
        Math.sqrt(Math.max(0, airSpeed ** 2 - verticalSpeed ** 2)) * dt;

    const after = geo(pos, t);
    if (
      after.altitude <= 0 ||
      (after.altitude <= floor() && dot(vel, pos) < 0)
    ) {
      outcome = {
        kind: "impact",
        t,
        latitude: after.latitude,
        longitude: after.longitude,
        speed: length(sub(vel, cross(spin, pos))),
        ...(body === home ? {} : { body: body.name }),
        ...limitAt(attitude, pos),
      };
      if (await rewound()) continue;
      break;
    }
  }

  /* The arrival's event is where the craft would pass its periapsis on the path it came in on, if the run got that far. The Timeline leaves it unmarked: entering the sphere is the change it marks. */
  const impacted = outcome?.kind === "impact";
  if (outcome?.kind === "impact" && outcome.body === undefined)
    for (const within of runsWithin(run)) {
      const landed = (within as Partial<HearsTouchdown>).touchedDown?.(
        outcome.t,
        outcome.speed,
        outcome.touchdownLimit,
      );
      if (landed !== undefined) underParachutes.add(landed);
    }
  if (impacted) burnFlown = undefined;
  if (!impacted && burnFlown) await endBurn(t);
  if (arrival && arrival.t <= t)
    encounters.push({
      t: arrival.t,
      kind: "encounter",
      text: `${arrival.body} periapsis`,
      height: arrival.periapsis,
      passing: true,
    });
  const willNotRotate =
    !!roll &&
    outcome?.kind === "off-runway" &&
    !tailStruck &&
    maxPitchUp < ROTATED * DEG &&
    fastFor >= NOT_ROTATING;
  const end = geo(pos, t);
  if (track.at(-1)?.t !== t) track.push(point(t, end));
  /* The moment the craft meets the ground is sampled, as it is on the track: the sample before it can be seconds, and hundreds of metres, short of there. */
  const before = samples.at(-1);
  const endOrbit = orbitOf(pos, vel, body.mu, body.radius, t);
  if (outcome?.kind === "impact" && before && before.t < t) {
    const moving = sub(vel, cross(spin, pos));
    const speed = length(moving);
    const air = warmed(airAt(body, end.altitude), temperatureScale);
    const mass = live.massProperties();
    samples.push({
      ...before,
      t,
      body: body.name,
      state: {
        position: [pos[0], pos[1], pos[2]],
        velocity: [vel[0], vel[1], vel[2]],
      },
      flight: {
        ...before.flight,
        latitude: end.latitude,
        longitude: end.longitude,
        altitudeAsl: end.altitude,
        verticalSpeed: dot(moving, frameAt(pos).up),
        surfaceSpeed: speed,
        orbitalSpeed: length(vel),
        dynamicPressureKPa: 0.0005 * air.density * speed * speed,
        mach: air.soundSpeed > 0 ? speed / air.soundSpeed : 0,
        atmDensity: air.density,
        atmosphericTemperature:
          air.temperature > 0 ? air.temperature : undefined,
      },
      orbit: {
        sma: endOrbit.sma,
        ecc: endOrbit.ecc,
        inc: endOrbit.inc,
        lan: endOrbit.lan,
        argPe: endOrbit.argPe,
        meanAnomalyAtEpoch: endOrbit.meanAnomalyAtEpoch,
        timeToAp: endOrbit.timeToApoapsis,
        timeToPe: endOrbit.timeToPeriapsis,
        apoapsis: endOrbit.apoapsis,
        periapsis: endOrbit.periapsis,
        mu: body.mu,
      },
      propulsion: {
        ...before.propulsion,
        totalMass: mass.mass,
        dryMass: mass.dryMass,
      },
      resources: live.resourceTotals(),
      tanks: live.tanks(),
    });
  }
  let attitudeHeldFrom: number | undefined;
  let coastEnd: CoastEnd = "none";
  let coastedTo = t;
  if (models.any) {
    const closed = endOrbit.ecc < 1 && endOrbit.sma > 0;
    const period = closed
      ? 2 * Math.PI * Math.sqrt(endOrbit.sma ** 3 / body.mu)
      : 3_600;
    let until = t;
    /*
     * The models run on past the end of the flight as an event-driven coast: a
     * craft in orbit along that orbit with the attitude it had, a craft held on
     * the ground where it is. Between the moments something changes what they
     * run at (a store empties or fills, a condition begins, a consequence's
     * delay runs out) every rate is constant, so the coast goes from one to
     * the next in a single step. It ends where a failure arrives, where
     * nothing is left to change, or where it cannot say any more, and what lies
     * past that is not stated.
     */
    const reach = system?.reach() ?? Number.POSITIVE_INFINITY;
    /* A flight that was refused, ended in error or stopped being predicted is not carried on: nothing past its end is a flight the plan means. */
    const stopped =
      run.error !== undefined ||
      error !== undefined ||
      refusal !== undefined ||
      notPredicted !== undefined;
    const onGround =
      full &&
      onPad &&
      !stopped &&
      (outcome?.kind === "flying" || outcome?.kind === "resting");
    const inOrbitNow = full && !stopped && outcome?.kind === "orbit" && closed;
    /* Where the sun is is asked of the system only where a rate follows it; a provider that does not say stops the coast there. */
    let skyRefused = false;
    let placeDependent = false;
    /* False from where the resources that follow the light have been left not known: nothing past it needs the star. */
    let skyKnown = true;
    const starAt = (state: State, at: number, ground: boolean) => {
      const follows = ground ? models.varyingOnTheGround : placeDependent;
      if (!follows || !skyKnown) return lastModelStep?.star;
      try {
        return system?.star(body.name, state.pos, at);
      } catch (e) {
        if (!(e instanceof PathRefused)) throw e;
        skyRefused = true;
        return undefined;
      }
    };
    /* A craft still turning at the end of the flight, or one SAS holds steady, turns on past it. The coast's steps are asked for in order but for a few looks at the moment it starts from. */
    let turned = { t, attitude, rate };
    const heldSteady = (command as ScriptSteered).steady === true;
    const attitudeAt = (at: number, altitude: number, ground: boolean) => {
      if ((!adrift && !heldSteady) || ground) return attitude;
      const from = at >= turned.t ? turned : { t, attitude, rate };
      const over = at - from.t;
      const next = heldSteady
        ? { attitude: steadyFor(from.attitude, altitude, over), rate: ZERO }
        : turnFreely(
            from.attitude,
            from.rate,
            live.massProperties().inertia,
            over,
          );
      turned = { t: at, ...next };
      return turned.attitude;
    };
    const coastStep = (
      at: number,
      state: State,
      ground: boolean,
    ): ModelStep => ({
      ...(ground && lastModelStep ? lastModelStep : {}),
      /* The link is not swept past the end of the flight, so what follows it is not known from here. */
      linkRate: undefined,
      t: at,
      body: body.name,
      altitude: length(state.pos) - body.radius,
      ...placeFacts(geo(state.pos, at)),
      star: starAt(state, at, ground),
      attitude: attitudeAt(at, length(state.pos) - body.radius, ground),
      steering: 0,
      onPad: ground,
      clamped: false,
      landed: ground,
      zeroG: !ground && !(depth > length(state.pos) - body.radius),
      breathable: breathableIn(
        body,
        airAt(body, length(state.pos) - body.radius),
      ),
      felt: 0,
      onRails: !ground,
      up: normalize(state.pos),
      bodyRadius: body.radius,
      burnAcceleration: 0,
      pushed: ZERO,
      lag: ground ? ZERO : freeFallPerturbation(state.pos, state.vel, body.mu),
      rate: ZERO,
      mass: massNow,
      atmosphereDepth: depth,
      airSpeed: length(sub(state.vel, cross(spin, state.pos))),
      verticalSpeed: dot(state.vel, normalize(state.pos)),
      dynamicPressure: 0,
      staticPressure: 0,
      density: 0,
      orbit: (() => {
        const o = orbitOf(state.pos, state.vel, body.mu, body.radius, at);
        return {
          inclination: o.inc,
          eccentricity: o.ecc,
          argumentOfPeriapsis: o.argPe,
        };
      })(),
    });
    /*
     * Carries the models on from event to event with no place asked for: the
     * craft held where it is, turning with the body when it is on the ground.
     */
    let place = pos;
    const runOn = (ground: boolean) => {
      let events = 0;
      coastEnd = "events";
      while (!models.failed && events++ < MAX_COAST_EVENTS) {
        const here = ground
          ? { pos: place, vel: cross(spin, place) }
          : { pos, vel };
        const hop = Math.max(
          models.untilNextCondition(live, coastStep(until, here, ground)),
          MIN_COAST_HOP,
        );
        if (!Number.isFinite(hop)) {
          coastEnd = "steady";
          break;
        }
        if (ground) {
          const turn = spinRate * hop;
          place = [
            place[0] * Math.cos(turn) - place[1] * Math.sin(turn),
            place[0] * Math.sin(turn) + place[1] * Math.cos(turn),
            place[2],
          ];
        }
        const there = ground
          ? { pos: place, vel: cross(spin, place) }
          : { pos, vel };
        /* A craft on the ground stays where the body carries it. One held on its orbit with no path asked for is not placed. */
        models.advance(
          live,
          sourcedOver(coastStep(until + hop, there, ground), hop, ground),
          hop,
          true,
        );
        until += hop;
      }
      if (models.failed) coastEnd = "failed";
    };
    /*
     * Where a place-following coast can go no further, what follows the light is
     * left not known from there and the rest goes on without the place.
     */
    const handOn = (ground: boolean, differs: boolean) => {
      const following = models.followingPlace(differs, {
        body: body.name,
        landed: ground,
      });
      if (following.length === 0 || models.failed) {
        coastEnd = models.failed ? "failed" : "horizon";
        return;
      }
      models.forget(following, until);
      skyKnown = false;
      runOn(ground);
    };
    if (inOrbitNow) {
      attitudeHeldFrom = t;
      models.advance(
        live,
        coastStep(t, { pos, vel }, false),
        t - modelledTo,
        true,
      );
      /* A rate follows the place where it follows the light, or where the rates differ between the orbit's lowest and highest points and here. */
      const upright = normalize(pos);
      const turnHeight = (apsis: Apsis): number | undefined => {
        const turn = turns?.[apsis];
        if (!turn) return undefined;
        if (turn.radius !== null && Number.isFinite(turn.radius))
          return turn.radius - body.radius;
        /* A path that leaves the body with no turn is taken up to the edge of its sphere, and one that does not say no further than the craft. */
        const edge =
          turn.radius === null || apsis === "periapsis"
            ? undefined
            : system?.body(body.name)?.soi;
        return (edge ?? length(pos)) - body.radius;
      };
      const heldAt = (height: number) =>
        coastStep(t, { pos: scale(upright, body.radius + height), vel }, false);
      await readTurns({ t, body: body.name, pos, vel }, APSIDES);
      const reaches: Record<Apsis, number> = {
        periapsis: turnHeight("periapsis") ?? endOrbit.periapsis,
        apoapsis: turnHeight("apoapsis") ?? endOrbit.apoapsis,
      };
      const differs = models.differsAcross(live, [
        coastStep(t, { pos, vel }, false),
        heldAt(reaches.periapsis),
        heldAt(reaches.apoapsis),
      ]);
      placeDependent = models.followsLight || differs;
      if (!placeDependent) {
        runOn(false);
      } else {
        /* A rate follows the craft's light or place: it goes along the path the provider answers, as far as that path is stated, a step at a time. */
        const horizon = t + Math.min(COAST_HORIZON, COAST_ORBITS * period);
        const ahead = await flightPaths?.coast(
          { t, body: body.name, pos, vel },
          horizon,
        );
        if (ahead?.kind === "refused") {
          refusal ??= ahead.refusal;
          error ??= ahead.refusal;
        }
        const path = ahead?.kind === "path" ? ahead.path : undefined;
        coastEnd = "horizon";
        for (until = t; path && until < horizon && !models.failed; ) {
          if (models.quiet) {
            coastEnd = "steady";
            break;
          }
          const next = Math.min(until + RESOURCE_COAST_STEP, horizon, reach);
          if (next <= until) break;
          const there = stateOnCoast(path, next);
          if (!there) break;
          const step = coastStep(next, there, false);
          if (skyRefused) break;
          models.advance(
            live,
            sourcedOver(step, next - until, true),
            next - until,
            true,
          );
          until = next;
        }
        if (models.failed) coastEnd = "failed";
        if (!models.failed && coastEnd === "horizon") handOn(false, differs);
      }
    }
    if (!inOrbitNow && onGround) {
      models.advance(
        live,
        coastStep(t, { pos, vel }, true),
        t - modelledTo,
        true,
      );
      const sunMoves = models.varyingOnTheGround || models.followsLight;
      if (!sunMoves) runOn(true);
      else {
        /* A rate that follows the sun is stated only as far as the provider's tables of the bodies reach. */
        coastEnd = "events";
        let events = 0;
        while (!models.failed && events++ < MAX_COAST_EVENTS) {
          const here = coastStep(
            until,
            { pos: place, vel: cross(spin, place) },
            true,
          );
          if (skyRefused) {
            coastEnd = "horizon";
            break;
          }
          const hop = Math.min(
            Math.max(models.untilNextCondition(live, here), MIN_COAST_HOP),
            RESOURCE_COAST_STEP,
          );
          if (!Number.isFinite(hop)) {
            coastEnd = "steady";
            break;
          }
          if (until + hop > reach || until - t >= COAST_HORIZON) {
            coastEnd = "horizon";
            break;
          }
          const turn = spinRate * hop;
          place = [
            place[0] * Math.cos(turn) - place[1] * Math.sin(turn),
            place[0] * Math.sin(turn) + place[1] * Math.cos(turn),
            place[2],
          ];
          const next = coastStep(
            until + hop,
            { pos: place, vel: cross(spin, place) },
            true,
          );
          if (skyRefused) {
            coastEnd = "horizon";
            break;
          }
          models.advance(live, sourcedOver(next, hop, true), hop, true);
          until += hop;
        }
        if (models.failed) coastEnd = "failed";
        if (!models.failed && coastEnd === "horizon") handOn(true, false);
      }
    }
    coastedTo = until;
    models.closeBands(until);
  }

  noteReached(true);
  const orbitBeforeOf = async (
    id: string,
  ): Promise<{ orbitBefore?: StepOrbit }> => {
    const start = (run as ReportsBurnStarts).burnStarts?.get(id);
    const about = start && system?.body(start.body);
    if (!start || !about) return {};
    const { t: at, body: name, pos: place, vel: velocity } = start;
    const orbit = orbitOf(place, velocity, about.mu, about.radius, at);
    const { timeToApoapsis, timeToPeriapsis, ...elements } = orbit;
    const from = { t: at, body: name, pos: place, vel: velocity };
    const path =
      timeToApoapsis === undefined
        ? "conic"
        : await flightPaths?.turns(from, APSIDES);
    const after = (apsis: Apsis, onOrbit: number | undefined) => {
      const turn = path === "conic" ? undefined : path?.[apsis]?.t;
      if (turn === undefined) return onOrbit;
      return turn === null ? undefined : turn - at;
    };
    return {
      orbitBefore: {
        t: at,
        body: name,
        orbit: {
          ...elements,
          timeToAp: after("apoapsis", timeToApoapsis),
          timeToPe: after("periapsis", timeToPeriapsis),
          mu: about.mu,
        },
      },
    };
  };
  const orbitsBefore = new Map(
    await Promise.all(
      plan.steps.map(async ({ id }) => [id, await orbitBeforeOf(id)] as const),
    ),
  );
  const declined = declinedCorrectionOf(run);
  const transferBurn = transferBurnOf(run);
  /* The air is that of the body the run ends at, which is the one the craft comes down through. */
  const chuteSafe = chuteSafeSpeeds(
    unopened.filter((c) => live.holds(c.partId)).map((c) => c.rule),
    body,
    temperatureScale,
  );
  const peakHeat = peakHeatOf(samples, input.craft.parts);
  return {
    run: 0,
    weight: 0,
    draws: {},
    track,
    samples,
    stages,
    ...(parachutes.length > 0 ? { parachutes } : {}),
    ...(chuteSafe ? { chuteSafe } : {}),
    ...(peakHeat ? { peakHeat } : {}),
    apex,
    outcome: scriptStillRunning(
      outcome ??
        (flying?.resting && onPad
          ? { kind: "resting", t }
          : {
              kind: "flying",
              t,
              ...(t >= maxTime ? { timeCapped: true } : {}),
            }),
      error === undefined &&
        (run as Partial<LeftToScript>).heldOnScript !== undefined,
    ),
    steps: plan.steps.map((step, i) => {
      /* A step flown while a model takes the craft's controls away is not met: the flight did not do what the plan asked of it. A launch is the exception: it asks for a height, which an unsteered craft under thrust still reaches, and the steps after it carry what needs steering. */
      const [before] = plan.steps
        .slice(0, i)
        .filter((s) => s.kind !== ACTION_GROUP_KIND)
        .slice(-1);
      const began = before === undefined ? 0 : run.reached.get(before.id);
      const ended = run.reached.get(step.id);
      const lost =
        step.kind !== "launch" &&
        began !== undefined &&
        models.controlBands.some(
          (band) =>
            band.from >= began && (ended === undefined || band.from < ended),
        );
      const restsOn = models
        .unknown()
        .filter(
          (u) =>
            models.flightReads(u.resource) &&
            (ended === undefined || u.from <= ended),
        )
        .map((u) => u.resource);
      const unsure =
        restsOn.length > 0 ||
        run.events.some((e) => e.step === step.id && e.unknown) ||
        (notPredicted !== undefined && ended === undefined);
      return {
        stepId: step.id,
        covered: run.covers.has(step.id),
        ...(unsure ? { unknown: true } : {}),
        ...(restsOn.length > 0 ? { restsOn } : {}),
        reachedAt: lost ? undefined : ended,
        ...orbitsBefore.get(step.id),
        ...(dvLeftAt.has(step.id)
          ? { dvLeft: dvLeftAt.get(step.id), dvUsed: dvUsedAt.get(step.id) }
          : {}),
        ...(dvDroppedAt.has(step.id)
          ? { dvDropped: dvDroppedAt.get(step.id) }
          : {}),
        ...(dvSwitchedAt.has(step.id)
          ? { dvSwitched: dvSwitchedAt.get(step.id) }
          : {}),
      };
    }),
    events: [
      ...run.events,
      ...encounters,
      ...models.events,
      ...groundEvents,
      ...(willNotRotate
        ? [{ t, kind: "condition" as const, text: "Nose won't lift" }]
        : []),
    ].sort((a, b) => a.t - b.t),
    ...(arrival ? { arrival } : {}),
    ...(declined ? { declinedCorrection: declined } : {}),
    ...(transferBurn ? { transferBurn } : {}),
    ...(models.series.length > 0 ? { resources: [...models.series] } : {}),
    ...(models.controlBands.length > 0
      ? { controlBands: models.controlBands }
      : {}),
    ...(models.devices.any ? { devices: models.deviceRuns(t) } : {}),
    ...(models.unknown().length > 0 ? { unknown: models.unknown() } : {}),
    ...(attitudeHeldFrom !== undefined ? { attitudeHeldFrom } : {}),
    ...(models.any ? { coast: { to: coastedTo, end: coastEnd } } : {}),
    ...(refusal !== undefined ? { refused: refusal } : {}),
    ...(notPredicted !== undefined ? { notPredicted } : {}),
    ...(coastSeeds.length > 0 ? { coasts: coastSeeds } : {}),
    ...(burnSeeds.length > 0 ? { burns: burnSeeds } : {}),
    departedAt,
    maxAngleOfAttack,
    error,
    ...(roll && runway
      ? {
          takeoff: {
            liftOffAt: liftedAt,
            distance: along,
            liftOffSpeed: liftedSpeed,
            runwayLeft: Math.max(0, runway.length - along),
            rotated: maxPitchUp >= ROTATED * DEG,
            willNotRotate,
            profile,
            tailStrike: tailStruck,
          } satisfies Takeoff,
        }
      : {}),
  };
}
