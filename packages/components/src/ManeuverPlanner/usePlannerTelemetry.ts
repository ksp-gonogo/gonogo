import type { CurrentOrbit } from "@ksp-gonogo/core";
import { useOrbitSolve, useTelemetry } from "@ksp-gonogo/core";
import {
  type BodyRadiusTable,
  bodyRadiusOf,
  buildElements,
  type OrbitElements,
  type OrbitTrajectory,
  type ReckonableReading,
  UNAGED_DELTA_V_BUDGET,
  useProcessor,
  useStream,
  useTelemetryStoreOptional,
  useViewUt,
} from "@ksp-gonogo/sitrep-client";
import { stillTrue, type Value } from "@ksp-gonogo/sitrep-sdk";
import { derivedMarking } from "@ksp-gonogo/ui-kit";
import { useMemo, useRef, useSyncExternalStore } from "react";
import { currencyOf } from "../shared/currencyOf";
import { magnitudeOf } from "../shared/magnitude";
import { bodyFromStream } from "../shared/streamBody";
import { useBodyName, useParentBodyIndex } from "../shared/useBodyName";
import { useHeldOrbitSolve } from "../shared/useHeldOrbitSolve";
import { useOrbitPlaneTrajectory } from "../shared/useOrbitPlaneTrajectory";
import { useCelestialBodies } from "../TrackingStation/useCelestialBodies";
import { apsisIsDefined, recordApsisInstant } from "./apsisSpread";
import { type BurnContext, orbitShape } from "./burnFlown";
import { buildCurrentOrbit, buildOpenOrbit, computeMu } from "./planning";

/**
 * A reckonable reading's value, and whether it needs an age label. The model
 * moves only its named fields, so they are overlaid on the observation:
 * `reckoned.value` alone would be a target with no name and no orbit.
 */
function dateableReckonable<Payload, ReckonableKey extends keyof Payload>(
  reading: ReckonableReading<Payload, ReckonableKey>,
): {
  value: Payload | undefined;
  needsDating: boolean;
} {
  // The state is asked first: `reckoning.status` narrows the reckoning, not the arm carrying it.
  if (
    (reading.state === "observed" || reading.state === "held") &&
    reading.reckoning.status === "available"
  )
    return {
      value: { ...reading.value, ...reading.reckoning.value },
      needsDating: false,
    };
  if (reading.state === "observed")
    return { value: reading.value, needsDating: false };
  if (reading.state === "held")
    return { value: reading.value, needsDating: true };
  return { value: undefined, needsDating: false };
}

/** Every telemetry figure the planner plans from, each as the number it is planned with. */
export function usePlannerTelemetry() {
  // A plan is reviewed before it is committed, so elements a few seconds old are dated, never withheld.
  const orbitReading = useTelemetry("vessel.orbit");
  const targetReading = useTelemetry("vessel.target");
  const { value: orbit, needsDating: orbitNeedsDating } =
    dateableReckonable(orbitReading);
  const { value: target, needsDating: targetNeedsDating } =
    dateableReckonable(targetReading);
  const elementsNeedDating = orbitNeedsDating || targetNeedsDating;
  // Every figure computed from the orbit (or the target's) takes the reading's mark, so a modelled or held basis is never drawn as a plain number.
  const orbitMarking = derivedMarking(orbitReading);
  const targetMarking = derivedMarking(targetReading);
  // Latched rather than `currentThrust > 0` and kept when held, so it survives a dropped frame; undefined is not "engines off".
  const propulsion = stillTrue(useTelemetry("vessel.propulsion"), undefined);
  const thrusting = propulsion
    ? propulsion.thrustStartedUt?.isFinite() === true
    : undefined;
  const lastThrustEndUt = propulsion
    ? magnitudeOf(propulsion.lastThrustEndUt)
    : undefined;
  // Held by value, so a fresh frame carrying the same start does not remake the latch.
  const startedRef = useRef<Value<"ut"> | null>(null);
  const reading = thrusting ? (propulsion?.thrustStartedUt ?? null) : null;
  if (
    reading === null
      ? startedRef.current !== null
      : !reading.equals(startedRef.current ?? Number.NaN)
  ) {
    startedRef.current = reading;
  }
  const startedUt = startedRef.current;
  const thrustLatch = useMemo(
    () =>
      thrusting === undefined || lastThrustEndUt === undefined
        ? undefined
        : { thrusting, lastThrustEndUt, startedUt },
    [thrusting, lastThrustEndUt, startedUt],
  );
  // The current orbit's curve is the propagation seam's answer, never a diagram's own choice.
  const currentTrajectory: OrbitTrajectory | null =
    useOrbitPlaneTrajectory(orbit);
  const sma = magnitudeOf(orbit?.sma) ?? undefined;
  const ecc = magnitudeOf(orbit?.ecc) ?? undefined;
  // Answers nothing wherever a conic through these elements would be wrong, which is what withholds the plan.
  const solve = useOrbitSolve();
  const ApR = solve?.apoapsisRadius ?? undefined;
  const PeR = solve?.periapsisRadius ?? undefined;
  const timeToAp = solve?.timeToAp ?? undefined;
  const timeToPe = solve?.timeToPe ?? undefined;
  const argPe = magnitudeOf(orbit?.argPe) ?? undefined;
  const trueAnomaly = solve?.trueAnomaly ?? undefined;
  const currentUT: Value<"ut"> | undefined = useViewUt();
  // The burn windows and the conformance regime place node instants, which arrive as plain UT seconds, so they read the view instant the same way.
  const nowUtSeconds = currentUT?.magnitude;
  // One apsis instant per sample: an eccentricity too small to fix the apsis direction moves it from sample to sample.
  const apsisWindow = useRef<number[]>([]);
  if (
    solve !== null &&
    timeToAp !== undefined &&
    solve.period !== null &&
    nowUtSeconds !== undefined
  ) {
    recordApsisInstant(apsisWindow.current, nowUtSeconds + timeToAp);
  }
  const apsisDefined = apsisIsDefined(
    apsisWindow.current,
    solve?.period ?? undefined,
    ecc,
  );
  const orbitalSpeedReading = useTelemetry("vessel.flight").orbitalSpeed;
  // An orbit the craft has not sent is the catalog's, carried forward: it can be shown and is not planned on.
  const store = useTelemetryStoreOptional();
  const orbitIsCatalogs = useSyncExternalStore(
    (onChange) => store?.subscribeFrame(onChange) ?? (() => {}),
    () => store?.isCatalogFallback("vessel.orbit") ?? false,
  );
  // computeMu wants a number true of the craft now: modelled where on offer, else observed.
  const speedNow = () => {
    if (orbitalSpeedReading.reckoning.status === "available") {
      return orbitalSpeedReading.reckoning.modelled;
    }
    if (orbitalSpeedReading.state === "observed")
      return orbitalSpeedReading.value;
    return undefined;
  };
  const orbitalSpeed = magnitudeOf(speedNow()) ?? undefined;
  const radius = solve?.orbitalRadius ?? undefined;
  const parentBodyIndex = useParentBodyIndex();
  const bodiesReading = useStream<BodyRadiusTable>("trackingStation.bodies");
  // The roster does not decay, and a tombstone is the one null it answers.
  const bodies = stillTrue(bodiesReading, null);
  const refBody = useBodyName(orbit?.referenceBodyIndex);
  const bodyName = useBodyName(parentBodyIndex);
  const parentBodyRadius = bodyRadiusOf(bodies, parentBodyIndex);
  const referenceBodyRadius = bodyRadiusOf(bodies, orbit?.referenceBodyIndex);
  const inclination = magnitudeOf(orbit?.inc) ?? undefined;
  const targetName = target?.name;
  const targetInclinationLive = magnitudeOf(target?.orbit?.inc) ?? undefined;
  const targetLanLive = magnitudeOf(target?.orbit?.lan) ?? undefined;
  const targetSma = target?.orbit?.sma?.magnitude;
  const targetArgPe = target?.orbit?.argPe?.magnitude;
  // The target's altitude needs the target's own reference body, not the craft's.
  /* The target's place on its orbit at the instant its own reading is for, which only the provider can say; the last answer stands while the next is asked. */
  const targetAnswer = useHeldOrbitSolve(
    target?.vesselId ?? target?.name,
    target?.orbit ?? undefined,
    targetReading.state === "observed"
      ? targetReading.atUt
      : targetReading.state === "held"
        ? targetReading.asOfUt
        : undefined,
    bodyRadiusOf(bodies, target?.orbit?.referenceBodyIndex),
  );
  const targetSolved =
    targetAnswer && "solve" in targetAnswer ? targetAnswer.solve : undefined;
  const targetPeA = targetSolved?.periapsisAlt ?? undefined;
  const targetTrueAnomaly = targetSolved?.trueAnomaly ?? undefined;
  const targetPeriod = targetSolved?.period ?? undefined;
  const lan = orbit?.lan?.magnitude;

  const period = solve?.period ?? undefined;
  /*
   * The game's own vessel ΔV total, never a sum of the stage rows, which come
   * from a different stage list. Kept when held, since a budget vanishing in a
   * blackout would re-enable the commit for a craft known to be short.
   */
  const budgetReading = useProcessor(UNAGED_DELTA_V_BUDGET);
  const availableDeltaV = magnitudeOf(
    budgetReading?.state === "observed" || budgetReading?.state === "held"
      ? budgetReading.value?.totalVac
      : undefined,
  );

  /*
   * The body the orbit's own elements are about comes first, and the craft's
   * stated parent only where the orbit names none. The two differ whenever the
   * orbit on screen is not the one the craft is on now, as in a burn preview
   * past an encounter, and every altitude here is measured from the orbit's.
   * Radius by index off the wire; only the body colour comes from the static
   * table, since nothing reports one.
   */
  const body = useMemo(
    () =>
      bodyFromStream({
        name: refBody ?? bodyName,
        radius: referenceBodyRadius ?? parentBodyRadius,
      }),
    [bodyName, refBody, parentBodyRadius, referenceBodyRadius],
  );

  // The orbit states its own body's gravitational parameter. Working it out from the craft's speed is the fallback, and is wrong wherever the orbit on screen is not the one the craft is flying, as in a burn preview.
  const statedMu = orbit?.mu?.isPositive()
    ? orbit.mu.in("m³/s²").valueOf()
    : undefined;
  const mu = useMemo(
    () =>
      statedMu !== undefined && statedMu > 0
        ? statedMu
        : computeMu(orbitalSpeed, radius, sma, period),
    [statedMu, orbitalSpeed, radius, sma, period],
  );

  // What a burn's flown-ness is judged against; null where any element of the craft's orbit is unknown.
  const burnContext = useMemo<BurnContext>(
    () => ({
      nowUt: nowUtSeconds ?? null,
      current:
        sma !== undefined && ecc !== undefined && inclination !== undefined
          ? orbitShape(sma, ecc, inclination)
          : null,
      thrust: thrustLatch,
    }),
    [nowUtSeconds, sma, ecc, inclination, thrustLatch],
  );

  const currentOrbit: CurrentOrbit | null = buildCurrentOrbit({
    sma,
    ecc,
    ApR,
    PeR,
    timeToAp,
    timeToPe,
  });

  const openOrbit = buildOpenOrbit({ sma, ecc, PeR, timeToPe });

  // The craft's orbit as propagation elements for a transfer to another body, null until every one has arrived.
  const craftElements = useMemo<OrbitElements | null>(() => {
    if (!orbit) return null;
    const elements = buildElements(orbit);
    return Object.values(elements).every(Number.isFinite) ? elements : null;
  }, [orbit]);
  const celestialBodies = useCelestialBodies();
  const craftBody = celestialBodies.find(
    (b) => b.index === orbit?.referenceBodyIndex,
  );

  return {
    craftElements,
    celestialBodies,
    craftBody,
    orbitPresent:
      !orbitIsCatalogs &&
      (orbitReading.state === "observed" || orbitReading.state === "held"),
    elementsNeedDating,
    orbitMarking,
    targetMarking,
    orbitCurrency: currencyOf(orbitReading),
    targetCurrency: currencyOf(targetReading),
    thrustLatch,
    burnContext,
    currentTrajectory,
    openOrbit,
    sma,
    ecc,
    ApR,
    PeR,
    timeToAp,
    timeToPe,
    apsisDefined,
    argPe,
    trueAnomaly,
    currentUT,
    nowUtSeconds,
    refBody,
    inclination,
    targetName,
    targetInclinationLive,
    targetLanLive,
    targetSma,
    targetArgPe,
    targetPeA,
    targetTrueAnomaly,
    targetPeriod,
    lan,
    period,
    availableDeltaV,
    body,
    mu,
    currentOrbit,
  };
}

export type PlannerTelemetry = ReturnType<typeof usePlannerTelemetry>;
