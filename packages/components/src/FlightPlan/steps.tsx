import {
  actionGroupOf,
  usePlanningContacts,
  usePlanningPilotFacts,
} from "@ksp-gonogo/core";
import { getPilots } from "@ksp-gonogo/sitrep-sdk/registry";
import {
  Badge,
  Button,
  Card,
  ChevronDownIcon,
  ChevronRightIcon,
  Grid,
  IconButton,
  Inline,
  Meter,
  Stack,
  Tag,
  Text,
  Tooltip,
  writeQuantity,
} from "@ksp-gonogo/ui-kit";
import { type ReactNode, useEffect, useId, useRef, useState } from "react";
import {
  missionClock,
  stepBadge,
  stepName,
  stepTarget,
  stepTargetHint,
  wholeFigure,
} from "./format";
import { quantityOf } from "./inputs";
import { MANUAL_KIND } from "./manualStep";
import type { ObjectiveRow } from "./objectiveChecks";
import type { PlanLive, ScoredStep } from "./scoring";
import { stepKind } from "./stepKinds";

/** The badge of a step whose controls a pilot flying alongside the plan takes, named by the group its own steps are listed under, followed by "conflict". */
function conflictLabel(): string {
  const kind = getPilots().flatMap((p) => p.steps)[0];
  const group = kind === undefined ? undefined : stepKind(kind)?.group;
  return `${group ?? "Pilot"} conflict`;
}

/** Characters past which a step's target goes on its own line under the name. */
const LONG_TARGET = 24;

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
  detail,
  trail,
  objective,
}: {
  index: number;
  /** The contract objective this step was added for, with what the prediction made of it. A step models one objective. */
  objective?: ObjectiveRow;
  /** What opens under the step: its figures from every source. Without it the step has no control to open it. */
  detail?: ReactNode;
  /** A compact figure at the end of the step's row, shown opened or not. */
  trail?: ReactNode;
  /** Before flight: an intent shows no live value, since there is no flight to measure. */
  planning?: boolean;
  /** Makes the step's name a control that opens its editor. */
  onEdit?: () => void;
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
  const contacts = usePlanningContacts();
  /* A step that fires on what the command centre receives is placed twice the delay after its condition holds, which a prediction with no comms model cannot say. */
  const spec = actionGroupOf(step);
  const delayUnknown =
    planning &&
    spec?.when === "threshold" &&
    spec.vantage === "command" &&
    (contacts?.delay.length ?? 0) === 0;
  const conflicts = planning
    ? facts.conflicts.filter((c) => c.stepId === step.id)
    : [];
  const running = planning
    ? facts.running.filter((r) => r.stepId === step.id)
    : [];
  const waiting = planning
    ? facts.waiting.filter((w) => w.stepId === step.id)
    : [];
  const flagged = scored.flagged || conflicts.length > 0;
  const badge =
    conflicts.length > 0
      ? { tone: "caution" as const, label: conflictLabel(), figure: undefined }
      : scored.late
        ? { tone: "caution" as const, label: "Late", figure: undefined }
        : stepBadge(status, scored.runs);
  const target = stepTarget(step);
  const hint = stepTargetHint(step);
  /* A target too long to sit beside the name, such as an Uplink step's inputs, takes its own line under it, as the Δv row does. */
  const long = (target?.length ?? 0) > LONG_TARGET;
  const failed = status.kind === "short" || status.kind === "likely-to-fail";
  const tone = failed
    ? "nogo"
    : flagged
      ? "caution"
      : current
        ? "go"
        : undefined;
  return (
    <Card
      tone={tone}
      dimmed={status.kind === "done"}
      data-current={current || undefined}
      data-flagged={flagged || undefined}
      data-failed={failed || undefined}
    >
      <Stack gap="related-dense">
        <Grid
          cols={
            trail
              ? "auto auto 1fr auto auto auto auto"
              : "auto auto 1fr auto auto auto"
          }
          gap="related-compact"
          align="center"
        >
          <Inline inset>
            <Grid cols="auto auto" gap="related-packed" align="center">
              {detail ? (
                <IconButton
                  aria-label={`${open ? "Close" : "Open"} step ${index + 1} figures`}
                  aria-expanded={open}
                  aria-controls={detailId}
                  onClick={() => setOpen(!open)}
                >
                  {open ? <ChevronDownIcon /> : <ChevronRightIcon />}
                </IconButton>
              ) : null}
              <span>{index + 1}</span>
            </Grid>
          </Inline>
          {onEdit ? (
            <Button variant="text" onClick={onEdit}>
              {stepName(step)}
            </Button>
          ) : (
            <span>{stepName(step)}</span>
          )}
          {hint && !long ? (
            <Tooltip text={hint} focusable>
              <span>{target}</span>
            </Tooltip>
          ) : (
            <span>{long ? null : target}</span>
          )}
          {step.pinned !== undefined && stepKind(step.kind)?.group ? (
            <Tag label={stepKind(step.kind)?.group ?? ""} />
          ) : current && step.script ? (
            <Tag label={step.script.name} name />
          ) : (
            <span />
          )}
          {trail ?? null}
          <span>{badge?.figure}</span>
          {badge ? (
            <Badge size="sm" tone={badge.tone}>
              {badge.label}
            </Badge>
          ) : (
            <span />
          )}
        </Grid>
        {long ? (
          <Text size="xs" level="muted">
            {target}
          </Text>
        ) : null}
        {delayUnknown ? (
          <Text size="xs" level="muted">
            delay not predicted
          </Text>
        ) : null}
        {running.map((r) => (
          <span key={r.source}>{`${r.source} is still running`}</span>
        ))}
        {waiting.map((w) => (
          <Grid
            key={`${w.source}-${w.from}`}
            cols="auto 1fr auto"
            gap="related-compact"
            align="center"
          >
            <Tag label={w.source} name />
            <span>{`waits for ${w.on}`}</span>
            <Badge size="sm" tone="caution">
              Waiting
            </Badge>
          </Grid>
        ))}
        {current ? <StepProgress step={step} live={live} /> : null}
        {planning && scored.has !== undefined && step.needsDv !== undefined ? (
          <Meter
            label="Δv"
            layout="row"
            value={scored.has.max(0).min(step.needsDv)}
            capacity={step.needsDv}
            valueLabel={`${wholeFigure(scored.has.max(0))} of ${wholeFigure(step.needsDv)}`}
          />
        ) : null}
        {objective ? (
          <Grid cols="auto 1fr auto auto" gap="related-compact" align="center">
            <Tag
              label={objective.optional ? "Optional objective" : "Objective"}
            />
            <span>{objective.title}</span>
            {objective.touchdown ? (
              <span>{writeQuantity(objective.touchdown, { decimals: 0 })}</span>
            ) : (
              <span />
            )}
            {objective.result.kind === "met" ? (
              <span>{missionClock(objective.result.at)}</span>
            ) : objective.result.kind === "complete" ? (
              <Badge size="sm" tone="go">
                Met
              </Badge>
            ) : (
              <Badge size="sm" tone="nogo">
                {objective.result.kind === "failed" ? "Failed" : "Misses"}
              </Badge>
            )}
          </Grid>
        ) : null}
        {detail && open ? (
          <div id={detailId} ref={detailRef}>
            {detail}
          </div>
        ) : null}
        {current && onDone && step.kind === MANUAL_KIND ? (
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

function StepProgress({
  step,
  live,
}: {
  step: ScoredStep["step"];
  live: PlanLive;
}) {
  if (step.kind !== "reach-orbit") return null;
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
