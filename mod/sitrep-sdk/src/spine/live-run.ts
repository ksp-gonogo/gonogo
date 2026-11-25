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
  /** What the run has measured of its own error at `ut`, or `undefined` before it has measured any. */
  spreadAt(ut: number): LiveRunSpread | undefined;
}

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
  askedPast?.(ut);
}
