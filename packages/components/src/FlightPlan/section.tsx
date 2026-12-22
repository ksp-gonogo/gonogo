import {
  burnMomentOf,
  CORE_STEPS,
  claimPlanningSteps,
  registerAugment,
  setPlanningSteps,
  useGameContext,
  usePlanningActive,
  usePlanningContacts,
  usePlanningControlLoss,
  usePlanningFeasibility,
  usePlanningModelGaps,
  usePlanningNeverEnds,
  usePlanningOutOfDate,
  usePlanningRun,
  usePlanningRunCut,
  usePlanningSettleBurns,
  usePlanningSimulating,
  useTelemetry,
} from "@ksp-gonogo/core";
import { useManeuverNodes } from "@ksp-gonogo/data";
import {
  KspEditorFacility,
  type ModeSectionProps,
  Situation,
  stillTrue,
  type Tone,
  value,
} from "@ksp-gonogo/sitrep-sdk";
import {
  Badge,
  Button,
  ContributionsProvider,
  EmptyState,
  Grid,
  Inline,
  ModalProvider,
  Notice,
  Stack,
  Text,
  useModal,
} from "@ksp-gonogo/ui-kit";
import { useEffect } from "react";
import { withFlownCosts } from "./flownCost";
import {
  controlLossLabel,
  forecastDvDetail,
  NOT_KNOWN_BADGE,
  NOT_REACHED_BADGE,
  planningBadge,
  planVerdict,
  signed,
  stepBadge,
  stepName,
  stepTarget,
} from "./format";
import { quantityOf } from "./inputs";
import { PINNED_SLOT, usePinnedSteps, withPinned } from "./pinned";
import type { FlightPlan, PlanStep } from "./plan";
import { MANEUVER } from "./plan";
import { useOnRailsWarp, usePlanningProgress } from "./planningProgress";
import { burnSteps } from "./reachBurns";
import { relayNotice } from "./relayNotice";
import "./coreFigures";
import "./coreSteps";
import { useCraftKey, useCraftPlanId } from "./craftPlan";
import { AddFlightStep, PlanEditor, useStepFields } from "./editor";
import {
  EditManeuver,
  EditPlacedManeuver,
  NewManeuver,
  nodeOf,
} from "./maneuver";
import { PlanHeader } from "./planHeader";
import {
  discardUnreadablePlans,
  savePredictedPlan,
  updatePlan,
  useFlightPlan,
  useFlightPlanChangeBlock,
  useUnreadablePlans,
} from "./planStore";
import { MoveStep, moveStep, StepList } from "./reorder";
import { type PlanLive, type ScoredPlan, underHalf } from "./scoring";
import { stepKind } from "./stepKinds";
import { isTransfer, useTransferBurn } from "./transferNode";
import { UnsupportedRun, useNoPredictionLabel } from "./unsupported";
import { usePlanScore } from "./usePlanScore";

/**
 * A step as the prediction flies it. A Maneuver step is a burn of its
 * `at`, `prograde`, `normal` and `radial`, naming its node by `node` once one
 * is placed, so the prediction flies the step and its node once.
 */
export function asFlown(planned: PlanStep): PlanStep {
  /* The measured Δv and its mark are written from the run, so a run is not asked for again because of them. */
  const { needsDv, flown, ...bare } = planned;
  const step: PlanStep =
    needsDv === undefined && flown === undefined ? planned : bare;
  if (stepKind(step.kind)?.setsDevice)
    return { ...step, kind: CORE_STEPS.switchDevice.id };
  const { node } = step.inputs;
  if (step.kind !== MANEUVER) return step;
  const moment = burnMomentOf(step);
  const at = quantityOf(step, "at");
  return {
    ...step,
    kind: "burn",
    inputs: {
      ...(at === undefined ? {} : { at }),
      ...(moment === undefined ? {} : { moment }),
      prograde: quantityOf(step, "prograde") ?? value("m/s", 0),
      normal: quantityOf(step, "normal") ?? value("m/s", 0),
      radial: quantityOf(step, "radial") ?? value("m/s", 0),
      ...(typeof node === "string" && node ? { node } : {}),
    },
  };
}

/** The index of the first of `steps` the craft has not done, or the length of the plan when it has done them all. */
export function firstNotDone(
  steps: readonly PlanStep[] | undefined,
  done: ReadonlyMap<string, unknown>,
): number {
  const index = (steps ?? []).findIndex((s) => !done.has(s.id));
  return index < 0 ? (steps?.length ?? 0) : index;
}

/** The plan applied to the craft, scored against it: before flight for the whole flight ahead, in flight against the live flight. */
export function useAppliedPlan(): {
  plan: FlightPlan | undefined;
  scored: ScoredPlan | undefined;
  planning: boolean;
  live: PlanLive;
} {
  const plan = useFlightPlan(useCraftPlanId());
  /* The pane keeps the burn its run planned for the Transfer step, so the step can place it once Planning is left. */
  useTransferBurn(
    plan,
    plan?.steps.find((s) => isTransfer(s) && nodeOf(s) === undefined),
    useCraftKey(),
  );
  const shown = withPinned(plan, usePinnedSteps());
  const score = usePlanScore(shown, true);
  const { planning } = score;
  const steps = shown?.steps;
  /* What the run of a craft being built used on each step is that step's figure, and is kept with the plan. */
  const runs = usePlanningFeasibility();
  const outOfDate = usePlanningOutOfDate();
  useEffect(() => {
    if (!planning || !plan || !runs || outOfDate) return;
    const measured = withFlownCosts(plan.steps, runs);
    if (measured) savePredictedPlan({ ...plan, steps: measured });
  }, [planning, plan, runs, outOfDate]);
  const { reachBurns } = score.live;
  /* In flight the prediction starts from now, so it flies the plan from the first step the craft has not done. */
  const from = planning ? 0 : firstNotDone(steps, score.latched);
  /* The plan applied to the craft is the one its flight is predicted through, in the editor and in planning mode in flight. */
  const predicting = usePlanningActive();
  const feeding = planning || predicting;
  useEffect(() => (feeding ? claimPlanningSteps() : undefined), [feeding]);
  useEffect(() => {
    if (planning || predicting)
      setPlanningSteps(
        steps?.slice(from).flatMap((s) => {
          /* A Reach orbit step the craft is on its way to is flown as the burns that get it there. */
          const burns = reachBurns?.get(s.id);
          return burns ? burnSteps(s, burns) : [asFlown(s)];
        }),
        from + 1,
      );
  }, [planning, predicting, steps, from, reachBurns]);
  return {
    plan,
    scored: planning ? score.forecast : score.scored,
    planning,
    live: score.basis.live,
  };
}

/**
 * Reports the plan's state and margin for the section's heading. `pending`
 * names a prediction that is out of date or not yet back, which the heading
 * shows in place of a verdict, since there is no prediction of the plan as it
 * stands to give one.
 */
function useReportStatus(
  scored: ScoredPlan | undefined,
  report: ModeSectionProps["reportStatus"] | undefined,
  planning: boolean,
  loss: { runs: number; of: number } | undefined,
  noPrediction: string | undefined,
  neverEnds: boolean,
  runCut: boolean,
  pending: string | undefined,
  progress: string | undefined,
  predicting: boolean,
): void {
  const badged = planning || predicting;
  const shown = !scored
    ? undefined
    : planningBadge(
        planVerdict(
          scored.state,
          loss,
          noPrediction ?? false,
          neverEnds,
          runCut,
        ),
        badged,
        noPrediction === undefined ? pending : undefined,
        progress,
      );
  /* While planning a plan on plan has no badge, and its heading still says its figure. */
  const label = shown && (shown.badge?.label ?? "");
  const tone: Tone | undefined = shown && (shown.badge?.tone ?? "neutral");
  const beside = badged ? (shown?.beside ?? "") : undefined;
  const detail = planning
    ? forecastDvDetail(scored?.steps ?? [])
    : scored?.margin === undefined
      ? undefined
      : `margin ${signed(scored.margin)}`;
  useEffect(() => {
    report?.(
      label !== undefined && tone !== undefined
        ? {
            label,
            tone,
            detail,
            ...(beside !== undefined ? { progress: beside } : {}),
          }
        : undefined,
    );
  }, [label, tone, detail, beside, report]);
}

/**
 * The Flight Plan section of a mode's pane: the plan applied to the craft, one
 * row per step with its state, and the controls that save, change and apply
 * plans.
 */
/* The pane is not a widget, so it aggregates the pinned steps slot for itself, and it hosts its own dialogs so a step's dialog reads the flight and sends commands as the section does. */
function FlightPlanSection(props: Partial<ModeSectionProps> = {}) {
  return (
    <ContributionsProvider slots={[PINNED_SLOT]}>
      <ModalProvider>
        <FlightPlanSectionBody {...props} />
      </ModalProvider>
    </ContributionsProvider>
  );
}

function FlightPlanSectionBody({
  reportStatus,
}: Partial<ModeSectionProps> = {}) {
  const _craft = useCraftKey();
  const changeBlock = useFlightPlanChangeBlock();
  const { plan, scored, planning, live } = useAppliedPlan();
  const hangar =
    stillTrue(useTelemetry("editor.craft"), undefined)?.facility ===
    KspEditorFacility.SPH;
  /* A craft in flight has launched unless the game says it stands on the pad or runway. A situation not yet heard counts as on the pad. */
  const { scene } = useGameContext();
  const situation = stillTrue(
    useTelemetry("vessel.identity"),
    undefined,
  )?.situation;
  const launched =
    scene === "Flight" &&
    situation !== undefined &&
    situation !== Situation.PreLaunch;
  const predicting = usePlanningActive();
  /* Planning says every gap of its models, in flight as in the editor: a gap left out would read as a figure that is known. */
  const gapsOfModels = usePlanningModelGaps();
  const relays = relayNotice(usePlanningContacts());
  const modelGaps =
    planning || predicting
      ? [...gapsOfModels, ...(relays ? [relays] : [])]
      : [];
  const burns = usePlanningSettleBurns();
  const loss = usePlanningControlLoss();
  const noPrediction = useNoPredictionLabel();
  const flying = usePlanningSimulating() !== undefined;
  const outOfDate = usePlanningOutOfDate();
  const running = usePlanningRun().status === "running";
  const awaitingRuns = flying || outOfDate || running;
  const neverEnds = usePlanningNeverEnds();
  const runCut = usePlanningRunCut();
  /* What the heading says beside the verdict, or in place of one while nothing of the plan as it stands has been predicted yet. */
  const warped = useOnRailsWarp();
  const { progress, pending } = usePlanningProgress(
    planning || predicting || warped,
  );
  useReportStatus(
    scored,
    reportStatus,
    planning,
    planning ? loss : undefined,
    noPrediction,
    planning && neverEnds,
    planning && runCut,
    pending,
    progress,
    predicting || warped,
  );
  const nodes = useManeuverNodes();
  const { open, close } = useModal();
  const fields = useStepFields(plan);
  if (!plan || !scored) {
    return (
      <Stack gap="related-compact">
        <UnreadablePlans />
        <EmptyState>No plan applied</EmptyState>
        <PlanHeader
          plan={undefined}
          planning={planning}
          hangar={hangar}
          launched={launched}
        />
      </Stack>
    );
  }
  const pinned = scored.steps.filter((s) => s.step.pinned !== undefined).length;
  /* A step's dialog in flight: the step's editor, and for every step that can move, the controls that move it. */
  const openStep = (step: PlanStep) => {
    const placed = nodes.find((n) => n.id === nodeOf(step));
    const id: string = open(
      <Stack gap="related">
        {step.kind !== MANEUVER ? (
          fields(step, () => close(id))
        ) : placed ? (
          <EditPlacedManeuver node={placed} onDone={() => close(id)} />
        ) : (
          <EditManeuver
            plan={plan}
            step={step}
            onDone={() => close(id)}
            onRemove={() => {
              updatePlan(plan.id, (p) => ({
                ...p,
                steps: p.steps.filter((x) => x.id !== step.id),
              }));
              close(id);
            }}
          />
        )}
        <MoveStep planId={plan.id} stepId={step.id} pinned={pinned} />
      </Stack>,
      { title: stepName(step) },
    );
  };
  return (
    <Stack gap="related-compact">
      <UnreadablePlans />
      <PlanHeader
        plan={plan}
        planning={planning}
        hangar={hangar}
        launched={launched}
      />
      {planning && changeBlock === undefined ? (
        <PlanEditor plan={plan} scored={scored} live={live} />
      ) : (
        <Stack gap="related-dense">
          <StepList
            steps={scored.steps.map((s) => s.step)}
            onMove={(id, to) => updatePlan(plan.id, (p) => moveStep(p, id, to))}
            gap="related-dense"
            locked={changeBlock !== undefined}
          >
            {(i) => {
              const s = scored.steps[i];
              /*
               * While a prediction is still flying, out of date or being asked
               * for, runs already in are a partial batch or the last
               * prediction's, so no step has a verdict until it settles. A step
               * the craft has done or failed is a fact of the flight, not of
               * the prediction.
               */
              const waiting =
                predicting &&
                awaitingRuns &&
                s.status.kind !== "done" &&
                s.status.kind !== "failed";
              /* The step being flown reads On plan from the craft alone, unless the craft lacks the Δv to finish it or, once the prediction settles, its runs miss its target. */
              const runs = predicting ? s.runs : undefined;
              const missed =
                runs !== undefined && runs.of > 0 && runs.met / runs.of < 0.5;
              const badge = waiting
                ? undefined
                : i === scored.current && noPrediction === undefined
                  ? s.short
                    ? stepBadge({ kind: "short", by: s.short })
                    : missed && runs
                      ? stepBadge(underHalf(runs))
                      : {
                          label: s.flagged ? "Off plan" : "On plan",
                          tone: (s.flagged ? "caution" : "go") as Tone,
                        }
                  : s.notReached
                    ? { ...NOT_REACHED_BADGE, figure: undefined }
                    : s.notFlown || s.endNotKnown
                      ? { ...NOT_KNOWN_BADGE, figure: undefined }
                      : stepBadge(s.status);
              return (
                <Grid
                  cols="auto auto 1fr auto auto"
                  gap="related-compact"
                  align="center"
                  data-current={i === scored.current || undefined}
                  data-failed={
                    s.short !== undefined ||
                    s.status.kind === "short" ||
                    s.status.kind === "likely-to-fail" ||
                    s.status.kind === "failed" ||
                    undefined
                  }
                >
                  <span>{i + 1}</span>
                  {s.step.kind === MANEUVER ||
                  (changeBlock === undefined && s.step.pinned === undefined) ? (
                    <Button
                      variant="text"
                      disabled={changeBlock !== undefined}
                      disabledReason={changeBlock}
                      onClick={() => openStep(s.step)}
                    >
                      {stepName(s.step)}
                    </Button>
                  ) : (
                    <span>{stepName(s.step)}</span>
                  )}
                  <span>{stepTarget(s.step, burns.get(s.step.id))}</span>
                  <span>
                    {s.status.kind === "done" ? undefined : badge?.figure}
                  </span>
                  {badge ? (
                    <Badge size="sm" tone={badge.tone}>
                      {badge.label}
                    </Badge>
                  ) : (
                    <span />
                  )}
                </Grid>
              );
            }}
          </StepList>
          {changeBlock === undefined ? (
            <AddFlightStep
              plan={plan}
              launched={launched}
              onManeuver={() =>
                open(<NewManeuver plan={plan} />, { title: "Maneuver" })
              }
            />
          ) : (
            <Stack gap="related-dense">
              <span>Add step</span>
              <Inline gap="related-dense" wrap>
                <Button variant="ghost" disabled disabledReason={changeBlock}>
                  + Maneuver
                </Button>
              </Inline>
            </Stack>
          )}
        </Stack>
      )}
      <UnsupportedRun />
      {modelGaps.length > 0 ? (
        <Stack gap="related-dense">
          {modelGaps.map((gap) => (
            <Text key={gap.id} size="sm" tone="caution">
              {gap.label}
            </Text>
          ))}
        </Stack>
      ) : undefined}
      {planning && loss ? (
        <Text size="sm" tone="caution">
          {controlLossLabel(loss)}
        </Text>
      ) : undefined}
    </Stack>
  );
}

/** Says which stored plans could not be read, so one missing from the list is never missing without a word. */
function UnreadablePlans() {
  const plans = useUnreadablePlans();
  if (plans.length === 0) return null;
  return (
    <Notice
      tone="warn"
      footer={
        <Button variant="ghost" onClick={discardUnreadablePlans}>
          Discard
        </Button>
      }
    >
      <Stack gap="related-dense">
        {plans.map((p, i) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: an unreadable entry may have no id, and the list never reorders
          <span key={i}>
            {p.name
              ? `Stored plan “${p.name}” could not be read`
              : "A stored plan could not be read"}
          </span>
        ))}
      </Stack>
    </Notice>
  );
}

// In flight the Flight Plan widget shows the plan, so the section is planning mode's alone.
registerAugment({
  id: "flight-plan.pane.planning",
  augments: "mode-sections.planning",
  label: "Flight Plan",
  component: FlightPlanSection,
});

export { FlightPlanSection };
