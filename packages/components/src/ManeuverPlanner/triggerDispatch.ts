import { getPathSource } from "@ksp-gonogo/core";
import {
  type PathSource,
  ProviderRefused,
  Unanswered,
} from "@ksp-gonogo/prediction";
import {
  dispatchActiveCommandTopic,
  getActiveTimelineEpoch,
  getVesselIdentity,
} from "@ksp-gonogo/sitrep-client";
import {
  classifyCommandRejection,
  dehydrateArgs,
  FaultCode,
} from "@ksp-gonogo/sitrep-sdk";
import type {
  CommandFailedEntry,
  CommandLossEntry,
  CommandRefusalEntry,
  CommandUndeliveredEntry,
} from "@ksp-gonogo/ui-kit";
import { askBurnPath, pathEnd } from "./burnPath";
import { liveTransferContext } from "./liveTransfer";
import {
  burnInstant,
  computePlan,
  isSequence,
  type PlanInputs,
  type PlanResult,
} from "./planning";
import { type PresetId, usesBodyTransfer, usesBurnPath } from "./presets";
import { searchFiredTransfer } from "./transferSearch";
import type { NoPlanReason, TriggerFailure } from "./triggerTypes";

const ADD_NODE = "vessel.maneuver.add";

/** What a trigger-fired node is called in every outcome, the same words the planner's own Add node press carries. */
export const TRIGGER_NODE_LABEL = "Add maneuver node";

const TARGET_PRESETS: ReadonlySet<PresetId> = new Set([
  "hohmann-rendezvous-target",
  "match-target-inclination",
  "match-target-plane",
]);

/**
 * Computes a fired trigger's plan against the live orbit and sends each burn
 * as its own node. `onSettled` is called once: at once when no plan could be
 * computed, since nothing was sent, or when every burn has settled. It carries
 * the failure when any burn was not taken and nothing when every burn was.
 */
export function fireTriggerPlan(
  triggerId: string,
  inputs: PlanInputs & { transferBody?: string },
  onSettled: (failure: TriggerFailure | undefined) => void,
  source: PathSource | undefined = getPathSource(),
): void {
  const settle = (planned: Planned) => {
    if ("reason" in planned) {
      onSettled({
        kind: "no-plan",
        reason: planned.reason,
        ...(planned.refusal ? { refusal: planned.refusal } : {}),
      });
      return;
    }
    dispatchPlan(triggerId, planned.plan, onSettled);
  };
  const needsPath =
    usesBurnPath(inputs.preset) &&
    !inputs.burnState &&
    !(
      TARGET_PRESETS.has(inputs.preset) &&
      inputs.targetInclinationLive === undefined
    );
  if (usesBodyTransfer(inputs.preset)) {
    const epoch = getActiveTimelineEpoch();
    void planWithTransfer(inputs, source).then((planned) => {
      /* A game loaded during the search leaves a node nobody on this flight asked for. */
      const now = getActiveTimelineEpoch();
      const loaded =
        epoch !== undefined &&
        now?.store === epoch.store &&
        now.epoch > epoch.epoch;
      settle(loaded ? { reason: "not-computable" } : planned);
    });
    return;
  }
  if (!needsPath) {
    settle(planFor(inputs));
    return;
  }
  void planWithBurnPath(inputs, source).then(settle);
}

type Planned =
  | { plan: PlanResult }
  | { reason: NoPlanReason; refusal?: string };

/**
 * A transfer to another body is searched for when the trigger fires, so one
 * fired with no provider, or one that refuses, plans nothing and says so. A
 * craft other than the one it fired on gets no node.
 */
async function planWithTransfer(
  inputs: PlanInputs & { transferBody?: string },
  source: PathSource | undefined,
): Promise<Planned> {
  const { transferBody, targetAltitudeKm } = inputs;
  const vesselId = getVesselIdentity()?.vesselId;
  const read = () => {
    const ctx = transferBody
      ? liveTransferContext(transferBody, targetAltitudeKm * 1000)
      : null;
    return ctx?.vesselId === vesselId ? ctx : null;
  };
  if (!source || !inputs.currentOrbit || !read())
    return { reason: noPlanReason(inputs) };
  const result = await searchFiredTransfer(read, source);
  if (result.kind === "plan")
    return planFor({ ...inputs, transferPlan: result.plan });
  if (result.kind === "refused")
    return { reason: "not-computable", refusal: result.refusal };
  return { reason: noPlanReason(inputs) };
}

/**
 * A burn that is projected from where the craft is at the burn instant asks the
 * propagation provider for the craft's path first, so a trigger fired with no
 * provider, or one that refuses, plans nothing and says so.
 */
async function planWithBurnPath(
  inputs: PlanInputs,
  source: PathSource | undefined,
): Promise<Planned> {
  const {
    currentOrbit,
    currentUT,
    trueAnomaly,
    argPe,
    inclination,
    lan,
    orbitedIndex,
  } = inputs;
  if (
    !source ||
    !currentOrbit ||
    currentUT === undefined ||
    trueAnomaly === undefined ||
    argPe === undefined ||
    inclination === undefined ||
    lan === undefined ||
    orbitedIndex === undefined ||
    !(inputs.mu > 0)
  )
    return { reason: noPlanReason(inputs) };
  const period = 2 * Math.PI * Math.sqrt(currentOrbit.sma ** 3 / inputs.mu);
  try {
    const { at } = await askBurnPath(
      source,
      {
        ut: currentUT.valueOf(),
        mu: inputs.mu,
        orbitedIndex,
        sma: currentOrbit.sma,
        ecc: currentOrbit.eccentricity,
        inclination,
        lan,
        argPe,
        trueAnomaly,
      },
      pathEnd(
        currentUT.valueOf(),
        period,
        inputs.preset === "custom-ut"
          ? burnInstant(inputs, currentUT).valueOf()
          : currentUT.valueOf(),
      ),
    );
    return planFor({ ...inputs, burnState: at });
  } catch (error) {
    if (error instanceof ProviderRefused)
      return { reason: "not-computable", refusal: error.refusal };
    if (error instanceof Unanswered) return { reason: "not-computable" };
    return { reason: "error" };
  }
}

function planFor(inputs: PlanInputs): Planned {
  try {
    const plan = computePlan(inputs);
    if (plan) return { plan };
  } catch {
    return { reason: "error" };
  }
  return { reason: noPlanReason(inputs) };
}

/** Which input was missing, as far as the inputs alone can say; anything past that is the plan's own. */
function noPlanReason(i: PlanInputs): NoPlanReason {
  if (!i.currentOrbit || i.currentUT === undefined || !(i.mu > 0)) {
    return "no-orbit";
  }
  if (TARGET_PRESETS.has(i.preset) && i.targetInclinationLive === undefined) {
    return "no-target";
  }
  return "not-computable";
}

function dispatchPlan(
  triggerId: string,
  plan: PlanResult,
  onSettled: (failure: TriggerFailure | undefined) => void,
): void {
  const burns = isSequence(plan) ? plan.burns : [plan];
  const refused: CommandRefusalEntry[] = [];
  const lost: CommandLossEntry[] = [];
  const undelivered: CommandUndeliveredEntry[] = [];
  const failed: CommandFailedEntry[] = [];
  const settled = burns.map((b, index) => {
    const dispatch: CommandLossEntry = {
      id: `${triggerId}:${index}`,
      command: ADD_NODE,
      // The burn's own figures as the command's wire arguments, so full precision reaches it and a failure names what was sent.
      args: dehydrateArgs({
        ut: b.ut,
        prograde: b.prograde,
        normal: b.normal,
        radialOut: b.radial,
      }),
      label: TRIGGER_NODE_LABEL,
    };
    const outcome = dispatchActiveCommandTopic(ADD_NODE, dispatch.args);
    // No stream is mounted, so the node never left this machine.
    if (!outcome.routed) {
      undelivered.push(dispatch);
      return Promise.resolve();
    }
    return outcome.settled.then((rejection) => {
      if (rejection === undefined) return;
      const classified = classifyCommandRejection(rejection);
      if (classified.kind === "refused") {
        refused.push({
          ...dispatch,
          errorCode: classified.errorCode,
          detail: classified.detail,
        });
        return;
      }
      if (classified.kind === "lost") {
        lost.push(dispatch);
        return;
      }
      if (classified.code === FaultCode.Undelivered) {
        undelivered.push(dispatch);
        return;
      }
      failed.push({ ...dispatch, code: classified.code });
    });
  });
  void Promise.all(settled).then(() => {
    const missed =
      refused.length + lost.length + undelivered.length + failed.length;
    onSettled(
      missed === 0
        ? undefined
        : { kind: "dispatch", refused, lost, undelivered, failed },
    );
  });
}
