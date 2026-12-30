import type { ComponentProps } from "@ksp-gonogo/core";
import {
  ACTION_GROUP_KIND,
  burnMomentOf,
  PATH_REFUSED,
  registerComponent,
  useGameContext,
  usePlanningActive,
  usePlanningControlLoss,
  usePlanningModelGaps,
  usePlanningNeverEnds,
  usePlanningRunCut,
  useTelemetry,
} from "@ksp-gonogo/core";
import { stillTrue, type Value } from "@ksp-gonogo/sitrep-sdk";
import { useTelemetryOverlayRouting } from "@ksp-gonogo/sitrep-sdk/spine";
import {
  Cluster,
  DataLine,
  DataLineGroup,
  HeldFigure,
  LockScope,
  type LockSummary,
  ModalProvider,
  Panel,
  Section,
  Stack,
  Text,
} from "@ksp-gonogo/ui-kit";
import { useId } from "react";
import read from "./flight-plan.declarations.g";
import {
  controlLossLabel,
  missionClock,
  needsAnyDv,
  planningBadge,
  planVerdict,
  signed,
  stepName,
  stepTarget,
  wholeFigure,
} from "./format";
/* Before the Comms section, so the pane lists Flight Plan first. */
import "./section";
import "./commsSection";
import "./plannerNodes";
import { useCraftKey, useCraftPlanId, useMayHaveLaunched } from "./craftPlan";
import { quantityOf } from "./inputs";
import { nodeOf } from "./maneuver";
import {
  HeldPlaceNode,
  LockedPlaceNode,
  PlaceNode,
  timePassed,
  useAddNode,
  useSoonestUt,
} from "./nodePlacement";
import { usePinnedSteps, withPinned } from "./pinned";
import { type FlightPlan, MANEUVER, type PlanStep } from "./plan";
import { PlanChooser } from "./planHeader";
import { useOnRailsWarp, usePlanningProgress } from "./planningProgress";
import { useFlightPlan, useFlightPlanChangeBlock } from "./planStore";
import { nodesOf } from "./reachBurns";
import { dvInHand, type ScoredPlan } from "./scoring";
import { StepCard } from "./steps";
import {
  isTransfer,
  keepTransferNode,
  useTransferBurn,
  withTransferBurn,
} from "./transferNode";
import {
  isAeroReason,
  RefusedRun,
  UnsupportedRun,
  useNoPredictionLabel,
  useNoPredictionReason,
} from "./unsupported";
import { usePlanScore } from "./usePlanScore";

interface FlightPlanConfig {
  /** The saved plan this tile follows. Without one, the tile follows the plan applied to the craft. */
  planId?: string;
}

/** What a Transfer step's Place node says while the prediction has planned no burn for it. */
export const TRANSFER_UNPLANNED = "Waiting for the prediction to plan the burn";

/** Below this many rows the tile shows its small form: the current step, its progress, and the Δv margin. */
const SMALL_ROWS = 7;

/*
 * The node command is held inside a lock scope of its own, so a save that
 * cannot place maneuver nodes disables that control and keeps the tile.
 */
function FlightPlanComponent(
  props: Readonly<ComponentProps<FlightPlanConfig>>,
) {
  return (
    <ModalProvider>
      <LockScope
        fallback={(lock) => <FlightPlanTile {...props} nodeLock={lock} />}
      >
        <WithAddNode {...props} />
      </LockScope>
    </ModalProvider>
  );
}

function WithAddNode(props: Readonly<ComponentProps<FlightPlanConfig>>) {
  return <FlightPlanTile {...props} add={useAddNode()} />;
}

function FlightPlanTile({
  config,
  h,
  add,
  nodeLock,
}: Readonly<ComponentProps<FlightPlanConfig>> & {
  /** Absent where the save has not unlocked placing nodes, with `nodeLock` saying why. */
  add?: ReturnType<typeof useAddNode>;
  nodeLock?: LockSummary;
}) {
  const applied = useCraftPlanId();
  const stored = useFlightPlan(config?.planId ?? applied);
  const pinned = usePinnedSteps();
  /* Pinned steps follow the craft, so only the plan applied to it carries them. */
  const plan = stored?.id === applied ? withPinned(stored, pinned) : stored;
  const { live, scored, planning, markDone } = usePlanScore(
    plan,
    plan?.id === applied,
  );
  const predicted = usePlanningControlLoss();
  const neverEnds = usePlanningNeverEnds();
  const runCut = usePlanningRunCut();
  /* The prediction is of the plan applied to the craft, so a tile following another plan says nothing of it. */
  const loss = plan?.id === applied ? predicted : undefined;
  const reason = useNoPredictionReason();
  const noPrediction = plan?.id === applied && reason !== undefined;
  const noPredictionLabel = useNoPredictionLabel();
  const active = usePlanningActive();
  const warped = useOnRailsWarp();
  const predicting = active || warped;
  const { pending, progress } = usePlanningProgress(
    (planning || predicting) && plan?.id === applied,
  );
  const refusedWords = usePlanningModelGaps().some((gap) =>
    gap.id.startsWith(PATH_REFUSED),
  );
  const flying = useGameContext().scene === "Flight";
  const answered = useTelemetryOverlayRouting()?.wholeCraft === true;
  const changeBlock = useFlightPlanChangeBlock();
  const identityRead = useTelemetry("vessel.identity");
  const identity = stillTrue(identityRead, undefined);
  const launchUt =
    identity?.launchUt == null ? undefined : Number(identity.launchUt);
  const soonest = useSoonestUt();
  const craft = useCraftKey();
  const nameId = useId();
  const chooser = useMayHaveLaunched() ? null : (
    <PlanChooser describedBy={nameId} />
  );
  /* The prediction is flown for the plan applied to the craft, so only that plan's Transfer step has a burn from it. */
  const transferStep =
    plan && plan.id === applied
      ? plan.steps.find(
          (s) =>
            isTransfer(s) &&
            nodeOf(s) === undefined &&
            !scored?.steps
              .find((x) => x.step.id === s.id)
              ?.status.kind.startsWith("done"),
        )
      : undefined;
  const transferBurn = useTransferBurn(
    stored?.id === applied ? stored : undefined,
    transferStep,
    craft,
  );
  if (!plan || !scored) {
    return (
      <Panel
        panelTitle="FLIGHT PLAN"
        sections={
          <Section full>
            <Cluster justify="between" align="center" gap="related-compact">
              <span id={nameId}>
                <Text level="muted">No flight plan</Text>
              </span>
              {chooser}
            </Cluster>
          </Section>
        }
      />
    );
  }
  /*
   * In flight the next Maneuver step with no node carries the control that
   * places it, and each one before it whose time has passed says so. A screen
   * showing a predicted flight or a recording has no craft to place it on, and
   * before lift-off the craft has no orbit to place it on.
   */
  const places =
    flying &&
    launchUt !== undefined &&
    !answered &&
    changeBlock === undefined &&
    plan.id === applied;
  /* A Transfer step places the burn the prediction planned for it, and has no time to place at until there is one. */
  const placeable = (s: PlanStep): PlanStep =>
    s.id === transferStep?.id && transferBurn && launchUt !== undefined
      ? withTransferBurn(s, transferBurn, launchUt)
      : s;
  const unplaced = places
    ? plan.steps.flatMap((s) => {
        if (s.id === transferStep?.id) return [placeable(s)];
        /* A Reach orbit step is placed as the burns that take the craft to its orbit, until it has nodes for them. */
        if (live.reachBurns?.has(s.id) && nodesOf(s).length === 0) return [s];
        return s.kind === MANEUVER &&
          s.pinned === undefined &&
          nodeOf(s) === undefined &&
          (burnMomentOf(s) !== undefined || quantityOf(s, "at") !== undefined)
          ? [s]
          : [];
      })
    : [];
  const timed = (s: PlanStep) =>
    !isTransfer(s) || quantityOf(s, "at") !== undefined;
  const next = unplaced.find(
    (s) => !timed(s) || !timePassed(s, launchUt, soonest, add),
  );
  const nodeAction = (step: PlanStep) => {
    const placing = unplaced.find((s) => s.id === step.id);
    const passed =
      placing !== undefined &&
      timed(placing) &&
      timePassed(placing, launchUt, soonest, add);
    if (step.id !== next?.id && !passed) return undefined;
    if (!add)
      return passed ? undefined : <LockedPlaceNode reason={nodeLock?.reason} />;
    if (placing && !timed(placing))
      return (
        <HeldPlaceNode
          add={add}
          step={placing}
          reason={TRANSFER_UNPLANNED}
          named
        />
      );
    return (
      <PlaceNode
        planId={plan.id}
        step={placing ?? step}
        burns={live.reachBurns?.get(step.id)}
        launchUt={launchUt}
        add={add}
        named
        {...(placing && isTransfer(placing)
          ? {
              keep: (placed: PlanStep) =>
                keepTransferNode(
                  plan.id,
                  placed,
                  scored.current !== undefined &&
                    plan.steps[scored.current]?.id === placed.id
                    ? dvInHand(live)
                    : undefined,
                ),
            }
          : {})}
      />
    );
  };
  /* The tile follows the pane: no verdict while the plan as it stands has not been predicted. */
  const { badge, beside } = planningBadge(
    planVerdict(
      scored.state,
      loss,
      (plan.id === applied && noPredictionLabel) || false,
      plan.id === applied && neverEnds,
      plan.id === applied && runCut,
    ),
    (planning || predicting) && plan.id === applied,
    noPredictionLabel === undefined ? pending : undefined,
    progress,
    scored.state.kind === "failed-at",
  );
  const small = (h ?? SMALL_ROWS) < SMALL_ROWS;
  const header = (
    <Section>
      <Cluster justify="between" align="center" gap="related-compact">
        <span id={nameId}>
          <Text>{plan.name}</Text>
        </span>
        {chooser}
      </Cluster>
    </Section>
  );
  return (
    <Panel
      panelTitle="FLIGHT PLAN"
      panelBadges={[
        ...(badge
          ? [{ id: "state", label: badge.label, tone: badge.tone }]
          : []),
        ...(beside
          ? [{ id: "progress", label: beside, tone: "neutral" as const }]
          : []),
      ]}
      sections={
        small ? (
          <>
            {header}
            <Section fill>
              <SmallPlan
                plan={plan}
                scored={scored}
                worked={live.dvVacuumWorked}
              />
            </Section>
            {noPrediction && !isAeroReason(reason) ? (
              <Section>
                <UnsupportedRun />
              </Section>
            ) : null}
            {plan.id === applied && refusedWords ? (
              <Section>
                <RefusedRun />
              </Section>
            ) : null}
          </>
        ) : (
          <>
            {header}
            <Section fill>
              <Stack gap="related-compact">
                {scored.steps.map((s, i) => (
                  <StepCard
                    key={s.step.id}
                    index={i}
                    scored={s}
                    current={
                      i === scored.current || s.status.kind === "current"
                    }
                    live={live}
                    predicted={planning}
                    action={nodeAction(s.step)}
                    onDone={
                      planning || plan.id !== applied
                        ? undefined
                        : () => markDone(s.step.id)
                    }
                  />
                ))}
              </Stack>
            </Section>
            {/* In flight the Δv left is the craft's own and always worth reading; a plan in the editor that needs none has nothing to set it against. */}
            {!planning || needsAnyDv(scored.steps) ? (
              <Section>
                <DvFigures
                  scored={scored}
                  time={live.missionTime}
                  worked={live.dvVacuumWorked}
                />
              </Section>
            ) : null}
            {noPrediction && !isAeroReason(reason) ? (
              <Section>
                <UnsupportedRun />
              </Section>
            ) : null}
            {plan.id === applied && refusedWords ? (
              <Section>
                <RefusedRun />
              </Section>
            ) : null}
            {loss ? (
              <Section>
                <Text size="sm" tone="caution">
                  {controlLossLabel(loss)}
                </Text>
              </Section>
            ) : null}
          </>
        )
      }
    />
  );
}

/** `figure` marked as a predicted one where it rests on Δv worked out here. */
const markedWorked = (figure: string, worked: boolean | undefined) =>
  worked ? (
    <HeldFigure kind="modelled" caption="predicted">
      {figure}
    </HeldFigure>
  ) : (
    figure
  );

function DvFigures({
  scored,
  time,
  worked,
}: {
  scored: ScoredPlan;
  time: Value<"s"> | undefined;
  /** The Δv left is worked out here and not read from the game. */
  worked: boolean | undefined;
}) {
  const short = scored.margin?.isNegative() === true;
  return (
    <DataLineGroup>
      <DataLine label="Need">{wholeFigure(scored.need)}</DataLine>
      <DataLine label="Left in vacuum">
        {markedWorked(wholeFigure(scored.left), worked && !!scored.left)}
      </DataLine>
      <DataLine label="Margin" tone={short ? "nogo" : undefined}>
        {markedWorked(signed(scored.margin), worked && !!scored.margin)}
      </DataLine>
      <DataLine label="Reserve">{wholeFigure(scored.reserve)}</DataLine>
      {time === undefined ? null : (
        <DataLine label="At">{missionClock(time)}</DataLine>
      )}
    </DataLineGroup>
  );
}

function SmallPlan({
  plan,
  scored,
  worked,
}: {
  plan: FlightPlan;
  scored: ScoredPlan;
  worked: boolean | undefined;
}) {
  const cur =
    scored.current === undefined ? undefined : scored.steps[scored.current];
  const failing =
    scored.state.kind === "fails-at" ? scored.state.step : undefined;
  /* The next Action group step the flight has not reached. */
  const next = plan.steps.find(
    (s) =>
      s.kind === ACTION_GROUP_KIND &&
      !scored.steps
        .find((x) => x.step.id === s.id)
        ?.status.kind.startsWith("done"),
  );
  const short = scored.margin?.isNegative() === true;
  return (
    <DataLineGroup>
      <DataLine aligned label={cur ? stepName(cur.step) : "Done"}>
        {scored.current === undefined
          ? ""
          : `${scored.current + 1} of ${plan.steps.length}`}
      </DataLine>
      <DataLine aligned label="Δv margin" tone={short ? "nogo" : undefined}>
        {markedWorked(signed(scored.margin), worked && !!scored.margin)}
      </DataLine>
      {failing !== undefined ? (
        <DataLine aligned label="Short from">{`step ${failing}`}</DataLine>
      ) : next ? (
        <DataLine aligned label="Next">
          {stepTarget(next) ?? ""}
        </DataLine>
      ) : null}
    </DataLineGroup>
  );
}

registerComponent<FlightPlanConfig>({
  id: "flight-plan",
  // The scene and career reads pick the craft the plan follows, not a ground control, so the pilot keeps the plan.
  seats: ["mission-control", "pilot"],
  contributionSlots: [
    "flight-plan.steps",
    "flight-plan.pinned-steps",
    "flight-plan.objectives",
    "flight-plan.step-figures",
    "flight-plan.step-meters",
    "flight-plan.plan-figures",
  ],
  name: "Flight Plan",
  description:
    "Your vessel's flight against the plan applied to it: the current step, and the Δv the remaining steps need.",
  tags: ["telemetry", "stages"],
  defaultSize: { w: 12, h: 10 },
  /* Narrower than this the header cuts the title short on a 900 px screen. */
  minSize: { w: 9, h: 4 },
  component: FlightPlanComponent,
  channels: [
    "vessel.identity",
    "vessel.flight",
    "vessel.control",
    "vessel.orbit",
  ],
  ...read,
  // The nodes are read through a hook in the data package, which the scan does not follow into.
  optionalChannels: [
    ...read.optionalChannels,
    "vessel.maneuver",
    "vessel.parts",
    "vessel.flightModel",
    "time.warp",
  ],
  defaultConfig: {},
  actions: [],
  pushable: true,
});

export {
  type AboardContext,
  type AboardProgram,
  aboardProgram,
} from "./aboardProgram";
export { useCraftPlanId, useCraftPlanUnsent } from "./craftPlan";
export { PlanPinnedSlotContext } from "./pinnedSlot";
export type { FlightPlan } from "./plan";
export {
  type PlanAlarmRequest,
  planAlarmRequests,
  useAppliedFlightPlan,
  useFlownFlightPlan,
} from "./planAlarms";
export { PlanFiguresTab, usePlanFigureCategories } from "./planFigures";
export {
  anotherFlight,
  type FiredStepOwner,
  forgetPlanStepFired,
  handOverPlanFires,
  type PlanStepFire,
  planStepFiredAt,
  planStepsFiredOn,
  recordPlanStepFired,
  usePlanStepsFired,
} from "./planFired";
export {
  applyPlan,
  applyPlanUnsent,
  carryLaunchPlan,
  craftId,
  type FlightPlanSet,
  type LaunchedCraft,
  noteEditorCraft,
  type PlanCraft,
  type PlanEdit,
  planLaunch,
  readFlightPlanSet,
  removePlan,
  renameCraftPlan,
  resetPlanStoreCache,
  restorePlan,
  savePlan,
  savePredictedPlan,
  sendPlan,
  setFlightPlanWriter,
  setRemoteFlightPlans,
  subscribeFlightPlanSet,
  subscribePlanEdits,
  updatePlan,
  useApplyCount,
  useFlightPlanChangeBlock,
  useFlightPlans,
  useLoadedSave,
  useOpenEditorPlan,
  useSentPlan,
} from "./planStore";
export { FlightPlanUpkeep } from "./upkeep";
export { FlightPlanComponent };
