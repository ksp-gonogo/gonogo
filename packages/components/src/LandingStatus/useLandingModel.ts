import {
  descentSpeeds,
  type LandingSolution,
  parachuteStates,
  type SuicideBurnInputs,
  solveSuicideBurn,
  standingSituation,
  useAwaitingFirstSignal,
  useCrashEnding,
  useTelemetry,
} from "@ksp-gonogo/core";
import { useTimelineKey } from "@ksp-gonogo/data";
import {
  type ReadingState,
  type ReckonableReading,
  type TopicReading,
  UNAGED_DELTA_V_BUDGET,
  useFrameViewUt,
  useProcessor,
  useStream,
} from "@ksp-gonogo/sitrep-client";
import {
  type CarriedCurrency,
  type Reading,
  readingOf,
  Situation,
  stillTrue,
  type TopicPayload,
  TrajectoryKind,
  type Value,
  type Vec3Of,
  type VesselFlight,
  value,
} from "@ksp-gonogo/sitrep-sdk";
import {
  buildElements,
  mag,
  readingFields,
} from "@ksp-gonogo/sitrep-sdk/spine";
import { useMemo, useRef } from "react";
import { currencyOf } from "../shared/currencyOf";
import { bare, vecMagnitude } from "../shared/dockAngles";
import { knownAvailableThrust } from "../shared/knownThrust";
import { sameContent } from "../shared/sameContent";
import { bodyAtIndex } from "../shared/streamBody";
import { useBodyName } from "../shared/useBodyName";
import { type ContactLoss, useContactLoss } from "../shared/useContactLoss";
import { useDelayFromHere } from "../shared/useDelayFromHere";
import { useTrajectoryKind } from "../shared/useTrajectoryKind";
import { deriveBoard, type LandingBoard } from "./board";
import { isBurning } from "./burnEffect";
import { deriveBurnInputs } from "./burnParams";
import type { FlightReading } from "./CarriedAltitude";
import {
  type DelayClocks,
  delayOverHeardLink,
  deriveDelayClocks,
} from "./clocks";
import {
  impactTimeOf,
  isPowered,
  judgedTouchdown,
  survivableSpeedOf,
} from "./fullDeployFall";
import { greatCircle } from "./geo";
import { isGroundedSituation, isSplashedSituation } from "./grounded";
import { groundRotationOf } from "./groundRotation";
import { deriveHazardVerdict, type HazardResult } from "./hazardVerdict";
import { surfaceGravityOf } from "./seaSurface";
import { siteQuestion, surveyedLanding, useSiteSurvey } from "./siteSurvey";
import { terrainAheadOf } from "./terrainAhead";
import { useDescentRecord } from "./useDescentRecord";
import { useOnlySighted } from "./useOnlySighted";
import { useOrbitImpactSeconds } from "./useOrbitImpact";
import {
  runLandingAltitude,
  runLandingBetween,
  useRunLanding,
} from "./useRunImpact";

/** The least height, in metres, the burn is solved from while the prediction still has the craft falling: at none at all it would count as down, which only a reading says. */
const STILL_FALLING_M = 0.01;

const NOTHING_ABOUT_THE_GROUND = {
  timeToImpact: null,
  speedAtImpact: null,
  bestSpeedAtImpact: null,
  burnDeltaV: null,
  burnDuration: null,
  ignitionAltitude: null,
  suicideBurnCountdown: null,
} as const;

/** A point of a body's surface, in degrees. */
export interface SurfacePoint {
  latitude: number;
  longitude: number;
}

function surfacePoint(
  latitude: Value<"°"> | null | undefined,
  longitude: Value<"°"> | null | undefined,
): SurfacePoint | undefined {
  return latitude != null && longitude != null
    ? { latitude: latitude.magnitude, longitude: longitude.magnitude }
    : undefined;
}

/** The descent as the widget reads it: every topic, the burn solve on them, the delay clocks, and the predicted site. */
export interface LandingModel {
  flight: TopicPayload<"vessel.flight"> | undefined;
  flightReading: FlightReading;
  landing: TopicPayload<"vessel.landing"> | undefined;
  landingReading: ReturnType<typeof useTelemetry<"vessel.landing">>;
  solution: LandingSolution;
  /** True while the speeds in `solution` are the prediction's for the craft now, ahead of what has been received. */
  speedsCarried: boolean;
  landed: boolean;
  /** True when the craft is down on water; `landed` is true with it, since both are on the surface. */
  splashed: boolean;
  /** The craft has not launched yet, which also counts as `landed`. */
  onPad: boolean;
  /** Even the optimal burn arrives above a survivable speed. */
  noLandingVector: boolean;
  /** Whether the site's chip calls the landing off. It is `noLandingVector` in contact, and stays as the last news of the craft had it while contact is lost. */
  siteAborts: boolean;
  /** The centre's contact with the craft has run past its overdue time, or the craft is declared lost. */
  contactLoss: ContactLoss | null;
  availableDv: Value<"m/s"> | undefined;
  /** Which ΔV total `availableDv` is: the one for the air the craft is in now, or the vacuum one when the game gave no current figure. Undefined when the game gave neither. */
  availableDvBasis: "ACT" | "VAC" | undefined;
  requiredDv: number | null;
  /** Null, never false, when either side of the comparison is missing. */
  affordable: boolean | null;
  /** Whether every input the verdict rests on is an observation; a verdict from a held or reckoned input is only possible. */
  affordableFromObserved: boolean;
  board: LandingBoard;
  clocks: DelayClocks;
  /** Neither a delay nor a link report has arrived for the craft, so a missing path is not yet known to be one. */
  linkUnheard: boolean;
  live: boolean;
  /** No input the burn solve rests on is held. */
  mayInstruct: boolean;
  /** What the solve's figures were computed from, so a readout of one is dated by its oldest input. */
  solveCurrency: readonly CarriedCurrency[];
  /** The currency of `vessel.landing`, for figures read off the landing prediction. */
  landingCurrency: readonly CarriedCurrency[];
  /** The comms delay behind the round-trip clock. */
  delayCurrency: readonly CarriedCurrency[];
  bodyName: string | null | undefined;
  /** The body has an atmosphere, whatever the craft's altitude. */
  atmospheric: boolean;
  /** The body has an atmosphere and the craft is below its top, or its height or the craft's altitude is not reported. */
  inAtmosphere: boolean;
  /**
   * Seconds until the craft reaches the surface, where the burn solve does not give the time: on a body with an atmosphere, or while the craft is not yet falling toward terrain or its height above terrain is not reported. Falling through the air it is the live run's landing, or the game's own atmospheric figure with no run. Above the air it is where the coast, as the game's propagation provider integrates it, reaches the surface, or the live run's landing where the coast does not. Null when the craft is in the air and not descending, the source has not answered or refuses, the path stays above the surface, or the craft is down.
   */
  orbitImpactSeconds: number | null;
  /** Seconds since the craft was predicted to touch down, while nothing has been heard of it from after that. Null before then, and once there is news. */
  sinceImpactSeconds: number | null;
  /** Seconds until the live run has the craft reach the ground, while it falls through the air. Null with no run that has it land, where the game's own atmospheric figure stands. */
  runImpactSeconds: number | null;
  /** The speed in m/s the prediction run has the craft touching down at through air, or undefined where the game's own figure stands. */
  runSpeed: number | undefined;
  targetRange: number | undefined;
  /** The burn datum: the lowest point above terrain, else the root part. */
  heightFromTerrain: Value<"m"> | null | undefined;
  usingComDatum: boolean;
  aglReading: Reading<Value<"m">>;
  /** The point of the body the craft is over, or was when last heard while contact is lost. */
  craftAt: SurfacePoint | undefined;
  /** The predicted touchdown point. */
  siteAt: SurfacePoint | undefined;
  siteDrift: ReturnType<typeof greatCircle> | null;
  /** The verdict on the site. While contact is lost it is the one the last news of the craft gave. */
  hazardVerdict: HazardResult;
  /** The crash that ended the flight, while it is recent: the record the mod keeps once the vessel is gone. */
  crash: TopicPayload<"crash.lastCrash"> | undefined;
  /** True while the engines are lit, from a reading of now. */
  burning: boolean;
  /** Whether the craft has an engine to burn: it reports thrust available. `undefined` when the thrust it has to give is not known. */
  engine: boolean | undefined;
  descentHistory: number[];
  /** The scale the trend is drawn on: the widest the vertical speed has been, with zero in it. */
  descentDomain: [number, number] | null;
  /** The speed the craft had when it first touched the ground, m/s: the last reading of it still falling freely, kept through the impact, a bounce and the rest on the surface. */
  touchdownSpeed: number | null;
}

const NO_VERDICT: HazardResult = { verdict: null, axes: [] };

/**
 * The verdict to show. While the touchdown speed is from before a changed
 * parachute has been flown, it cannot call a `DIVERT`: the verdict before
 * stands, or none where that was one. Ground that calls it still does.
 */
function useStandingVerdict(
  figures: HazardResult,
  unflown: boolean,
): HazardResult {
  const before = useRef(NO_VERDICT);
  const bySpeedAlone =
    figures.verdict === "DIVERT" &&
    figures.axes.every((a) => a.axis === "touchdown" || a.band !== "DIVERT");
  if (unflown && bySpeedAlone)
    return before.current.verdict === "DIVERT" ? NO_VERDICT : before.current;
  before.current = figures;
  return figures;
}

/** Whether even the best burn of a vacuum solution reaches the ground too fast, which is not the same as a nominal committed burn (0 means it fits). */
function arrivesTooFast(solve: LandingSolution): boolean {
  return (
    solve.state === "vacuum-solved" &&
    solve.bestSpeedAtImpact != null &&
    solve.bestSpeedAtImpact > 0.5
  );
}

/** What the chip beside the site says: the verdict, and whether it calls the landing off. */
interface SiteCall {
  hazard: HazardResult;
  aborts: boolean;
}

/**
 * What the chip says. It sits under the plots, which stand still while contact
 * is lost, so it stands with them: what it said of the craft `vesselId` at the
 * last news of it, or `heard` on a page opened since, which saw none. A call
 * made before every reading it rests on was `complete` gives way to `heard`.
 */
function useSiteCall(
  now: SiteCall,
  lost: boolean,
  vesselId: string | undefined,
  heard: SiteCall | undefined,
  complete: boolean,
): SiteCall {
  const last = useRef<{
    call: SiteCall;
    vesselId: string | undefined;
    complete: boolean;
  }>();
  if (!lost) {
    last.current = { call: now, vesselId, complete };
    return now;
  }
  const seen = last.current;
  if (
    seen?.call.hazard.verdict != null &&
    seen.vesselId === vesselId &&
    (seen.complete || !heard)
  )
    return seen.call;
  return heard ?? now;
}

/** `next`, or the object kept from the draw before while it holds the same figures. */
function useKept<T>(next: T): T {
  const kept = useRef(next);
  if (!sameContent(kept.current, next)) kept.current = next;
  return kept.current;
}

export function useLandingModel(): LandingModel {
  // Range to the target, measured with the same pair `Rendezvous` uses so the two widgets agree.
  const targetReading = useStream<{ relativePosition?: Vec3Of<"m"> }>(
    "vessel.target",
  );
  const targetStream =
    targetReading.state === "observed" || targetReading.state === "held"
      ? targetReading.value
      : undefined;
  const targetRange = targetStream?.relativePosition
    ? vecMagnitude(bare(targetStream.relativePosition))
    : undefined;
  const identityReading = useTelemetry("vessel.identity");
  const bodiesReading = useTelemetry("trackingStation.bodies");
  const flightReading = useTelemetry("vessel.flight");
  const surfaceReading = useTelemetry("vessel.surface");
  const propulsionReading = useTelemetry("vessel.propulsion");
  const orbitReading = useTelemetry("vessel.orbit");
  const landingReading = useTelemetry("vessel.landing");

  /**
   * Describe from the best value available; instruct only from a current one.
   *
   * - a description (altitude, velocity, delta-v) renders from a modelled or last-known value, labelled as such
   * - an instruction (the burn instant, the ignition countdown) never renders from a reckoned state: the operator acts on it at a named moment
   *
   * Losing contact mid-descent is the expected case, so the board is never blanked.
   */
  const describe = <Payload>(r: TopicReading<Payload>): Payload | undefined =>
    r.reckoning.status === "available"
      ? r.reckoning.value
      : r.state === "observed" || r.state === "held"
        ? r.value
        : undefined;

  /** The same policy for a contract-reckonable topic, overlaying the fields the model moves, or `instead` of them, onto the observation; `reckoned.value` alone lacks every number the board descends on. */
  const describeReckonable = <Payload, ReckonableKey extends keyof Payload>(
    r: ReckonableReading<Payload, ReckonableKey>,
    instead?: object,
  ): Payload | undefined => {
    // `reckoning.status` narrows the reckoning, not the arm carrying it.
    if (r.state !== "observed" && r.state !== "held") return undefined;
    return r.reckoning.status === "available"
      ? { ...r.value, ...(instead ?? r.reckoning.value) }
      : r.value;
  };

  // A situation does not decay the way a velocity does, so `describe` is the right read.
  const identity = describe(identityReading);
  const bodyName = useBodyName(identity?.parentBodyIndex);
  const carriedUt =
    (flightReading.state === "observed" || flightReading.state === "held") &&
    flightReading.reckoning.status === "available" &&
    (flightReading.state === "held" || flightReading.reckoning.beyondReceived)
      ? mag(flightReading.reckoning.atUt)
      : undefined;
  /*
   * The plots draw the craft where its newest reading has it, a signal delay
   * old or as last heard with no news of it. What is drawn or said about the
   * place under them is for that same moment, while the prediction carries the
   * figures that are marked as its own.
   */
  const received =
    flightReading.state === "observed" || flightReading.state === "held"
      ? flightReading.value
      : undefined;
  const heard = flightReading.state === "held" ? received : undefined;
  const lost = heard !== undefined;
  const readUt =
    flightReading.state === "observed"
      ? mag(flightReading.atUt)
      : flightReading.state === "held"
        ? mag(flightReading.asOfUt)
        : undefined;
  /* The descent is drawn as it ends until news of the craft from after that arrives. */
  const atLanding =
    readUt === undefined || carriedUt === undefined
      ? undefined
      : runLandingBetween(readUt, carriedUt, identity?.parentBodyIndex);
  /* A run is flown from an older reading, and one that has a plane fall where its wings hold it up is seconds and tens of m/s out, so a current observation is never replaced by the run's figure for the same instant. */
  const flight =
    flightReading.state === "observed" && carriedUt === undefined
      ? flightReading.value
      : describeReckonable(
          flightReading,
          atLanding && readingFields("vessel.flight", atLanding),
        );
  /* What the model itself says for now: one that carries the altitude alone leaves the speeds as received. */
  const carriedSpeeds =
    carriedUt === undefined || flightReading.reckoning.status !== "available"
      ? undefined
      : (((atLanding && readingFields("vessel.flight", atLanding)) ??
          flightReading.reckoning.value) as Partial<VesselFlight>);
  const surface = describe(surfaceReading);
  const propulsion = describe(propulsionReading);
  const availableThrust = knownAvailableThrust(propulsion);
  // The conic moves the phase only, so this overlays like `vessel.flight`.
  const orbit = describeReckonable(
    orbitReading,
    atLanding && readingFields("vessel.orbit", atLanding),
  );
  const reported = describe(landingReading);
  // Resolved by index, not by name against the stock table, so a planet pack's renamed bodies still resolve.
  const body = bodyAtIndex(describe(bodiesReading), identity?.parentBodyIndex);
  const viewUt = mag(useFrameViewUt());
  /* The instant the craft's height and speed are for, a signal delay later than the newest reading where the prediction carries them on. A time to anything ahead of the craft is counted from there. */
  const craftUt = atLanding?.ut ?? carriedUt ?? viewUt;
  const vesselParts = stillTrue(useTelemetry("vessel.parts"), undefined);
  const { landing: runLanding, unflown } = useRunLanding(
    viewUt,
    identity?.vesselId,
    identity?.parentBodyIndex,
    parachuteStates(vesselParts?.parts ?? []),
  );
  // The ground where the prediction has the craft coming down, in place of the mod's estimate of the place.
  const survey = useSiteSurvey(
    siteQuestion({
      vesselId: identity?.vesselId,
      body: body?.name,
      bodyRadius: body?.radius,
      point: runLanding,
      flight: received,
      sampled: reported?.sampleSource != null,
    }),
    viewUt,
    lost ? identity?.vesselId : undefined,
  );
  const landing = surveyedLanding(reported, identity?.vesselId, survey);
  const atmospheric = body?.hasAtmosphere ?? false;
  const atmosphereTop = body?.maxAtmosphere ?? 0;
  const inAtmosphere =
    atmospheric &&
    !(
      atmosphereTop > 0 &&
      flight?.altitudeAsl?.greaterThanOrEqual(atmosphereTop) === true
    );
  // A dated budget is still the best figure, and every readout from it is a figure rather than a control.
  const budgetReading = useProcessor(UNAGED_DELTA_V_BUDGET);
  const budget =
    budgetReading?.state === "observed" || budgetReading?.state === "held"
      ? budgetReading.value
      : undefined;
  // The run's Δv left at the instant shown, over the observed summary where a run answers.
  const dvSummary = describeReckonable(useTelemetry("dv.summary"));
  // gonogo:reads crash.hasRecent, crash.lastCrash, vessel.identity, vessel.flight, ksp.activeVessel
  const crash = useCrashEnding();
  const commsDelayReading = useTelemetry("comms.delay");
  const delayFromHere = useDelayFromHere();
  const delayHome = delayOverHeardLink(
    commsDelayReading.state === "observed" || commsDelayReading.state === "held"
      ? commsDelayReading.value
      : undefined,
    describeReckonable(commsDelayReading),
  );
  const linkAwaited = useAwaitingFirstSignal();
  const linkUnheard = linkAwaited && commsDelayReading.state !== "observed";

  const isDated = (r: { state: ReadingState }): boolean => r.state === "held";
  /**
   * The gate on the instruction half: no input the burn solve rests on may be dated. That is the flight, the lowest-point height, the orbit's mu and the propulsion; the landing prediction's ground strip shapes the burn only while it is current, and the burn is solved over level ground without it.
   * A never-arrived input does not refuse, since `solveSuicideBurn` already answers "not-descending" when it lacks data.
   */
  const mayInstruct = ![
    flightReading,
    surfaceReading,
    propulsionReading,
    orbitReading,
  ].some(isDated);

  const solveInputs = [
    flightReading,
    surfaceReading,
    propulsionReading,
    orbitReading,
    ...(budgetReading === undefined ? [] : [budgetReading]),
  ];
  const solveCurrency = solveInputs.map(currencyOf);
  // A model drawn beside a current observation that it agrees with is not a figure in doubt; one reaching past the received edge is.
  const affordableFromObserved = !solveInputs.some(
    (r) =>
      r.state === "held" ||
      (r.reckoning.status === "available" &&
        (r.state !== "observed" || r.reckoning.beyondReceived)),
  );
  const landingCurrency = [currencyOf(landingReading)];
  const delayCurrency = [currencyOf(commsDelayReading)];

  const structure = stillTrue(useTelemetry("vessel.structure"), undefined);
  const burnInputsFrom = (
    engines: Partial<TopicPayload<"vessel.propulsion">> | undefined,
  ) => {
    const thrust = knownAvailableThrust(engines);
    return deriveBurnInputs({
      stages: budget?.stages ?? [],
      activeStage: budget?.activeStage,
      currentStage: structure?.currentStage ?? undefined,
      availableThrust: thrust?.magnitude,
      throttleOpen: thrust?.isPositive()
        ? engines?.currentThrust?.per(thrust).in("ratio")
        : undefined,
      // How an engine responds does not age, and the prediction does not restate it.
      thrustBuildUp: stillTrue(propulsionReading, undefined)?.thrustBuildUp,
      totalMass: engines?.totalMass?.magnitude,
      propulsion: engines,
      totalDvActual: budget?.totalActual?.magnitude,
      totalDvVac: budget?.totalVac?.magnitude,
    });
  };
  const burnInputs = burnInputsFrom(propulsion);

  // The burn datum is the vessel's lowest point above terrain, falling back to CoM radar altitude with a note when `vessel.surface` is null.
  const surfaceHeight = surface?.heightFromTerrain;
  const heightFromTerrain = surfaceHeight ?? flight?.altitudeTerrain;
  const usingComDatum = surfaceHeight == null && heightFromTerrain != null;
  const aglReading =
    surfaceHeight != null
      ? readingOf(surfaceReading, (s) => s.heightFromTerrain ?? undefined)
      : readingOf(flightReading, (f) => f.altitudeTerrain);

  const orbitElements = orbit === undefined ? undefined : buildElements(orbit);
  // An orbit that clears the surface and the atmosphere has no descent to estimate, whatever a few centimetres a second of vertical speed say.
  const inOrbit = useTrajectoryKind() === "orbit";
  /*
   * The height the burn is solved from is the craft's at the instant its speed
   * is for. The height above terrain is only ever a reading, a signal delay
   * old where the speed is carried on to now, so there it is worked out from
   * the height above sea level: over the ground the prediction comes down on,
   * or with no landing predicted over the ground last read under the craft.
   */
  const landingAltitude =
    carriedUt === undefined
      ? undefined
      : runLandingAltitude(identity?.parentBodyIndex);
  const readAltitude = received?.altitudeAsl;
  const groundUnder =
    landingAltitude !== undefined
      ? value("m", landingAltitude)
      : heightFromTerrain && readAltitude?.minus(heightFromTerrain);
  const heightNow =
    carriedUt === undefined
      ? heightFromTerrain
      : groundUnder && flight?.altitudeAsl?.minus(groundUnder);
  const solveHeight =
    landingAltitude !== undefined && heightNow
      ? heightNow.max(value("m", STILL_FALLING_M))
      : heightNow;
  const fallOf = (
    craft: Partial<VesselFlight> | undefined,
    height: Value<"m"> | null | undefined,
  ) => {
    const altitudeAsl = craft?.altitudeAsl?.magnitude;
    return {
      heightFromTerrain: height?.magnitude,
      altitudeAsl,
      verticalSpeed: craft?.verticalSpeed?.magnitude,
      surfaceSpeed: craft?.surfaceSpeed?.magnitude,
      mu: orbit?.mu?.magnitude,
      bodyRadius: body?.radius,
      rotation: groundRotationOf({
        bodyRadius: body?.radius,
        rotationPeriod: body?.rotationPeriod,
        latitude: craft?.latitude?.magnitude,
        altitudeAsl,
        elements: orbitElements,
      }),
    };
  };
  const fallNow = fallOf(flight, solveHeight);
  const { altitudeAsl, verticalSpeed: verticalSpeedMps } = fallNow;
  const burnSolve = useKept<SuicideBurnInputs>({
    ...fallNow,
    ...burnInputs,
    terrainAhead: terrainAheadOf({
      trackDistances: landing?.groundTrackDistances,
      trackElevations: landing?.groundTrackElevations,
      altitudeAsl: flight?.altitudeAsl,
      altitudeTerrain:
        carriedUt === undefined ? flight?.altitudeTerrain : heightNow,
      // A strip that has stopped updating describes ground the craft may have left, so only a current one is used.
      secondsSinceTrack:
        flightReading.state === "observed" &&
        landingReading.state === "observed"
          ? (carriedUt === undefined ? mag(flightReading.atUt) : craftUt) -
            mag(landingReading.atUt)
          : undefined,
    }),
  });
  // In orbit nothing about reaching the ground is stated, so neither the fall nor the burn is flown.
  const alone = useMemo(
    () => (inOrbit ? descentSpeeds(burnSolve) : solveSuicideBurn(burnSolve)),
    [inOrbit, burnSolve],
  );

  /* The same burn from the last readings heard, over level ground since the strip ahead is used only while it is current. */
  const heardSolve = useKept<SuicideBurnInputs | undefined>(
    heard && !atmospheric && !inOrbit
      ? {
          ...fallOf(heard, surfaceHeight ?? heard.altitudeTerrain),
          ...burnInputsFrom(
            propulsionReading.state === "held" ||
              propulsionReading.state === "observed"
              ? propulsionReading.value
              : undefined,
          ),
        }
      : undefined,
  );
  const heardSolution = useMemo(
    () => heardSolve && solveSuicideBurn(heardSolve),
    [heardSolve],
  );

  // Gated on the situation, not the impact figure, since a grounded vessel can report a residual altitude; `landedAt` is the direct signal.
  const onPad = identity?.situation === Situation.PreLaunch;
  const onlySighted = useOnlySighted(identity?.vesselId);
  const landed =
    surface?.landedAt != null ||
    (isGroundedSituation(standingSituation(identity)) &&
      (onPad || !onlySighted));
  const splashed = isSplashedSituation(standingSituation(identity));
  const burning = isBurning(propulsionReading);
  /*
   * Where the game integrates the craft's path, its fall is read from the
   * provider's answer. A burn leaves its coast at every moment and air bends
   * it, so in either the solve flies what is left itself.
   */
  const fallIsProviders =
    orbit?.horizon?.trajectoryKind === TrajectoryKind.Integrated &&
    !landed &&
    !inOrbit &&
    !burning &&
    !inAtmosphere &&
    alone.state !== "not-descending";

  const radius = body?.radius;
  const { seconds: orbitImpact, fall } = useOrbitImpactSeconds({
    elements: orbitElements,
    referenceBodyIndex: orbit?.referenceBodyIndex,
    bodyRadius: radius,
    viewUt: craftUt,
    enabled:
      !landed &&
      (atmospheric ||
        fallIsProviders ||
        inOrbit ||
        alone.timeToImpact == null) &&
      orbitElements !== undefined &&
      radius !== undefined,
    fallSeconds: fallIsProviders ? alone.timeToImpact : null,
    verticalSpeed: verticalSpeedMps,
  });
  /* Nothing about reaching the ground is stated until the provider has given the fall. */
  const providersFall = useKept(fallIsProviders ? fall : undefined);
  const onProvidersFall = useMemo(
    () =>
      providersFall
        ? solveSuicideBurn({ ...burnSolve, fall: providersFall })
        : { ...alone, ...NOTHING_ABOUT_THE_GROUND },
    [burnSolve, providersFall, alone],
  );
  const solved = fallIsProviders ? onProvidersFall : alone;
  const solution: LandingSolution = inOrbit
    ? alone
    : atmospheric
      ? {
          // The burn model has no drag, so above or inside an atmosphere it names no burn.
          ...solved,
          bestSpeedAtImpact: null,
          burnDeltaV: null,
          burnDuration: null,
          ignitionAltitude: null,
          suicideBurnCountdown: null,
        }
      : solved;

  // The provider's coast has neither drag nor lift, so inside the air only the game's atmospheric figure stands beside the run's.
  const pathImpact = inAtmosphere
    ? (impactTimeOf(landing)?.in("s").valueOf() ?? null)
    : orbitImpact;
  const runImpactUt = runLanding?.ut;
  const runImpact =
    !landed && !inOrbit && runImpactUt !== undefined && runImpactUt >= craftUt
      ? runImpactUt - craftUt
      : null;
  // A craft held up by the air, or climbing through it, is not coming down.
  const heldUp = inAtmosphere && solution.state === "not-descending";
  /*
   * Inside the air the run flies the whole fall, with the craft turning and
   * its parachutes opening. The game's figure takes the drag measured at one
   * instant for all of it, which swings by tens of seconds as the craft
   * does, so it stands only with no run. Above the air the coast is the
   * answer, and the run's landing the one for a path that dips into the air
   * without reaching sea level, which the coast never brings down.
   */
  const runImpactSeconds = inAtmosphere && !heldUp ? runImpact : null;
  /* A landing whose time has come with the craft not yet down is the craft touching the ground, where the game's figures are taken mid-impact */
  const touchingDown =
    inAtmosphere && !landed && !inOrbit && (runImpactUt ?? craftUt) < craftUt;
  // The run's too where it is flying the craft down on drag: the game's own figures for that stand only with no run.
  const runSpeed =
    (runImpactSeconds != null || touchingDown) && !isPowered(landing)
      ? runLanding?.speed
      : undefined;
  const impactSeconds = heldUp
    ? null
    : (runImpactSeconds ?? pathImpact ?? runImpact);
  const sinceImpactSeconds =
    atLanding !== undefined &&
    carriedUt !== undefined &&
    !landed &&
    !inOrbit &&
    !heldUp
      ? carriedUt - atLanding.ut
      : null;

  const oneWaySeconds = delayFromHere ?? delayHome;
  const clocks = deriveDelayClocks({
    oneWaySeconds,
    suicideBurnCountdown: solution.suicideBurnCountdown,
    timeToImpact: solution.timeToImpact,
    landed,
  });

  /*
   * Past a landing the prediction has behind it the solve starts from the
   * ground at the speed the prediction came down at, which says what the
   * prediction already said and nothing of the craft since.
   */
  const noLandingVector =
    !landed && atLanding === undefined && arrivesTooFast(solution);

  const availableActual = dvSummary?.totalDvActual ?? budget?.totalActual;
  const availableDv =
    availableActual ?? dvSummary?.totalDvVac ?? budget?.totalVac ?? undefined;
  const availableDvBasis =
    availableDv === undefined
      ? undefined
      : availableActual != null
        ? "ACT"
        : "VAC";
  const requiredDv = solution.burnDeltaV;
  const affordable =
    requiredDv != null && availableDv != null
      ? availableDv.greaterThanOrEqual(requiredDv)
      : null;

  const atmosphereAware = landing?.terminalVelocity != null;
  const contactLoss = useContactLoss();
  const board = deriveBoard({
    solutionState: solution.state,
    atmospheric,
    atmosphereAware,
  });

  // Outside an atmosphere the solver gives one speed, with no sink apart from it, so there the whole speed is judged.
  const judged = judgedTouchdown(landing, runSpeed);
  const onWheels = atmospheric && landing?.touchdownSinkLimit != null;
  const limitNow =
    (onWheels ? judged.limit : survivableSpeedOf(landing)) ?? null;
  const slopeNow = landing?.predictedSlopeAngle?.magnitude;
  const roughnessNow = landing?.predictedRoughness?.magnitude;

  const sinkRate = verticalSpeedMps;
  const speedNow =
    sinkRate === undefined
      ? undefined
      : Math.max(burnSolve.surfaceSpeed ?? 0, Math.abs(sinkRate));
  const craftHeight = burnSolve.heightFromTerrain;
  // Over water the height above terrain is to the sea bed.
  const surfaceGap =
    craftHeight !== undefined && body?.hasOcean && altitudeAsl !== undefined
      ? Math.min(craftHeight, Math.max(altitudeAsl, 0))
      : (craftHeight ?? null);
  // Gravity takes its share of the thrust first: an engine holding a hover slows nothing.
  const gravity = body ? surfaceGravityOf(body) : null;
  const brakingAcceleration =
    propulsion?.currentThrust != null && propulsion.totalMass?.isPositive()
      ? Math.max(
          0,
          propulsion.currentThrust
            .per(propulsion.totalMass)
            .in("m/s²")
            .valueOf() - (gravity ?? 0),
        )
      : null;
  const airCanBrake = onWheels || landing?.fullDeployTouchdownSpeed != null;
  const descent = useDescentRecord({
    vesselId: identity?.vesselId,
    timeline: useTimelineKey(),
    landed,
    verticalSpeed: verticalSpeedMps,
    sampleUt: readUt,
    speed: speedNow,
    surfaceGap,
    brakingAcceleration,
    airCanBrake,
    limit: limitNow,
    onWheels,
    slope: slopeNow,
    roughness: roughnessNow,
  });

  // `no-path` is not live: with no comms telemetry at all the hero must not claim the loop is closed.
  const live = clocks.regime === "live";
  // A prediction can reappear for a craft already down, so the ground it is judged on is the one read on the way. A screen opened after the landing saw none, and reads it as reported.
  const ground = (landed ? descent.ground : null) ?? {
    slope: slopeNow,
    roughness: roughnessNow,
  };
  const verdictAt = (touchdownSpeed: number | null | undefined) =>
    deriveHazardVerdict({
      slopeDeg: ground.slope,
      roughnessSigma: ground.roughness,
      touchdownSpeed,
      touchdownLimit: landed ? descent.limit : limitNow,
    });
  const figuresVerdict = verdictAt(
    // The speed it will touch down at: the atmosphere's own projection where there is one, else the best burn's (or, with no engine, the coast).
    landed
      ? descent.onWheels
        ? descent.touchdown?.sink
        : descent.touchdown?.speed
      : atmospheric
        ? judged.speed?.magnitude
        : (solution.bestSpeedAtImpact ?? solution.speedAtImpact),
  );
  const { hazard: hazardVerdict, aborts: siteAborts } = useSiteCall(
    {
      hazard: useStandingVerdict(figuresVerdict, unflown && !landed),
      aborts: noLandingVector,
    },
    lost && !landed,
    identity?.vesselId,
    heardSolution && {
      hazard: verdictAt(
        heardSolution.bestSpeedAtImpact ?? heardSolution.speedAtImpact,
      ),
      aborts: arrivesTooFast(heardSolution),
    },
    ![flightReading, surfaceReading, propulsionReading, orbitReading].some(
      (r) => r.state === "pending",
    ),
  );
  const craftAt = surfacePoint(received?.latitude, received?.longitude);
  const siteAt = surfacePoint(
    landing?.predictedLatitude,
    landing?.predictedLongitude,
  );
  // Sub-vessel to predicted site: the bearing slices the cross-section, the distance is the downrange readout.
  const siteDrift =
    craftAt && siteAt && body?.radius != null
      ? greatCircle(
          craftAt.latitude,
          craftAt.longitude,
          siteAt.latitude,
          siteAt.longitude,
          body.radius,
        )
      : null;

  return {
    flight,
    flightReading,
    landing,
    landingReading,
    solution,
    speedsCarried:
      !landed &&
      carriedSpeeds?.verticalSpeed !== undefined &&
      carriedSpeeds.surfaceSpeed !== undefined,
    landed,
    splashed,
    onPad,
    noLandingVector,
    siteAborts,
    contactLoss,
    availableDv,
    availableDvBasis,
    requiredDv,
    affordable,
    affordableFromObserved,
    board,
    clocks,
    linkUnheard,
    live,
    mayInstruct,
    solveCurrency,
    landingCurrency,
    delayCurrency,
    bodyName,
    atmospheric,
    inAtmosphere,
    orbitImpactSeconds: impactSeconds,
    sinceImpactSeconds,
    runImpactSeconds,
    runSpeed,
    targetRange,
    heightFromTerrain,
    usingComDatum,
    aglReading,
    craftAt,
    siteAt,
    siteDrift,
    hazardVerdict,
    crash,
    burning,
    // Nothing has arrived yet is not a craft without an engine: only a flight with no thrust to give, or no propulsion reported beside it, is.
    engine:
      propulsion === undefined
        ? flight === undefined
        : // An engine still to be lit can be burned where the burn solve stands; under an atmosphere the block speaks of the parachutes instead.
          (!atmospheric && (burnInputs.availableThrust ?? 0) > 0) ||
          /* A design in the vehicle editor with nothing predicted yet, or a craft on rails whose engines' thrust is not known, is not a craft with no thrust to give. */
          availableThrust?.isPositive(),
    descentHistory: descent.history,
    descentDomain: descent.domain,
    touchdownSpeed: descent.touchdown?.speed ?? null,
  };
}
