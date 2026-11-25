import type { PredictedSample, PredictionRun } from "@ksp-gonogo/prediction";
import type { LiveRun, LiveRunState } from "@ksp-gonogo/sitrep-sdk/spine";
import type { Spread } from "./envelope";

export interface RunMade {
  /** The prediction's main run, with its samples. */
  run: PredictionRun;
  /** The game time the run started at. */
  baseUt: number;
  /** Why the run was given the span it was, for the end that is not an event of the flight. */
  spanReason: string;
  /** True when the span ended the run, so more time asked of the same readings would go further. */
  spanBound: boolean;
  /** What the run takes for granted, one sentence each. */
  gaps: readonly string[];
  /** The game's number for a body, by name. */
  indexOfBody(name: string): number | undefined;
  /** What has been measured of the run's error at a lead, for the state the run holds there. */
  spreadAt(lead: number, state: LiveRunState): Spread | undefined;
}

export interface LiveRunFlown extends LiveRun {
  /** True when the run ended at an event of the flight, which asking for more time does not move. */
  readonly terminal: boolean;
}

const TAU = 2 * Math.PI;

/** Index of the last sample at or before `t`. */
function lastAtOrBefore(
  samples: readonly PredictedSample[],
  t: number,
): number {
  let lo = 0;
  let hi = samples.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (samples[mid].t <= t) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

/** The run the reckonings of flight and orbit read, from the prediction's main run. */
export function liveRunOf(made: RunMade): LiveRunFlown {
  const { run, baseUt } = made;
  const samples = run.samples;
  const span = run.outcome.t;
  const terminal =
    !made.spanBound || run.outcome.kind === "impact" || run.error !== undefined;
  const endReason = run.error
    ? run.error
    : run.outcome.kind === "impact"
      ? "the craft reaches the ground"
      : made.spanReason;

  const stateAt = (ut: number): LiveRunState | undefined => {
    const t = ut - baseUt;
    if (samples.length === 0 || t < 0 || t > span + 1e-9) return undefined;
    const i = lastAtOrBefore(samples, t);
    const from = samples[i];
    const to = samples[i + 1];
    const index = made.indexOfBody(from.body);
    if (index === undefined) return undefined;
    const { orbit } = from;
    const closed = orbit.ecc < 1 && orbit.sma > 0;
    const next = to !== undefined && to.t > from.t && to.body === from.body;
    const along = next ? (t - from.t) / (to.t - from.t) : 0;
    const between = (a: number, b: number) => a + along * (b - a);
    /* The mean anomaly only ever grows, so a step that wraps is carried on past a full turn. */
    const turned = next
      ? to.orbit.meanAnomalyAtEpoch - orbit.meanAnomalyAtEpoch
      : 0;
    const advance = closed && turned < 0 ? turned + TAU : turned;
    const raw = orbit.meanAnomalyAtEpoch + along * advance;
    const mean = closed ? ((raw % TAU) + TAU) % TAU : raw;
    const altitudeAsl = next
      ? between(from.flight.altitudeAsl, to.flight.altitudeAsl)
      : from.flight.altitudeAsl;
    const orbitalSpeed = next
      ? between(from.flight.orbitalSpeed, to.flight.orbitalSpeed)
      : from.flight.orbitalSpeed;
    return {
      altitudeAsl,
      orbitalSpeed,
      referenceBodyIndex: index,
      sma: orbit.sma,
      ecc: orbit.ecc,
      inc: orbit.inc,
      lan: orbit.lan,
      argPe: orbit.argPe,
      meanAnomalyAtEpoch: mean,
      mu: orbit.mu,
    };
  };

  return {
    startUt: baseUt,
    endUt: baseUt + span,
    endReason,
    gaps: made.gaps,
    terminal,
    stateAt,
    spreadAt: (ut) => {
      const state = stateAt(ut);
      return state ? made.spreadAt(ut - baseUt, state) : undefined;
    },
  };
}

/** A run that could not be flown, with the reason, so every figure of it is not known. */
export function noRun(baseUt: number, notKnown: string): LiveRunFlown {
  return {
    notKnown,
    startUt: baseUt,
    endUt: baseUt,
    endReason: notKnown,
    gaps: [],
    terminal: true,
    stateAt: () => undefined,
    spreadAt: () => undefined,
  };
}
