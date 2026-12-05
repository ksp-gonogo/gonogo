import {
  usePlanningCentre,
  usePlanningRun,
  usePlanningStartUt,
} from "@ksp-gonogo/core";
import { ContributionsProvider, Stack, Text } from "@ksp-gonogo/ui-kit";
import { type ReactNode, useMemo } from "react";
import { useCraftPlanId } from "./craftPlan";
import { useFigureSlot } from "./figureSlots";
import { FigureChart, mergeFigures } from "./figures";
import { type PlanPhase, planAxis, runEndUt, usePlanPhases } from "./phases";
import { PINNED_SLOT, usePinnedSteps, withPinned } from "./pinned";
import { useFlightPlan } from "./planStore";

/** The categories whole-plan figures are contributed to, in the order each first appears. Empty while nothing contributes. */
export function usePlanFigureCategories(): readonly string[] {
  const entries = useFigureSlot("flight-plan.plan-figures");
  return useMemo(() => [...new Set(entries.map((e) => e.category))], [entries]);
}

/**
 * The time axis every whole-plan figure shares: the game time the prediction
 * began, the plan's steps as stretches of it and the last game time a step is
 * met, which the axis ends at. No end means no step is met in a prediction.
 * The steps include the pinned ones only under a {@link PlanAxisSteps}.
 */
export function usePlanAxis(): {
  origin: number;
  phases: PlanPhase[];
  to: number | undefined;
} {
  const startUt = usePlanningStartUt();
  const plan = useFlightPlan(useCraftPlanId());
  const pinned = usePinnedSteps();
  const steps = useMemo(
    () => withPinned(plan, pinned)?.steps ?? NO_STEPS,
    [plan, pinned],
  );
  const all = usePlanPhases(steps);
  const axis = useMemo(() => planAxis(all), [all]);
  return { origin: startUt, ...axis };
}

const AXIS_SLOTS = [PINNED_SLOT];

/**
 * Gives the figures under it the pinned steps at the head of the plan, so
 * {@link usePlanAxis} places them with the plan's own. Used around each
 * section of a mode's pane that draws the plan's steps along the prediction.
 */
export function PlanAxisSteps({ children }: { children?: ReactNode }) {
  return (
    <ContributionsProvider slots={AXIS_SLOTS}>{children}</ContributionsProvider>
  );
}

/**
 * The whole-plan figures of one category, each over the whole prediction up to
 * the plan's last step, with the plan's steps as a strip above the plot and a
 * tint behind the lines. Shown as a tab of the pane's other sections, one tab
 * a category.
 */
export function PlanFiguresTab(props: PlanFiguresProps) {
  return (
    <PlanAxisSteps>
      <PlanFigures {...props} />
    </PlanAxisSteps>
  );
}

interface PlanFiguresProps {
  category: string;
  /** The least width of each plot's left margin, so figures stacked above or below share their plot edges. */
  yGutter?: number;
}

/** The figures {@link PlanFiguresTab} shows, for a section that already stands under a {@link PlanAxisSteps}. */
export function PlanFigures({ category, yGutter }: PlanFiguresProps) {
  const entries = useFigureSlot("flight-plan.plan-figures");
  const { origin: startUt, phases, to: lastMet } = usePlanAxis();
  const figures = useMemo(
    () => mergeFigures(entries.filter((e) => e.category === category)),
    [entries, category],
  );
  const run = usePlanningRun();
  const centre = usePlanningCentre();
  const main =
    run.status === "ready"
      ? (run.prediction.runs[centre] ?? run.prediction.runs[0])
      : undefined;
  const to = lastMet ?? runEndUt(main, startUt);
  if (to === undefined) {
    return (
      <Text size="sm" level="muted">
        No prediction yet
      </Text>
    );
  }
  return (
    <Stack gap="related">
      {figures.map((figure) => (
        <FigureChart
          key={figure.subject}
          figure={figure}
          from={startUt}
          to={to}
          startUt={startUt}
          phases={phases}
          yGutter={yGutter}
        />
      ))}
    </Stack>
  );
}

const NO_STEPS: never[] = [];
