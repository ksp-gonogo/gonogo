import type { LiveRunState } from "@ksp-gonogo/sitrep-sdk/spine";
import type { Residuals } from "./envelope";
import { placeOn, placesApart } from "./runOf";

/**
 * The longest, in seconds, a run may be known to mistime the craft by. The
 * misses measured before excuse a run no miss larger than the run's own
 * figure moves by in this time, so a run that has drifted that far is flown
 * again however slowly it got there.
 */
/* Nothing in the game's physics gives this figure. It is the grain a forecast's times are read at: a run within a second of the craft gives every event the time a run flown again would, to the second. */
export const MISTIMED_AT_MOST = 1;

/** The seconds of game time between two steps of the game's physics at normal speed. */
export const PHYSICS_STEP = 0.02;

/**
 * The largest miss of each figure of the craft's flight and orbit that what
 * was measured before may excuse `run` at the game time `at`: the miss of a
 * run that mistimes the craft by {@link MISTIMED_AT_MOST}. Each is how far
 * the run's own figure moves in that time before `at` or after it, whichever
 * is more: its height in metres, its speed in metres a second, and its place
 * as the angle it turns about the body's centre, in radians.
 *
 * A craft coasting round a closed orbit keeps a miss of its height or speed
 * for as long as it coasts, so there those two are the miss that leaves the
 * craft that long early or late by the run's end, or after one turn where the
 * run ends sooner.
 *
 * A craft at rest on the ground or afloat is held where it is by the ground
 * or the water, and the run keeps it there, so no mistiming moves its height
 * or its speed and neither has a most: what its parts are read to shake by
 * is excused as far as it is seen, and a craft that travels leaves its place.
 *
 * In every other regime something besides gravity acts on the craft, which
 * the game works out a step of `step` seconds at a time, so the speed is
 * never held to less than gravity adds in one step, nor the height to less
 * than that speed covers in the time: a craft hovering or flying level is
 * read moving by that much while the run has it still.
 *
 * Empty where the run gives no state at `at`.
 */
export function excusedAtMost(
  run: {
    startUt: number;
    endUt: number;
    stateAt: (ut: number) => LiveRunState | undefined;
  },
  at: number,
  regime: string,
  step: number = PHYSICS_STEP,
): Residuals {
  const state = run.stateAt(at);
  if (!state) return {};
  const here = placeOn(state, at);
  /* The most a figure of the run moves between `at` and the moment that long before or after it. */
  const moves = (by: (then: LiveRunState, ut: number) => number | undefined) =>
    [at - MISTIMED_AT_MOST, at + MISTIMED_AT_MOST].reduce((most, ut) => {
      const then = ut >= run.startUt ? run.stateAt(ut) : undefined;
      const moved = then && by(then, ut);
      return moved !== undefined && Number.isFinite(moved)
        ? Math.max(most, moved)
        : most;
    }, 0);
  const place = moves((then, ut) => placesApart(placeOn(then, ut), here));
  if (regime === "coast" && state.sma > 0 && state.ecc < 1) {
    /* A miss of the height or the speed by a share moves the orbit's size by twice that share, and its period by half as much again: three times the share, in every turn. */
    const period = 2 * Math.PI * Math.sqrt(state.sma ** 3 / state.mu);
    const share = MISTIMED_AT_MOST / (3 * Math.max(period, run.endUt - at));
    return {
      meanAnomalyAtEpoch: place,
      altitudeAsl: state.sma * share,
      orbitalSpeed: state.orbitalSpeed * share,
    };
  }
  if (regime === "rest")
    return {
      meanAnomalyAtEpoch: place,
      altitudeAsl: Number.POSITIVE_INFINITY,
      orbitalSpeed: Number.POSITIVE_INFINITY,
    };
  const out = here ? Math.hypot(...here) : undefined;
  const stepped = out ? (state.mu / out ** 2) * step : 0;
  return {
    meanAnomalyAtEpoch: place,
    altitudeAsl: Math.max(
      stepped * MISTIMED_AT_MOST,
      moves((then) => Math.abs(then.altitudeAsl - state.altitudeAsl)),
    ),
    orbitalSpeed: Math.max(
      stepped,
      moves((then) => Math.abs(then.orbitalSpeed - state.orbitalSpeed)),
    ),
  };
}
