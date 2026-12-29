import {
  usePlanningOutOfDate,
  usePlanningPredicts,
  usePlanningRun,
  usePlanningSimulating,
  usePlanningWarpHeld,
  useTelemetry,
  WARP_HELD,
} from "@ksp-gonogo/core";
import { stillTrue, WarpMode } from "@ksp-gonogo/sitrep-sdk";
import { OUT_OF_DATE, simulatingLabel } from "./format";

/**
 * True while the game is in on-rails time warp above 1x, read from the warp
 * state itself so it holds outside Planning too. Used by the Flight Plan tile
 * and pane to say the simulation is paused in flight.
 */
export function useOnRailsWarp(): boolean {
  const warp = stillTrue(useTelemetry("time.warp"), undefined);
  const rate = Number(warp?.warpRate?.valueOf());
  return warp?.warpMode === WarpMode.High && Number.isFinite(rate) && rate > 1;
}

/**
 * What a plan's heading says of the prediction under way, in Planning:
 * `progress` is the work going on, said beside a verdict, and `pending` is set
 * while nothing of the plan as it stands has been predicted yet, including
 * before the first prediction starts, so it is said in place of one. Both are undefined outside Planning. Used by the Planning
 * pane's heading and by the Flight Plan tile, so the two never disagree.
 */
export function usePlanningProgress(planning: boolean): {
  progress: string | undefined;
  pending: string | undefined;
} {
  const simulating = usePlanningSimulating();
  const outOfDate = usePlanningOutOfDate();
  const shownRun = usePlanningRun().status;
  const predicts = usePlanningPredicts();
  const held = usePlanningWarpHeld();
  const onRails = useOnRailsWarp();
  const warpHeld = held || onRails;
  if (!planning) return { progress: undefined, pending: undefined };
  /* Predictions are held for on-rails warp, so the held state is what the heading says, beside a run on show or in place of one. */
  if (warpHeld)
    return {
      progress: WARP_HELD,
      pending: shownRun === "ready" ? undefined : WARP_HELD,
    };
  const progress = outOfDate
    ? simulating
      ? `${OUT_OF_DATE} · ${simulatingLabel(simulating)}`
      : OUT_OF_DATE
    : simulating
      ? simulatingLabel(simulating)
      : undefined;
  /* A plan with a prediction to come and none yet, under way or waiting on the game's readings, has no verdict to show. */
  const pending =
    outOfDate || shownRun === "running" || (shownRun === "none" && predicts)
      ? (progress ?? simulatingLabel({}))
      : undefined;
  return { progress, pending };
}
