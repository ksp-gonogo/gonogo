import { standingSituation, useTelemetry } from "@ksp-gonogo/core";
import { useMemo, useRef } from "react";
import {
  isGroundedSituation,
  isSplashedSituation,
} from "../LandingStatus/grounded";
import type { BurnPathSeed } from "./burnPath";
import { holdFreeStart } from "./freeStart";
import { usePathSource } from "./pathSource";
import {
  burnInstant,
  type CaptureFault,
  captureFault as captureFaultOf,
  computeBurnTrueAnomaly,
  computePlan,
  hohmannStart,
  isSequence,
  meetsSurfaceBeforeBurn,
  type PlanResult,
} from "./planning";
import { isFiniteNumber, usesBodyTransfer, usesBurnPath } from "./presets";
import type { TransferContext } from "./transferPlan";
import { useBurnPath } from "./useBurnPath";
import { useForecastMetGround } from "./useForecastMetGround";
import type { PlannerInputs } from "./usePlannerInputs";
import type { PlannerTelemetry } from "./usePlannerTelemetry";
import { useTransferPlan } from "./useTransferPlan";

/** The plan the current inputs describe against the current orbit, and whether it can be judged, flown or drawn. */
export function usePlan(inputs: PlannerInputs, telemetry: PlannerTelemetry) {
  const identityReading = useTelemetry("vessel.identity");
  const identity =
    identityReading.state === "observed" || identityReading.state === "held"
      ? identityReading.value
      : undefined;
  const landed = isGroundedSituation(standingSituation(identity));
  const splashed = isSplashedSituation(standingSituation(identity));
  const forecastMetGround = useForecastMetGround();
  const {
    preset,
    prograde,
    normal,
    radial,
    burnInSeconds,
    utMode,
    burnAtUT,
    targetInclination,
    targetAltitudeKm,
    standoffMeters,
    captureAltitudeKm,
    captureCircularise,
    transferBody,
  } = inputs;
  const {
    orbitPresent,
    mu,
    argPe,
    inclination,
    targetInclinationLive,
    targetLanLive,
    lan,
    body,
    targetSma,
    targetPeA,
    targetArgPe,
    targetPeriod,
    availableDeltaV,
    sma,
    ecc,
    ApR,
    PeR,
    timeToAp,
    timeToPe,
    currentOrbit,
    openOrbit,
    currentUT,
    trueAnomaly,
    targetTrueAnomaly,
    craftElements,
    craftBody,
    celestialBodies,
    nowUtSeconds,
    apsisDefined,
    period,
  } = telemetry;

  const target = usesBodyTransfer(preset)
    ? celestialBodies.find((b) => b.name === transferBody)
    : undefined;
  const transfer: TransferContext | null =
    target && craftElements && craftBody && nowUtSeconds !== undefined
      ? {
          vesselId: identity?.vesselId,
          craft: craftElements,
          craftBody,
          target,
          bodies: celestialBodies,
          periapsisAltitude: targetAltitudeKm * 1000,
          nowUt: nowUtSeconds,
        }
      : null;

  // Altitude is over the body the craft is approaching; unset follows the periapsis, which is a circular capture.
  const captureTargetRadius =
    openOrbit && captureAltitudeKm !== null && body
      ? body.radius + captureAltitudeKm * 1000
      : undefined;
  const captureFault: CaptureFault | null =
    openOrbit && body && captureTargetRadius !== undefined
      ? captureFaultOf(
          captureTargetRadius,
          body.radius,
          craftBody?.atmosphere?.depth ?? undefined,
          craftBody?.soi ?? undefined,
        )
      : null;

  // Solved on its own so the per-frame inputs of every other plan do not run the search again.
  const planned = !landed && !openOrbit && currentOrbit !== null && mu > 0;
  const source = usePathSource();
  const heldTransfer = useTransferPlan(planned ? transfer : null, source);
  const burnSeed: BurnPathSeed | null =
    usesBurnPath(preset) &&
    !openOrbit &&
    craftBody &&
    currentUT?.isFinite() === true &&
    isFiniteNumber(sma) &&
    isFiniteNumber(ecc) &&
    isFiniteNumber(inclination) &&
    isFiniteNumber(lan) &&
    isFiniteNumber(argPe) &&
    isFiniteNumber(trueAnomaly) &&
    mu > 0
      ? {
          ut: currentUT.valueOf(),
          mu,
          orbitedIndex: craftBody.index,
          sma,
          ecc,
          inclination,
          lan,
          argPe,
          trueAnomaly,
        }
      : null;
  const heldBurn = useBurnPath(
    burnSeed,
    preset === "custom-ut" && currentUT
      ? burnInstant({ utMode, burnAtUT, burnInSeconds }, currentUT).valueOf()
      : null,
    source,
  );
  const burnState = heldBurn.kind === "ready" ? heldBurn.at : undefined;
  const transferPlan = heldTransfer.kind === "plan" ? heldTransfer.plan : null;

  const computed: PlanResult | null = useMemo(
    () =>
      computePlan({
        preset,
        currentOrbit,
        openOrbit,
        captureTargetRadius: captureFault ? undefined : captureTargetRadius,
        captureCircularise,
        currentUT,
        mu,
        prograde,
        normal,
        radial,
        burnInSeconds,
        utMode,
        burnAtUT,
        trueAnomaly,
        argPe,
        inclination,
        targetInclination,
        targetInclinationLive,
        targetLanLive,
        lan,
        bodyRadius: body?.radius,
        atmosphereDepth: craftBody?.atmosphere?.depth ?? undefined,
        targetAltitudeKm,
        targetSma,
        targetPeA,
        targetArgPe,
        targetTrueAnomaly,
        targetPeriod,
        standoffMeters,
        transferPlan,
        burnState,
      }),
    [
      currentOrbit,
      openOrbit,
      captureTargetRadius,
      captureCircularise,
      captureFault,
      mu,
      currentUT,
      preset,
      prograde,
      normal,
      radial,
      burnInSeconds,
      utMode,
      burnAtUT,
      trueAnomaly,
      argPe,
      inclination,
      targetInclination,
      targetInclinationLive,
      targetLanLive,
      lan,
      body?.radius,
      targetAltitudeKm,
      targetSma,
      targetPeA,
      targetArgPe,
      targetTrueAnomaly,
      targetPeriod,
      standoffMeters,
      transferPlan,
      burnState,
      craftBody,
    ],
  );

  /*
   * A Hohmann start is free where the apsis cannot be located, so the first
   * instant planned is kept rather than following the apsis as it wanders. A
   * frame with no orbit keeps it too; only a start the apsis decides lets it go.
   */
  const heldStart = useRef<number | null>(null);
  const startTied =
    preset !== "hohmann-to-altitude" ||
    apsisDefined === true ||
    (currentOrbit !== null &&
      body?.radius !== undefined &&
      hohmannStart(
        currentOrbit,
        body.radius,
        craftBody?.atmosphere?.depth ?? undefined,
      ) !== undefined);
  heldStart.current = nextHeldStart(heldStart.current, startTied, computed);
  const held = heldStart.current;
  const now = currentUT?.valueOf();
  const plan: PlanResult | null = useMemo(
    () =>
      !startTied &&
      held !== null &&
      computed !== null &&
      isSequence(computed) &&
      now !== undefined &&
      period !== undefined
        ? holdFreeStart(computed, held, now, period)
        : computed,
    [startTied, held, computed, now, period],
  );

  let requiredDeltaV = 0;
  if (plan) {
    requiredDeltaV = isSequence(plan) ? plan.totalDeltaV : plan.requiredDeltaV;
  }
  // `null` when we cannot judge; a real zero budget compares like any number and comes out short.
  const feasible =
    plan === null || availableDeltaV === null
      ? null
      : availableDeltaV >= requiredDeltaV;

  // True anomaly at the burn, placing the preview's drag handle.
  const burnTrueAnomaly: number | null = useMemo(
    () =>
      computeBurnTrueAnomaly({
        preset,
        currentOrbit,
        currentUT,
        mu,
        trueAnomaly,
        utMode,
        burnAtUT,
        burnInSeconds,
        burnState,
      }),
    [
      preset,
      currentOrbit,
      currentUT,
      mu,
      trueAnomaly,
      utMode,
      burnAtUT,
      burnInSeconds,
      burnState,
    ],
  );

  /*
   * Positive finite checks, since values can land NaN mid-scene-load. A held
   * orbit plans too, carrying its held mark: a maneuver is a delta-v at a time,
   * so it can be authored from the last state received, and the send is what
   * the link decides. A craft on the ground is withheld: its elements describe
   * a path through the ground, which no burn can be planned on, and so is one
   * the prediction has on the ground.
   */
  const meetsSurface = meetsSurfaceBeforeBurn({
    preset,
    mu,
    sma,
    ecc,
    PeR,
    bodyRadius: body?.radius,
    timeToAp,
    timeToPe,
  });
  const closedPlanReady =
    !landed &&
    !forecastMetGround &&
    !meetsSurface &&
    orbitPresent &&
    isFiniteNumber(sma) &&
    isFiniteNumber(ecc) &&
    isFiniteNumber(ApR) &&
    isFiniteNumber(PeR) &&
    isFiniteNumber(timeToAp) &&
    isFiniteNumber(timeToPe) &&
    currentUT?.isFinite() === true &&
    mu > 0;

  /*
   * An open orbit still inbound is planned from its periapsis alone: it has no
   * apoapsis or period to wait for. Past periapsis it reads as not plannable.
   */
  const capturable =
    !landed &&
    !forecastMetGround &&
    orbitPresent &&
    openOrbit !== null &&
    currentUT?.isFinite() === true &&
    mu > 0;
  const planReady = closedPlanReady || (capturable && captureFault === null);

  // An escape orbit has no apoapsis and reads as waiting, so raw ecc tells it apart from no telemetry.
  const hyperbolic = isFiniteNumber(ecc) && ecc >= 1;

  return {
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
  };
}

/** The burn-1 instant a free Hohmann start keeps: none once the apsis decides the start, else the one already kept, else the plan's own. */
function nextHeldStart(
  held: number | null,
  startTied: boolean,
  computed: PlanResult | null,
): number | null {
  if (startTied) return null;
  if (held !== null) return held;
  if (computed === null || !isSequence(computed)) return null;
  return computed.burns[0]?.ut.valueOf() ?? null;
}
