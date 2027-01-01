import { liveRunWithheld } from "./live-run-withheld";
import { bumpReckonerGeneration } from "./reckoner-generation";

/**
 * The craft's state at one instant of a live run: height above sea level,
 * speed relative to the centre of the body, and the orbit's elements as the
 * run holds them there, about the body whose game number is
 * `referenceBodyIndex`. Returned by {@link LiveRun.stateAt}.
 *
 * @category Reckoners
 */
export interface LiveRunState {
  /** Metres. */
  altitudeAsl: number;
  /** Metres a second. */
  orbitalSpeed: number;
  referenceBodyIndex: number;
  /** Metres. */
  sma: number;
  ecc: number;
  /** Degrees. */
  inc: number;
  /** Degrees. */
  lan: number;
  /** Degrees. */
  argPe: number;
  /** Radians at the state's own instant. */
  meanAnomalyAtEpoch: number;
  /** The gravitational parameter of the body, in m³/s². */
  mu: number;
  /** Metres, relative to the body's centre on the game's non-rotating axes. Absent where the run states no place for the body. */
  position?: readonly [number, number, number];
  /** Metres a second, on the same axes. */
  velocity?: readonly [number, number, number];
}

/**
 * Where the run's target is relative to the craft at one instant, in the
 * craft's orbit frame: `x` radial (up from the body), `y` along-track, `z`
 * normal to the orbit. Returned by {@link LiveRun.targetAt}.
 *
 * @category Reckoners
 */
export interface LiveRunTarget {
  /** The target's id as `vessel.target` names it: a craft's guid, or the body's number as text. */
  id: string;
  /** Metres. */
  orbitRelativePosition: readonly [number, number, number];
  /** Metres a second. */
  orbitRelativeVelocity: readonly [number, number, number];
  /** Metres, in the game's scene axes as `vessel.target` lays them out. Absent where the run cannot state the scene axes. */
  relativePosition?: readonly [number, number, number];
  /** Metres a second, in the same axes. */
  relativeVelocity?: readonly [number, number, number];
  /** True when the scene axes stand still over the run, so a direction fixed in them stays fixed. Absent where they turn with the body. */
  sceneStill?: true;
}

/**
 * What the live run states of the signal delay at one instant: the one-way
 * delay along the route home, that no route home is open, or that the route
 * cannot be placed, with the reason as one sentence. Returned by
 * {@link LiveRun.delayAt}.
 *
 * @category Reckoners
 */
export type LiveRunDelay =
  | {
      /** Seconds: the length of the route home, as the signal travels it, over the speed signals travel at. */
      oneWaySeconds: number;
      /** The ids of the nodes the route runs through, in order from the craft to the ground station, in the `commandCentre.roster` vocabulary. */
      route: readonly string[];
      /** What the figure takes for granted that the game may not bear out, one sentence each. */
      gaps: readonly string[];
    }
  | {
      /** True when no link home is open at this instant, which is a finding about the network and not a figure that is not known. */
      noRoute: true;
    }
  | {
      /** Why the delay is not known at this instant, as one sentence. */
      notKnown: string;
    };

/** The figures of a live run that are one number at an instant, by the name the run's readers know each by. */
export const LIVE_RUN_FIGURES = [
  "latitude",
  "longitude",
  "verticalSpeed",
  "surfaceSpeed",
  "gForce",
  "dynamicPressureKPa",
  "mach",
  "atmDensity",
  "atmosphericTemperature",
  "timeToAp",
  "timeToPe",
  "totalMass",
  "dryMass",
  "currentThrust",
  "availableThrust",
  "massFlow",
  "throttle",
  "pitchInput",
  "yawInput",
  "rollInput",
  "heading",
  "pitch",
  "angleOfAttack",
  "currentStage",
  "partCount",
  "stageCount",
  "totalDvVac",
  "totalDvActual",
  "maxSkinTempRatio",
  "maxInternalTempRatio",
  "heatShieldTemp",
  "heatShieldFlux",
] as const;

/** One figure of {@link LIVE_RUN_FIGURES}. */
export type LiveRunFigure = (typeof LIVE_RUN_FIGURES)[number];

/** The figures a run states as `null` where the craft has none: no apsis ahead, or no movement through the air. */
type NullableFigure = "timeToAp" | "timeToPe" | "angleOfAttack";

/**
 * What a live run holds of the craft at one instant beside its state: where it
 * is over the ground, how it moves through the air, its mass and thrust, what
 * its controls are held at, where it points, its resources and the Δv left in
 * each stage. A figure the run does not hold at the instant is absent.
 * Returned by {@link LiveRun.figuresAt}.
 *
 * Degrees for `latitude`, `longitude`, `heading`, `pitch` and
 * `angleOfAttack`; metres a second for the speeds; kilopascals for
 * `dynamicPressureKPa`; kilograms a cubic metre for `atmDensity`; kelvin for
 * `atmosphericTemperature`, `heatShieldTemp`; kilowatts for
 * `heatShieldFlux`; seconds for `timeToAp` and `timeToPe`; tonnes
 * for the masses and tonnes a second for `massFlow`; kilonewtons for the
 * thrusts; metres a second for the Δv totals.
 *
 * @category Reckoners
 */
export type LiveRunFigures = {
  readonly [Figure in Exclude<LiveRunFigure, NullableFigure>]?: number;
} & {
  readonly [Figure in NullableFigure]?: number | null;
} & {
  /** Units of each resource on the craft and how many it could hold, by resource name. A resource whose amount the run does not know is left out. */
  readonly resources?: Readonly<
    Record<string, { current: number; max: number }>
  >;
  /** One entry per stage still to burn, each holding the figures of a `dv.stages` entry by field name. */
  readonly dvStages?: readonly Readonly<Record<string, unknown>>[];
  /** Metres the craft is above the ground under it, or above the sea where it is over one. Held only by a run that was given the ground along its track. */
  readonly altitudeTerrain?: number;
};

/**
 * How a live run ends, where it ends at something the craft does: it comes
 * down, with when, where and how fast, or it is left on an orbit, with the
 * orbit's apsides and inclination. Returned as {@link LiveRun.outcome}.
 *
 * @category Reckoners
 */
export type LiveRunOutcome =
  | {
      kind: "impact";
      /** Game time, in seconds. */
      ut: number;
      /** Degrees. */
      latitude: number;
      longitude: number;
      /** Metres a second over the ground. */
      speed: number;
      /** The index in `trackingStation.bodies` of the body the craft comes down on, where the game lists it. */
      bodyIndex?: number;
      /** Metres a second the craft survives touching down at, where the game states it. */
      touchdownLimit?: number;
    }
  | {
      kind: "orbit";
      ut: number;
      bodyIndex?: number;
      /** Metres above the body's datum, or `null` for a path that does not close. */
      apoapsis: number | null;
      periapsis: number;
      /** Degrees. */
      inclination: number;
    };

/**
 * One thing a live run predicts happens to the craft: a stage firing, a
 * parachute opening, the highest point of the flight, or a resource whose
 * amount stops being known. Returned in {@link LiveRun.events}.
 *
 * @category Reckoners
 */
export interface LiveRunEvent {
  kind:
    | "stage"
    | "parachute"
    | "apex"
    | "resource-unknown"
    | "resource-full"
    | "resource-empty"
    | "environment"
    | "condition";
  /** Game time, in seconds. */
  ut: number;
  /** The stage fired, for a stage. */
  stage?: number;
  /** Metres above sea level, for the highest point. */
  altitude?: number;
  /** The resource's name, for a resource whose amount stops being known or reaches all the craft can hold or none. */
  resource?: string;
  /** The model's id and kind for something around the craft that it places at a known time, for an environment event. */
  environment?: { id: string; kind: string };
  /** What the craft gains or loses, in the words a prediction model gave it, such as "Out of power", for a condition. */
  text?: string;
  /** The id a prediction model gave the condition that begins, such as `out-of-power`. Absent for a condition that ends. */
  condition?: string;
  /** What the condition is about, for one about a single thing on the craft: its name as the game gives it, such as the title of the part that overheats. */
  subject?: string;
  /** How far the parachute opens, for a parachute: part way, or fully. Absent where the run does not say. */
  opening?: "semi-deployed" | "deployed";
  /** The most the air loads the craft by from this opening until the next one or the ground, in g, for a parachute. Absent where the run does not say. */
  peakLoad?: number;
}

/**
 * The moment of a live run a part of the craft comes nearest the temperature
 * it survives. Returned by {@link LiveRun.peakHeat}.
 *
 * @category Reckoners
 */
export interface LiveRunPeakHeat {
  /** Game time, in seconds. */
  ut: number;
  /** The part, by the id `vessel.parts` lists it under. */
  partId: string;
  /** The part's title, as the game gives it. */
  title: string;
  /** Kelvin: the temperature of its skin or its insides, whichever is nearer its own limit. */
  temperature: number;
  /** The share of that limit it reaches, above 1 for a part past it. */
  share: number;
}

/**
 * The greatest speed every parachute still closed is safe to open at, at one
 * height. Returned by {@link LiveRun.chuteSafe}.
 *
 * @category Reckoners
 */
export interface LiveRunChuteSafe {
  /** Metres above sea level. */
  altitude: number;
  /** Metres a second through the air. */
  speed: number;
}

/**
 * The most each modelled figure of a live run has differed from the readings
 * that came in at a lead time of the run's age or less, in the figure's own
 * unit. A figure with no measurement at that lead is left out, never zero.
 * Returned by {@link LiveRun.bandAt}.
 *
 * @category Reckoners
 */
export interface LiveRunSpread {
  altitudeAsl?: number;
  orbitalSpeed?: number;
  meanAnomalyAtEpoch?: number;
  /** Metres: how far the target's modelled position has been from where it was read. */
  orbitRelativePosition?: number;
  /** Metres a second. */
  orbitRelativeVelocity?: number;
  /** The amount of a published field, in the field's unit: how far the run's store has been from what was read, by `published:<topic>:<field>`. */
  [published: `published:${string}`]: number | undefined;
}

/**
 * A simulation of the craft flown forward from its latest readings with its
 * controls held as they are and the commands already sent applied when they
 * arrive, and nothing planned. The reckoning of `vessel.flight` and
 * `vessel.orbit` reads its modelled values from the one that stands.
 *
 * @category Reckoners
 */
export interface LiveRun {
  /**
   * Why no run could be flown from the readings, as one sentence, when none
   * could. A run with a reason has no state at any instant, and its figures
   * are not known.
   */
  readonly notKnown?: string;
  /** The instant of the readings the run was flown from, as UT. */
  readonly startUt: number;
  /** The last instant the run covers, as UT. */
  readonly endUt: number;
  /** Why the run ends at `endUt`, as one sentence. */
  readonly endReason: string;
  /** True when the run ended for want of the time asked of it, so a run flown from newer readings goes further. Absent when it ended at an event of the flight. */
  readonly endsForWantOfTime?: boolean;
  /**
   * What the run takes for granted that the game may not bear out, one
   * sentence each, such as the ground being taken as the height below the
   * craft now.
   */
  readonly gaps: readonly string[];
  /** The craft's state at `ut`, or `undefined` outside the span the run covers. */
  stateAt(ut: number): LiveRunState | undefined;
  /**
   * The run's other figures of the craft at `ut`, or `undefined` where the
   * run carries none or does not cover that instant.
   */
  figuresAt?(ut: number): LiveRunFigures | undefined;
  /** How the run ends, where it ends at the craft coming down or being left on an orbit. Absent while the craft is still flying at the end, or at rest. */
  readonly outcome?: LiveRunOutcome;
  /** What the run predicts happens to the craft, in the order it happens. Absent where the run carries none. */
  readonly events?: readonly LiveRunEvent[];
  /**
   * The moment a part comes nearest the temperature it survives, over the
   * whole run. Absent where the run carries no temperatures.
   */
  readonly peakHeat?: LiveRunPeakHeat;
  /**
   * The greatest speed every parachute still closed when the run begins is safe
   * to open at, height by height up through the air the run comes down in,
   * lowest first. Absent for a craft with no parachute left to open, and where
   * the game does not say what holds one of them shut.
   */
  readonly chuteSafe?: readonly LiveRunChuteSafe[];
  /**
   * The amount a store the prediction models keep, such as the science a lab
   * holds, has at `ut`, or `undefined` where the run holds no such store or
   * does not cover that instant.
   */
  storeAt?(ut: number, resource: string): number | undefined;
  /** What the run has measured of its own error at `ut`, or `undefined` before it has measured any. */
  spreadAt(ut: number): LiveRunSpread | undefined;
  /**
   * The run's target relative to the craft at `ut`, or `undefined` where the
   * run has no target or none at that instant.
   */
  targetAt?(ut: number): LiveRunTarget | undefined;
  /** Why the run states no target figures when a target is set, as one sentence. Absent when it states them or no target is set. */
  readonly targetNotKnown?: string;
  /** Why the run's scene-axes target figures end before the run does, as one sentence, when they do. The orbit-frame figures go on. */
  readonly targetEndReason?: string;
  /**
   * The signal delay along the route home at `ut`, or `undefined` where the
   * run has no delay column or does not cover that instant.
   */
  delayAt?(ut: number): LiveRunDelay | undefined;
}

/** The name of the store holding the data a science lab has to process, by the lab's part. */
export const labDataStore = (partId: string) => `science.lab.data.${partId}`;

/** The name of the store holding the science a lab has made, by the lab's part. */
export const labScienceStore = (partId: string) =>
  `science.lab.science.${partId}`;

/** What a reckoning declined for want of a live run names as its input. */
export const LIVE_RUN_INPUT = "@liveRun";

let current: LiveRun | undefined;
let generation = 0;

/**
 * Gives the store the live run its reckoning of `vessel.flight` and
 * `vessel.orbit` reads, or takes it away with `undefined`, which leaves both
 * Topics' modelled values not known. Called by the controller that flies it.
 *
 * @category Reckoners
 */
export function setLiveRun(run: LiveRun | undefined): void {
  current = run;
  generation++;
  bumpReckonerGeneration();
  for (const listen of [...changeListeners]) listen();
}

const changeListeners = new Set<() => void>();

/** Has `listen` called each time a live run is given or taken away, until the returned function is called. */
export function onLiveRunChange(listen: () => void): () => void {
  changeListeners.add(listen);
  return () => {
    changeListeners.delete(listen);
  };
}

/** The live run that stands, or `undefined` when none has been flown from the readings yet. */
export function liveRunNow(): LiveRun | undefined {
  return current;
}

/** Counts each live run given or taken away, so a reading built against an earlier one is built again. */
export function liveRunGeneration(): number {
  return generation;
}

let askedPast: ((ut: number) => void) | undefined;

/**
 * Has `listen` called with the instant asked each time a reading wants a
 * modelled value past where the live run ends, until the returned function is
 * called. Used by the controller that flies the run, to know the run is spent.
 *
 * @category Reckoners
 */
export function onLiveRunAskedPast(listen: (ut: number) => void): () => void {
  askedPast = listen;
  return () => {
    if (askedPast === listen) askedPast = undefined;
  };
}

/** Tells the controller a reading asked for a value past the end of the live run. */
export function noteLiveRunAskedPast(ut: number): void {
  if (spanRun !== undefined) return;
  askedPast?.(ut);
}

/** The run a span between two recorded samples is read from, while {@link withSpanRun} reads it. */
let spanRun: LiveRun | undefined;

/**
 * Runs `read` with every modelled value taken from `run` in place of the live
 * run, and returns what it returns. Used by the store to read the span between
 * two recorded samples off the run flown across it. Nothing read inside tells
 * the controller the live run is read or spent.
 */
export function withSpanRun<Answer>(run: LiveRun, read: () => Answer): Answer {
  const outer = spanRun;
  spanRun = run;
  try {
    return read();
  } finally {
    spanRun = outer;
  }
}

let read: (() => void) | undefined;

/**
 * Has `listen` called each time a reading takes a modelled value from the live
 * run, or finds none to take, until the returned function is called. Used by
 * the controller that flies the run, to fly it only while something reads it.
 *
 * @category Reckoners
 */
export function onLiveRunRead(listen: () => void): () => void {
  read = listen;
  return () => {
    if (read === listen) read = undefined;
  };
}

/** The live run that stands, for a reading that takes a modelled value from it, which tells the controller the run is read. */
export function liveRunForReading(): LiveRun | undefined {
  if (spanRun !== undefined) return spanRun;
  if (liveRunWithheld()) return undefined;
  read?.();
  return current;
}
