import {
  burnMomentOf,
  useGameContext,
  useInSpaceDv,
  usePlanningStepOrbit,
  useTelemetry,
} from "@ksp-gonogo/core";
import { type ParsedManeuverNode, useManeuverNodes } from "@ksp-gonogo/data";
import {
  UNAGED_DELTA_V_BUDGET,
  useProcessor,
  useStream,
  useViewClockOptional,
} from "@ksp-gonogo/sitrep-client";
import {
  ManeuverFrame,
  stillTrue,
  type Value,
  type VesselManeuver,
  value,
  vectorMagnitude,
} from "@ksp-gonogo/sitrep-sdk";
import { useTelemetryOverlayRouting } from "@ksp-gonogo/sitrep-sdk/spine";
import {
  AugmentSlot,
  Button,
  Cluster,
  Stack,
  Text,
  UnitInput,
  WidgetMetaContext,
  type WidgetMetaContextValue,
} from "@ksp-gonogo/ui-kit";
import {
  createContext,
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { useNewManeuver } from "../ManeuverPlanner/NewManeuver";
import { NodeEditor } from "../ManeuverPlanner/NodeEditor";
import type { NodeDraft } from "../ManeuverPlanner/NodeFields";
import { useNodeCommands } from "../ManeuverPlanner/useNodeCommands";
import { usePlannerTelemetry } from "../ManeuverPlanner/usePlannerTelemetry";
import { quantityOf } from "./inputs";
import {
  PERIAPSIS_PASSED,
  PlaceNode,
  useAddNode,
  usePlacement,
} from "./nodePlacement";
import { type FlightPlan, MANEUVER, type PlanStep } from "./plan";
import { updatePlan } from "./planStore";
import { nodesOf } from "./reachBurns";
import { StepDvInputs, StepPresetPicker, StepPreview } from "./stepEditor";
import { type StepDv, useStepOrbitPlan } from "./stepOrbitPlan";
import {
  CAPTURE_STEP_PRESET,
  presetOf,
  presetOn,
  STEP_PRESETS,
  timedLabel,
  worksOutDv,
} from "./stepPreset";

const speed = (step: PlanStep, key: string): Value<"m/s"> =>
  quantityOf(step, key)?.in("m/s") ?? value("m/s", 0);

/* Whether two of a node's figures agree, to within what the game rounds them to. */
const sameTime = (a: Value<"s">, b: Value<"s">): boolean =>
  a.minus(b).abs().lessThan(value("s", 1e-6));
const sameSpeed = (a: Value<"m/s">, b: Value<"m/s">): boolean =>
  a.minus(b).abs().lessThan(value("m/s", 1e-6));

/** A Maneuver step's time from lift-off and its Δv, as the node fields edit them. */
const draftOf = (step: PlanStep): NodeDraft<"s"> => ({
  time: quantityOf(step, "at")?.in("s") ?? value("s", 0),
  prograde: speed(step, "prograde"),
  normal: speed(step, "normal"),
  radial: speed(step, "radial"),
});

const withDraft = (step: PlanStep, d: NodeDraft<"s">): PlanStep => ({
  ...step,
  inputs: {
    ...step.inputs,
    at: d.time,
    prograde: d.prograde,
    normal: d.normal,
    radial: d.radial,
  },
  needsDv: vectorMagnitude({ x: d.prograde, y: d.normal, z: d.radial }),
});

/*
 * The plan's dialogs host the Maneuver Planner's own pieces, so they are given
 * its identity, as the dashboard gives the widget: every section an Uplink
 * adds to the planner then mounts under them as it does in the widget.
 */
const PLANNER: WidgetMetaContextValue = {
  componentId: "maneuver-planner",
  contributionSlots: [],
};

/** True under one of the plan's own dialogs, where the plan's steps are already on show. */
export const InPlanDialog = createContext(false);

/** Every section an Uplink adds to the Maneuver Planner, as the widget shows them. */
function PlannerSections() {
  return (
    <InPlanDialog.Provider value={true}>
      <WidgetMetaContext.Provider value={PLANNER}>
        <AugmentSlot segment="sections" props={{}} />
      </WidgetMetaContext.Provider>
    </InPlanDialog.Provider>
  );
}

/** The id of the game's node a Maneuver step placed, or `undefined`. */
export const nodeOf = (step: PlanStep): string | undefined =>
  typeof step.inputs.node === "string" && step.inputs.node
    ? step.inputs.node
    : undefined;

/** A fresh id for a Maneuver step of this plan. */
function freshId(plan: FlightPlan): string {
  const taken = new Set(plan.steps.map((s) => s.id));
  let n = plan.steps.length + 1;
  while (taken.has(`${MANEUVER}-${n}`)) n += 1;
  return `${MANEUVER}-${n}`;
}

/** The game time the craft launched at, which a Maneuver step's time counts from. */
function useLaunchUt(): number | undefined {
  const identity = stillTrue(useTelemetry("vessel.identity"), undefined);
  return identity?.launchUt == null ? undefined : Number(identity.launchUt);
}

/**
 * A Maneuver step's editor before a node is placed: the Maneuver Planner's
 * presets for a burn at a point of the orbit, with the figures worked out on
 * the orbit the prediction has as the step begins, and every section an Uplink
 * adds to the planner. A step saved with a time from lift-off keeps it until a
 * preset is chosen. In flight it also places the step's node in the game,
 * except on a screen showing a predicted flight or a recording, which has no
 * craft in the game to place it on.
 */
export function EditManeuver({
  plan,
  step,
  onDone,
  onRemove,
}: {
  plan: FlightPlan;
  step: PlanStep;
  onDone: () => void;
  onRemove: () => void;
}) {
  const launchUt = useLaunchUt();
  const flying = useGameContext().scene === "Flight";
  const answered = useTelemetryOverlayRouting()?.wholeCraft === true;
  const add = useAddNode();
  const [picked, setPreset] = useState(() => presetOf(step));
  const escaping = (usePlanningStepOrbit(step.id)?.orbit.ecc ?? 0) >= 1;
  const preset = presetOn(picked, escaping);
  const [entered, setEntered] = useState<StepDv>(() => ({
    prograde: speed(step, "prograde"),
    normal: speed(step, "normal"),
    radial: speed(step, "radial"),
  }));
  const chosen = [CAPTURE_STEP_PRESET, ...STEP_PRESETS].find(
    (p) => p.id === preset,
  );
  const solved = chosen !== undefined && worksOutDv(chosen);
  const [target, setTarget] = useState<Value<"°">>(
    () => quantityOf(step, "targetInclination")?.in("°") ?? value("°", 0),
  );
  const worked = useStepOrbitPlan(step.id, chosen, entered, target);
  const dv: StepDv | undefined = solved
    ? worked.plan && {
        prograde: value("m/s", worked.plan.prograde),
        normal: value("m/s", worked.plan.normal),
        radial: value("m/s", worked.plan.radial),
      }
    : entered;
  /* The step as the editor has it: anchored to a point of the orbit it holds no time of its own before it has a node. */
  const edited = (): PlanStep => {
    const { prograde, normal, radial } = dv ?? entered;
    const {
      moment: _,
      preset: _was,
      targetInclination: _target,
      at,
      ...inputs
    } = step.inputs;
    return {
      ...step,
      inputs: {
        ...inputs,
        ...(chosen
          ? {
              preset: chosen.id,
              moment: worked.moment ?? chosen.moment,
              ...(chosen.id === "match-inclination"
                ? { targetInclination: target }
                : {}),
              ...(nodeOf(step) && at ? { at } : {}),
            }
          : { ...(at ? { at } : {}) }),
        prograde,
        normal,
        radial,
      },
      needsDv: vectorMagnitude({ x: prograde, y: normal, z: radial }),
    };
  };
  const save = (next: PlanStep) =>
    updatePlan(plan.id, (p) => ({
      ...p,
      steps: p.steps.map((s) => (s.id === next.id ? next : s)),
    }));
  /* A capture the body will not allow has an orbit and no plan, which the figures above explain. */
  const unplanned = worked.captureFault
    ? "There is no plan yet"
    : worked.noNode
      ? "This orbit has no ascending node"
      : "Waiting for a settled orbit";
  const unsettled = dv === undefined ? unplanned : undefined;
  /* A periapsis already passed holds Place node whether or not the burn is worked out. */
  const placement = usePlacement(edited(), launchUt, add);
  const passed =
    placement.kind === "no-point" && placement.reason === PERIAPSIS_PASSED;
  return (
    <Stack gap="related">
      <StepPresetPicker
        preset={preset}
        timed={
          burnMomentOf(step) === undefined && step.inputs.at !== undefined
            ? timedLabel(step)
            : undefined
        }
        escaping={escaping}
        onChange={setPreset}
      />
      {solved ? null : <StepDvInputs dv={entered} onChange={setEntered} />}
      {chosen?.id === "match-inclination" ? (
        <UnitInput
          label="Target inc"
          unit="°"
          value={target}
          onChange={setTarget}
        />
      ) : null}
      {chosen ? (
        <StepPreview
          preset={preset}
          worked={worked}
          dv={entered}
          setDv={setEntered}
          solved={solved}
        />
      ) : null}
      <Cluster gap="related-compact" justify="end">
        <Button variant="ghost" onClick={onRemove}>
          Remove step
        </Button>
        <Button variant="ghost" onClick={onDone}>
          Cancel
        </Button>
        {!flying || answered || launchUt === undefined ? undefined : nodeOf(
            step,
          ) ? (
          <Button disabled disabledReason="This step's node is already placed">
            Place node
          </Button>
        ) : unsettled ? (
          <Button
            disabled
            disabledReason={passed ? PERIAPSIS_PASSED : unsettled}
          >
            Place node
          </Button>
        ) : (
          <PlaceNode
            planId={plan.id}
            step={edited()}
            launchUt={launchUt}
            add={add}
            keep={save}
            onPlaced={onDone}
          />
        )}
        <Button
          variant="primary"
          disabled={unsettled !== undefined}
          disabledReason={unsettled}
          onClick={() => {
            save(edited());
            onDone();
          }}
        >
          Save
        </Button>
      </Cluster>
      <PlannerSections />
    </Stack>
  );
}

/**
 * The game's node a Maneuver step placed, edited with the Maneuver Planner's
 * own node editor, with every section an Uplink adds to the Maneuver
 * Planner. Saving sends the edit to the game; the step follows the node once
 * the game lists it.
 */
export function EditPlacedManeuver({
  node,
  onDone,
}: {
  node: ParsedManeuverNode;
  onDone: () => void;
}) {
  const telemetry = usePlannerTelemetry();
  const nodes = useManeuverNodes();
  const { handleEdit, error } = useNodeCommands(
    nodes,
    null,
    telemetry.burnContext,
    { removesFlownNodes: false },
  );
  const [saving, setSaving] = useState(false);
  return (
    <Stack gap="related">
      <NodeEditor
        node={node}
        currentUT={telemetry.currentUT}
        saving={saving}
        onSave={async (patch) => {
          setSaving(true);
          try {
            await handleEdit(node.id, patch);
            onDone();
          } finally {
            setSaving(false);
          }
        }}
        onCancel={onDone}
      />
      {error ? (
        <Text size="sm" tone="caution">
          {error}
        </Text>
      ) : undefined}
      <PlannerSections />
    </Stack>
  );
}

/**
 * The Maneuver step for a node the game took for `burn`, its time counted from
 * `launchUt`. Before lift-off it has no time: it takes one from its node once
 * the craft has launched.
 */
export function maneuverStepOf(
  plan: FlightPlan,
  burn: {
    ut: Value<"ut">;
    prograde: number;
    normal: number;
    radial: number;
    requiredDeltaV: number;
  },
  nodeId: string,
  launchUt: number | undefined,
): PlanStep {
  return {
    id: freshId(plan),
    kind: MANEUVER,
    inputs: {
      ...(launchUt === undefined
        ? {}
        : { at: burn.ut.minus(value("ut", launchUt)) }),
      prograde: value("m/s", burn.prograde),
      normal: value("m/s", burn.normal),
      radial: value("m/s", burn.radial),
      node: nodeId,
    },
    needsDv: value("m/s", burn.requiredDeltaV),
  };
}

/**
 * A new manoeuvre planned from the craft's orbit with the Maneuver Planner's
 * own presets and preview. Each node the game takes becomes a Maneuver step
 * of the plan, holding the node's id.
 */
export function NewManeuver({ plan }: { plan: FlightPlan }) {
  const launchUt = useLaunchUt();
  const { block } = useNewManeuver(undefined, {
    removesFlownNodes: false,
    /* A step of a plan burns at a point of the orbit, never at a set time. */
    without: ["custom-ut"],
    onAdded: (burn, nodeId) =>
      updatePlan(plan.id, (p) => ({
        ...p,
        steps: [...p.steps, maneuverStepOf(p, burn, nodeId, launchUt)],
      })),
  });
  return (
    <Stack gap="related">
      {block}
      <PlannerSections />
    </Stack>
  );
}

/** The Δv a Transfer step's burn must have spent since its node was placed to count as flown, above the stage simulation's own jitter. */
const FLOWN_DV = value("m/s", 5);

/**
 * Keeps each step of the applied plan that placed a node on that node: once
 * the game lists the node in the stock basis, a change made to it anywhere,
 * such as in the Maneuver Planner, is written into the step, and for a
 * Transfer step only its time. A Maneuver step's node removed before its burn,
 * after the game had listed it, takes the step's link with it, so the step can
 * be placed again; one removed after its burn leaves the step as it is.
 *
 * A Transfer step's node removed after the game had listed it always takes the
 * step's link with it, so the step can be placed again. Where more Δv than a
 * trim was spent since the node was placed, the step keeps what the node last
 * had left as the game gave it (`dvNodeLeft`), or where the game never gave
 * one, adds the Δv spent to its `dvFlown`. The burn the plan kept for the step
 * goes too, since it was planned from the orbit before that burn, so the step
 * waits for a run to plan the burn from the orbit the craft is on now.
 */
export function useManeuversFollowNodes(plan: FlightPlan | undefined): void {
  const nodes = useManeuverNodes();
  const listing = useStream<VesselManeuver>("vessel.maneuver");
  const listed = listing.state === "observed";
  const launchUt = useLaunchUt();
  const ahead = useBurnsAhead(plan, launchUt);
  const inSpace = useInSpaceDv();
  const budget = useProcessor(UNAGED_DELTA_V_BUDGET);
  const held =
    budget?.state === "observed" || budget?.state === "held"
      ? budget.value
      : undefined;
  const inHand =
    (held && inSpace) ?? held?.totalVac ?? held?.totalActual ?? undefined;
  /* The ids the game has listed, so a node placed a moment ago and not yet listed is not taken for one removed. */
  const seen = useRef(new Set<string>());
  /* The last remainder the game gave for each node, which a node removed no longer carries. */
  const lastLeft = useRef(new Map<string, Value<"m/s">>());
  for (const n of nodes) {
    seen.current.add(n.id);
    if (n.deltaVRemaining) lastLeft.current.set(n.id, n.deltaVRemaining);
  }
  useEffect(() => {
    if (!plan || launchUt === undefined) return;
    /* Transfer steps whose burn was flown before the game dropped their node: the burn kept for them is from before it. */
    const flown = new Set<string>();
    const changed = plan.steps.flatMap((step) => {
      /* A Reach orbit step's nodes are dropped once the game lists none of them, and what is left to burn is worked out again from the orbit they left. */
      const ids = nodesOf(step);
      if (ids.length > 0) {
        const gone =
          listed &&
          ids.some((id) => seen.current.has(id)) &&
          !ids.some((id) => nodes.some((n) => n.id === id));
        if (!gone) return [];
        const { nodes: _, ...inputs } = step.inputs;
        return [{ ...step, inputs }];
      }
      const id = nodeOf(step);
      if (!id) return [];
      const node = nodes.find((n) => n.id === id);
      if (!node) {
        if (!listed || !seen.current.has(id)) return [];
        const atNode = quantityOf(step, "dvAtNode")?.in("m/s");
        if (step.kind !== MANEUVER) {
          const spent =
            atNode !== undefined && inHand != null
              ? atNode.minus(inHand)
              : undefined;
          const { node: _, at: _at, dvAtNode: _dv, ...inputs } = step.inputs;
          if (!spent?.greaterThan(FLOWN_DV)) return [{ ...step, inputs }];
          flown.add(step.id);
          const left = lastLeft.current.get(id);
          if (left)
            return [{ ...step, inputs: { ...inputs, dvNodeLeft: left } }];
          const dvFlown = speed(step, "dvFlown").plus(spent);
          return [{ ...step, inputs: { ...inputs, dvFlown } }];
        }
        if (!ahead.includes(JSON.stringify(step.id))) return [];
        const { node: _, ...inputs } = step.inputs;
        return [{ ...step, inputs }];
      }
      if (node.frame !== ManeuverFrame.RadialNormalPrograde) return [];
      const next: NodeDraft<"s"> = {
        time: value("ut", node.UT).minus(value("ut", launchUt)),
        radial: value("m/s", node.deltaV[0]),
        normal: value("m/s", node.deltaV[1]),
        prograde: value("m/s", node.deltaV[2]),
      };
      const now = draftOf(step);
      /* A Transfer step's Δv is its own figure for the transfer, so only the burn's time follows the node. */
      if (step.kind !== MANEUVER)
        return sameTime(next.time, now.time)
          ? []
          : [{ ...step, inputs: { ...step.inputs, at: next.time } }];
      const same =
        sameTime(next.time, now.time) &&
        sameSpeed(next.prograde, now.prograde) &&
        sameSpeed(next.normal, now.normal) &&
        sameSpeed(next.radial, now.radial);
      if (same) return [];
      /* A Δv changed on the node is no longer the one the step's preset gives. */
      const sameDv =
        sameSpeed(next.prograde, now.prograde) &&
        sameSpeed(next.normal, now.normal) &&
        sameSpeed(next.radial, now.radial);
      const { preset: _, ...custom } = step.inputs;
      return [withDraft(sameDv ? step : { ...step, inputs: custom }, next)];
    });
    if (changed.length === 0) return;
    updatePlan(plan.id, (p) => {
      const steps = p.steps.map((s) => changed.find((m) => m.id === s.id) ?? s);
      if (!p.plannedTransfer || !flown.has(p.plannedTransfer.step))
        return { ...p, steps };
      const { plannedTransfer: _, ...rest } = p;
      return { ...rest, steps };
    });
  }, [plan, nodes, listed, launchUt, ahead, inHand]);
}

/** The ids of the plan's steps with a node whose burn is still ahead of the view time, as a JSON list: it changes only as one is passed. */
function useBurnsAhead(
  plan: FlightPlan | undefined,
  launchUt: number | undefined,
): string {
  const clock = useViewClockOptional();
  const read = () => {
    const viewUt = clock?.viewUt();
    if (!plan || launchUt === undefined) return "[]";
    if (viewUt === undefined || !Number.isFinite(viewUt)) return "[]";
    return JSON.stringify(
      plan.steps
        .filter(
          (step) =>
            nodeOf(step) !== undefined &&
            value("ut", launchUt)
              .plus(draftOf(step).time)
              .greaterThan(value("ut", viewUt)),
        )
        .map((step) => step.id),
    );
  };
  return useSyncExternalStore(
    useCallback((cb) => clock?.onFrame(cb) ?? (() => {}), [clock]),
    read,
    read,
  );
}
