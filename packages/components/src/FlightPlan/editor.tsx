import {
  hydrate,
  isValue,
  type PlanStepInput,
  type PlanStepKind,
  type PlanStepValue,
  type Value,
  value,
} from "@ksp-gonogo/sitrep-sdk";
import {
  Button,
  type ComboboxOption,
  DataLine,
  DataLineGroup,
  Field,
  FieldLabel,
  type FilterGroup,
  Grid,
  GroupedFilterList,
  Inline,
  Select,
  Stack,
  SuggestField,
  Tag,
  TextField,
  ToggleButton,
  UnitInput,
  useModal,
  writeQuantity,
} from "@ksp-gonogo/ui-kit";
import { useId, useState } from "react";
import { stepName, triggerText } from "./format";
import { EditManeuver } from "./maneuver";
import { useContractObjectives, useObjectiveChecks } from "./objectiveChecks";
import { manualStepFor, type PlanObjective } from "./objectives";
import { usePlanPhases } from "./phases";
import {
  type FlightPlan,
  MANEUVER,
  type PlanIntent,
  type PlanStep,
} from "./plan";
import { PlannedStepCard } from "./plannedStep";
import { savePlan } from "./planStore";
import type { PlanLive, ScoredPlan } from "./scoring";
import { stepKind, useStepKinds } from "./stepKinds";
import { useTargetChoices } from "./targetChoices";

/** Whether an input is a quantity, which carries its unit in its default. */
const isQuantity = (
  input: PlanStepInput,
): input is PlanStepInput & {
  default: Value;
} => isValue(input.default);

/** What the operator typed for an input that is not a quantity: a count, or a name. */
function parsedText(
  input: PlanStepInput,
  text: string,
): PlanStepValue | undefined {
  if (typeof input.default === "string") return text.trim();
  const n = Number(text);
  return text.trim() !== "" && Number.isFinite(n) ? n : undefined;
}

/** An id not yet used by any step of the plan. */
function freshStepId(plan: FlightPlan, kind: string): string {
  const taken = new Set(plan.steps.map((s) => s.id));
  let n = plan.steps.length + 1;
  while (taken.has(`${kind}-${n}`)) n += 1;
  return `${kind}-${n}`;
}

/**
 * The plan with a step added for one objective, carrying that objective's key.
 * A step is for one objective and an objective is on one step: the plan comes
 * back unchanged when a step already carries the key, or the step's kind is not
 * one the plan knows.
 */
export function addObjectiveStep(
  plan: FlightPlan,
  objective: PlanObjective,
  step: { kind: string; inputs: Readonly<Record<string, PlanStepValue>> },
): FlightPlan {
  const def = stepKind(step.kind);
  if (!def || plan.steps.some((s) => s.objective === objective.key))
    return plan;
  return {
    ...plan,
    steps: [
      ...plan.steps,
      {
        id: freshStepId(plan, def.id),
        kind: def.id,
        inputs: { ...step.inputs },
        needsDv: def.needsDv?.(step.inputs),
        intents: [],
        objective: objective.key,
      },
    ],
  };
}

function newStep(def: PlanStepKind, id: string): PlanStep {
  const inputs = Object.fromEntries(
    Object.entries(def.inputs).map(([k, i]) => [k, i.default]),
  );
  return {
    id,
    kind: def.id,
    inputs,
    needsDv: def.needsDv?.(inputs),
    intents: [],
  };
}

/** An objective Add step offers, with the step that would be added for it. */
export interface OfferedObjective {
  objective: PlanObjective;
  step: { kind: string; inputs: Readonly<Record<string, PlanStepValue>> };
  /** Whether Planning cannot predict the objective, so the step is a manual one the operator marks done. */
  manual: boolean;
}

/**
 * The objectives Add step offers: those still to be met that no step of the plan
 * was added for, each with the step that does its work, a manual one when the
 * plan cannot predict it.
 */
export function offeredObjectives(
  objectives: readonly PlanObjective[],
  steps: readonly PlanStep[],
): readonly OfferedObjective[] {
  return objectives
    .filter(
      (o) =>
        o.state === "incomplete" && !steps.some((s) => s.objective === o.key),
    )
    .flatMap<OfferedObjective>((o) => {
      if (o.mapping) {
        return o.mapping.step
          ? [{ objective: o, step: o.mapping.step, manual: false }]
          : [];
      }
      const step = manualStepFor(o.objective);
      return step ? [{ objective: o, step, manual: true }] : [];
    });
}

/**
 * The plan's steps as editable cards, scored against the craft in the editor,
 * with Add step listing every step kind: core's first, then each contributor's
 * under its own heading.
 */
export function PlanEditor({
  plan,
  scored,
  live,
}: {
  plan: FlightPlan;
  scored: ScoredPlan;
  live: PlanLive;
}) {
  const kinds = useStepKinds().filter((k) => !k.pinned);
  const targets = useTargetChoices();
  const { open, close } = useModal();
  const replace = (steps: PlanStep[]) => savePlan({ ...plan, steps });
  const phases = usePlanPhases(plan.steps);
  const checks = useObjectiveChecks(plan);
  const objectives = offeredObjectives(useContractObjectives(), plan.steps);
  return (
    <Stack gap="related-compact">
      {scored.steps.map((s, i) => {
        const def = stepKind(s.step.kind);
        return (
          <PlannedStepCard
            key={s.step.id}
            phase={phases.find((p) => p.stepId === s.step.id)}
            index={i}
            scored={s}
            current={false}
            live={live}
            planning
            objective={checks.rows.get(s.step.id)}
            onEdit={
              def && s.step.pinned !== undefined
                ? () => {
                    open(
                      <PinnedStep
                        def={def}
                        step={s.step}
                        reason={s.step.pinned ?? ""}
                      />,
                      { title: def.name },
                    );
                  }
                : s.step.kind === MANEUVER
                  ? () => {
                      const id = open(
                        <EditManeuver
                          plan={plan}
                          step={s.step}
                          onDone={() => close(id)}
                          onRemove={() => {
                            replace(
                              plan.steps.filter((x) => x.id !== s.step.id),
                            );
                            close(id);
                          }}
                        />,
                        { title: stepName(s.step) },
                      );
                    }
                  : def
                    ? () => {
                        const id = open(
                          <EditStep
                            def={def}
                            step={s.step}
                            targets={targets}
                            onSave={(step) => {
                              replace(
                                plan.steps.map((x) =>
                                  x.id === step.id ? step : x,
                                ),
                              );
                              close(id);
                            }}
                            onRemove={() => {
                              replace(
                                plan.steps.filter((x) => x.id !== s.step.id),
                              );
                              close(id);
                            }}
                            onCancel={() => close(id)}
                          />,
                          { title: def.name },
                        );
                      }
                    : undefined
            }
          />
        );
      })}
      <AddStep
        kinds={kinds}
        objectives={objectives}
        onAdd={(k) =>
          replace([...plan.steps, newStep(k, freshStepId(plan, k.id))])
        }
        onAddObjective={(o, step) => savePlan(addObjectiveStep(plan, o, step))}
      />
    </Stack>
  );
}

/**
 * Every step kind the plan can take, as an open list of buttons grouped by the
 * source it comes from (core's steps, the waits, then each Uplink's group),
 * narrowed by the filter above it.
 */
export function AddStep({
  kinds,
  objectives,
  onAdd,
  onAddObjective,
}: {
  kinds: readonly PlanStepKind[];
  /** The active contracts' objectives that have a step to add, each with that step. */
  objectives: ReadonlyArray<{
    objective: PlanObjective;
    step: { kind: string; inputs: Readonly<Record<string, PlanStepValue>> };
    /** Whether Planning cannot predict the objective, so the step is a manual one the operator marks done. */
    manual: boolean;
  }>;
  onAdd: (kind: PlanStepKind) => void;
  onAddObjective: (
    objective: PlanObjective,
    step: { kind: string; inputs: Readonly<Record<string, PlanStepValue>> },
  ) => void;
}) {
  const groups: FilterGroup[] = [...new Set(kinds.map((k) => k.group))].map(
    (g) => ({
      id: g ?? "core",
      label: g ?? "Steps",
      items: kinds
        .filter((k) => k.group === g)
        .map((k) => ({
          id: k.id,
          label: `+ ${k.name}`,
          onSelect: () => onAdd(k),
        })),
    }),
  );
  if (objectives.length > 0) {
    groups.push({
      id: "contract-objectives",
      label: "Contract objectives",
      items: objectives.map(({ objective, step, manual }) => ({
        id: objective.key,
        label: `+ ${objective.contract}: ${objective.objective.title ?? ""}`,
        tags: [
          ...(manual ? ["Objective"] : []),
          ...(objective.optional ? ["Optional"] : []),
        ],
        onSelect: () => onAddObjective(objective, step),
      })),
    });
  }
  return (
    <GroupedFilterList
      groups={groups}
      label="Add step"
      placeholder="Filter steps..."
      emptyLabel="No step matches the filter"
    />
  );
}

/** A pinned step opened from the plan: its inputs as they are set where it comes from, which the plan cannot change or remove. */
function PinnedStep({
  def,
  step,
  reason,
}: {
  def: PlanStepKind;
  step: PlanStep;
  reason: string;
}) {
  return (
    <Stack gap="related">
      <DataLineGroup>
        {Object.entries(def.inputs).map(([k, input]) => (
          <DataLine key={k} label={input.label}>
            {shownInput(step.inputs[k])}
          </DataLine>
        ))}
      </DataLineGroup>
      <Inline gap="related-compact">
        <Button variant="ghost" disabled disabledReason={reason}>
          Remove step
        </Button>
      </Inline>
    </Stack>
  );
}

/** A step's input as a line of text: a quantity with its unit, or a name or count as it is. */
function shownInput(v: PlanStepValue | undefined): string {
  if (v === undefined) return "";
  return isValue(v) ? writeQuantity(hydrate(v)) : String(v);
}

function EditStep({
  def,
  step,
  targets,
  onSave,
  onRemove,
  onCancel,
}: {
  def: PlanStepKind;
  step: PlanStep;
  /** The names a "Pick target" step offers, read where the editor opens it, since a modal is drawn outside the stream's reach. */
  targets: readonly ComboboxOption[];
  onSave: (step: PlanStep) => void;
  onRemove: () => void;
  onCancel: () => void;
}) {
  const { open, close } = useModal();
  const idBase = useId();
  const [intents, setIntents] = useState<readonly PlanIntent[]>(step.intents);
  const [quantities, setQuantities] = useState<Record<string, Value>>(() =>
    Object.fromEntries(
      Object.entries(def.inputs).flatMap(([k, input]) => {
        if (!isQuantity(input)) return [];
        const set = step.inputs[k];
        return [
          [
            k,
            isValue(set)
              ? hydrate(set).in(input.default.unit as never)
              : input.default,
          ],
        ];
      }),
    ),
  );
  const [text, setText] = useState<Record<string, string>>(() =>
    Object.fromEntries(
      Object.entries(def.inputs)
        .filter(([, input]) => !isQuantity(input))
        .map(([k]) => [k, String(step.inputs[k] ?? "")]),
    ),
  );
  const values = Object.fromEntries(
    Object.entries(def.inputs).map(([k, input]) => [
      k,
      isQuantity(input) ? quantities[k] : parsedText(input, text[k] ?? ""),
    ]),
  );
  const invalid = Object.values(values).some(
    (v) =>
      v === undefined || v === "" || (isValue(v) && !hydrate(v).isFinite()),
  );
  return (
    <Stack gap="related">
      {Object.entries(def.inputs).map(([k, input]) =>
        isQuantity(input) ? (
          <UnitInput
            key={k}
            label={input.label}
            unit={input.default.unit}
            value={quantities[k]}
            onChange={(next) => setQuantities((q) => ({ ...q, [k]: next }))}
          />
        ) : input.options ? (
          <Field key={k}>
            <FieldLabel htmlFor={`${idBase}-${k}`}>{input.label}</FieldLabel>
            <Select
              id={`${idBase}-${k}`}
              value={text[k] ?? ""}
              onChange={(e) => {
                const v = e.target.value;
                setText((t) => ({ ...t, [k]: v }));
              }}
            >
              {input.options.map((o) => (
                <option key={o} value={o}>
                  {o}
                </option>
              ))}
            </Select>
          </Field>
        ) : def.id === "target" && k === "target" ? (
          <SuggestField
            key={k}
            label={input.label}
            value={text[k] ?? ""}
            onChange={(v) => setText((t) => ({ ...t, [k]: v }))}
            suggestions={targets}
          />
        ) : (
          <TextField
            key={k}
            label={input.label}
            value={text[k] ?? ""}
            onChange={(v) => setText((t) => ({ ...t, [k]: v }))}
            invalid={
              values[k] === undefined && typeof input.default === "number"
                ? "Not a number"
                : undefined
            }
          />
        ),
      )}
      <Stack gap="related-dense">
        {intents.map((intent, i) => (
          <Grid
            key={`${intent.group}-${intent.label}-${triggerText(intent.trigger)}`}
            cols="auto 1fr auto auto"
            gap="related-compact"
            align="center"
          >
            <Tag label={`AG${intent.group}`} name />
            <span>{intent.label}</span>
            <span>{triggerText(intent.trigger)}</span>
            <Button
              variant="ghost"
              onClick={() => setIntents(intents.filter((_, j) => j !== i))}
            >
              Remove
            </Button>
          </Grid>
        ))}
        <Inline gap="related-compact">
          <Button
            variant="ghost"
            onClick={() => {
              const id = open(
                <EditIntent
                  onSave={(intent) => {
                    setIntents([...intents, intent]);
                    close(id);
                  }}
                  onCancel={() => close(id)}
                />,
                { title: "Add intent" },
              );
            }}
          >
            + Intent
          </Button>
        </Inline>
      </Stack>
      <Inline gap="related-compact">
        <Button variant="ghost" onClick={onRemove}>
          Remove step
        </Button>
        <Button variant="ghost" onClick={onCancel}>
          Cancel
        </Button>
        <Button
          variant="primary"
          disabled={invalid}
          disabledReason="Every input needs a value"
          onClick={() => {
            const inputs = values as Record<string, PlanStepValue>;
            onSave({
              ...step,
              inputs,
              intents,
              needsDv: def.needsDv?.(inputs) ?? step.needsDv,
            });
          }}
        >
          Save
        </Button>
      </Inline>
    </Stack>
  );
}

type When = "time" | "altitude-above" | "altitude-below" | "apoapsis-above";

const WHEN_LABEL: Record<When, string> = {
  time: "At a time",
  "altitude-above": "Altitude ≥",
  "altitude-below": "Altitude ≤",
  "apoapsis-above": "Apoapsis ≥",
};

/** An action group the step fires, at a mission time or when a value crosses a threshold. */
function EditIntent({
  onSave,
  onCancel,
}: {
  onSave: (intent: PlanIntent) => void;
  onCancel: () => void;
}) {
  const [group, setGroup] = useState("1");
  const [label, setLabel] = useState("");
  const [when, setWhen] = useState<When>("altitude-above");
  const [after, setAfter] = useState<Value<"s"> | undefined>();
  const [height, setHeight] = useState<Value<"km"> | undefined>();
  const g = Number(group);
  const ok =
    Number.isInteger(g) &&
    g >= 1 &&
    (when === "time" ? after : height)?.isFinite() === true &&
    label.trim() !== "";
  return (
    <Stack gap="related">
      <TextField label="Action group" value={group} onChange={setGroup} />
      <TextField label="Action" value={label} onChange={setLabel} />
      <Inline gap="related-dense" wrap>
        {(Object.keys(WHEN_LABEL) as When[]).map((w) => (
          <ToggleButton key={w} pressed={when === w} onClick={() => setWhen(w)}>
            {WHEN_LABEL[w]}
          </ToggleButton>
        ))}
      </Inline>
      {when === "time" ? (
        <UnitInput
          label="After lift-off"
          unit="s"
          value={after}
          onChange={setAfter}
        />
      ) : (
        <UnitInput
          label={when === "apoapsis-above" ? "Apoapsis" : "Altitude"}
          unit="km"
          value={height}
          onChange={setHeight}
        />
      )}
      <Inline gap="related-compact">
        <Button variant="ghost" onClick={onCancel}>
          Cancel
        </Button>
        <Button
          variant="primary"
          disabled={!ok}
          disabledReason="Needs an action group, an action and a value"
          onClick={() =>
            onSave({
              group: g,
              label: label.trim(),
              trigger:
                when === "time" && after
                  ? { kind: "time", at: after }
                  : {
                      kind: "value",
                      quantity:
                        when === "apoapsis-above" ? "apoapsis" : "altitude",
                      op: when === "altitude-below" ? "<=" : ">=",
                      value: (height ?? value("km", 0)).in("m"),
                    },
            })
          }
        >
          Save
        </Button>
      </Inline>
    </Stack>
  );
}
