import { burnMomentOf, registerAugment, useTelemetry } from "@ksp-gonogo/core";
import { stillTrue } from "@ksp-gonogo/sitrep-sdk";
import { useTelemetryOverlayRouting } from "@ksp-gonogo/sitrep-sdk/spine";
import { Cluster, Grid, Section, Text } from "@ksp-gonogo/ui-kit";
import { useContext } from "react";
import { useCraftPlanId } from "./craftPlan";
import { stepName, stepTarget } from "./format";
import { quantityOf } from "./inputs";
import { InPlanDialog, nodeOf } from "./maneuver";
import { PlaceNode, useAddNode, whenPlanned } from "./nodePlacement";
import { MANEUVER, type PlanStep } from "./plan";
import { useFlightPlan, useFlightPlanChangeBlock } from "./planStore";

/**
 * The Maneuver steps of the applied plan that have no node in the game, each
 * with the control that places it, as a section of the Maneuver Planner in
 * flight. Nothing on a screen showing a predicted flight or a recording, which
 * has no craft in the game to place a node on, and nothing in the Flight Plan's
 * own dialogs.
 */
function PlanNodes() {
  const flying =
    stillTrue(useTelemetry("spaceCenter.scene"), undefined)?.scene === "Flight";
  const answered = useTelemetryOverlayRouting()?.wholeCraft === true;
  const changeBlock = useFlightPlanChangeBlock();
  const plan = useFlightPlan(useCraftPlanId());
  const identity = stillTrue(useTelemetry("vessel.identity"), undefined);
  const launchUt = identity?.launchUt;
  const inPlanDialog = useContext(InPlanDialog);
  if (inPlanDialog || !flying || answered || changeBlock !== undefined)
    return null;
  if (!plan || launchUt == null) return null;
  /* A step added before lift-off has no time and no anchor until it has a node, so there is nothing to place it at. */
  const waiting = plan.steps.filter(
    (step) =>
      step.kind === MANEUVER &&
      nodeOf(step) === undefined &&
      (burnMomentOf(step) !== undefined ||
        quantityOf(step, "at") !== undefined),
  );
  if (waiting.length === 0) return null;
  return (
    <Section title="Applied plan">
      {/* One grid for every row, so the controls share a column and a right edge. */}
      <Grid cols="minmax(0, 1fr) auto" gap="related-compact" align="center">
        {waiting.map((step) => (
          <PlanNode
            key={step.id}
            planId={plan.id}
            step={step}
            launchUt={Number(launchUt)}
          />
        ))}
      </Grid>
    </Section>
  );
}

function PlanNode({
  planId,
  step,
  launchUt,
}: {
  planId: string;
  step: PlanStep;
  launchUt: number;
}) {
  const add = useAddNode();
  /* A step anchored to a point of the orbit already says it in its target. */
  const when = burnMomentOf(step) ? "" : ` ${whenPlanned(step)}`;
  return (
    <>
      <Text size="sm">{`${stepName(step)} ${stepTarget(step) ?? ""}${when}`}</Text>
      <Cluster justify="end">
        <PlaceNode
          planId={planId}
          step={step}
          launchUt={launchUt}
          add={add}
          named
        />
      </Cluster>
    </>
  );
}

registerAugment({
  id: "flight-plan.maneuver-nodes",
  augments: "maneuver-planner.sections",
  label: "Applied plan",
  component: PlanNodes,
});
