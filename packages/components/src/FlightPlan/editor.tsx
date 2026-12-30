import {
  ACTION_GROUP_KIND,
  bodySpelling,
  CORE_STEPS,
  namesABody,
  tourTarget,
  usePlanningDeviceNames,
  usePlanningEngineTitles,
  usePlanningSettles,
  useTelemetry,
  WAIT_INPUTS,
} from "@ksp-gonogo/core";
import { CELESTIAL_FACTS, useProcessor } from "@ksp-gonogo/sitrep-client";
import {
  hydrate,
  isValue,
  type PlanStepInput,
  type PlanStepKind,
  type PlanStepPickActions,
  type PlanStepValue,
  stillTrue,
  type Value,
} from "@ksp-gonogo/sitrep-sdk";
import {
  Button,
  CloseIcon,
  type ComboboxOption,
  DataLine,
  DataLineGroup,
  Disclosure,
  Field,
  FieldHint,
  FieldLabel,
  type FilterGroup,
  GroupedFilterList,
  HoverAction,
  IconButton,
  Inline,
  NULL_DISPLAY,
  PencilIcon,
  Select,
  Stack,
  SuggestField,
  Text,
  TextField,
  UnitInput,
  useModal,
  writeQuantity,
} from "@ksp-gonogo/ui-kit";
import {
  type ComponentProps,
  memo,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import { useBodyName } from "../shared/useBodyName";
import { aboardProgram } from "./aboardProgram";
import { EditActionGroup } from "./actionGroupEditor";
import { figureAfterEdit } from "./flownCost";
import { stepName } from "./format";
import { useIntentGroups } from "./intentGroups";
import { EditManeuver } from "./maneuver";
import { useContractObjectives, useObjectiveChecks } from "./objectiveChecks";
import { manualStepForObjective, type PlanObjective } from "./objectives";
import { type PlanPhase, usePlanPhases } from "./phases";
import { PlanPinnedSlotContext } from "./pinnedSlot";
import { type FlightPlan, MANEUVER, type PlanStep } from "./plan";
import { PlannedStepCard } from "./plannedStep";
import { updatePlan } from "./planStore";
import { MoveStep, moveStep, StepList } from "./reorder";
import type { PlanLive, ScoredPlan, ScoredStep } from "./scoring";
import { stepKind, useStepKinds } from "./stepKinds";
import {
  type BodyExtent,
  quantityWithinLimits,
  withinLimits,
} from "./stepLimits";
import {
  maneuverNodeChoices,
  unknownNodeOf,
  unknownTargetOf,
} from "./stepSuggestions";
import { targetChoices, useBodyNames, useTargetChoices } from "./targetChoices";
import { useEnterSaves } from "./useEnterSaves";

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

/** The names each input's `optionsSource` offers now, by input key, leaving out a source whose names are not known or that has none, so that input takes any name. */
function readSources(
  inputs: Readonly<Record<string, PlanStepInput>>,
): Readonly<Record<string, readonly string[]>> {
  return Object.fromEntries(
    Object.entries(inputs).flatMap(([k, input]) => {
      const names = input.optionsSource?.read();
      return names && names.length > 0 ? [[k, names]] : [];
    }),
  );
}

/** The names each input's `optionsSource` offers, kept current while the step's editor is open. */
function useSourcedOptions(
  inputs: Readonly<Record<string, PlanStepInput>>,
): Readonly<Record<string, readonly string[]>> {
  const [names, setNames] = useState(() => readSources(inputs));
  useEffect(() => {
    const update = () => setNames(readSources(inputs));
    const stops = Object.values(inputs).flatMap((input) =>
      input.optionsSource ? [input.optionsSource.subscribe(update)] : [],
    );
    update();
    return () => {
      for (const stop of stops) stop();
    };
  }, [inputs]);
  return names;
}

/** The inputs that hold a value, as a step keeps them: an empty one is left out. */
function filled(
  values: Readonly<Record<string, PlanStepValue | undefined>>,
): Record<string, PlanStepValue> {
  return Object.fromEntries(
    Object.entries(values).filter(
      (e): e is [string, PlanStepValue] => e[1] !== undefined && e[1] !== "",
    ),
  );
}

/** A dialog an input's `onPick` opened, which tells the step's editor when it goes, however it is closed. */
function PickDialog({
  content,
  close,
  onGone,
}: {
  content: (close: () => void) => ReactNode;
  close: () => void;
  onGone: () => void;
}) {
  useEffect(() => onGone, [onGone]);
  return <>{content(close)}</>;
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

/** A step kind's inputs a step shows and keeps: every one of its kind's, except that a wait has only those that what ends it reads. */
function shownInputs(
  def: PlanStepKind,
  until: PlanStepValue | undefined,
): [string, PlanStepKind["inputs"][string]][] {
  const all = Object.entries(def.inputs);
  if (def.id !== CORE_STEPS.wait.id) return all;
  const reads = (WAIT_INPUTS as Readonly<Record<string, readonly string[]>>)[
    String(until ?? def.inputs.until?.default ?? "")
  ];
  return all.filter(([k]) => k === "until" || (reads ?? []).includes(k));
}

/**
 * The body a Land step added after `steps` comes down on: the body the last
 * Transfer goes to, else the body of the last orbit reached, else
 * `launchBody`. `undefined` when none of them is known.
 */
export function landingBody(
  steps: readonly PlanStep[],
  launchBody: string | undefined,
): string | undefined {
  const named = (kind: string, key: string) => {
    for (let i = steps.length - 1; i >= 0; i--) {
      const step = steps[i];
      const body = step?.kind === kind ? step.inputs[key] : undefined;
      if (typeof body === "string" && body !== "") return body;
    }
    return undefined;
  };
  return (
    named(CORE_STEPS.transfer.id, "to") ??
    named(CORE_STEPS.reachOrbit.id, "body") ??
    launchBody
  );
}

/** The body a plan starts from: in the editor the body of the craft's launch site, in flight the body the craft is at. */
function useLaunchBody(planning: boolean): string | undefined {
  const identity = stillTrue(useTelemetry("vessel.identity"), undefined);
  const here = useBodyName(identity?.parentBodyIndex) ?? undefined;
  const site =
    stillTrue(useTelemetry("editor.launch"), undefined)?.bodyName ?? undefined;
  return planning ? (site ?? here) : (here ?? site);
}

function newStep(
  def: PlanStepKind,
  id: string,
  steps: readonly PlanStep[],
  launchBody: string | undefined,
): PlanStep {
  const defaults = Object.fromEntries(
    shownInputs(def, undefined)
      .filter(([, i]) => !i.optional)
      .map(([k, i]) => [k, i.default]),
  );
  const landOn =
    def.id === CORE_STEPS.land.id ? landingBody(steps, launchBody) : undefined;
  /* A manoeuvre is anchored from the start, so the prediction comes to it and says what orbit it begins on. */
  const inputs =
    def.id === MANEUVER
      ? { ...defaults, moment: "apoapsis" }
      : landOn !== undefined
        ? { ...defaults, on: landOn }
        : defaults;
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
 * What the dialog of a step holds to change its inputs or remove it, as a
 * function of the step and of what closes the dialog. `undefined` for a step
 * of a kind this screen does not know, and with no plan. Used by the plan's editor and by the
 * Flight Plan section's rows in flight.
 */
export function useStepFields(
  plan: FlightPlan | undefined,
): (step: PlanStep, done: () => void) => ReactNode | undefined {
  /* Read here and handed down: a dialog the modal host draws sits outside the telemetry provider. */
  const targets = useTargetChoices();
  const bodies = useBodyNames();
  const groups = useIntentGroups();
  const facts = useProcessor(CELESTIAL_FACTS);
  const sizes =
    facts?.state === "observed" || facts?.state === "held"
      ? facts.value?.bodies
      : undefined;
  const blind = useMemo(
    () =>
      plan
        ? aboardProgram(plan, {
            indexOfBody: (name) => sizes?.find((b) => b.name === name)?.index,
          }).blind
        : undefined,
    [plan, sizes],
  );
  return (step, done) => {
    const def = stepKind(step.kind);
    if (!def || !plan) return undefined;
    /* Each change is made to the plan as it stands when it is saved, so a write made while a dialog was open is kept. */
    const replace = (change: (steps: readonly PlanStep[]) => PlanStep[]) =>
      updatePlan(plan.id, (p) => ({ ...p, steps: change(p.steps) }));
    const onSave = (saved: PlanStep) => {
      replace((steps) => steps.map((x) => (x.id === saved.id ? saved : x)));
      done();
    };
    const onRemove = () => {
      replace((steps) => steps.filter((x) => x.id !== step.id));
      done();
    };
    return def.id === ACTION_GROUP_KIND ? (
      <EditActionGroup
        groups={groups}
        step={step}
        blind={blind?.get(step.id)}
        onSave={onSave}
        onRemove={onRemove}
        onCancel={done}
      />
    ) : (
      <EditStep
        def={def}
        step={step}
        targets={targets}
        bodies={bodies}
        sizeOf={(name) => sizes?.find((b) => b.name === name)}
        steps={plan.steps}
        onSave={onSave}
        onRemove={onRemove}
        onCancel={done}
      />
    );
  };
}

/** The step kinds that start a flight, which a craft that has left the ground is past. */
const STARTS_A_FLIGHT: readonly string[] = [
  CORE_STEPS.launch.id,
  CORE_STEPS.takeOff.id,
];

/**
 * Add step for the plan of a craft in flight: every step kind the plan can
 * take, less the ones that start a flight where the craft has `launched`. A
 * Maneuver is not added here: `onManeuver` is called to plan its burn, which
 * adds the step. Used by the Flight Plan section in flight.
 */
export function AddFlightStep({
  plan,
  launched,
  onManeuver,
}: {
  plan: FlightPlan;
  launched: boolean;
  onManeuver: () => void;
}) {
  const settles = usePlanningSettles();
  const launchBody = useLaunchBody(false);
  const kinds = useStepKinds().filter(
    (k) =>
      !k.pinned &&
      (settles || k.id !== CORE_STEPS.settle.id) &&
      !(launched && STARTS_A_FLIGHT.includes(k.id)),
  );
  const objectives = offeredObjectives(useContractObjectives(), plan.steps);
  return (
    <AddStep
      kinds={kinds}
      objectives={objectives}
      onAdd={(k) =>
        k.id === MANEUVER
          ? onManeuver()
          : updatePlan(plan.id, (p) => ({
              ...p,
              steps: [
                ...p.steps,
                newStep(k, freshStepId(p, k.id), p.steps, launchBody),
              ],
            }))
      }
      onAddObjective={(o, step) =>
        updatePlan(plan.id, (p) => addObjectiveStep(p, o, step))
      }
    />
  );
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
  const launchBody = useLaunchBody(true);
  const kinds = useStepKinds().filter(
    (k) => !k.pinned && (settles || k.id !== CORE_STEPS.settle.id),
  );
  const fields = useStepFields(plan);
  const { open, close } = useModal();
  /* Each change is made to the plan as it stands when it is saved, so a write made while a dialog was open is kept. */
  const replace = (change: (steps: readonly PlanStep[]) => PlanStep[]) =>
    updatePlan(plan.id, (p) => ({ ...p, steps: change(p.steps) }));
  /* The steps as the cards show them, which adds the pinned steps the stored plan does not hold. */
  const shown = useMemo(() => scored.steps.map((s) => s.step), [scored]);
  const phases = usePlanPhases(shown, { unmet: true });
  const checks = useObjectiveChecks(plan);
  const objectives = offeredObjectives(useContractObjectives(), plan.steps);
  const pinnedSlot = useContext(PlanPinnedSlotContext);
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
  /* Pinned under the pane's scroller when there is one, closed until opened, so at the pane's smallest height it is the one row. */
  const addStep = (
    <AddStep
      kinds={kinds}
      objectives={objectives}
      pinned={pinnedSlot !== null}
      onAdd={(k) =>
        updatePlan(plan.id, (p) => ({
          ...p,
          steps: [
            ...p.steps,
            newStep(k, freshStepId(p, k.id), p.steps, launchBody),
          ],
        }))
      }
      onAddObjective={(o, step) =>
        updatePlan(plan.id, (p) => addObjectiveStep(p, o, step))
      }
    />
  );
  /* A row keeps the same two handlers for good and reaches for the latest actions of its step when one is pressed, so a redraw of the pane gives it nothing new. */
  const latest = useRef(
    new Map<string, { edit: (() => void) | undefined; remove: () => void }>(),
  );
  const editStep = useCallback(
    (stepId: string) => latest.current.get(stepId)?.edit?.(),
    [],
  );
  const removeStep = useCallback(
    (stepId: string) => latest.current.get(stepId)?.remove(),
    [],
  );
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
          const edit =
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
                      const id: string = openStep(
                        s.step.id,
                        def.name,
                        fields(s.step, () => close(id)),
                      );
                    }
                  : s.step.pinned === undefined && movable > 1
                    ? () => {
                        openStep(s.step.id, stepName(s.step));
                      }
                    : undefined;
          latest.current.set(s.step.id, { edit, remove });
          return (
            <PlannedRow
              scored={s}
              index={i}
              phase={phases.find((p) => p.stepId === s.step.id)}
              live={live}
              objective={checks.rows.get(s.step.id)}
              named={named}
              editable={edit !== undefined}
              removable={s.step.pinned === undefined}
              onEdit={editStep}
              onRemove={removeStep}
            />
          );
        }}
      </StepList>
      {pinnedSlot ? createPortal(addStep, pinnedSlot) : addStep}
    </Stack>
  );
}

/**
 * Every step kind the plan can take, as an open list of buttons grouped by the
 * source it comes from (core's steps, then each Uplink's group),
 * narrowed by the filter above it.
 */
export function AddStep({
  kinds,
  objectives,
  pinned = false,
  onAdd,
  onAddObjective,
}: {
  kinds: readonly PlanStepKind[];
  /** Whether it sits in its own pinned section, where it starts closed unless this screen last left it open. */
  pinned?: boolean;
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
  const holder = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(() => addStepOpen(pinned));
  /* Closing after an add is not remembered: what this screen keeps is how the operator last left it. Focus goes to the control first, so a dialog the add opens returns it there. */
  const close = () => {
    holder.current
      ?.querySelector<HTMLElement>("button[aria-expanded]")
      ?.focus();
    setOpen(false);
  };
  const groups: FilterGroup[] = [...new Set(kinds.map((k) => k.group))].map(
    (g) => ({
      id: g ?? "core",
      label: g ?? "Steps",
      items: kinds
        .filter((k) => k.group === g)
        .map((k) => ({
          id: k.id,
          label: `+ ${k.name}`,
          onSelect: () => {
            close();
            onAdd(k);
          },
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
        onSelect: () => {
          close();
          onAddObjective(objective, step);
        },
      })),
    });
  }
  return (
    <div ref={holder} {...tourTarget("add-step")}>
      <Disclosure
        label="Add step"
        variant="inline"
        panelHeight="auto"
        open={open}
        onOpenChange={(next) => {
          setOpen(next);
          rememberAddStepOpen(next);
        }}
      >
        <GroupedFilterList
          groups={groups}
          label="Add step"
          labelHidden
          placeholder="Filter steps..."
          emptyLabel="No step matches the filter"
        />
      </Disclosure>
    </div>
  );
}

/* Where this screen keeps whether Add step was left open. */
const ADD_STEP_OPEN_KEY = "gonogo.flightPlan.addStepOpen";

/** Whether this screen last left Add step open, which it is until it is closed unless it is pinned and has never been opened. */
function addStepOpen(pinned: boolean): boolean {
  try {
    const kept = globalThis.localStorage?.getItem(ADD_STEP_OPEN_KEY);
    return pinned ? kept === "1" : kept !== "0";
  } catch {
    return !pinned;
  }
}

function rememberAddStepOpen(open: boolean): void {
  try {
    globalThis.localStorage?.setItem(ADD_STEP_OPEN_KEY, open ? "1" : "0");
  } catch {
    /* A screen that cannot keep it opens Add step each time. */
  }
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
        {shownInputs(def, step.inputs.until).map(([k, input]) => (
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
  sizeOf,
  steps,
  onSave,
  onRemove,
  onCancel,
}: {
  def: PlanStepKind;
  step: PlanStep;
  /** The plan's own steps, whose Maneuver steps are the nodes a Wait can name. */
  steps: readonly PlanStep[];
  /** The names a "Pick target" step offers, read where the editor opens it, since a modal is drawn outside the stream's reach. */
  targets: readonly ComboboxOption[];
  /** The bodies an input that names a body offers, read where the editor opens it for the same reason. */
  bodies: readonly string[];
  /** The size of a body the game has stated, by its name, which limits the heights over it. */
  sizeOf: (body: string) => BodyExtent | undefined;
  onSave: (step: PlanStep) => void;
  onRemove: () => void;
  onCancel: () => void;
}) {
  const idBase = useId();
  const engines = usePlanningEngineTitles();
  const devices = usePlanningDeviceNames();
  const sourced = useSourcedOptions(def.inputs);
  const modal = useModal();
  /* Bumped when a dialog an input's onPick opened goes, so each input's fault is read again. */
  const [, setDialogsGone] = useState(0);
  const pickActions = useMemo<PlanStepPickActions>(
    () => ({
      openDialog: (content, { title }) => {
        let id = "";
        id = modal.open(
          <PickDialog
            content={content}
            close={() => modal.close(id)}
            onGone={() => setDialogsGone((n) => n + 1)}
          />,
          { title },
        );
      },
    }),
    [modal],
  );
  const bodyChoices = useMemo(() => targetChoices(bodies, []), [bodies]);
  const nodeChoices = useMemo(() => maneuverNodeChoices(steps), [steps]);
  const optionsOf = (k: string, input: PlanStepKind["inputs"][string]) =>
    input.options || input.optionsFrom || input.optionsFromDevices || sourced[k]
      ? [
          ...new Set([
            ...(input.options ?? []),
            ...(input.optionsFrom === "engines" ? engines : []),
            ...(input.optionsFromDevices ? devices : []),
            ...(sourced[k] ?? []),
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
        .map(([k, input]) => [
          k,
          /* A wait keeps only the inputs its "until" reads, so one it does not hold starts from the kind's default when "until" changes to one that reads it. */
          String(
            step.inputs[k] ??
              (def.id === CORE_STEPS.wait.id ? input.default : ""),
          ),
        ]),
    ),
  );
  const shown = shownInputs(def, text.until);
  /* An optional input left empty has no value, and is not a mistake. */
  const empty = (k: string) => {
    const input = def.inputs[k];
    if (input?.optional !== true) return false;
    return isQuantity(input)
      ? quantities[k] === undefined
      : (text[k] ?? "").trim() === "";
  };
  const values = Object.fromEntries(
    shown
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
  /* A sourced input's value that its source no longer offers, such as a file since deleted, is kept on show but cannot be saved. */
  const unlisted = Object.entries(def.inputs).find(([k, input]) => {
    const v = values[k];
    return (
      sourced[k] !== undefined &&
      typeof v === "string" &&
      v !== "" &&
      !(optionsOf(k, input) ?? []).includes(v)
    );
  });
  /* Advice on a typed name or number the game or the plan does not hold: it is kept, and saved if the operator wants it. */
  const drafted = { kind: def.id, inputs: filled(values) };
  const unknownTarget = unknownTargetOf(drafted, targets);
  const unknownNode = unknownNodeOf(drafted, steps);
  const advice = (k: string): string | undefined => {
    if (def.id === CORE_STEPS.target.id && k === "target")
      return unknownTarget === undefined
        ? undefined
        : `No body or craft named "${unknownTarget}"`;
    if (def.id === CORE_STEPS.wait.id && k === "node")
      return unknownNode === undefined
        ? undefined
        : `No maneuver node ${unknownNode}`;
    const body = namesABody(def.id, k) ? values[k] : undefined;
    return typeof body === "string" &&
      body !== "" &&
      bodies.length > 0 &&
      !bodies.includes(body)
      ? `No body named "${body}"`
      : undefined;
  };
  const faults: Readonly<Record<string, string | undefined>> =
    Object.fromEntries(
      Object.entries(def.inputs).map(([k, input]) => [
        k,
        input.faultFor?.(filled(values)),
      ]),
    );
  const invalid =
    unlisted !== undefined ||
    Object.values(values).some(
      (v) =>
        v === undefined || v === "" || (isValue(v) && !hydrate(v).isFinite()),
    );
  const named = Object.entries(values).find(([k]) =>
    namesABody(def.id, k),
  )?.[1];
  const body = typeof named === "string" ? sizeOf(named) : undefined;
  /* Moved to the nearest value the game allows once the operator leaves the field, so a number is not changed while it is typed. */
  const bringWithin = (k: string) =>
    setQuantities((q) => {
      const typed = q[k];
      if (typed === undefined) return q;
      const next = quantityWithinLimits(def.id, k, typed, body);
      return next === typed ? q : { ...q, [k]: next };
    });
  const save = () => {
    const inputs = Object.fromEntries(
      Object.entries(values as Record<string, PlanStepValue>).map(([k, v]) => [
        k,
        withinLimits(def.id, k, v, body),
      ]),
    );
    onSave({
      ...step,
      inputs,
      needsDv: def.needsDv
        ? def.needsDv(inputs)
        : figureAfterEdit(step, inputs),
    });
  };
  const onKeyDown = useEnterSaves(save, invalid);
  return (
    <Stack gap="related" onKeyDown={onKeyDown}>
      {shown.map(([k, input]) =>
        isQuantity(input) ? (
          <Stack key={k} gap="related-dense" onBlur={() => bringWithin(k)}>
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
        ) : optionsOf(k, input) ? (
          <Field key={k}>
            <FieldLabel htmlFor={`${idBase}-${k}`}>{input.label}</FieldLabel>
            <Select
              id={`${idBase}-${k}`}
              value={text[k] ?? ""}
              aria-describedby={
                faults[k] === undefined ? undefined : `${idBase}-${k}-fault`
              }
              onChange={(e) => {
                const v = e.target.value;
                setText((t) => ({ ...t, [k]: v }));
                if (v !== "")
                  input.onPick?.(v, { ...filled(values), [k]: v }, pickActions);
              }}
            >
              {/* Without a choice for "nothing", a list with no value shows its first name, which is not what Save keeps. */}
              {input.optional || !text[k] ? (
                <option value="">{NULL_DISPLAY}</option>
              ) : null}
              {/* A value the list no longer offers stays on show, so the operator sees what is set. */}
              {text[k] && !(optionsOf(k, input) ?? []).includes(text[k]) ? (
                <option value={text[k]}>{text[k]}</option>
              ) : null}
              {(optionsOf(k, input) ?? []).map((o) => (
                <option key={o} value={o}>
                  {o}
                </option>
              ))}
            </Select>
            {faults[k] === undefined ? null : (
              <FieldHint id={`${idBase}-${k}-fault`}>
                <Text size="xs" tone="warn">
                  {faults[k]}
                </Text>
              </FieldHint>
            )}
          </Field>
        ) : (def.id === CORE_STEPS.target.id && k === "target") ||
          (def.id === CORE_STEPS.wait.id && k === "node") ||
          namesABody(def.id, k) ? (
          <Stack key={k} gap="related-dense">
            <SuggestField
              label={input.label}
              value={text[k] ?? ""}
              onChange={(v) => setText((t) => ({ ...t, [k]: v }))}
              suggestions={
                k === "target"
                  ? targets
                  : k === "node"
                    ? nodeChoices
                    : bodyChoices
              }
              invalid={
                k === "node" &&
                !empty(k) &&
                values[k] === undefined &&
                typeof input.default === "number"
                  ? "Not a number"
                  : undefined
              }
            />
            {advice(k) === undefined ? null : (
              <Text size="xs" tone="warn">
                {advice(k)}
              </Text>
            )}
          </Stack>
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
          disabledReason={
            unlisted
              ? `${unlisted[1].label} "${String(values[unlisted[0]])}" is not one of its choices`
              : "Every input needs a value"
          }
          onClick={save}
        >
          Save
        </Button>
      </Inline>
    </Stack>
  );
}

interface PlannedRowProps {
  scored: ScoredStep;
  index: number;
  phase: PlanPhase | undefined;
  live: PlanLive;
  objective: ComponentProps<typeof PlannedStepCard>["objective"];
  named: boolean;
  editable: boolean;
  removable: boolean;
  onEdit: (stepId: string) => void;
  onRemove: (stepId: string) => void;
}

/** True when two values draw the same, which plain data compares by what it holds and not by which object carries it. */
function sameData(a: unknown, b: unknown): boolean {
  return a === b || JSON.stringify(a) === JSON.stringify(b);
}

/* The flight a row is handed is read only for the step being flown, which an editor row never is, so it does not decide whether the row draws again. */
function sameRow(a: PlannedRowProps, b: PlannedRowProps): boolean {
  return (
    a.index === b.index &&
    a.named === b.named &&
    a.editable === b.editable &&
    a.removable === b.removable &&
    a.onEdit === b.onEdit &&
    a.onRemove === b.onRemove &&
    sameData(a.scored, b.scored) &&
    sameData(a.phase, b.phase) &&
    sameData(a.objective, b.objective)
  );
}

/**
 * One step of the plan being edited, with the controls that edit and remove
 * it, drawn again only when what it shows changes.
 */
const PlannedRow = memo(function PlannedRow({
  scored,
  index,
  phase,
  live,
  objective,
  named,
  editable,
  removable,
  onEdit,
  onRemove,
}: PlannedRowProps) {
  const id = scored.step.id;
  const edit = editable ? () => onEdit(id) : undefined;
  return (
    <HoverAction
      resting={<span aria-hidden={named || undefined}>{index + 1}</span>}
      below={
        edit ? (
          <IconButton
            aria-label={`Edit ${stepName(scored.step)}`}
            onClick={edit}
          >
            <PencilIcon />
          </IconButton>
        ) : undefined
      }
      action={
        removable ? (
          <IconButton
            aria-label={`Remove step ${index + 1}`}
            onClick={() => onRemove(id)}
          >
            <CloseIcon size={12} />
          </IconButton>
        ) : null
      }
    >
      <PlannedStepCard
        phase={phase}
        index={index}
        scored={scored}
        current={false}
        live={live}
        planning
        gutterNumber={{ named }}
        objective={objective}
        onEdit={edit}
      />
    </HoverAction>
  );
}, sameRow);
