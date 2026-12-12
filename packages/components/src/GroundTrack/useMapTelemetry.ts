import { PerfBudget, useTelemetry } from "@ksp-gonogo/core";
import {
  type ImpactPointInput,
  impactPathAsk,
  impactPointOnPath,
  type OrbitTrajectory,
  useOrbitTrajectory,
  usePathSource,
  useStream,
  useViewUt,
} from "@ksp-gonogo/sitrep-client";
import type {
  CoastAnswer,
  ManeuverNode,
  OrbitPatch,
  Reading,
  Value,
  VesselManeuver,
} from "@ksp-gonogo/sitrep-sdk";
import { readingSource, unlessLocked } from "@ksp-gonogo/sitrep-sdk";
import { useTelemetryOverlaySelector } from "@ksp-gonogo/sitrep-sdk/spine";
import { useEffect, useMemo, useState } from "react";
import { isGroundedSituation } from "../LandingStatus/grounded";
import { type EncounterKind, encounterKindOf } from "../shared/encounterKind";
import { magnitudeOf } from "../shared/magnitude";
import { bodyNamed, bodyPlaces } from "../shared/streamBody";
import { useBodyName, useParentBodyIndex } from "../shared/useBodyName";
import { bodyDetail } from "./bodyDetail";
import { flightNumbers } from "./flightNumbers";
import type { GroundPoint } from "./modelledSpread";
import { useThrottledBucket } from "./predictionThrottle";
import {
  type ModelledPosition,
  useModelledPosition,
} from "./useModelledPosition";

/** What the map draws from, each figure resolved to the currency its draw needs. */
export interface MapTelemetry {
  /** Where the marker stands: the observed position, while the reading is current or a model answers for it. */
  lat: Value<"°"> | undefined;
  lon: Value<"°"> | undefined;
  /** The position is held and nothing models it, so no marker draws. */
  markerWithheld: boolean;
  /** The marker stands on a held position that nothing carries forward. */
  positionHeld: boolean;
  /** Where the conic puts the craft at the instant it reckoned to, beside the observed marker; `null` where no model reaches past the received edge. */
  modelledPosition: ModelledPosition | null;
  /** The ground the craft may be on by the bands its position's reading states, through the craft's own place; `null` where it states none. */
  statedSpread: readonly GroundPoint[] | null;
  /** The readouts' own readings, which mark a held figure. */
  latitudeReading: Reading<Value<"°">>;
  longitudeReading: Reading<Value<"°">>;
  altitudeReading: Reading<Value<"m">>;
  /** The last observed altitude, for the flown trail. */
  altSea: number | undefined;
  /** The altitude now, for the imaging verdict. */
  altSeaReadout: number | undefined;
  latNumber: number | undefined;
  lonNumber: number | undefined;
  q: number | undefined;
  mach: number | undefined;
  speed: number | undefined;
  vSpeed: number | undefined;
  orbitPatches: readonly OrbitPatch[] | undefined;
  encounterKind: EncounterKind | null;
  trajectory: OrbitTrajectory | null;
  trajectoryWithheld: Extract<OrbitTrajectory, { shape: "withheld" }> | null;
  hasPatchChain: boolean;
  /** Planned nodes; empty while the save cannot hold one, which the planner's own lock says. */
  maneuverNodes: readonly ManeuverNode[] | undefined;
  universalTime: number | undefined;
  targetBodyId: string | undefined;
  /** The map shows the home body because there is no craft to follow, so a missing position is expected and not a fault. */
  followsHome: boolean;
  body: ReturnType<typeof bodyNamed>;
  /** How finely the body's pencil map is drawn: full for the home body, less the smaller it looks from there, and a step more with a craft flying at it. */
  bodyDetail: number;
  /** Whether the save has reached the mapped body's sphere of influence; undefined when the roster has not said, which the map treats as visited. */
  bodyVisited: boolean | undefined;
  impactLat: number | undefined;
  impactLon: number | undefined;
  vesselOnThisBody: boolean;
  /** The active vessel's id, so what belongs to one craft is not carried over to the next. */
  vesselId: string | undefined;
  /** Whether the craft is flying, so its conic lays a ground track and carries its position; false on the ground, where it turns with the body and has neither. */
  predictable: boolean;
}

/**
 * Impact paths asked of the provider per second. One is asked per held second
 * of view time, five a second at most at any warp; one per frame is the
 * regression.
 */
const IMPACT_PREDICTION_BUDGET = new PerfBudget({
  name: "Impact point provider path asks/sec",
  threshold: 30,
  windowMs: 1000,
  unit: "asks",
});

/**
 * Everything the map reads off the stream, resolved to what each draw may use:
 * the HUD figures, the position the marker stands on, the orbit the ground
 * track solves from, and the body being mapped.
 */
export function useMapTelemetry(
  bodyOverride: string | undefined,
): MapTelemetry {
  const flightReading = useTelemetry("vessel.flight");
  // The HUD readouts show the last observed numbers, captioned with their age.
  const flight =
    flightReading.state === "observed" || flightReading.state === "held"
      ? flightReading.value
      : undefined;
  /* The marker is a claim about where the craft is now, so it comes from a current reading or a model, never a held one. The conic does not move lat/lon (the body-fixed mapping is not on the wire), so the dot still draws from the last observed pair under a model. */
  const positioned =
    flight && flightReading.reckoning.status === "available"
      ? { ...flight, ...flightReading.reckoning.value }
      : flightReading.state === "observed"
        ? flightReading.value
        : undefined;
  // True exactly when no marker is drawn: a held reading with a model still draws.
  const markerWithheld =
    flightReading.state === "held" &&
    flightReading.reckoning.status !== "available";
  const flown = flightNumbers(flight);
  const placed = flightNumbers(positioned);
  const lat = positioned?.latitude;
  const lon = positioned?.longitude;
  const positionHeld =
    positioned !== undefined &&
    flightReading.latitude.reckoning.status !== "available" &&
    flightReading.state === "held";
  /* `altitudeReading` feeds the readout, which marks its own currency. `altSea` is the last observed magnitude and feeds the flown trail, where a modelled altitude does not belong. */
  const altitudeReading = flightReading.altitudeAsl;
  const altSea =
    (altitudeReading.state === "observed" || altitudeReading.state === "held"
      ? magnitudeOf(altitudeReading.value)
      : undefined) ?? undefined;
  // The imaging verdict is about now: modelled altitude if on offer, else a current observation.
  const altSeaReadout =
    magnitudeOf(
      altitudeReading.reckoning.status === "available"
        ? altitudeReading.reckoning.modelled
        : altitudeReading.state === "observed"
          ? altitudeReading.value
          : undefined,
    ) ?? undefined;
  const bodyName = useBodyName(useParentBodyIndex()) ?? undefined;
  // A patch carries no shape: the horizon's `trajectoryKind` decides whether a Kepler solve fits.
  const orbitReading = useTelemetry("vessel.orbit");
  /* The observation overlaid by what the conic moved (the phase). `reckoning.value` alone is not an orbit. */
  const orbitSampleObserved =
    orbitReading.state === "observed" || orbitReading.state === "held"
      ? orbitReading.value
      : undefined;
  const orbitSample =
    orbitSampleObserved === undefined
      ? undefined
      : orbitReading.reckoning.status === "available"
        ? { ...orbitSampleObserved, ...orbitReading.reckoning.value }
        : orbitSampleObserved;
  // Holds when held. Memoised on the sample so the memos keyed on the array rerun only on a new sample.
  const orbitPatches = useMemo(
    () =>
      orbitSampleObserved === undefined
        ? undefined
        : (orbitSampleObserved.patches ?? []),
    [orbitSampleObserved],
  );
  // The encounter and impact point are markers, so they need a current reading.
  const orbitCurrent =
    orbitReading.state === "observed" ? orbitReading.value : undefined;
  const flightCurrent =
    flightReading.state === "observed" ? flightReading.value : undefined;
  /* The game time the flight sample's latitude and longitude are true at, which is the instant the impact walk is calibrated on. */
  const flightAt =
    flightReading.state === "observed" ? flightReading.atUt : undefined;
  // Only the marker draw cares which kind; the chips own the body and time.
  const encounterKind = encounterKindOf(
    unlessLocked(orbitCurrent?.encounter ?? null),
  );
  const trajectory: OrbitTrajectory | null = useOrbitTrajectory(orbitSample);
  const trajectoryWithheld =
    trajectory !== null && trajectory.shape === "withheld" ? trajectory : null;
  // No refusal caption before the first elements arrive: a cold stream is not a refusal.
  const hasPatchChain = (orbitPatches?.length ?? 0) > 0;
  const planReading = useStream<VesselManeuver>("vessel.maneuver");
  const maneuverNodes =
    planReading.state === "observed" || planReading.state === "held"
      ? (unlessLocked(planReading.value.nodes) ?? [])
      : undefined;
  const universalTime = useViewUt()?.magnitude;

  /* Radius and rotation period come off `trackingStation.bodies`, matched by name, so a planet-pack rename still gets a ground track. */
  const bodiesReading = useTelemetry("trackingStation.bodies");
  /* A body's radius does not decay, so a held roster is the right read. */
  const bodies =
    bodiesReading.state === "observed" || bodiesReading.state === "held"
      ? bodiesReading.value
      : undefined;
  /* With no craft to follow (the Space Center, the tracking station, an empty save) the map shows the body the Space Center sits on. */
  const homeBodyName = bodies?.bodies?.find((b) => b.isHome === true)?.name;
  const followsHome =
    bodyOverride === undefined &&
    bodyName === undefined &&
    homeBodyName != null;
  // The body picker (config.bodyOverride) lets the operator inspect any body; unset follows the vessel, then home.
  const targetBodyId = bodyOverride ?? bodyName ?? homeBodyName ?? undefined;
  /* Memoised: an unmemoised merge would re-solve Kepler every render and defeat the `utBucket` throttle. */
  const body = useMemo(
    () => bodyNamed(bodies, targetBodyId),
    [bodies, targetBodyId],
  );
  /* On the ground the craft turns with the body. Its elements still describe a conic, one that falls through the surface, so a track laid from them is a single point and a position carried along them is wrong. */
  const identityReading = useTelemetry("vessel.identity");
  const identity =
    identityReading.state === "observed" || identityReading.state === "held"
      ? identityReading.value
      : undefined;
  const predictable = !isGroundedSituation(identity?.situation);
  /*
   * A reading whose source states how far its latitude and longitude may be
   * from the figure given, as a prediction flown several times over does. The
   * two bands are each a figure's own, so the ground they bound is drawn as
   * the two lines through the craft's place: the latitudes it may be at, and
   * the longitudes.
   */
  const stated = readingSource(flightReading)?.bands;
  const latBand = stated?.latitude;
  const lonBand = stated?.longitude;
  // The map's geometry is in plain degrees, so each end is taken in degrees here, where it is drawn.
  const latLo = latBand?.lo.in("°").valueOf();
  const latHi = latBand?.hi.in("°").valueOf();
  const lonLo = lonBand?.lo.in("°").valueOf();
  const lonHi = lonBand?.hi.in("°").valueOf();
  const latAt = lat?.in("°").valueOf();
  const lonAt = lon?.in("°").valueOf();
  // Where the runs themselves are held, the map draws them, and the two lines would only repeat their extremes.
  const runsHeld = useTelemetryOverlaySelector(
    (o) => (o?.runs?.("vessel.flight").length ?? 0) > 0,
  );
  const statedSpread = useMemo<readonly GroundPoint[] | null>(() => {
    if (runsHeld) return null;
    if (latAt === undefined || lonAt === undefined) return null;
    const points: GroundPoint[] = [];
    if (latLo !== undefined && latHi !== undefined) {
      points.push({ lat: latLo, lon: lonAt }, { lat: latHi, lon: lonAt });
    }
    if (lonLo !== undefined && lonHi !== undefined) {
      points.push(
        { lat: latAt, lon: lonAt },
        { lat: latAt, lon: lonLo },
        { lat: latAt, lon: lonHi },
      );
    }
    return points.length > 0 ? points : null;
  }, [runsHeld, latAt, lonAt, latLo, latHi, lonLo, lonHi]);
  const modelledPosition = useModelledPosition({
    enabled: predictable,
    targetBodyId,
    body,
    lat,
    lon,
    receivedUt: universalTime,
  });
  // One-second buckets, solved at most five times a second at any warp.
  const impactBucket = useThrottledBucket(universalTime, 1);
  const impactReady =
    orbitCurrent !== undefined &&
    flightCurrent !== undefined &&
    flightAt !== undefined;
  // biome-ignore lint/correctness/useExhaustiveDependencies: the readings are read inside, but a new sample waits for the next bucket
  const impactSamples = useMemo(
    () =>
      orbitCurrent === undefined ||
      flightCurrent === undefined ||
      flightAt === undefined
        ? null
        : {
            input: {
              orbit: orbitCurrent,
              flight: flightCurrent,
              bodies,
              viewUt: flightAt.in("ut").valueOf(),
            },
            orbitAhead:
              orbitCurrent.epoch !== undefined &&
              orbitCurrent.epoch.compare(flightAt) > 0,
          },
    [impactReady, bodies, impactBucket],
  );
  const paths = usePathSource();
  const [impactAnswer, setImpactAnswer] = useState<{
    input: ImpactPointInput;
    answer: CoastAnswer | undefined;
  } | null>(null);
  useEffect(() => {
    /*
     * The walk is calibrated on the flight sample's place, so it needs the
     * provider's path to start at or before that sample. An orbit sample newer
     * than the flight sample cannot give one, so the point solved from the last
     * pair that could is kept until a flight sample catches up.
     */
    if (impactSamples?.orbitAhead) return;
    const impactInput = impactSamples?.input ?? null;
    const ask = impactInput === null ? null : impactPathAsk(impactInput);
    if (impactInput === null || ask === null || paths === undefined) {
      setImpactAnswer(null);
      return;
    }
    IMPACT_PREDICTION_BUDGET.record();
    let live = true;
    paths.paths([ask]).then(
      (answers) => {
        if (live) setImpactAnswer({ input: impactInput, answer: answers?.[0] });
      },
      () => {
        if (live) setImpactAnswer(null);
      },
    );
    return () => {
      live = false;
    };
  }, [impactSamples, paths]);
  /* A point on the surface, so it stands where it was solved until the next solve. */
  const impact = useMemo(
    () =>
      impactAnswer === null
        ? null
        : impactPointOnPath(impactAnswer.input, impactAnswer.answer),
    [impactAnswer],
  );
  // (0, 0) is the "no prediction" sentinel, never a point to mark.
  const impactMarked =
    impact !== null &&
    Number.isFinite(impact.lat) &&
    Number.isFinite(impact.lon) &&
    !(impact.lat === 0 && impact.lon === 0);

  const vesselOnThisBody =
    !followsHome && (!bodyOverride || bodyOverride === bodyName);
  const detail = bodyDetail(bodyPlaces(bodies), targetBodyId, vesselOnThisBody);
  return {
    lat,
    lon,
    markerWithheld,
    positionHeld,
    modelledPosition,
    statedSpread,
    latitudeReading: flightReading.latitude,
    longitudeReading: flightReading.longitude,
    altitudeReading,
    altSea,
    altSeaReadout,
    latNumber: placed.lat,
    lonNumber: placed.lon,
    q: flown.q,
    mach: flown.mach,
    speed: flown.speed,
    vSpeed: flown.vSpeed,
    orbitPatches,
    encounterKind,
    trajectory,
    trajectoryWithheld,
    hasPatchChain,
    maneuverNodes,
    universalTime,
    targetBodyId,
    followsHome,
    body,
    bodyDetail: detail,
    bodyVisited:
      bodies?.bodies?.find((b) => b.name === targetBodyId)?.visited ??
      undefined,
    impactLat: impactMarked ? impact.lat : undefined,
    impactLon: impactMarked ? impact.lon : undefined,
    // An override that diverges from the vessel's body, or a home map shown with no craft, suppresses every vessel-relative draw and the follow chrome.
    vesselOnThisBody,
    vesselId: identity?.vesselId ?? undefined,
    predictable,
  };
}
