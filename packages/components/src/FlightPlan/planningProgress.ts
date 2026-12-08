import {
  usePlanningOutOfDate,
  usePlanningPredicts,
  usePlanningRun,
  usePlanningSimulating,
} from "@ksp-gonogo/core";
import { OUT_OF_DATE, simulatingLabel } from "./format";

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
  if (!planning) return { progress: undefined, pending: undefined };
  const progress = outOfDate
    ? simulating
      ? `${OUT_OF_DATE} · ${simulatingLabel({})}`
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
