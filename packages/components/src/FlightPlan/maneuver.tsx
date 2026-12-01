import { useGameContext, useTelemetry } from "@ksp-gonogo/core";
import { type ParsedManeuverNode, useManeuverNodes } from "@ksp-gonogo/data";
import { useCommand, useStream, useViewUt } from "@ksp-gonogo/sitrep-client";
import {
  dehydrateArgs,
  ManeuverFrame,
  stillTrue,
  type Value,
  type VesselManeuver,
  value,
  vectorMagnitude,
} from "@ksp-gonogo/sitrep-sdk";
import {
  AugmentSlot,
  Button,
  Inline,
  Stack,
  Text,
  WidgetMetaContext,
  type WidgetMetaContextValue,
} from "@ksp-gonogo/ui-kit";
import { useEffect, useRef, useState } from "react";
import { useNewManeuver } from "../ManeuverPlanner/NewManeuver";
import { NodeEditor } from "../ManeuverPlanner/NodeEditor";
import { type NodeDraft, NodeFields } from "../ManeuverPlanner/NodeFields";
import { useNodeCommands } from "../ManeuverPlanner/useNodeCommands";
import { usePlannerTelemetry } from "../ManeuverPlanner/usePlannerTelemetry";
import { quantityOf } from "./inputs";
import { type FlightPlan, MANEUVER, type PlanStep } from "./plan";
import { updatePlan } from "./planStore";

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

/** Every section an Uplink adds to the Maneuver Planner, as the widget shows them. */
function PlannerSections() {
  return (
    <WidgetMetaContext.Provider value={PLANNER}>
      <AugmentSlot segment="sections" props={{}} />
    </WidgetMetaContext.Provider>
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
/** What a Maneuver step's editor says in flight when the step's time from lift-off is already behind the craft. */
export const MANEUVER_TIME_PASSED = "This time has already passed";

function useLaunchUt(): number | undefined {
  const identity = stillTrue(useTelemetry("vessel.identity"), undefined);
  return identity?.launchUt == null ? undefined : Number(identity.launchUt);
}

/**
 * A Maneuver step's editor before a node is placed: its time from lift-off
 * and its Δv along prograde, normal and radial, with every section an Uplink
 * adds to the Maneuver Planner. In flight it also places the step's node in
 * the game.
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
  const [draft, setDraft] = useState(() => draftOf(step));
  const launchUt = useLaunchUt();
  const flying = useGameContext().scene === "Flight";
  const now = useViewUt();
  /* Advice only: the operator may still place or keep a time that has passed. */
  const passed =
    flying &&
    launchUt !== undefined &&
    now !== undefined &&
    now.greaterThan(value("ut", launchUt).plus(draft.time));
  const add = useCommand("vessel.maneuver.add");
  const save = (next: PlanStep) =>
    updatePlan(plan.id, (p) => ({
      ...p,
      steps: p.steps.map((s) => (s.id === next.id ? next : s)),
    }));
  return (
    <Stack gap="related">
      <NodeFields
        draft={draft}
        onChange={setDraft}
        frame={ManeuverFrame.RadialNormalPrograde}
      />
      {passed ? (
        <Text size="xs" tone="warn">
          {MANEUVER_TIME_PASSED}
        </Text>
      ) : null}
      <Inline gap="related-compact">
        <Button variant="ghost" onClick={onRemove}>
          Remove step
        </Button>
        <Button variant="ghost" onClick={onDone}>
          Cancel
        </Button>
        {!flying || launchUt === undefined ? undefined : nodeOf(step) ? (
          <Button disabled disabledReason="This step's node is already placed">
            Place node
          </Button>
        ) : (
          <Button
            command={add.with(
              dehydrateArgs({
                ut: value("ut", launchUt).plus(draft.time),
                prograde: draft.prograde,
                normal: draft.normal,
                radialOut: draft.radial,
              }),
              {
                label: "Add maneuver node",
                onConfirmed: (reply) => {
                  const id = reply?.payload;
                  const next = withDraft(step, draft);
                  save(
                    typeof id === "string" && id
                      ? { ...next, inputs: { ...next.inputs, node: id } }
                      : next,
                  );
                  onDone();
                },
              },
            )}
            blockedAriaLabel="Place node"
          >
            Place node
          </Button>
        )}
        <Button
          variant="primary"
          onClick={() => {
            save(withDraft(step, draft));
            onDone();
          }}
        >
          Save
        </Button>
      </Inline>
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

/**
 * Keeps each Maneuver step of the applied plan on its node: once the game
 * lists the node in the stock basis, a change made to it anywhere, such as in
 * the Maneuver Planner, is written into the step. A node removed before its
 * burn, after the game had listed it, takes the step's link with it, so the
 * step can be placed again; one removed after its burn leaves the completed
 * step as it is.
 */
export function useManeuversFollowNodes(plan: FlightPlan | undefined): void {
  const nodes = useManeuverNodes();
  const listing = useStream<VesselManeuver>("vessel.maneuver");
  const listed = listing.state === "observed";
  const launchUt = useLaunchUt();
  const viewUt = useViewUt();
  /* The ids the game has listed, so a node placed a moment ago and not yet listed is not taken for one removed. */
  const seen = useRef(new Set<string>());
  for (const n of nodes) seen.current.add(n.id);
  useEffect(() => {
    if (!plan || launchUt === undefined) return;
    const changed = plan.steps.flatMap((step) => {
      const id = nodeOf(step);
      if (!id) return [];
      const node = nodes.find((n) => n.id === id);
      if (!node) {
        const ahead =
          viewUt !== undefined &&
          value("ut", launchUt).plus(draftOf(step).time).greaterThan(viewUt);
        if (!listed || !ahead || !seen.current.has(id)) return [];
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
      const same =
        sameTime(next.time, now.time) &&
        sameSpeed(next.prograde, now.prograde) &&
        sameSpeed(next.normal, now.normal) &&
        sameSpeed(next.radial, now.radial);
      return same ? [] : [withDraft(step, next)];
    });
    if (changed.length === 0) return;
    updatePlan(plan.id, (p) => ({
      ...p,
      steps: p.steps.map((s) => changed.find((m) => m.id === s.id) ?? s),
    }));
  }, [plan, nodes, listed, launchUt, viewUt]);
}
