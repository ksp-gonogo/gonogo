import { orbitsBySentence, railTagsForCommand } from "@ksp-gonogo/sitrep-sdk";
import { ArrowRightIcon, CloseIcon } from "@ksp-gonogo/ui";
import {
  CommandList,
  type CommandLossEntry,
  IconButton,
  Row,
  Stack,
  Text,
} from "@ksp-gonogo/ui-kit";
import { PRESETS } from "./presets";
import type {
  ArmedTrigger,
  NoPlanReason,
  TriggerFailure,
} from "./triggerTypes";

interface ArmedTriggersListProps {
  triggers: readonly ArmedTrigger[];
  onCancel: (id: string) => void;
  /** Why cancelling is unavailable; the buttons are disabled while it is set. */
  disabledReason?: string;
}

export function ArmedTriggersList({
  triggers,
  onCancel,
  disabledReason,
}: ArmedTriggersListProps) {
  if (triggers.length === 0) return null;
  return (
    <Stack as="ul" style={LIST_STYLE}>
      {triggers.map((t) => {
        const presetLabel =
          PRESETS.find((p) => p.id === t.inputs.preset)?.label ??
          t.inputs.preset;
        return (
          <Row key={t.id} style={ARMED_ROW_STYLE}>
            <div style={MAIN_STYLE}>
              <div style={PRIMARY_STYLE}>
                {t.dataKey} {t.op} {t.value}
              </div>
              <div style={META_STYLE}>
                <ArrowRightIcon size={11} /> {presetLabel}
              </div>
              {t.sent && (
                <Text tone="warn" size="xs">
                  Adding maneuver node
                </Text>
              )}
              {t.failure && <FiredTriggerFailure failure={t.failure} />}
            </div>
            {!t.sent && (
              <IconButton
                type="button"
                disabled={disabledReason !== undefined}
                disabledReason={disabledReason}
                onClick={() => onCancel(t.id)}
                aria-label={
                  t.failure ? "Dismiss fired trigger" : "Cancel armed trigger"
                }
              >
                <CloseIcon size={12} />
              </IconButton>
            )}
          </Row>
        );
      })}
    </Stack>
  );
}

/** What a fired trigger's plan came to instead of a node, in plain words. */
const NO_PLAN_SENTENCE: Record<NoPlanReason, string> = {
  "no-orbit": "Fired with no orbit it can plan from. Nothing was sent.",
  "no-target": "Fired with no target to plan against. Nothing was sent.",
  "not-computable":
    "Fired, but no plan could be computed from the live orbit. Nothing was sent.",
  error: "Fired, but computing the plan failed. Nothing was sent.",
};

/** Each burn's outcome in the kit's own words, one list per kind, so a refusal is never called a failure or the reverse. */
function FiredTriggerFailure({ failure }: { failure: TriggerFailure }) {
  if (failure.kind === "no-plan") {
    return (
      <Text tone="warn" size="xs">
        {NO_PLAN_SENTENCE[failure.reason]}
        {failure.refusal
          ? ` ${orbitsBySentence()} said: ${failure.refusal}`
          : ""}
      </Text>
    );
  }
  return (
    <>
      {failure.refused.length > 0 && (
        <CommandList
          kind="refused"
          live={false}
          entries={failure.refused.map((r) => ({ ...r, tags: tagsOf(r) }))}
        />
      )}
      {failure.lost.length > 0 && (
        <CommandList
          kind="lost"
          live={false}
          entries={failure.lost.map((r) => ({ ...r, tags: tagsOf(r) }))}
        />
      )}
      {failure.undelivered.length > 0 && (
        <CommandList
          kind="undelivered"
          live={false}
          entries={failure.undelivered.map((r) => ({ ...r, tags: tagsOf(r) }))}
        />
      )}
      {failure.failed.length > 0 && (
        <CommandList
          kind="failed"
          live={false}
          entries={failure.failed.map((r) => ({ ...r, tags: tagsOf(r) }))}
        />
      )}
    </>
  );
}

function tagsOf(entry: CommandLossEntry) {
  return railTagsForCommand(entry.command ?? "");
}

/** The gap is named, not sized, so a surrounding card tightens it like everything else. */
const LIST_STYLE = {
  gap: "var(--gap-related)",
  listStyle: "none",
  margin: 0,
  padding: 0,
} as const;

/** A warned card on the kit's Row, with the surface inset in place of a row's hairline padding. */
const ARMED_ROW_STYLE = {
  padding: "var(--inset-surface)",
  background: "var(--color-surface-panel)",
  border: "var(--border-width-hairline) solid var(--color-warn-mark)",
  borderRadius: "var(--radius-regular)",
} as const;

const MAIN_STYLE = {
  display: "flex",
  flexDirection: "column",
  gap: "var(--gap-line)",
  minWidth: 0,
} as const;

const PRIMARY_STYLE = {
  fontSize: "var(--font-size-value)",
  color: "var(--color-warn-text)",
  fontWeight: "var(--font-weight-semibold)",
  letterSpacing: "calc(0.02em * var(--tracking-scale))",
} as const;

const META_STYLE = {
  fontSize: "var(--font-size-caption)",
  color: "var(--color-text-dim)",
  letterSpacing: "calc(0.04em * var(--tracking-scale))",
  display: "inline-flex",
  alignItems: "center",
  gap: "var(--gap-related)",
} as const;
