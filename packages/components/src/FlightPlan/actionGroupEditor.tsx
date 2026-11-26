import {
  ACTION_GROUP_READINGS,
  type ActionGroupSpec,
  actionGroupOf,
} from "@ksp-gonogo/core";
import { useNumericFields } from "@ksp-gonogo/data";
import { dynamicValue, value } from "@ksp-gonogo/sitrep-sdk";
import {
  Button,
  Field,
  FieldHint,
  FieldLabel,
  Inline,
  Select,
  Stack,
  Text,
  TextField,
  ToggleButton,
  UnitInput,
  writeQuantity,
} from "@ksp-gonogo/ui-kit";
import { useId, useMemo, useState } from "react";
import { READING_NAME } from "./format";
import type { IntentGroup } from "./intentGroups";
import type { PlanStep } from "./plan";

/** What an active step can wait for besides, as the dialog words them. */
const WHEN_LABELS: Readonly<Record<ActionGroupSpec["when"], string>> = {
  none: "Nothing",
  threshold: "Telemetry",
};

/** The operators an Action group step offers, in the alarms editor's own spelling. */
const OPERATORS: readonly { op: ActionGroupSpec["op"]; label: string }[] = [
  { op: ">=", label: ">=" },
  { op: "<=", label: "<=" },
];

/** A step's inputs as a plain record of what the dialog holds. */
type Draft = ActionGroupSpec;

/** The inputs a step keeps for a draft: only what its `when` needs, so a stale limit is not carried. */
function inputsOf(draft: Draft): PlanStep["inputs"] {
  const unit = ACTION_GROUP_READINGS[draft.reading ?? ""]?.unit ?? "m";
  return {
    group: draft.group,
    label: draft.label,
    armed: draft.armed ? "yes" : "no",
    when: draft.when,
    ...(draft.when === "threshold"
      ? {
          reading: draft.reading ?? "",
          op: draft.op,
          limit: value(unit, draft.limit ?? 0),
          sustain: value("s", draft.sustain),
        }
      : {}),
  };
}

/** What the step waits for once the step before it has ended, as the Fires when row reads it. */
export function firesWhen(spec: ActionGroupSpec): string {
  const unit = ACTION_GROUP_READINGS[spec.reading ?? ""]?.unit ?? "m";
  if (
    spec.when !== "threshold" ||
    spec.reading === undefined ||
    spec.limit === undefined
  )
    return "The step before ends";
  return `The step before ends and ${READING_NAME[spec.reading] ?? spec.reading} ${spec.op} ${writeQuantity({ magnitude: spec.limit, unit })}`;
}

/**
 * The dialog of an Action group step: the group and a label, whether the craft
 * fires it itself (Armed) or the operator does (Advisory), and what it waits
 * for once it is the active step. Telemetry is the alarm editor's own
 * controls: a reading that the prediction produces, an operator, a value and
 * how long it is held. Used by the Flight Plan editor for a step of the kind.
 */
export function EditActionGroup({
  groups,
  step,
  onSave,
  onRemove,
  onCancel,
}: {
  /** The groups the craft lists, read where a telemetry provider is mounted, since a dialog is drawn outside one. */
  groups: readonly IntentGroup[];
  step: PlanStep;
  onSave: (step: PlanStep) => void;
  onRemove: () => void;
  onCancel: () => void;
}) {
  const idBase = useId();
  const fields = useNumericFields();
  const [draft, setDraft] = useState<Draft>(
    () =>
      actionGroupOf(step) ?? {
        group: 1,
        label: "",
        armed: false,
        when: "none",
        op: ">=",
        sustain: 0,
      },
  );
  const set = (patch: Partial<Draft>) => setDraft((d) => ({ ...d, ...patch }));
  /* Only the readings the prediction produces, so a step is never offered one it cannot be judged on before flight. */
  const readings = useMemo(
    () =>
      fields.filter(
        (k) => `${k.topic}.${k.fieldPath}` in ACTION_GROUP_READINGS,
      ),
    [fields],
  );
  const unit = ACTION_GROUP_READINGS[draft.reading ?? ""]?.unit ?? "m";
  const thresholdInvalid =
    draft.when === "threshold" &&
    (draft.reading === undefined || draft.limit === undefined);
  return (
    <Stack gap="related">
      <Field>
        <FieldLabel htmlFor={`${idBase}-group`}>Group</FieldLabel>
        <Select
          id={`${idBase}-group`}
          value={String(draft.group)}
          onChange={(e) => set({ group: Number(e.target.value) })}
        >
          {groups.map((g) => (
            <option key={g.index} value={g.index}>
              {g.name === `AG${g.index}` ? g.name : `${g.index}: ${g.name}`}
            </option>
          ))}
        </Select>
      </Field>
      <TextField
        label="Label"
        value={draft.label}
        onChange={(label) => set({ label })}
      />
      <Field>
        <FieldLabel as="span" id={`${idBase}-armed`}>
          Armed
        </FieldLabel>
        <Inline gap="related-compact">
          <ToggleButton
            size="sm"
            aria-labelledby={`${idBase}-armed`}
            pressed={draft.armed}
            onClick={() => set({ armed: !draft.armed })}
          >
            {draft.armed ? "Armed" : "Advisory"}
          </ToggleButton>
        </Inline>
      </Field>
      <Field>
        <FieldLabel htmlFor={`${idBase}-when`}>Also wait for</FieldLabel>
        <Select
          id={`${idBase}-when`}
          value={draft.when}
          onChange={(e) =>
            set({
              when: e.target.value as Draft["when"],
              ...(e.target.value === "threshold" && draft.reading === undefined
                ? {
                    reading: readings[0]
                      ? `${readings[0].topic}.${readings[0].fieldPath}`
                      : "vessel.flight.altitudeAsl",
                    limit: 0,
                  }
                : {}),
            })
          }
        >
          {(Object.keys(WHEN_LABELS) as Draft["when"][]).map((w) => (
            <option key={w} value={w}>
              {WHEN_LABELS[w]}
            </option>
          ))}
        </Select>
      </Field>
      {draft.when === "threshold" ? (
        <>
          <Field>
            <FieldLabel htmlFor={`${idBase}-reading`}>Telemetry key</FieldLabel>
            <Select
              id={`${idBase}-reading`}
              value={draft.reading ?? ""}
              onChange={(e) => set({ reading: e.target.value })}
            >
              {readings.map((k) => (
                <option
                  key={`${k.topic}.${k.fieldPath}`}
                  value={`${k.topic}.${k.fieldPath}`}
                >
                  {k.label}
                </option>
              ))}
            </Select>
          </Field>
          <Field>
            <FieldLabel htmlFor={`${idBase}-op`}>Operator</FieldLabel>
            <Select
              id={`${idBase}-op`}
              value={draft.op}
              onChange={(e) => set({ op: e.target.value as Draft["op"] })}
            >
              {OPERATORS.map((o) => (
                <option key={o.op} value={o.op}>
                  {o.label}
                </option>
              ))}
            </Select>
          </Field>
          <UnitInput
            label="Value"
            unit={unit}
            value={dynamicValue(unit, draft.limit ?? 0)}
            onChange={(v) => set({ limit: v.valueOf() })}
          />
          <Stack gap="related-dense">
            <UnitInput
              label="Sustain"
              unit="s"
              rungs={["min", "s"]}
              value={dynamicValue("s", draft.sustain)}
              onChange={(v) =>
                set({ sustain: Math.max(0, v.in("s").valueOf()) })
              }
            />
            <FieldHint>0 = fire on first match.</FieldHint>
          </Stack>
        </>
      ) : null}
      <Field>
        <FieldLabel as="span" id={`${idBase}-fires`}>
          Fires when
        </FieldLabel>
        <Text size="sm" aria-labelledby={`${idBase}-fires`}>
          {firesWhen(draft)}
        </Text>
      </Field>
      <Inline gap="related-compact">
        <Button variant="ghost" onClick={onRemove}>
          Remove step
        </Button>
        <Button variant="ghost" onClick={onCancel}>
          Cancel
        </Button>
        <Button
          variant="primary"
          disabled={thresholdInvalid}
          disabledReason={
            thresholdInvalid
              ? "A threshold needs a reading and a value"
              : undefined
          }
          onClick={() => onSave({ ...step, inputs: inputsOf(draft) })}
        >
          Save
        </Button>
      </Inline>
    </Stack>
  );
}
