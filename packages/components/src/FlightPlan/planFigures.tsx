import {
  usePlanningCentre,
  usePlanningRun,
  usePlanningStartUt,
} from "@ksp-gonogo/core";
import { Stack, Text } from "@ksp-gonogo/ui-kit";
import { useMemo } from "react";
import { useCraftPlanId } from "./craftPlan";
import { useFigureSlot } from "./figureSlots";
import { FigureChart, mergeFigures } from "./figures";
import { type PlanPhase, planAxis, runEndUt, usePlanPhases } from "./phases";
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
 */
export function usePlanAxis(): {
  origin: number;
  phases: PlanPhase[];
  to: number | undefined;
} {
  const startUt = usePlanningStartUt();
  const plan = useFlightPlan(useCraftPlanId());
  const all = usePlanPhases(plan?.steps ?? NO_STEPS);
  const axis = useMemo(() => planAxis(all), [all]);
  return { origin: startUt, ...axis };
}

/**
 * The whole-plan figures of one category, each over the whole prediction up to
 * the plan's last step, with the plan's steps as a strip above the plot and a
 * tint behind the lines. Shown as a tab of the pane's other sections, one tab
 * a category.
 */
export function PlanFiguresTab({
  category,
  yGutter,
}: {
  category: string;
  /** The least width of each plot's left margin, so figures stacked above or below share their plot edges. */
  yGutter?: number;
}) {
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
