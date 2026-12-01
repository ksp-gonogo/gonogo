import { useGameContext, useTelemetry } from "@ksp-gonogo/core";
import { Situation, stillTrue } from "@ksp-gonogo/sitrep-sdk";
import { ContributionsProvider } from "@ksp-gonogo/ui-kit";
import { useEffect } from "react";
import { useCraftPlanId } from "./craftPlan";
import { useManeuversFollowNodes } from "./maneuver";
import { PINNED_SLOT, usePinnedSteps, withPinned } from "./pinned";
import {
  carryEditorPlan,
  reopenEditorPlan,
  useFlightPlan,
  useLoadedSave,
} from "./planStore";
import { usePlanLive } from "./usePlanLive";

/*
 * Interim: the editor's craft has no id the vessel keeps, so a plan applied in
 * the editor is moved to the craft launched from it, the first vessel in
 * flight that is on the pad or left it after the plan was applied. The launch
 * time covers a craft whose pad frame never reached this screen, such as a
 * script that stages the moment the craft is loaded. Once the plan is copied
 * into the save this goes.
 */
function useEditorPlanCarry(): void {
  const { scene } = useGameContext();
  const identity = stillTrue(useTelemetry("vessel.identity"), undefined);
  const vesselId = identity?.vesselId ?? undefined;
  const name = identity?.name ?? "";
  const onPad = identity?.situation === Situation.PreLaunch;
  const launchUt =
    identity?.launchUt == null ? undefined : Number(identity.launchUt);
  const save = useLoadedSave();
  useEffect(() => {
    if (scene === "Editor" && save !== undefined) reopenEditorPlan(save);
  }, [scene, save]);
  useEffect(() => {
    if (scene === "Flight" && vesselId && save !== undefined) {
      carryEditorPlan({ save, vesselId, name, onPad, launchUt });
    }
  }, [scene, save, onPad, vesselId, name, launchUt]);
}

/** Latches the applied plan against the live flight, with the steps pinned to its head, as the Flight Plan widget does. */
function PlanLatch() {
  const plan = useFlightPlan(useCraftPlanId());
  usePlanLive(withPinned(plan, usePinnedSteps()), true);
  return null;
}

/**
 * Makes the changes the game's own events ask of the plans: a plan applied in
 * the editor passes to the craft launched from it, each Maneuver step of the
 * applied plan follows its node, and the plan's latch records when each step
 * ended, which every joined screen shows. Mounted once, on the screen that
 * holds the plans, whether or not a Flight Plan is open there. A joined screen
 * mounts none: its readings can lag, and it would write older values over
 * newer ones. Draws nothing.
 */
export function FlightPlanUpkeep() {
  useEditorPlanCarry();
  useManeuversFollowNodes(useFlightPlan(useCraftPlanId()));
  return (
    <ContributionsProvider slots={[PINNED_SLOT]}>
      <PlanLatch />
    </ContributionsProvider>
  );
}
