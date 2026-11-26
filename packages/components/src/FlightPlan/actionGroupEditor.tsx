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
  TextField,
  ToggleButton,
  UnitInput,
} from "@ksp-gonogo/ui-kit";
import { useId, useMemo, useState } from "react";
import { FIRES_ON_HINT } from "../shared/firesOn";
import type { IntentGroup } from "./intentGroups";
import type { PlanStep } from "./plan";

/** The "when" choices as the dialog words them. */
const WHEN_LABELS: Readonly<Record<ActionGroupSpec["when"], string>> = {
  none: "When the plan reaches it",
  time: "At a time after lift-off",
  threshold: "At telemetry",
};

/** The operators an Action group step offers, in the alarms editor's own spelling. */
const OPERATORS: readonly { op: ActionGroupSpec["op"]; label: string }[] = [
  { op: ">=", label: ">=" },
  { op: "<=", label: "<=" },
];

/** The two places a threshold can be judged, with the alarms editor's words. */
const VANTAGES: readonly {
  vantage: ActionGroupSpec["vantage"];
  label: string;
}[] = [
  { vantage: "command", label: "Received" },
  { vantage: "scet", label: "SCET" },
];

/** A step's inputs as a plain record of what the dialog holds. */
type Draft = ActionGroupSpec;

/** The inputs a step keeps for a draft: only what its `when` needs, so a stale limit is not carried. */
function inputsOf(draft: Draft): PlanStep["inputs"] {
  const unit = ACTION_GROUP_READINGS[draft.reading ?? ""]?.unit ?? "m";
  return {
    group: draft.group,
    label: draft.label,
    when: draft.when,
    ...(draft.when === "time" && draft.after !== undefined
      ? { after: value("s", draft.after) }
      : {}),
    ...(draft.when === "threshold"
      ? {
          reading: draft.reading ?? "",
          op: draft.op,
          limit: value(unit, draft.limit ?? 0),
          sustain: value("s", draft.sustain),
          vantage: draft.vantage,
        }
      : {}),
  };
}

/**
 * The dialog of an Action group step: the group and a label, then when it
 * fires. With no "when" nothing fires it. At a time it is
 * seconds after lift-off. At telemetry it is the alarm editor's own controls: a
 * reading that the prediction produces, an operator, a value, how long it is
 * held, and where it is judged. Used by the Flight Plan editor for a step of
 * the kind.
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
        when: "none",
        op: ">=",
        sustain: 0,
        vantage: "scet",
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
  const timeInvalid = draft.when === "time" && draft.after === undefined;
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
        <FieldLabel htmlFor={`${idBase}-when`}>When</FieldLabel>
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
      {draft.when === "time" ? (
        <UnitInput
          label="Time after lift-off"
          unit="s"
          rungs={["h", "min", "s"]}
          value={
            draft.after === undefined ? null : dynamicValue("s", draft.after)
          }
          onChange={(v) => set({ after: v.in("s").valueOf() })}
        />
      ) : null}
      {draft.when === "threshold" ? (
        <>
          <Field>
            <FieldLabel as="span" id={`${idBase}-vantage`}>
              Fires on
            </FieldLabel>
            <Inline
              gap="related-compact"
              role="radiogroup"
              aria-labelledby={`${idBase}-vantage`}
            >
              {VANTAGES.map((o) => (
                <ToggleButton
                  key={o.vantage}
                  size="sm"
                  role="radio"
                  aria-checked={draft.vantage === o.vantage}
                  pressed={draft.vantage === o.vantage}
                  onClick={() => set({ vantage: o.vantage })}
                >
                  {o.label}
                </ToggleButton>
              ))}
            </Inline>
            <FieldHint>{FIRES_ON_HINT[draft.vantage]}</FieldHint>
          </Field>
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
      <Inline gap="related-compact">
        <Button variant="ghost" onClick={onRemove}>
          Remove step
        </Button>
        <Button variant="ghost" onClick={onCancel}>
          Cancel
        </Button>
        <Button
          variant="primary"
          disabled={thresholdInvalid || timeInvalid}
          disabledReason={
            thresholdInvalid
              ? "A threshold needs a reading and a value"
              : timeInvalid
                ? "A time after lift-off needs a time"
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
