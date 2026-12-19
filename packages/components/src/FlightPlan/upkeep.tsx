import { useGameContext, useTelemetry } from "@ksp-gonogo/core";
import { useViewClockOptional } from "@ksp-gonogo/sitrep-client";
import { Situation, stillTrue } from "@ksp-gonogo/sitrep-sdk";
import {
  ContributionsProvider,
  ModalProvider,
  useModal,
} from "@ksp-gonogo/ui-kit";
import { useEffect, useMemo, useRef } from "react";
import { launchFacilityArg, parseSavedShips } from "../LaunchDirector/ships";
import { useCraftKey, useCraftPlanId } from "./craftPlan";
import { useManeuversFollowNodes } from "./maneuver";
import { PINNED_SLOT, usePinnedSteps, withPinned } from "./pinned";
import {
  carryLaunchPlan,
  craftId,
  craftNameOf,
  noteEditorCraft,
  readFlightPlanSet,
  renameCraftPlan,
  useFlightPlan,
  useFlightPlans,
  useLoadedSave,
} from "./planStore";
import { RenamePlanQuestion } from "./renameQuestion";
import { usePlanLive } from "./usePlanLive";

/*
 * A vessel launched from a craft takes that craft's plan: the one the last
 * launch sent, or the craft open in the editor for the game's own Launch
 * button. The launch time covers a craft whose pad frame never reached this
 * screen, such as a script that stages the moment the craft is loaded.
 */
function useLaunchPlanCarry(): void {
  const { scene } = useGameContext();
  const identity = stillTrue(useTelemetry("vessel.identity"), undefined);
  const vesselId = identity?.vesselId ?? undefined;
  const name = identity?.name ?? "";
  const onPad = identity?.situation === Situation.PreLaunch;
  const launchUt =
    identity?.launchUt == null ? undefined : Number(identity.launchUt);
  const save = useLoadedSave();
  useEffect(() => {
    if (scene === "Flight" && vesselId && save !== undefined) {
      carryLaunchPlan({ save, vesselId, name, onPad, launchUt });
    }
  }, [scene, save, onPad, vesselId, name, launchUt]);
}

/** Keeps the store told which craft is open in the editor, which a launch from the game's own button takes the plan of. */
function useEditorCraftNote(): void {
  const { scene } = useGameContext();
  const save = useLoadedSave();
  const clock = useViewClockOptional();
  const key = useCraftKey();
  const open = scene === "Editor" ? key?.craft : undefined;
  /*
   * A launch withdraws the editor's craft before the scene is heard to change,
   * so no craft at all says nothing and the last one noted stays.
   */
  const heard =
    stillTrue(useTelemetry("editor.craft"), undefined) !== undefined;
  useEffect(() => {
    if (scene === "Editor" && save !== undefined && heard) {
      noteEditorCraft(save, open, clock?.confirmedEdgeUt());
    }
  }, [scene, save, heard, open, clock]);
}

interface PendingRename {
  from: string;
  to: string;
}

/**
 * The rename waiting to be asked about after this render: dropped when the
 * editor is left for anywhere but a flight, opened or carried on when the
 * craft in the editor changes to a name the saved list did not hold.
 */
function nextPending({
  pending,
  prev,
  current,
  scene,
  launched,
}: {
  pending: PendingRename | undefined;
  prev: { craft?: string; listed: ReadonlySet<string> };
  current: string | undefined;
  scene: string | undefined;
  launched: string | undefined;
}): PendingRename | undefined {
  if (current === undefined) {
    const wasLaunched =
      scene === "Flight" &&
      pending !== undefined &&
      launched === craftNameOf(pending.to);
    return !wasLaunched && scene !== "Flight" ? undefined : pending;
  }
  if (prev.craft === undefined || prev.craft === current) return pending;
  if (prev.listed.has(current)) return undefined;
  return { from: pending?.from ?? prev.craft, to: current };
}

/**
 * Asks, on this screen, what becomes of a craft's plan when the editor saves
 * the craft under a new name. A name that was not in the saved list when the
 * editor took it is a new one; the question waits until the list shows it,
 * which is the save. A craft launched under the new name before it was saved
 * asks at the launch instead, since the list will not show it.
 */
function RenameWatcher() {
  const { scene } = useGameContext();
  const save = useLoadedSave();
  const key = useCraftKey();
  const { open, close } = useModal();
  const current = scene === "Editor" ? key?.craft : undefined;
  const listed = useSavedCraftIds();
  const launched = stillTrue(useTelemetry("vessel.identity"), undefined)?.name;
  const before = useRef<{ craft?: string; listed: ReadonlySet<string> }>({
    listed,
  });
  const pending = useRef<{ from: string; to: string } | undefined>(undefined);
  const fromPlan = useFlightPlans();
  useEffect(() => {
    if (save === undefined) return;
    const prev = before.current;
    pending.current = nextPending({
      pending: pending.current,
      prev,
      current,
      scene,
      launched,
    });
    const ask = pending.current;
    const asksNow =
      ask !== undefined &&
      (ask.to === current
        ? listed.has(ask.to)
        : scene === "Flight" && launched === craftNameOf(ask.to));
    if (ask && asksNow) {
      pending.current = undefined;
      const planId = readFlightPlanSet().applied[`${save}/${ask.from}`];
      const hasOwn = readFlightPlanSet().applied[`${save}/${ask.to}`];
      const plan = fromPlan.find((p) => p.id === planId);
      if (plan && hasOwn === undefined) {
        const id = open(
          <RenamePlanQuestion
            from={ask.from}
            to={ask.to}
            planName={plan.name}
            onChoose={(choice) => {
              renameCraftPlan(save, ask.from, ask.to, choice);
              close(id);
            }}
          />,
          { title: "Plan for the new craft" },
        );
      }
    }
    before.current = { craft: current, listed };
  }, [save, scene, current, launched, listed, fromPlan, open, close]);
  return null;
}

/** The craft ids of the saved list, by facility and name, empty while the list is not read. */
function useSavedCraftIds(): ReadonlySet<string> {
  const raw = stillTrue(useTelemetry("spaceCenter.savedShips"), undefined);
  return useMemo(() => {
    const ships = parseSavedShips(raw) ?? [];
    const ids = new Set<string>();
    for (const ship of ships) {
      const facility = launchFacilityArg(ship);
      if (facility === "VAB" || facility === "SPH") {
        ids.add(craftId(facility, ship.name));
      }
    }
    return ids;
  }, [raw]);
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
  useLaunchPlanCarry();
  useEditorCraftNote();
  useManeuversFollowNodes(useFlightPlan(useCraftPlanId()));
  return (
    <ModalProvider>
      <RenameWatcher />
      <ContributionsProvider slots={[PINNED_SLOT]}>
        <PlanLatch />
      </ContributionsProvider>
    </ModalProvider>
  );
}
