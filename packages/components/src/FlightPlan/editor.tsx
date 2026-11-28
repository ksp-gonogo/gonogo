import {
  ACTION_GROUP_KIND,
  bodySpelling,
  CORE_STEPS,
  namesABody,
  usePlanningDeviceNames,
  usePlanningEngineTitles,
  usePlanningSettles,
} from "@ksp-gonogo/core";
import { CELESTIAL_FACTS, useProcessor } from "@ksp-gonogo/sitrep-client";
import {
  hydrate,
  isValue,
  type PlanStepInput,
  type PlanStepKind,
  type PlanStepValue,
  type Value,
} from "@ksp-gonogo/sitrep-sdk";
import {
  Button,
  CloseIcon,
  type ComboboxOption,
  DataLine,
  DataLineGroup,
  Field,
  FieldLabel,
  type FilterGroup,
  GroupedFilterList,
  HoverAction,
  IconButton,
  Inline,
  NULL_DISPLAY,
  Select,
  Stack,
  SuggestField,
  TextField,
  UnitInput,
  useModal,
  writeQuantity,
} from "@ksp-gonogo/ui-kit";
import { type ReactNode, useId, useMemo, useState } from "react";
import { aboardProgram } from "./aboardProgram";
import { EditActionGroup } from "./actionGroupEditor";
import { stepName } from "./format";
import { useIntentGroups } from "./intentGroups";
import { EditManeuver } from "./maneuver";
import { useContractObjectives, useObjectiveChecks } from "./objectiveChecks";
import { manualStepForObjective, type PlanObjective } from "./objectives";
import { usePlanPhases } from "./phases";
import { type FlightPlan, MANEUVER, type PlanStep } from "./plan";
import { PlannedStepCard } from "./plannedStep";
import { updatePlan } from "./planStore";
import { MoveStep, moveStep, StepList } from "./reorder";
import type { PlanLive, ScoredPlan } from "./scoring";
import { stepKind, useStepKinds } from "./stepKinds";
import { targetChoices, useBodyNames, useTargetChoices } from "./targetChoices";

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
        objective: objective.key,
      },
    ],
  };
}

function newStep(def: PlanStepKind, id: string): PlanStep {
  const inputs = Object.fromEntries(
    Object.entries(def.inputs)
      .filter(([, i]) => !i.optional)
      .map(([k, i]) => [k, i.default]),
  );
  return {
    id,
    kind: def.id,
    inputs,
    needsDv: def.needsDv?.(inputs),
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
 * was added for, each with the step that does its work, a manual one when no
 * step kind does it. An objective with a condition and no step is offered as a
 * manual step and keeps its condition as the check the prediction judges.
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
      if (o.mapping?.step) {
        return [{ objective: o, step: o.mapping.step, manual: false }];
      }
      const step = manualStepForObjective(o);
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
  /* Settling propellant matters only where a model in force says a relight can fail unsettled. A plan already holding the step keeps it. */
  const settles = usePlanningSettles();
  const kinds = useStepKinds().filter(
    (k) => !k.pinned && (settles || k.id !== CORE_STEPS.settle.id),
  );
  const targets = useTargetChoices();
  const bodies = useBodyNames();
  const { open, close } = useModal();
  /* Read here and handed down: a dialog the modal host draws sits outside the telemetry provider. */
  /* Each change is made to the plan as it stands when it is saved, so a write made while a dialog was open is kept. */
  const replace = (change: (steps: readonly PlanStep[]) => PlanStep[]) =>
    updatePlan(plan.id, (p) => ({ ...p, steps: change(p.steps) }));
  const phases = usePlanPhases(plan.steps);
  const checks = useObjectiveChecks(plan);
  const objectives = offeredObjectives(useContractObjectives(), plan.steps);
  const groups = useIntentGroups();
  const pinned = scored.steps.filter((s) => s.step.pinned !== undefined).length;
  const movable = scored.steps.length - pinned;
  /* Opens a step's dialog, with the controls that move it under what the dialog holds. */
  const openStep = (stepId: string, title: string, content?: ReactNode) =>
    open(
      <Stack gap="related">
        {content}
        <MoveStep planId={plan.id} stepId={stepId} pinned={pinned} />
      </Stack>,
      { title },
    );
  const facts = useProcessor(CELESTIAL_FACTS);
  const blind = useMemo(() => {
    const bodies =
      facts?.state === "observed" || facts?.state === "held"
        ? facts.value?.bodies
        : undefined;
    return aboardProgram(plan, {
      indexOfBody: (name) => bodies?.find((b) => b.name === name)?.index,
    }).blind;
  }, [plan, facts]);
  return (
    <Stack gap="related-compact">
      <StepList
        steps={scored.steps.map((s) => s.step)}
        onMove={(id, to) => updatePlan(plan.id, (p) => moveStep(p, id, to))}
        gap="related-compact"
      >
        {(i) => {
          const s = scored.steps[i];
          const def = stepKind(s.step.kind);
          const remove = () =>
            replace((steps) => steps.filter((x) => x.id !== s.step.id));
          /* A row that can move is named "Step N: ...", so its number is not read a second time. */
          const named = s.step.pinned === undefined && movable > 1;
          return (
            <HoverAction
              resting={<span aria-hidden={named || undefined}>{i + 1}</span>}
              action={
                s.step.pinned === undefined ? (
                  <IconButton
                    aria-label={`Remove step ${i + 1}`}
                    onClick={remove}
                  >
                    <CloseIcon size={12} />
                  </IconButton>
                ) : null
              }
            >
              <PlannedStepCard
                phase={phases.find((p) => p.stepId === s.step.id)}
                index={i}
                scored={s}
                current={false}
                live={live}
                planning
                gutterNumber={{ named }}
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
                          const id = openStep(
                            s.step.id,
                            stepName(s.step),
                            <EditManeuver
                              plan={plan}
                              step={s.step}
                              onDone={() => close(id)}
                              onRemove={() => {
                                remove();
                                close(id);
                              }}
                            />,
                          );
                        }
                      : def
                        ? () => {
                            const id = openStep(
                              s.step.id,
                              def.name,
                              def.id === ACTION_GROUP_KIND ? (
                                <EditActionGroup
                                  groups={groups}
                                  step={s.step}
                                  blind={blind.get(s.step.id)}
                                  onSave={(step) => {
                                    replace((steps) =>
                                      steps.map((x) =>
                                        x.id === step.id ? step : x,
                                      ),
                                    );
                                    close(id);
                                  }}
                                  onRemove={() => {
                                    remove();
                                    close(id);
                                  }}
                                  onCancel={() => close(id)}
                                />
                              ) : (
                                <EditStep
                                  def={def}
                                  step={s.step}
                                  targets={targets}
                                  bodies={bodies}
                                  onSave={(step) => {
                                    replace((steps) =>
                                      steps.map((x) =>
                                        x.id === step.id ? step : x,
                                      ),
                                    );
                                    close(id);
                                  }}
                                  onRemove={() => {
                                    remove();
                                    close(id);
                                  }}
                                  onCancel={() => close(id)}
                                />
                              ),
                            );
                          }
                        : s.step.pinned === undefined && movable > 1
                          ? () => {
                              openStep(s.step.id, stepName(s.step));
                            }
                          : undefined
                }
              />
            </HoverAction>
          );
        }}
      </StepList>
      <AddStep
        kinds={kinds}
        objectives={objectives}
        onAdd={(k) =>
          updatePlan(plan.id, (p) => ({
            ...p,
            steps: [...p.steps, newStep(k, freshStepId(p, k.id))],
          }))
        }
        onAddObjective={(o, step) =>
          updatePlan(plan.id, (p) => addObjectiveStep(p, o, step))
        }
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
  /** The contract and mission objectives that have a step to add, each with that step. */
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
  for (const [source, label] of [
    ["contract", "Contract objectives"],
    ["mission", "Mission objectives"],
  ] as const) {
    const offered = objectives.filter(
      (o) => o.objective.source.kind === source,
    );
    if (offered.length === 0) continue;
    groups.push({
      id: `${source}-objectives`,
      label,
      items: offered.map(({ objective, step, manual }) => ({
        id: objective.key,
        label: `+ ${objective.group}: ${objective.title}`,
        tags: [
          ...(manual ? ["Manual"] : []),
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
  bodies,
  onSave,
  onRemove,
  onCancel,
}: {
  def: PlanStepKind;
  step: PlanStep;
  /** The names a "Pick target" step offers, read where the editor opens it, since a modal is drawn outside the stream's reach. */
  targets: readonly ComboboxOption[];
  /** The bodies an input that names a body offers, read where the editor opens it for the same reason. */
  bodies: readonly string[];
  onSave: (step: PlanStep) => void;
  onRemove: () => void;
  onCancel: () => void;
}) {
  const idBase = useId();
  const engines = usePlanningEngineTitles();
  const devices = usePlanningDeviceNames();
  const bodyChoices = useMemo(() => targetChoices(bodies, []), [bodies]);
  const optionsOf = (input: PlanStepKind["inputs"][string]) =>
    input.options || input.optionsFrom || input.optionsFromDevices
      ? [
          ...new Set([
            ...(input.options ?? []),
            ...(input.optionsFrom === "engines" ? engines : []),
            ...(input.optionsFromDevices ? devices : []),
          ]),
        ]
      : undefined;
  const [quantities, setQuantities] = useState<
    Record<string, Value | undefined>
  >(() =>
    Object.fromEntries(
      Object.entries(def.inputs).flatMap(([k, input]) => {
        if (!isQuantity(input)) return [];
        const set = step.inputs[k];
        if (isValue(set))
          return [[k, hydrate(set).in(input.default.unit as never)]];
        return [[k, input.optional ? undefined : input.default]];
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
  /* An optional input left empty has no value, and is not a mistake. */
  const empty = (k: string) => {
    const input = def.inputs[k];
    if (input?.optional !== true) return false;
    return isQuantity(input)
      ? quantities[k] === undefined
      : (text[k] ?? "").trim() === "";
  };
  const values = Object.fromEntries(
    Object.entries(def.inputs)
      .filter(([k]) => !empty(k))
      .map(([k, input]) => [
        k,
        isQuantity(input)
          ? quantities[k]
          : namesABody(def.id, k)
            ? bodySpelling(text[k] ?? "", bodies)
            : parsedText(input, text[k] ?? ""),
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
          <Stack key={k} gap="related-dense">
            <UnitInput
              label={input.label}
              unit={input.default.unit}
              rungs={
                input.default.unit === "s" ? ["d", "h", "min", "s"] : undefined
              }
              value={quantities[k]}
              onChange={(next) => setQuantities((q) => ({ ...q, [k]: next }))}
            />
            {input.optional && !empty(k) ? (
              <Inline gap="related-compact">
                <Button
                  variant="ghost"
                  onClick={() =>
                    setQuantities((q) => ({ ...q, [k]: undefined }))
                  }
                >
                  {`Clear ${input.label}`}
                </Button>
              </Inline>
            ) : null}
          </Stack>
        ) : optionsOf(input) ? (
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
              {/* Without a choice for "nothing", a list with no value shows its first name, which is not what Save keeps. */}
              {input.optional || !text[k] ? (
                <option value="">{NULL_DISPLAY}</option>
              ) : null}
              {(optionsOf(input) ?? []).map((o) => (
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
        ) : namesABody(def.id, k) ? (
          <SuggestField
            key={k}
            label={input.label}
            value={text[k] ?? ""}
            onChange={(v) => setText((t) => ({ ...t, [k]: v }))}
            suggestions={bodyChoices}
          />
        ) : (
          <TextField
            key={k}
            label={input.label}
            value={text[k] ?? ""}
            onChange={(v) => setText((t) => ({ ...t, [k]: v }))}
            invalid={
              !empty(k) &&
              values[k] === undefined &&
              typeof input.default === "number"
                ? "Not a number"
                : undefined
            }
          />
        ),
      )}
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
