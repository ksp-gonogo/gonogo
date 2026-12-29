import {
  actionGroupOf,
  CORE_STEPS,
  tourTarget,
  unknownBodyOf,
  usePlanningApexAltitude,
  usePlanningCentre,
  usePlanningEngineRefusals,
  usePlanningNotPredicted,
  usePlanningPilotFacts,
  usePlanningSettleBurns,
  usePlanningStepMisses,
  usePlanningStepReasons,
  usePlanningStepUnknown,
  waitUntil,
} from "@ksp-gonogo/core";
import { type Value, value } from "@ksp-gonogo/sitrep-sdk";
import {
  Badge,
  Button,
  Card,
  ChevronDownIcon,
  ChevronRightIcon,
  Cluster,
  DataLine,
  DataLineGroup,
  Disclosure,
  Grid,
  IconButton,
  Inline,
  Meter,
  NoHoverOnly,
  NULL_DISPLAY,
  ObjectiveRow,
  SpokenAs,
  Stack,
  Tag,
  Text,
  Tooltip,
  VisuallyHidden,
  writeQuantity,
} from "@ksp-gonogo/ui-kit";
import { type ReactNode, useEffect, useId, useRef, useState } from "react";
import { DvLine, stepUsesDv } from "./dvLine";
import {
  likelyToFailTip,
  missionClock,
  NOT_KNOWN_BADGE,
  NOT_PREDICTED_BADGE,
  NOT_REACHED_BADGE,
  progressToward,
  runCutTip,
  stepBadge,
  stepName,
  stepTarget,
  stepTargetHint,
  unknownReason,
  wholeFigure,
} from "./format";
import { quantityOf, textOf } from "./inputs";
import { MANUAL_KIND } from "./manualStep";
import type { ObjectiveRow as CheckedObjective } from "./objectiveChecks";
import type { PlanStep } from "./plan";
import type { PlanLive, ScoredStep, StepStatus } from "./scoring";
import { stepKind } from "./stepKinds";
import { unknownTargetOf } from "./stepSuggestions";
import { useBodyNames, useTargetChoices } from "./targetChoices";

/** The controls a script holds as a step card names them, in the order it names them. */
const CONTROL_WORDS = [
  ["throttle", "throttle"],
  ["attitude", "steering"],
] as const;

/** A line of a step card about a script that touches the step: what passes between them, and the script's file. */
function ScriptRow({ text, source }: { text?: string; source?: string }) {
  return (
    <Grid cols="1fr auto" gap="related-compact" align="center">
      <Text size="xs" level="muted">
        {text}
      </Text>
      {source !== undefined ? <Tag label={source} name /> : null}
    </Grid>
  );
}

/** The row of a step in flight when a script stopped on an error: the script's file and line. */
function ErrorRow({
  source,
  line,
  badged,
}: {
  source: string;
  line: number | undefined;
  badged: boolean;
}) {
  return (
    <Grid cols="auto 1fr auto" gap="related-compact" align="center">
      <Tag label={source} name />
      <Text size="xs">{line === undefined ? null : `line ${line}`}</Text>
      {badged ? (
        <Badge size="sm" tone="nogo">
          Error
        </Badge>
      ) : null}
    </Grid>
  );
}

/** The room the control that opens a step takes, on a pointer and on a touch screen, with its glyph unseen inside so the row keeps the same baseline. */
const ARROW_SIZE = "max(24px, var(--control-height-touch))";
const ARROW_ROOM = {
  display: "inline-flex",
  alignItems: "center",
  justifyContent: "center",
  width: ARROW_SIZE,
  height: ARROW_SIZE,
  visibility: "hidden",
} as const;

/** Characters past which a step's target goes on its own line under the name. */
const LONG_TARGET = 24;

/** Whether the craft fires an Action group step itself, as a badge: red for Armed, neutral for Advisory. A step that only reminds the operator to switch a device is always Advisory. Nothing for a step of another kind. */
function armedBadge(step: PlanStep) {
  const spec = actionGroupOf(step);
  if (!spec && !stepKind(step.kind)?.setsDevice) return null;
  return spec?.armed ? (
    <Badge size="sm" tone="nogo">
      Armed
    </Badge>
  ) : (
    <Badge size="sm" tone="neutral">
      Advisory
    </Badge>
  );
}

/**
 * One step of a plan as a card: its number, name, target and state. The
 * current step also shows its progress. A step that is late is drawn with a
 * caution edge, and one that fails with a nogo edge.
 */
export function StepCard({
  index,
  scored,
  current,
  live,
  onEdit,
  onDone,
  planning = false,
  predicted = false,
  gutterNumber,
  detail,
  trail,
  objective,
  action,
}: {
  index: number;
  /** The contract objective this step was added for, with what the prediction made of it. A step models one objective. */
  objective?: CheckedObjective;
  /** What opens under the step: its figures from every source. Without it the step has no control to open it. */
  detail?: ReactNode;
  /** A compact figure at the end of the step's row, shown opened or not. */
  trail?: ReactNode;
  /** Set where the list draws the step's number in the gutter beside the card, which the card then draws only where there is no pointer to hover with. `named` says the row's own name already gives the number. */
  gutterNumber?: { named: boolean };
  /** Before flight: an intent shows no live value, since there is no flight to measure. */
  planning?: boolean;
  /** For a card without the planning rows that still reads a predicted flight, such as the dashboard tile in planning: its badge says where a script stalls the step or stops on an error. */
  predicted?: boolean;
  /** Makes the step's name a control that opens its editor. */
  onEdit?: () => void;
  /** The step's own control at the foot of the card, such as the one placing a Maneuver step's node. */
  action?: ReactNode;
  /** Shows a Done control on a manual step being flown, which marks it done. */
  onDone?: () => void;
  scored: ScoredStep;
  current: boolean;
  live: PlanLive;
}) {
  const { step, status } = scored;
  const [open, setOpen] = useState(false);
  const detailId = useId();
  const detailRef = useRef<HTMLDivElement>(null);
  /* An opened step is brought fully into view, so its figures are never left cut off at the foot of the pane. */
  useEffect(() => {
    if (open) detailRef.current?.scrollIntoView?.({ block: "nearest" });
  }, [open]);
  const facts = usePlanningPilotFacts();
  const refusals = usePlanningEngineRefusals();
  const burns = usePlanningSettleBurns();
  const reasons = usePlanningStepReasons();
  const unknownNow = usePlanningStepUnknown(step.id);
  const misses = usePlanningStepMisses();
  const notPredicted = usePlanningNotPredicted();
  const centre = usePlanningCentre();
  const apex = usePlanningApexAltitude();
  const bodies = useBodyNames();
  const targetChoices = useTargetChoices();
  const unknownBody = planning ? unknownBodyOf(step, bodies) : undefined;
  const unknownTarget = planning
    ? unknownTargetOf(step, targetChoices)
    : undefined;
  const touching = <T extends { stepId: string }>(all: readonly T[]) =>
    planning || predicted ? all.filter((f) => f.stepId === step.id) : [];
  const errors = touching(facts.errors);
  /* A script's error on a step speaks for it there, in place of what it flew the step with until then. */
  /* What a script flies is said in rows, which only the planning card has. What it gives and waits for, and why a step stalls, the dashboard tile reading a prediction says too. */
  const flies = planning
    ? touching(facts.flies).filter(
        (f) => !errors.some((e) => e.source === f.source),
      )
    : [];
  const gives = touching(facts.gives);
  const waits = touching(facts.waits);
  const stall = touching(facts.stalls)[0];
  const refused = planning
    ? [
        ...new Set(
          refusals.filter((r) => r.stepId === step.id).map((r) => r.text),
        ),
      ]
    : [];
  const armed = armedBadge(step);
  /* A step the run had not reached when its script read what the prediction does not carry; the first of them says what was read. */
  const unpredicted =
    !scored.short && notPredicted?.steps.has(step.id) === true;
  const firstUnpredicted =
    unpredicted && [...(notPredicted?.steps ?? [])][0] === step.id;
  const judged: StepStatus = scored.short
    ? { kind: "short", by: scored.short }
    : status;
  /* What a script makes of the step, which stands in place of the plan's own verdict on it. */
  const scripted =
    stall && !stall.failed
      ? "Stalls"
      : stall || errors.length > 0
        ? "Error"
        : undefined;
  /* The planning card says a step in flight when a script stopped in that script's row, so only a Wait for it takes the badge there. */
  const inRow = planning && !stall;
  const badge = scripted
    ? inRow
      ? undefined
      : { tone: "nogo" as const, label: scripted, figure: undefined }
    : unpredicted
      ? { ...NOT_PREDICTED_BADGE, figure: undefined }
      : scored.notReached
        ? { ...NOT_REACHED_BADGE, figure: undefined }
        : scored.notFlown || scored.endNotKnown
          ? { ...NOT_KNOWN_BADGE, figure: undefined }
          : scored.late
            ? { tone: "caution" as const, label: "Late", figure: undefined }
            : stepBadge(judged, scored.runs);
  const target = stepTarget(step, burns.get(step.id));
  const hint = stepTargetHint(step);
  /* A target too long to sit beside the name, such as an Uplink step's inputs, takes its own line under it, as the Δv row does. So does the target of a step carrying the Armed or Advisory badge, whose name and badge already fill the row. */
  const long = (target?.length ?? 0) > LONG_TARGET || armed !== null;
  const failed =
    scripted !== undefined ||
    judged.kind === "short" ||
    status.kind === "likely-to-fail" ||
    status.kind === "failed";
  const tone = failed
    ? "nogo"
    : scored.flagged
      ? "caution"
      : current
        ? "go"
        : undefined;
  return (
    <Card
      tone={tone}
      dimmed={status.kind === "done"}
      data-current={current || undefined}
      data-flagged={scored.flagged || undefined}
      data-failed={failed || undefined}
      {...(planning ? tourTarget("plan-step") : {})}
    >
      <Stack gap="related-dense">
        {/* The state and its figure drop under the name where the card has no room beside it, so neither is ever cut off. */}
        <Grid cols="auto minmax(0, 1fr)" align="baseline" gap="related-dense">
          {/* In the plan editor a remove control is drawn over the card's left edge on hover, so the first control starts clear of it. */}
          <div>
            <Inline inset>
              <Inline inset={planning}>
                <Inline inset={planning}>
                  <Grid
                    cols="auto auto"
                    gap="related-dense"
                    align="center"
                    /* Clear of the remove control the row draws over its left edge, so a click beside the open control cannot land on it. */
                    style={planning ? { marginLeft: "0.5rem" } : undefined}
                  >
                    {detail ? (
                      <IconButton
                        aria-label={`${open ? "Close" : "Open"} step ${index + 1} figures`}
                        aria-expanded={open}
                        aria-controls={detailId}
                        onClick={() => setOpen(!open)}
                      >
                        {open ? <ChevronDownIcon /> : <ChevronRightIcon />}
                      </IconButton>
                    ) : planning ? (
                      /* A step with nothing to open keeps the control's room, so every name in the plan starts on one line. */
                      <span aria-hidden style={ARROW_ROOM}>
                        <ChevronRightIcon />
                      </span>
                    ) : null}
                    {gutterNumber ? (
                      <NoHoverOnly
                        aria-hidden={gutterNumber.named || undefined}
                      >
                        {index + 1}
                      </NoHoverOnly>
                    ) : (
                      /* Centred beside the open control, the figure sits above the name's baseline; the offset puts both on one baseline. */
                      <span style={{ position: "relative", top: "0.19em" }}>
                        {index + 1}
                      </span>
                    )}
                  </Grid>
                </Inline>
              </Inline>
            </Inline>
            {/* The edit button the row draws under its number takes no room of its own, so the gutter keeps it here. */}
            {onEdit ? <div aria-hidden style={{ height: "1.5rem" }} /> : null}
          </div>
          <Cluster wrap align="baseline" style={{ columnGap: 0 }}>
            <Inline
              wrap
              gap="related-dense"
              style={{ alignItems: "baseline", flex: "1 1 auto" }}
            >
              {onEdit ? (
                <Button variant="text" onClick={onEdit}>
                  {stepName(step)}
                </Button>
              ) : (
                <span>{stepName(step)}</span>
              )}
              {long ? null : hint ? (
                <Tooltip text={hint} announce={false}>
                  <span style={{ whiteSpace: "nowrap" }}>
                    {waitUntil(step) === "time elapsed" ? (
                      <SpokenAs words={hint}>{target}</SpokenAs>
                    ) : (
                      <>
                        {target}
                        <VisuallyHidden data-unit-word="">{`, ${hint}`}</VisuallyHidden>
                      </>
                    )}
                  </span>
                </Tooltip>
              ) : target !== undefined ? (
                <span style={{ whiteSpace: "nowrap" }}>{target}</span>
              ) : null}
              {current && step.script ? (
                <Tag label={step.script.name} name />
              ) : null}
            </Inline>
            {badge || armed ? (
              <Cluster
                justify="end"
                align="baseline"
                gap="related-compact"
                style={{ marginLeft: "auto", flexShrink: 0 }}
              >
                {armed}
                {badge?.figure !== undefined ? (
                  <span>{badge.figure}</span>
                ) : null}
                {badge ? (
                  <Tooltip
                    text={
                      status.kind === "likely-to-fail" &&
                      badge.label === "Likely to fail"
                        ? likelyToFailTip(
                            status,
                            misses.get(step.id),
                            centre,
                            progressToward(
                              step,
                              apex,
                              status.drawn === true ||
                                status.of !== 1 ||
                                centre !== 0,
                            ),
                          )
                        : status.kind === "run-cut" && badge.label === "Run cut"
                          ? runCutTip(status)
                          : undefined
                    }
                    focusable
                  >
                    <Badge size="sm" tone={badge.tone}>
                      {badge.label}
                    </Badge>
                  </Tooltip>
                ) : null}
              </Cluster>
            ) : null}
            {trail ? (
              <Cluster justify="end" style={{ flexBasis: "100%" }}>
                {trail}
              </Cluster>
            ) : null}
          </Cluster>
        </Grid>
        {long ? (
          <Text size="xs" level="muted">
            {target}
          </Text>
        ) : null}
        {scored.unknown && unknownNow.length > 0 ? (
          <UnknownLine unknown={unknownNow} />
        ) : null}
        {unknownBody !== undefined ? (
          <Text size="xs" level="muted">
            {`No body named "${unknownBody}"`}
          </Text>
        ) : null}
        {unknownTarget !== undefined ? (
          <Text size="xs" level="muted">
            {`No body or craft named "${unknownTarget}"`}
          </Text>
        ) : null}
        {(scored.notFlown || scored.endNotKnown) && reasons.has(step.id) ? (
          <Text size="xs" level="muted">
            {reasons.get(step.id)}
          </Text>
        ) : null}
        {firstUnpredicted ? (
          <Text size="xs" level="muted">
            {notPredicted?.text}
          </Text>
        ) : null}
        {scored.behindUnknown !== undefined ? (
          <Text size="xs" level="muted">
            {`Follows step ${scored.behindUnknown}, which is not known`}
          </Text>
        ) : null}
        {refused.map((text) => (
          <Text key={text} size="xs" level="muted">
            {text}
          </Text>
        ))}
        {(planning || predicted) && stall && !stall.failed ? (
          <ScriptRow text={stall.on} source={stall.source} />
        ) : null}
        {waits.map((w) => (
          <ScriptRow
            key={`waits-${w.source}-${w.text}`}
            text={w.text}
            source={w.source}
          />
        ))}
        {(planning ? errors : []).map((e) => (
          <ErrorRow
            key={`error-${e.source}-${e.line}`}
            source={e.source}
            line={e.line}
            /* A step already badged Error is not badged twice. */
            badged={!stall?.failed}
          />
        ))}
        {flies.map((f) => (
          <ScriptRow
            key={`flies-${f.source}`}
            text={`flies ${CONTROL_WORDS.filter(([c]) => f.controls.includes(c))
              .map(([, word]) => word)
              .join(", ")}${f.overrides ? ", overrides heading" : ""}${
              f.releasedAt === undefined
                ? ""
                : `, let go at ${missionClock(value("s", f.releasedAt))}`
            }`}
            source={f.source}
          />
        ))}
        {gives.map((g) => (
          <ScriptRow
            key={`gives-${g.source}-${g.what}`}
            text={`gives ${g.what}`}
            source={g.source}
          />
        ))}
        {current ? <StepProgress step={step} live={live} /> : null}
        {planning && stepUsesDv(scored.runs) ? (
          <DvLine runs={scored.runs} />
        ) : null}
        {objective ? (
          <ObjectiveRow
            as="div"
            lead={
              <Tag
                label={objective.optional ? "Optional objective" : "Objective"}
              />
            }
            state={objective.mark}
            expectedToFail={objective.result.kind === "missed"}
            title={objective.title}
            trailing={<ObjectiveValue objective={objective} />}
          />
        ) : null}
        {action ? <Cluster justify="end">{action}</Cluster> : null}
        {detail && open ? (
          <div id={detailId} ref={detailRef}>
            {detail}
          </div>
        ) : null}
        {current &&
        onDone &&
        step.kind === MANUAL_KIND &&
        step.objective === undefined ? (
          <Grid cols="1fr auto" gap="related-compact" align="center">
            <span />
            <Button variant="primary" onClick={onDone}>
              Done
            </Button>
          </Grid>
        ) : null}
      </Stack>
    </Card>
  );
}

/** The live reading of a step's goal against the goal, drawn on the current step: a meter where the goal is a height, a label and value row where it is a body or a landing. */
function StepProgress({
  step,
  live,
}: {
  step: ScoredStep["step"];
  live: PlanLive;
}) {
  switch (step.kind) {
    case "launch":
      return (
        <HeightMeter
          label="Altitude"
          reached={live.altitude}
          goal={
            quantityOf(step, "clearAltitude")?.in("m") ?? value("m", 10_000)
          }
        />
      );
    case CORE_STEPS.takeOff.id: {
      const asked = quantityOf(step, "until");
      return (
        <HeightMeter
          label="Height"
          reached={
            live.altitude && live.padAltitude
              ? live.altitude.minus(live.padAltitude)
              : undefined
          }
          goal={
            asked?.isPositive()
              ? asked.in("m")
              : CORE_STEPS.takeOff.inputs.until
          }
        />
      );
    }
    case "transfer": {
      if (textOf(step, "to") === undefined) return null;
      return (
        <DataLineGroup>
          <DataLine label="Body">{live.body ?? NULL_DISPLAY}</DataLine>
        </DataLineGroup>
      );
    }
    case "land": {
      if (textOf(step, "on") === undefined) return null;
      return (
        <DataLineGroup>
          <DataLine label="Body">{live.body ?? NULL_DISPLAY}</DataLine>
          <DataLine label="Landed">
            {live.landed === undefined
              ? NULL_DISPLAY
              : live.landed
                ? "Yes"
                : "No"}
          </DataLine>
        </DataLineGroup>
      );
    }
    case "reach-orbit":
      return <OrbitMeters step={step} live={live} />;
    default:
      return null;
  }
}

function HeightMeter({
  label,
  reached,
  goal,
}: {
  label: string;
  reached: Value<"m"> | undefined;
  goal: Value<"m">;
}) {
  return (
    <Meter
      label={label}
      layout="row"
      value={reached === undefined ? null : reached.max(0)}
      capacity={goal}
      valueLabel={
        reached === undefined
          ? undefined
          : `${wholeFigure(reached.max(0))} of ${wholeFigure(goal)}`
      }
    />
  );
}

function OrbitMeters({
  step,
  live,
}: {
  step: ScoredStep["step"];
  live: PlanLive;
}) {
  const capacity = quantityOf(step, "periapsis");
  if (capacity === undefined) return null;
  return (
    <Stack gap="related-dense">
      <Meter
        label="Apoapsis"
        layout="row"
        value={live.apoapsis === undefined ? null : live.apoapsis.max(0)}
        capacity={capacity}
        valueLabel={
          live.apoapsis === undefined
            ? undefined
            : `${wholeFigure(live.apoapsis)} of ${wholeFigure(capacity)}`
        }
      />
      <Meter
        label="Periapsis"
        layout="row"
        value={live.periapsis === undefined ? null : live.periapsis.max(0)}
        capacity={capacity}
        valueLabel={
          live.periapsis === undefined
            ? undefined
            : `${wholeFigure(live.periapsis)} of ${wholeFigure(capacity)}`
        }
      />
    </Stack>
  );
}

/** The prediction's verdict on an objective as the value at the end of its row, each figure named and given with what it is judged against. A miss itself is the row's mark. Nothing for an objective the game has already settled. */
function ObjectiveValue({ objective }: { objective: CheckedObjective }) {
  const { result, touchdown, touchdownLimit, shortfall } = objective;
  if (result.kind === "met") {
    return (
      <span style={{ color: "var(--color-go-text)" }}>
        {`met at ${missionClock(result.at)}`}
      </span>
    );
  }
  if (result.kind !== "missed") return null;
  if (touchdown) {
    const speed = writeQuantity(touchdown, { decimals: 0 });
    return (
      <span>
        {touchdownLimit
          ? `touchdown ${speed}, craft limit ${writeQuantity(touchdownLimit, { decimals: 0 })}`
          : `touchdown ${speed}`}
      </span>
    );
  }
  if (shortfall) {
    const noun =
      shortfall.quantity === "speed" ? "peak speed" : shortfall.quantity;
    return (
      <span>
        {`${noun} ${writeQuantity(shortfall.reached, { decimals: 0 })}, needs ${writeQuantity(shortfall.needs, { decimals: 0 })}`}
      </span>
    );
  }
  return null;
}

function UnknownLine({
  unknown,
}: {
  unknown: readonly { resource: string; name?: string }[];
}) {
  const { line, more } = unknownReason(unknown);
  return (
    <>
      <Text size="xs" level="muted">
        {line}
      </Text>
      {more.length > 0 ? (
        <Disclosure label="All" variant="inline" panelHeight="auto">
          <Text size="xs" level="muted">
            {more.join(", ")}
          </Text>
        </Disclosure>
      ) : null}
    </>
  );
}
