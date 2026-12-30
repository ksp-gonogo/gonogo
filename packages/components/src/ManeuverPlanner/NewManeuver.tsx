import { useManeuverNodes, useNumericFields } from "@ksp-gonogo/data";
import { useStream } from "@ksp-gonogo/sitrep-client";
import type { VesselManeuver } from "@ksp-gonogo/sitrep-sdk";
import { Section, Stack } from "@ksp-gonogo/ui-kit";
import { useState } from "react";
import { currencyOf } from "../shared/currencyOf";
import { mergeMarkings } from "../shared/mergeMarkings";
import { CAPTURE_PRESET } from "./capturePreset";
import { ManeuverPreview } from "./ManeuverPreview";
import { NewManeuverSection } from "./NewManeuverSection";
import { NotPlannableNotice } from "./NotPlannableNotice";
import { ProviderNotice } from "./ProviderNotice";
import {
  awaitsBurnPath,
  type ManeuverPlannerConfig,
  type PresetId,
  usesBodyTransfer,
  usesTarget,
} from "./presets";
import { useTriggerSnapshot, useTriggersAccepted } from "./triggerService";
import type { FrozenPlanInputs, ThresholdOp } from "./triggerTypes";
import { type NodeCommandOptions, useNodeCommands } from "./useNodeCommands";
import { usePlan } from "./usePlan";
import { usePlannerInputs } from "./usePlannerInputs";
import { usePlannerTelemetry } from "./usePlannerTelemetry";
import { usePlannerTriggerService } from "./usePlannerTriggerService";

/**
 * A new manoeuvre planned from the craft's orbit: the preset picker, the
 * preview of the orbit it leads to and the control that adds its nodes, as
 * `block`, with the planner's inputs, telemetry and node commands beside it.
 * Used by the Maneuver Planner and by the Flight Plan's Maneuver step, which
 * passes `options` to hear about each node added.
 */
export function useNewManeuver(
  config: ManeuverPlannerConfig | undefined,
  options?: NodeCommandOptions & {
    /** Presets the caller does not offer. */
    without?: readonly PresetId[];
  },
) {
  const inputsApi = usePlannerInputs(config);
  const { inputs, setPrograde, setRadial } = inputsApi;
  const telemetry = usePlannerTelemetry();
  const {
    currentTrajectory,
    sma,
    ecc,
    ApR,
    PeR,
    trueAnomaly,
    apsisDefined,
    argPe,
    currentUT,
    nowUtSeconds,
    refBody,
    availableDeltaV,
    availableMarking,
    body,
    currentOrbit,
    orbitMarking,
    targetMarking,
    orbitCurrency,
    targetCurrency,
  } = telemetry;
  const nodes = useManeuverNodes();
  // The plan stands until changed, but a change made while the link is down is missed, so its figures take the plan reading's currency.
  const planReading = useStream<VesselManeuver>("vessel.maneuver");
  const planCurrency = [currencyOf(planReading)];
  const planAwaited =
    planReading.state !== "observed" && planReading.state !== "held";
  const {
    plan,
    requiredDeltaV,
    feasible,
    burnTrueAnomaly,
    planReady,
    hyperbolic,
    capturable,
    captureFault,
    landed,
    splashed,
    meetsSurface,
    forecastMetGround,
    heldTransfer,
    heldBurn,
  } = usePlan(inputs, telemetry);
  const {
    sendDelay,
    committing,
    adding,
    removing,
    error,
    setError,
    nodeError,
    completedNodes,
    watches,
    commitCommand,
    removeCommand,
    removeUnavailable,
    clearAllCommand,
    handleEdit,
    nudgeCommand,
  } = useNodeCommands(nodes, plan, telemetry.burnContext, options);

  const triggerService = usePlannerTriggerService();
  const armedTriggers = useTriggerSnapshot(triggerService).triggers;
  const triggersAccepted = useTriggersAccepted(triggerService);
  const triggersBlockedReason = triggersAccepted
    ? undefined
    : triggerService.blockedReason;
  const [triggerEditorOpen, setTriggerEditorOpen] = useState(false);
  // A trigger compares a number, so only numeric fields are offered.
  const numericKeys = useNumericFields();

  function handleArmTrigger(input: {
    dataKey: string;
    op: ThresholdOp;
    value: number;
  }) {
    const frozen: FrozenPlanInputs = { ...inputs };
    triggerService.arm({
      dataKey: input.dataKey,
      op: input.op,
      value: input.value,
      inputs: frozen,
    });
    setTriggerEditorOpen(false);
    setError(null);
  }

  // The plan inherits the basis of the orbit it was computed from, and of the target's too for a preset that reads one.
  const planMarking = usesTarget(inputs.preset)
    ? mergeMarkings(orbitMarking, targetMarking)
    : orbitMarking;

  const planFrom = usesTarget(inputs.preset)
    ? [orbitCurrency, targetCurrency]
    : [orbitCurrency];

  // An open orbit has one sensible burn, so the preset picker gives way to its statement.
  const newManeuver = (
    <NewManeuverSection
      key="new"
      api={inputsApi}
      telemetry={telemetry}
      capturing={capturable}
      without={options?.without}
    />
  );
  const providerStanding =
    usesBodyTransfer(inputs.preset) &&
    (heldTransfer.kind === "waiting" || heldTransfer.kind === "refused")
      ? { held: heldTransfer, what: "transfer" as const }
      : awaitsBurnPath(inputs.preset) &&
          (heldBurn.kind === "waiting" || heldBurn.kind === "refused")
        ? { held: heldBurn, what: "burn" as const }
        : null;
  const preview = providerStanding ? (
    <Section key="preview">
      <ProviderNotice
        held={providerStanding.held}
        what={providerStanding.what}
      />
    </Section>
  ) : planReady ? (
    <ManeuverPreview
      key="preview"
      plan={plan}
      currentOrbit={currentOrbit}
      currentTrajectory={currentTrajectory}
      body={body}
      preset={capturable ? CAPTURE_PRESET : inputs.preset}
      burnTrueAnomaly={burnTrueAnomaly}
      apsisDefined={apsisDefined}
      diagram={{
        sma,
        ecc,
        ApR,
        PeR,
        trueAnomaly,
        argPe,
      }}
      prograde={inputs.prograde}
      radial={inputs.radial}
      normal={inputs.normal}
      setPrograde={setPrograde}
      setRadial={setRadial}
      availableDeltaV={availableDeltaV}
      availableMarking={availableMarking}
      orbitMarking={orbitMarking}
      planMarking={planMarking}
      planFrom={planFrom}
      feasible={feasible}
      requiredDeltaV={requiredDeltaV}
      currentUT={currentUT}
      error={error}
      committing={committing}
      sendDelay={sendDelay}
      triggerEditorOpen={triggerEditorOpen}
      setTriggerEditorOpen={setTriggerEditorOpen}
      numericKeys={numericKeys}
      commitCommand={commitCommand}
      onArm={handleArmTrigger}
      triggersAccepted={triggersAccepted}
      triggersBlockedReason={triggersBlockedReason}
    />
  ) : (
    <Section key="preview">
      <NotPlannableNotice
        hyperbolic={hyperbolic}
        landed={landed}
        splashed={splashed}
        meetsSurface={meetsSurface}
        forecastMetGround={forecastMetGround}
        captureFault={captureFault}
        currentTrajectory={currentTrajectory}
      />
    </Section>
  );
  const block = (
    <Stack style={PLAN_BLOCK_STYLE}>
      {newManeuver}
      {preview}
    </Stack>
  );
  return {
    adding,
    armedTriggers,
    availableDeltaV,
    body,
    clearAllCommand,
    completedNodes,
    currentUT,
    handleEdit,
    inputs,
    nodes,
    nowUtSeconds,
    nodeError,
    nudgeCommand,
    plan,
    planAwaited,
    planCurrency,
    refBody,
    removeCommand,
    removeUnavailable,
    removing,
    telemetry,
    triggerService,
    triggersBlockedReason,
    watches,
    block,
  };
}

const PLAN_BLOCK_STYLE = { gap: "var(--gap-related)" } as const;
