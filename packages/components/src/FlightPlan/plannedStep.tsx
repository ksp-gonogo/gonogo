import { usePlanningTakeoff } from "@ksp-gonogo/core";
import type { ComponentProps } from "react";
import { LaunchTwr } from "./launchTwr";
import type { PlanPhase } from "./phases";
import {
  StepDetail,
  StepRowFigure,
  useStepFigures,
  useStepOpens,
} from "./stepDetail";
import { StepCard } from "./steps";
import { TakeoffReadout } from "./takeoff";
import { TransferReadout } from "./transfer";

/**
 * A step of the plan being planned, as a card that opens to everything
 * contributed to its kind, cut to the stretch of the prediction the step
 * covers. A step whose contributions ask for a figure at the end of its row
 * shows it there too, opened or not. A take-off opens to how the take-off goes
 * on the runway, and a transfer to how it arrives at its target, each ahead of
 * what is contributed to it. A step with nothing to show has no control to open
 * it.
 */
export function PlannedStepCard({
  phase,
  ...card
}: ComponentProps<typeof StepCard> & { phase: PlanPhase | undefined }) {
  const { step } = card.scored;
  const { kind } = step;
  const hasRowFigure = useStepFigures(kind).some((f) => f.row !== undefined);
  const { opens, feeds } = useStepOpens(kind, step, phase);
  const takeoff = usePlanningTakeoff();
  const lead =
    kind === "take-off" && takeoff ? (
      <TakeoffReadout />
    ) : kind === "transfer" ? (
      <TransferReadout step={step} phase={phase} />
    ) : undefined;
  return (
    <>
      {feeds}
      <StepCard
        {...card}
        detail={
          lead || opens ? (
            <StepDetail kind={kind} step={step} phase={phase} lead={lead} />
          ) : undefined
        }
        trail={
          kind === "launch" ? (
            <LaunchTwr phase={phase} />
          ) : hasRowFigure ? (
            <StepRowFigure kind={kind} phase={phase} />
          ) : undefined
        }
      />
    </>
  );
}
