import type { LiveRun } from "@ksp-gonogo/sitrep-sdk/spine";
import { type RegimeInputs, regimeFor, type Steps, spreadOf } from "./envelope";
import { type SampleColumns, stateAtColumns } from "./samples";
import { type TargetColumns, targetAtColumns } from "./target";

/**
 * The live run as a screen with no simulation of its own is sent it: the
 * figures of each sample, what the run takes for granted, how it ends, and
 * what has been measured of how far it misses. `generation` counts the runs
 * the sending screen has flown, and rises with each, so a screen can tell a
 * run it holds from a newer one.
 */
export interface RelayedRun {
  generation: number;
  startUt: number;
  endUt: number;
  endReason: string;
  gaps: readonly string[];
  terminal: boolean;
  notKnown?: string;
  /** The target's place at each sample, when the run states one. */
  target?: TargetColumns;
  /** Why the run states no target figures for a target that is set. */
  targetNotKnown?: string;
  columns: SampleColumns;
  regime: RegimeInputs;
  steps: Steps;
}

/** A run built from what was relayed, read the way the run it came from is. */
export function runFromRelay(relayed: RelayedRun): LiveRun {
  const { columns, regime, steps, startUt } = relayed;
  const stateAt = (ut: number) =>
    ut > relayed.endUt + 1e-9
      ? undefined
      : stateAtColumns(columns, ut - startUt);
  return {
    ...(relayed.notKnown === undefined ? {} : { notKnown: relayed.notKnown }),
    startUt,
    endUt: relayed.endUt,
    endReason: relayed.endReason,
    ...(relayed.terminal ? {} : { endsForWantOfTime: true }),
    gaps: relayed.gaps,
    stateAt,
    ...(relayed.target
      ? {
          targetAt: (ut: number) =>
            ut > relayed.endUt + 1e-9
              ? undefined
              : targetAtColumns(relayed.target as TargetColumns, ut - startUt),
        }
      : {}),
    ...(relayed.targetNotKnown === undefined
      ? {}
      : { targetNotKnown: relayed.targetNotKnown }),
    ...(relayed.target?.endReason
      ? { targetEndReason: relayed.target.endReason }
      : {}),
    spreadAt: (ut) => {
      const state = stateAt(ut);
      return state
        ? spreadOf(steps, regimeFor(state.altitudeAsl, regime), ut - startUt)
        : undefined;
    },
  };
}
