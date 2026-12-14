import {
  type BurnMoment,
  burnMomentOf,
  nextOrbitMoment,
  useOrbitSolve,
  useTelemetry,
} from "@ksp-gonogo/core";
import { useCommand, useViewUt } from "@ksp-gonogo/sitrep-client";
import {
  buildElements,
  CommandErrorCode,
  commandSet,
  dehydrateArgs,
  type Value,
  value,
} from "@ksp-gonogo/sitrep-sdk";
import { Button, Text } from "@ksp-gonogo/ui-kit";
import { type CSSProperties, useSyncExternalStore } from "react";
import { missionClock } from "./format";
import { quantityOf } from "./inputs";
import type { PlanStep } from "./plan";
import { updatePlan } from "./planStore";
import type { ReachBurn } from "./reachBurns";

/** What a Maneuver step says in flight when its time from lift-off can no longer be reached. */
export const MANEUVER_TIME_PASSED = "This time has already passed";

/** What an unavailable Place node says once an escape path has no periapsis left to burn at. */
export const PERIAPSIS_PASSED = "Periapsis has already passed";

/* How far past the command's arrival a node must lie, so a press made a moment after it was offered is still in time. */
const LEAD = value("s", 2);

/** The handle {@link PlaceNode} sends with, held by whoever draws it. */
export const useAddNode = () => useCommand("vessel.maneuver.add");

type AddNode = ReturnType<typeof useAddNode>;

/** Where a Maneuver step's node would go if it were placed now, or why it cannot be placed. */
export type Placement =
  | { kind: "ready"; ut: Value<"ut"> }
  | { kind: "passed" }
  | { kind: "no-point"; reason: string }
  | { kind: "waiting" };

/**
 * The game time a node must lie after to be worth offering: the time on the
 * screen, and a moment over. `undefined` before the game time is known.
 */
export function useSoonestUt(): Value<"ut"> | undefined {
  return useViewUt()?.plus(LEAD);
}

const nodeArgs = (step: PlanStep, ut: Value<"ut">) =>
  dehydrateArgs({
    ut,
    prograde: speed(step, "prograde"),
    normal: speed(step, "normal"),
    radialOut: speed(step, "radial"),
  });

/*
 * Whether a node at `ut` can still be placed: it lies ahead of the screen's
 * time, and the command's own check does not say a send now would reach the
 * craft at or after it.
 */
const inReach = (
  step: PlanStep,
  ut: Value<"ut">,
  soonest: Value<"ut">,
  add: AddNode | undefined,
): boolean =>
  ut.greaterThan(soonest) &&
  add?.gateFor(nodeArgs(step, ut))?.errorCode !== CommandErrorCode.Range;

/** True for a step timed from lift-off whose time no command sent now can reach. */
export function timePassed(
  step: PlanStep,
  launchUt: number | undefined,
  soonest: Value<"ut"> | undefined,
  add: AddNode | undefined,
): boolean {
  const at = quantityOf(step, "at")?.in("s");
  if (burnMomentOf(step) || at === undefined) return false;
  if (launchUt === undefined || soonest === undefined) return false;
  return !inReach(step, value("ut", launchUt).plus(at), soonest, add);
}

/* How many of a moment's coming passes are tried before the orbit is said to offer none in reach. */
const PASSES = 20;

/**
 * A step timed from lift-off goes at that time while a command sent now can
 * still reach the craft before it. A step anchored to a point of the orbit goes
 * at the next such point, on the orbit as it is now, that the command can
 * reach.
 */
export function usePlacement(
  step: PlanStep,
  launchUt: number | undefined,
  add: AddNode,
): Placement {
  const orbitReading = useTelemetry("vessel.orbit");
  const orbit =
    orbitReading.state === "observed" || orbitReading.state === "held"
      ? orbitReading.value
      : undefined;
  const solve = useOrbitSolve();
  const now = useViewUt();
  const soonest = useSoonestUt();
  if (now === undefined || soonest === undefined) return { kind: "waiting" };

  const moment = burnMomentOf(step);
  if (moment === undefined) {
    const at = quantityOf(step, "at")?.in("s");
    if (at === undefined || launchUt === undefined) return { kind: "waiting" };
    return timePassed(step, launchUt, soonest, add)
      ? { kind: "passed" }
      : { kind: "ready", ut: value("ut", launchUt).plus(at) };
  }

  if (!orbit || !solve) return { kind: "waiting" };
  const elements = buildElements(orbit);
  /* A closed orbit has both apsides whatever is known of it, so one whose solve places the craft nowhere is waited for, and is not an orbit without the point. */
  const placed =
    solve.timeToAp !== null &&
    solve.timeToPe !== null &&
    solve.trueAnomaly !== null;
  if (elements.ecc < 1 && !placed) return { kind: "waiting" };
  let after = soonest;
  for (let pass = 0; pass < PASSES; pass += 1) {
    const ut = nextOrbitMoment(moment, { elements, solve }, now, after);
    if (!ut) break;
    if (inReach(step, ut, soonest, add)) return { kind: "ready", ut };
    after = ut;
  }
  /* An escape path comes to its periapsis once, so a craft with a known place on one and none to offer has had it. */
  const passed =
    moment === "periapsis" && elements.ecc >= 1 && solve.trueAnomaly !== null;
  return {
    kind: "no-point",
    reason: passed ? PERIAPSIS_PASSED : `This orbit has no ${moment}`,
  };
}

const speed = (step: PlanStep, key: string) =>
  quantityOf(step, key)?.in("m/s") ?? value("m/s", 0);

/** When a step's node goes, as the operator planned it: a time from lift-off, or a point of the orbit. */
export const whenPlanned = (step: PlanStep): string => {
  const moment = burnMomentOf(step);
  if (moment) return `at ${moment}`;
  const at = quantityOf(step, "at")?.in("s");
  return at === undefined ? "" : `at ${missionClock(at)}`;
};

/* The control's name, which says which burn it places where several steps may be on show. */
const placeNodeName = (step: PlanStep, named: boolean): string => {
  const when = named ? whenPlanned(step) : "";
  return when ? `Place node ${when}` : "Place node";
};

/*
 * A button holding a command spaces its letters and a plain one does not, so
 * the locked control, which can hold no command, is spaced to the same width.
 */
const LOCKED_STYLE: CSSProperties = {
  letterSpacing: "calc(0.04em * var(--tracking-scale))",
};

/** The control {@link PlaceNode} gives way to where the save has not unlocked placing nodes, saying why. */
export function LockedPlaceNode({ reason }: { reason: string | undefined }) {
  return (
    <Button style={LOCKED_STYLE} disabled disabledReason={reason}>
      Place node
    </Button>
  );
}

/** What an unavailable Place node says while the same step's node is on its way to the game. */
const BEING_PLACED = "This step's node is being placed";

/*
 * The steps whose node has been sent and not yet answered, shared by every
 * control for a step. A command button is live again once the mod accepts its
 * press, while the step records its node only on the reply, which under a
 * signal delay is long after: a second press between the two adds a second node.
 */
const placing = new Set<string>();
const placingListeners = new Set<() => void>();

const subscribePlacing = (listener: () => void) => {
  placingListeners.add(listener);
  return () => {
    placingListeners.delete(listener);
  };
};

function setPlacing(key: string, on: boolean) {
  if (on) placing.add(key);
  else placing.delete(key);
  for (const listener of placingListeners) listener();
}

/*
 * The same control as the one that sends, held unavailable, so it is the same
 * width in every row. A plain function rather than a component, so a control
 * that turns live keeps its element.
 */
const heldButton = (
  add: AddNode,
  name: string,
  reason: string,
  label = "Place node",
) => (
  <Button
    aria-label={name}
    blockedAriaLabel={name}
    command={add}
    unavailable={reason}
  >
    {label}
  </Button>
);

/** {@link PlaceNode} held unavailable for `reason`, for a step whose node cannot be worked out yet. */
export function HeldPlaceNode({
  add,
  step,
  reason,
  named = false,
}: {
  add: AddNode;
  step: PlanStep;
  reason: string;
  /** Set where several steps may be on show, so the control's name says which burn it places. */
  named?: boolean;
}) {
  return heldButton(add, placeNodeName(step, named), reason);
}

/** A Reach orbit step as one of its burns is placed: that burn, at its point of the orbit. */
const burning = (step: PlanStep, burn: ReachBurn): PlanStep => ({
  ...step,
  inputs: {
    ...step.inputs,
    moment: burn.moment,
    prograde: burn.prograde,
    normal: value("m/s", 0),
    radial: value("m/s", 0),
  },
});

/*
 * The press that adds a node for each burn, the first at `ut`. Each is sent
 * after the last is answered, and the first refusal stops the rest.
 */
function reachNodes(
  add: AddNode,
  step: PlanStep,
  burns: readonly ReachBurn[],
  ut: Value<"ut">,
  on: { before: () => void; settled: (ids: readonly string[]) => void },
) {
  const ids: string[] = [];
  return commandSet(
    burns.map((burn, index) =>
      add.with(nodeArgs(burning(step, burn), ut.plus(burn.after)), {
        label: "Add maneuver node",
        before: () => {
          if (index === 0) on.before();
        },
        onConfirmed: (reply) => {
          const node = reply?.payload;
          if (typeof node === "string" && node) ids.push(node);
        },
      }),
    ),
    {
      order: "one-at-a-time",
      stopAtFirstFailure: true,
      onSettled: () => on.settled(ids),
    },
  );
}

/* The nodes are recorded together once every send has settled, so the control stays up while they go. */
const keepNodes = (
  planId: string,
  stepId: string,
  ids: readonly string[],
): void => {
  updatePlan(planId, (p) => ({
    ...p,
    steps: p.steps.map((s) =>
      s.id === stepId
        ? { ...s, inputs: { ...s.inputs, nodes: ids.join(" ") } }
        : s,
    ),
  }));
};

/**
 * The control that places a Maneuver or Transfer step's node in the game, with
 * the step's Δv as planned, or the nodes for the `burns` of a Reach orbit step. A step whose time has passed offers nothing to send
 * and says so. The node's id is kept on the step once the game takes it, and
 * until the game answers, every control for the step is held.
 */
export function PlaceNode({
  planId,
  step,
  burns,
  launchUt,
  add,
  keep,
  onPlaced,
  named = false,
}: {
  planId: string;
  step: PlanStep;
  /** The burns a Reach orbit step takes, each placed as a node, in this order. */
  burns?: readonly ReachBurn[];
  launchUt: number | undefined;
  add: AddNode;
  /** Saves the step with its node's id, for a caller whose step differs from the stored one. By default the id alone is added to the stored step. */
  keep?: (step: PlanStep) => void;
  /** Called once the game has taken the node. */
  onPlaced?: () => void;
  /** Set where several steps may be on show, so the control's name says which burn it places. */
  named?: boolean;
}) {
  /* The first of the burns says when the nodes are reachable; the others follow it. */
  const first = burns?.[0] ? burning(step, burns[0]) : step;
  const placement = usePlacement(first, launchUt, add);
  const several = burns !== undefined && burns.length > 1;
  const label = several ? `Place ${burns.length} nodes` : "Place node";
  const name = several ? label : placeNodeName(first, named);
  const key = `${planId}/${step.id}`;
  const beingPlaced = useSyncExternalStore(subscribePlacing, () =>
    placing.has(key),
  );
  if (placement.kind === "passed" && !beingPlaced)
    return (
      <Text size="xs" tone="warn">
        {MANEUVER_TIME_PASSED}
      </Text>
    );
  /*
   * A node sent with no route to the craft is held at the command centre with
   * no release time, which the mod says when it accepts the press. The held
   * control carries that sentence instead of reading as a node on its way.
   */
  const heldWarning = add.warnings.find(
    (w) => w.command === "vessel.maneuver.add",
  )?.warning;
  if (beingPlaced || placement.kind !== "ready")
    return heldButton(
      add,
      name,
      beingPlaced
        ? (heldWarning ?? BEING_PLACED)
        : placement.kind === "no-point"
          ? placement.reason
          : "Waiting for a settled orbit",
      label,
    );
  if (burns)
    return (
      <Button
        aria-label={name}
        blockedAriaLabel={name}
        command={reachNodes(add, step, burns, placement.ut, {
          before: () => setPlacing(key, true),
          settled: (ids) => {
            if (ids.length > 0) keepNodes(planId, step.id, ids);
            setPlacing(key, false);
            onPlaced?.();
          },
        })}
      >
        {label}
      </Button>
    );
  return (
    <Button
      aria-label={name}
      blockedAriaLabel={name}
      command={add.with(nodeArgs(step, placement.ut), {
        label: "Add maneuver node",
        before: () => setPlacing(key, true),
        onRejected: () => setPlacing(key, false),
        onConfirmed: (reply) => {
          const node = reply?.payload;
          const placed: PlanStep =
            typeof node === "string" && node
              ? { ...step, inputs: { ...step.inputs, node } }
              : step;
          if (keep) keep(placed);
          else
            updatePlan(planId, (p) => ({
              ...p,
              steps: p.steps.map((s) =>
                s.id === step.id
                  ? {
                      ...s,
                      inputs: { ...s.inputs, node: placed.inputs.node ?? "" },
                    }
                  : s,
              ),
            }));
          setPlacing(key, false);
          onPlaced?.();
        },
      })}
    >
      Place node
    </Button>
  );
}
