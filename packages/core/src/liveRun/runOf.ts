import type { PredictionRun } from "@ksp-gonogo/prediction";
import type { LiveRun } from "@ksp-gonogo/sitrep-sdk/spine";
import {
  type RegimeInputs,
  type ResidualEnvelope,
  regimeFor,
} from "./envelope";
import type { RelayedRun } from "./relay";
import { columnsOf, stateAtColumns } from "./samples";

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
  /** What has been measured of how far runs miss the readings. */
  envelope: ResidualEnvelope;
  /** What tells the regime the craft is in, for choosing what was measured. */
  regime: RegimeInputs;
  /** How many runs have been flown, this one included. */
  generation: number;
}

export interface LiveRunFlown extends LiveRun {
  /** True when the run ended at an event of the flight, which asking for more time does not move. */
  readonly terminal: boolean;
  /** The run as a screen with no simulation of its own is sent it, with the spread measured so far. */
  relayed(): RelayedRun;
}

/** The run the reckonings of flight and orbit read, from the prediction's main run. */
export function liveRunOf(made: RunMade): LiveRunFlown {
  const { run, baseUt, envelope, regime } = made;
  const columns = columnsOf(run.samples, made.indexOfBody);
  const span = run.outcome.t;
  const terminal =
    !made.spanBound || run.outcome.kind === "impact" || run.error !== undefined;
  const endReason = run.error
    ? run.error
    : run.outcome.kind === "impact"
      ? "the craft reaches the ground"
      : made.spanReason;
  const stateAt = (ut: number) =>
    ut - baseUt > span + 1e-9
      ? undefined
      : stateAtColumns(columns, ut - baseUt);
  return {
    startUt: baseUt,
    endUt: baseUt + span,
    endReason,
    ...(terminal ? {} : { endsForWantOfTime: true }),
    gaps: made.gaps,
    terminal,
    stateAt,
    spreadAt: (ut) => {
      const state = stateAt(ut);
      return state
        ? envelope.spreadAt(regimeFor(state.altitudeAsl, regime), ut - baseUt)
        : undefined;
    },
    relayed: () => ({
      generation: made.generation,
      startUt: baseUt,
      endUt: baseUt + span,
      endReason,
      gaps: made.gaps,
      terminal,
      columns,
      regime,
      steps: envelope.export(),
    }),
  };
}

/** A run that could not be flown, with the reason, so every figure of it is not known. */
export function noRun(
  baseUt: number,
  notKnown: string,
  generation: number,
): LiveRunFlown {
  return {
    notKnown,
    startUt: baseUt,
    endUt: baseUt,
    endReason: notKnown,
    gaps: [],
    terminal: true,
    stateAt: () => undefined,
    spreadAt: () => undefined,
    relayed: () => ({
      generation,
      startUt: baseUt,
      endUt: baseUt,
      endReason: notKnown,
      gaps: [],
      terminal: true,
      notKnown,
      columns: columnsOf([], () => undefined),
      regime: { depth: 0, throttle: 0, resting: false },
      steps: {},
    }),
  };
}
