import {
  PATH_REFUSED,
  registerAugment,
  setPlanningSteps,
  useGameContext,
  usePlanningActive,
  usePlanningControlLoss,
  usePlanningModelGaps,
  usePlanningNeverEnds,
  usePlanningSettleBurns,
  useTelemetry,
} from "@ksp-gonogo/core";
import { useManeuverNodes } from "@ksp-gonogo/data";
import { useViewClockOptional } from "@ksp-gonogo/sitrep-client";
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
  DataLine,
  DataLineGroup,
  EmptyState,
  Grid,
  Inline,
  ModalProvider,
  Row,
  Stack,
  Text,
  TextField,
  useModal,
  writeQuantity,
} from "@ksp-gonogo/ui-kit";
import { useEffect, useRef, useState } from "react";
import {
  controlLossLabel,
  forecastDvDetail,
  planVerdict,
  signed,
  stepBadge,
  stepName,
  stepTarget,
  wholeFigure,
} from "./format";
import { quantityOf } from "./inputs";
import { PINNED_SLOT, usePinnedSteps, withPinned } from "./pinned";
import type { FlightPlan, PlanStep } from "./plan";
import { MANEUVER, totalNeed } from "./plan";
import "./coreFigures";
import "./coreSteps";
import { PlanEditor } from "./editor";
import {
  EditManeuver,
  EditPlacedManeuver,
  NewManeuver,
  nodeOf,
  useManeuversFollowNodes,
} from "./maneuver";
import {
  applyPlan,
  carryEditorPlan,
  EDITOR,
  type PlanCraft,
  reopenEditorPlan,
  savePlan,
  unusedPlanId,
  updatePlan,
  useAppliedPlanId,
  useFlightPlan,
  useFlightPlanChangeBlock,
  useFlightPlans,
  useLoadedSave,
} from "./planStore";
import { dvInHand, type PlanLive, type ScoredPlan, scorePlan } from "./scoring";
import { StepCard } from "./steps";
import { UnsupportedRun, useNoPredictionLabel } from "./unsupported";
import { usePlanScore } from "./usePlanScore";

/**
 * The craft a plan is applied to: the craft in the editor, or the active vessel
 * in flight, in the loaded save. `undefined` while either is not known.
 */
export function useCraftKey(): PlanCraft | undefined {
  const save = useLoadedSave();
  const { scene } = useGameContext();
  const identity = stillTrue(useTelemetry("vessel.identity"), undefined);
  /*
   * In Planning the identity comes from the predicted frames, which are absent
   * while a prediction starts and after one the provider refused. The craft is
   * still the last one heard until another is.
   */
  const lastHeard = useRef<string | undefined>(undefined);
  if (!identity?.vesselId && scene !== "Flight") lastHeard.current = undefined;
  if (identity?.vesselId) lastHeard.current = identity.vesselId;
  const craft = scene === "Editor" ? EDITOR : lastHeard.current;
  return save === undefined || craft === undefined
    ? undefined
    : { save, craft };
}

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
  const onPad = identity?.situation === Situation.PreLaunch;
  const launchUt =
    identity?.launchUt == null ? undefined : Number(identity.launchUt);
  const save = useLoadedSave();
  useEffect(() => {
    if (scene === "Editor" && save !== undefined) reopenEditorPlan(save);
  }, [scene, save]);
  useEffect(() => {
    if (scene === "Flight" && vesselId && save !== undefined) {
      carryEditorPlan({ save, vesselId, onPad, launchUt });
    }
  }, [scene, save, onPad, vesselId, launchUt]);
}

/** The id of the plan applied to the craft, carrying a plan applied in the editor onto the craft launched from it. */
export function useCraftPlanId(): string | undefined {
  useEditorPlanCarry();
  return useAppliedPlanId(useCraftKey());
}

/** The game time to stamp a plan applied now with, so it can pass to a craft launched after it. */
function useApplyUt(): () => number | undefined {
  const clock = useViewClockOptional();
  return () => clock?.confirmedEdgeUt();
}

/**
 * A step as the prediction flies it. A Maneuver step is a burn of its
 * `at`, `prograde`, `normal` and `radial`, naming its node by `node` once one
 * is placed, so the prediction flies the step and its node once.
 */
export function asFlown(step: PlanStep): PlanStep {
  if (step.kind !== MANEUVER) return step;
  const { node } = step.inputs;
  const at = quantityOf(step, "at");
  return {
    ...step,
    kind: "burn",
    inputs: {
      ...(at === undefined ? {} : { at }),
      prograde: quantityOf(step, "prograde") ?? value("m/s", 0),
      normal: quantityOf(step, "normal") ?? value("m/s", 0),
      radial: quantityOf(step, "radial") ?? value("m/s", 0),
      ...(typeof node === "string" && node ? { node } : {}),
    },
  };
}

/** The plan applied to the craft, scored against it: before flight for the whole flight ahead, in flight against the live flight. */
export function useAppliedPlan(): {
  plan: FlightPlan | undefined;
  scored: ScoredPlan | undefined;
  planning: boolean;
  live: PlanLive;
} {
  const plan = useFlightPlan(useCraftPlanId());
  const shown = withPinned(plan, usePinnedSteps());
  const score = usePlanScore(shown, true);
  const { planning } = score;
  const steps = shown?.steps;
  /* The plan applied to the craft is the one its flight is predicted through, in the editor and in planning mode in flight. */
  const predicting = usePlanningActive();
  useEffect(() => {
    if (planning || predicting) setPlanningSteps(steps?.map(asFlown));
  }, [planning, predicting, steps]);
  return {
    plan,
    scored: planning ? score.forecast : score.scored,
    planning,
    live: score.basis.live,
  };
}

/** Reports the plan's state and margin for the section's heading. */
function useReportStatus(
  scored: ScoredPlan | undefined,
  report: ModeSectionProps["reportStatus"] | undefined,
  planning: boolean,
  loss: { runs: number; of: number } | undefined,
  noPrediction: string | undefined,
  neverEnds: boolean,
): void {
  const badge = scored
    ? planVerdict(scored.state, loss, noPrediction ?? false, neverEnds)
    : undefined;
  const label = badge?.label;
  const tone: Tone | undefined = badge?.tone;
  const detail = planning
    ? forecastDvDetail(scored?.steps ?? [])
    : scored?.margin === undefined
      ? undefined
      : `margin ${signed(scored.margin)}`;
  useEffect(() => {
    report?.(
      label !== undefined && tone !== undefined
        ? { label, tone, detail }
        : undefined,
    );
  }, [label, tone, detail, report]);
}

const NO_CRAFT_FOR_PLAN = "No craft to apply a plan to";

/** A plan built from the four core steps, to start from. */
function starterPlan(id: string, hangar: boolean): FlightPlan {
  return {
    id,
    name: "New plan",
    reserve: 0.1,
    steps: hangar
      ? [
          {
            id: "s1",
            kind: "take-off",
            inputs: { pitch: value("°", 12), until: value("m", 150) },
          },
        ]
      : [
          {
            id: "s1",
            kind: "launch",
            inputs: { heading: value("°", 90) },
          },
          {
            id: "s2",
            kind: "reach-orbit",
            inputs: { body: "Kerbin", periapsis: value("km", 80) },
            needsDv: value("m/s", 3_400),
          },
        ],
  };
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
  const craft = useCraftKey();
  const plans = useFlightPlans();
  const changeBlock = useFlightPlanChangeBlock();
  const { plan, scored, planning, live } = useAppliedPlan();
  const applyUt = useApplyUt();
  const hangar =
    stillTrue(useTelemetry("editor.craft"), undefined)?.facility ===
    KspEditorFacility.SPH;
  const predicting = usePlanningActive();
  /* Planning says every gap of its models, in flight as in the editor: a gap left out would read as a figure that is known. */
  const gapsOfModels = usePlanningModelGaps();
  /* A provider's refusal is said once, by the Flight Plan widget where the step to fix is, and not again here. */
  const modelGaps =
    planning || predicting
      ? gapsOfModels.filter((g) => !g.id.startsWith(PATH_REFUSED))
      : [];
  const burns = usePlanningSettleBurns();
  const loss = usePlanningControlLoss();
  const noPrediction = useNoPredictionLabel();
  const neverEnds = usePlanningNeverEnds();
  useReportStatus(
    scored,
    reportStatus,
    planning,
    planning ? loss : undefined,
    noPrediction,
    planning && neverEnds,
  );
  useManeuversFollowNodes(plan);
  const nodes = useManeuverNodes();
  const { open, close } = useModal();
  const openApply = () => {
    const id = open(<ApplySheet craft={craft} onDone={() => close(id)} />, {
      title: "Apply plan",
    });
  };
  /* A plan made with no craft to apply it to would be saved and never shown. */
  const newPlanBlock =
    changeBlock ?? (craft === undefined ? NO_CRAFT_FOR_PLAN : undefined);
  if (!plan || !scored) {
    return (
      <Stack gap="related-compact">
        <EmptyState>No plan applied</EmptyState>
        <Inline gap="related-compact">
          <Button
            variant="primary"
            disabled={newPlanBlock !== undefined}
            disabledReason={newPlanBlock}
            onClick={() => {
              const p = starterPlan(unusedPlanId(plans.length + 1), hangar);
              savePlan(p);
              if (craft) applyPlan(craft, p.id, applyUt());
            }}
          >
            New plan
          </Button>
          <Button
            disabled={changeBlock !== undefined}
            disabledReason={changeBlock}
            onClick={openApply}
          >
            Apply plan
          </Button>
        </Inline>
      </Stack>
    );
  }
  const openSave = () => {
    const id = open(<SaveSheet plan={plan} onDone={() => close(id)} />, {
      title: "Save plan",
    });
  };
  return (
    <Stack gap="related-compact">
      {planning && changeBlock === undefined ? (
        <PlanEditor plan={plan} scored={scored} live={live} />
      ) : (
        <Stack gap="related-dense">
          {scored.steps.map((s, i) => {
            const badge =
              i === scored.current && noPrediction === undefined
                ? {
                    label: s.flagged ? "Off plan" : "On plan",
                    tone: (s.flagged ? "caution" : "go") as Tone,
                  }
                : stepBadge(s.status);
            return (
              <Grid
                key={s.step.id}
                cols="auto auto 1fr auto auto"
                gap="related-compact"
                align="center"
                data-current={i === scored.current || undefined}
                data-failed={
                  s.status.kind === "short" ||
                  s.status.kind === "likely-to-fail" ||
                  s.status.kind === "failed" ||
                  undefined
                }
              >
                <span>{i + 1}</span>
                {s.step.kind === MANEUVER ? (
                  <Button
                    variant="text"
                    disabled={changeBlock !== undefined}
                    disabledReason={changeBlock}
                    onClick={() => {
                      const placed = nodes.find((n) => n.id === nodeOf(s.step));
                      const id = open(
                        placed ? (
                          <EditPlacedManeuver
                            node={placed}
                            onDone={() => close(id)}
                          />
                        ) : (
                          <EditManeuver
                            plan={plan}
                            step={s.step}
                            onDone={() => close(id)}
                            onRemove={() => {
                              updatePlan(plan.id, (p) => ({
                                ...p,
                                steps: p.steps.filter(
                                  (x) => x.id !== s.step.id,
                                ),
                              }));
                              close(id);
                            }}
                          />
                        ),
                        { title: stepName(s.step) },
                      );
                    }}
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
          })}
          <Stack gap="related-dense">
            <span>Add step</span>
            <Inline gap="related-dense" wrap>
              <Button
                variant="ghost"
                disabled={changeBlock !== undefined}
                disabledReason={changeBlock}
                onClick={() =>
                  open(<NewManeuver plan={plan} />, { title: "Maneuver" })
                }
              >
                + Maneuver
              </Button>
            </Inline>
          </Stack>
        </Stack>
      )}
      <Inline gap="related-compact">
        <Button
          disabled={changeBlock !== undefined}
          disabledReason={changeBlock}
          onClick={openSave}
        >
          Save plan
        </Button>
        <Button
          disabled={changeBlock !== undefined}
          disabledReason={changeBlock}
          onClick={openApply}
        >
          Apply plan
        </Button>
      </Inline>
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

/** Saves the plan as it stands: its steps and the reserve. */
function SaveSheet({ plan, onDone }: { plan: FlightPlan; onDone: () => void }) {
  const [name, setName] = useState(plan.name);
  const { live, progress } = usePlanScore(plan, false).basis;
  const scored = scorePlan(plan, live, progress, undefined, true);
  return (
    <Stack gap="related">
      <TextField label="Name" value={name} onChange={setName} />
      <Stack gap="related-dense">
        {scored.steps.map((s, i) => (
          <StepCard
            key={s.step.id}
            index={i}
            scored={{ ...s, status: { kind: "unscored" } }}
            current={false}
            live={live}
            planning
          />
        ))}
      </Stack>
      <DataLineGroup>
        <DataLine label="Reserve">
          {writeQuantity(value("%", plan.reserve * 100), { decimals: 0 })}
        </DataLine>
      </DataLineGroup>
      <Inline gap="related-compact">
        <Button variant="ghost" onClick={onDone}>
          Cancel
        </Button>
        <Button
          variant="primary"
          onClick={() => {
            updatePlan(plan.id, (p) => ({
              ...p,
              name: name.trim() || p.name,
            }));
            onDone();
          }}
        >
          Save
        </Button>
      </Inline>
    </Stack>
  );
}

/** Picks a saved plan and re-scores it against this craft, the first failing step expanded. */
function ApplySheet({
  craft,
  onDone,
}: {
  craft: PlanCraft | undefined;
  onDone: () => void;
}) {
  const plans = useFlightPlans();
  const applyUt = useApplyUt();
  const [chosen, setChosen] = useState<string | undefined>(plans[0]?.id);
  const plan = plans.find((p) => p.id === chosen);
  const { live, progress } = usePlanScore(plan, false).basis;
  const scored = plan
    ? scorePlan(plan, live, progress, undefined, true)
    : undefined;
  const firstFailing = scored?.steps.findIndex(
    (s) =>
      s.status.kind === "short" ||
      s.status.kind === "likely-to-fail" ||
      s.status.kind === "failed",
  );
  if (plans.length === 0) return <EmptyState>No saved plans</EmptyState>;
  return (
    <Stack gap="related">
      <Stack gap="related-dense">
        {plans.map((p) => (
          <Row
            key={p.id}
            interactive
            selected={p.id === chosen}
            onClick={() => setChosen(p.id)}
          >
            {p.name}
          </Row>
        ))}
      </Stack>
      {plan && scored ? (
        <>
          <Stack gap="related-dense">
            {scored.steps.map((s, i) => (
              <StepCard
                key={s.step.id}
                index={i}
                scored={s}
                current={i === firstFailing}
                live={live}
              />
            ))}
          </Stack>
          <DataLineGroup>
            <DataLine label="Needs">{wholeFigure(totalNeed(plan))}</DataLine>
            <DataLine label="Has">{wholeFigure(dvInHand(live))}</DataLine>
          </DataLineGroup>
        </>
      ) : null}
      <Inline gap="related-compact">
        <Button variant="ghost" onClick={onDone}>
          Cancel
        </Button>
        <Button
          variant="primary"
          disabled={!plan || craft === undefined}
          disabledReason={!plan ? "Choose a plan" : "No craft to apply it to"}
          onClick={() => {
            if (plan && craft) applyPlan(craft, plan.id, applyUt());
            onDone();
          }}
        >
          Apply
        </Button>
      </Inline>
    </Stack>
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
