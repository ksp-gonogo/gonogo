import { useEffect } from "react";
import { type PlanStepMark, usePlanStepMarks } from "../FlightPlan/stepMarks";

/** Draws nothing: hands a graph the plan's step marks. Mounted only in Planning, so a graph reads nothing of the plan otherwise. */
export function PlanStepFeed({
  onMarks,
}: {
  onMarks: (marks: readonly PlanStepMark[]) => void;
}) {
  const marks = usePlanStepMarks();
  useEffect(() => {
    onMarks(marks);
  }, [marks, onMarks]);
  return null;
}
