import { useModeTimeline } from "@ksp-gonogo/sitrep-sdk/spine";
import { useEffect } from "react";
import { type PlanStepMark, usePlanStepMarks } from "../FlightPlan/stepMarks";

/** The stretch of game time the predicted flight covers, and where the timeline cursor stands in it. */
export interface PlannedFlight {
  start: number;
  end: number;
  at: number;
}

/** Draws nothing: hands a graph the predicted flight's stretch and the plan's step marks. Mounted only in Planning, so a graph reads nothing of the plan otherwise. */
export function PlanStepFeed({
  onMarks,
  onFlight,
}: {
  onMarks: (marks: readonly PlanStepMark[]) => void;
  onFlight: (flight: PlannedFlight | undefined) => void;
}) {
  const marks = usePlanStepMarks();
  useEffect(() => {
    onMarks(marks);
  }, [marks, onMarks]);
  const timeline = useModeTimeline();
  const start = timeline?.start;
  const end = timeline?.end;
  const at = timeline?.at;
  useEffect(() => {
    onFlight(
      start === undefined || end === undefined || at === undefined
        ? undefined
        : { start, end, at },
    );
  }, [start, end, at, onFlight]);
  return null;
}
