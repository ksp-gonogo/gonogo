import type { ComponentProps } from "react";
import type { PlanPhase } from "./phases";
import { StepDetail, StepRowFigure, useStepFigures } from "./stepDetail";
import { StepCard } from "./steps";

/**
 * A step of the plan being planned, as a card that opens to everything
 * contributed to its kind, cut to the stretch of the prediction the step
 * covers. A step whose contributions ask for a figure at the end of its row
 * shows it there too, opened or not.
 */
export function PlannedStepCard({
  phase,
  ...card
}: ComponentProps<typeof StepCard> & { phase: PlanPhase | undefined }) {
  const kind = card.scored.step.kind;
  const hasRowFigure = useStepFigures(kind).some((f) => f.row !== undefined);
  return (
    <StepCard
      {...card}
      detail={<StepDetail kind={kind} step={card.scored.step} phase={phase} />}
      trail={
        hasRowFigure ? <StepRowFigure kind={kind} phase={phase} /> : undefined
      }
    />
  );
}
