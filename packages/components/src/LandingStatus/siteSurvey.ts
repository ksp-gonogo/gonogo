import { useCommand } from "@ksp-gonogo/sitrep-client";
import { type TerrainSite, type Value, value } from "@ksp-gonogo/sitrep-sdk";
import { useEffect, useRef, useState } from "react";

/** How often the widget looks at whether to ask again, and asks again while the ground is still being read, in milliseconds. */
const LOOK_MS = 250;
/** The least time between two places asked for, in seconds on the frame's clock. */
const ASK_SECONDS = 1;
/** How far the craft's height may change before the ground is read again, as a fraction: it sets how much ground is read. */
const HEIGHT_CHANGE = 0.25;
/** How long to wait after a reading that failed before asking again, in seconds on the frame's clock. */
const FAILED_SECONDS = 30;

/** What a reading of the ground is asked for: where the run has the craft coming down, and where it is now. */
export interface SiteQuestion {
  vesselId: string;
  body: string;
  latitude: Value<"°">;
  longitude: Value<"°">;
  fromLatitude: Value<"°">;
  fromLongitude: Value<"°">;
  heightAboveTerrain: Value<"m">;
  verticalSpeed: Value<"m/s">;
  surfaceSpeed: Value<"m/s">;
  bodyRadius: Value<"m">;
}

/** The looks of the widgets mounted while a test makes them, in place of each widget's timer. */
let looksByHand: Set<() => void> | undefined;

/**
 * Stops a widget mounted from now on from looking on a timer, so that a test
 * makes each look with {@link lookAtTheGround}. A timer runs on real time, and
 * what it sends reaches a widget whenever it falls due, a test's own steps or
 * not.
 */
export function makeSurveyLooksByHand(): void {
  looksByHand ??= new Set();
}

/** Has every mounted widget look once at whether to ask again, as its timer does. For a test that has called {@link makeSurveyLooksByHand}. */
export function lookAtTheGround(): void {
  for (const look of [...(looksByHand ?? [])]) look();
}

/** Calls `look` every `LOOK_MS`, or on each {@link lookAtTheGround} in a test, until the function it gives is called. */
function lookRepeatedly(look: () => void): () => void {
  const byHand = looksByHand;
  if (byHand) {
    byHand.add(look);
    return () => byHand.delete(look);
  }
  const timer = setInterval(look, LOOK_MS);
  return () => clearInterval(timer);
}

/** A reading of the ground, and what was asked to get it. */
interface SiteAnswer {
  asked: SiteQuestion;
  site: TerrainSite;
}

/**
 * Whether two places are more than `angle` apart in latitude or in longitude.
 * Longitude is not narrowed towards the poles, so high latitudes read again a little early.
 */
function apart(
  angle: Value<"rad">,
  aLat: Value<"°">,
  aLon: Value<"°">,
  bLat: Value<"°">,
  bLon: Value<"°">,
): boolean {
  return (
    aLat.minus(bLat).abs().greaterThan(angle) ||
    aLon.minus(bLon).abs().greaterThan(angle)
  );
}

/** The angle at the body's centre between neighbouring heights of a square. */
function spacingAngle(
  across: Value<"m"> | null | undefined,
  side: Value<"count"> | null | undefined,
  bodyRadius: Value<"m">,
): Value<"rad"> | undefined {
  if (!across || !side?.greaterThan(0)) return undefined;
  // The spacing over the body's radius is the angle it covers, and the count of heights cancels
  return value("rad", 1).times(
    across
      .dividedBy(side)
      .dividedBy(bodyRadius)
      .times(value("count", 1))
      .in("1"),
  );
}

/**
 * Whether the reading in hand no longer serves: the place has moved by more
 * than the spacing of the heights about it, the craft by more than the spacing
 * of the closest heights it was given, or the height that sets how much ground
 * is read has changed by a quarter.
 */
export function needsSurvey(
  held: SiteAnswer | undefined,
  now: SiteQuestion,
): boolean {
  if (held === undefined) return true;
  const { asked, site } = held;
  if (asked.vesselId !== now.vesselId || asked.body !== now.body) return true;
  const angle =
    spacingAngle(
      site.siteHeightsExtentMeters,
      site.siteHeightsSize,
      now.bodyRadius,
    ) ?? value("rad", 0);
  const viewAngle = spacingAngle(
    site.viewHeightsExtentMeters,
    site.viewHeightsSize,
    now.bodyRadius,
  );
  const craftAngle = viewAngle?.lessThan(angle) ? viewAngle : angle;
  return (
    apart(
      angle,
      asked.latitude,
      asked.longitude,
      now.latitude,
      now.longitude,
    ) ||
    apart(
      craftAngle,
      asked.fromLatitude,
      asked.fromLongitude,
      now.fromLatitude,
      now.fromLongitude,
    ) ||
    now.heightAboveTerrain
      .minus(asked.heightAboveTerrain)
      .abs()
      .greaterThan(asked.heightAboveTerrain.times(HEIGHT_CHANGE))
  );
}

/** The question for the ground at the run's touchdown point, or nothing where any part of it is not known, or the mod gives no site. */
export function siteQuestion({
  vesselId,
  body,
  bodyRadius,
  point,
  flight,
  sampled,
}: {
  vesselId: string | undefined;
  body: string | undefined;
  bodyRadius: number | undefined;
  point: { latitude: number; longitude: number } | undefined;
  flight:
    | {
        latitude?: Value<"°"> | null;
        longitude?: Value<"°"> | null;
        altitudeTerrain?: Value<"m"> | null;
        verticalSpeed?: Value<"m/s"> | null;
        surfaceSpeed?: Value<"m/s"> | null;
      }
    | undefined;
  sampled: boolean;
}): SiteQuestion | undefined {
  if (
    !sampled ||
    vesselId === undefined ||
    body === undefined ||
    bodyRadius === undefined ||
    point === undefined ||
    flight?.latitude == null ||
    flight.longitude == null ||
    flight.altitudeTerrain == null ||
    flight.verticalSpeed == null ||
    flight.surfaceSpeed == null
  ) {
    return undefined;
  }
  return {
    vesselId,
    body,
    bodyRadius: value("m", bodyRadius),
    latitude: value("°", point.latitude),
    longitude: value("°", point.longitude),
    fromLatitude: flight.latitude,
    fromLongitude: flight.longitude,
    heightAboveTerrain: flight.altitudeTerrain,
    verticalSpeed: flight.verticalSpeed,
    surfaceSpeed: flight.surfaceSpeed,
  };
}

/* What the mounted widget is showing, for the plots, which are worked out from Topics alone */
let shown: SiteAnswer | undefined;

/**
 * `landing` with the ground at the prediction run's touchdown point in place
 * of the ground at the mod's own estimate, once that has been read. Unchanged
 * where the mod gives no site, or nothing has been read for `vesselId`.
 */
export function surveyedLanding<
  L extends { sampleSource?: string | null } | undefined,
>(landing: L, vesselId: string | undefined, answer = shown): L {
  if (landing?.sampleSource == null) return landing;
  if (answer === undefined || answer.asked.vesselId !== vesselId) {
    return landing;
  }
  const { site } = answer;
  return {
    ...landing,
    sampleSource: "predicted",
    predictedLatitude: site.latitude,
    predictedLongitude: site.longitude,
    predictedTerrainElevation: site.terrainElevation,
    predictedBiome: site.biome,
    predictedSlopeAngle: site.slopeAngle,
    predictedSlopeHeading: site.slopeHeading,
    predictedRoughness: site.roughness,
    roughnessFootprintMeters: site.roughnessFootprintMeters,
    slopeSampleRadiusMeters: site.roughnessFootprintMeters,
    siteHeights: site.siteHeights,
    siteHeightsSize: site.siteHeightsSize,
    siteHeightsExtentMeters: site.siteHeightsExtentMeters,
    siteHeightsLatitude: site.latitude,
    siteHeightsLongitude: site.longitude,
    viewHeights: site.viewHeights,
    viewHeightsSize: site.viewHeightsSize,
    viewHeightsExtentMeters: site.viewHeightsExtentMeters,
    viewHeightsLatitude: site.viewHeightsLatitude,
    viewHeightsLongitude: site.viewHeightsLongitude,
    groundTrackDistances: site.groundTrackDistances,
    groundTrackElevations: site.groundTrackElevations,
  };
}

/**
 * Reads the ground at the place `question` names, for as long as the calling
 * widget is mounted, and keeps the last reading while the next is on its way.
 * With no question it gives nothing, and the mod's own site stands. While
 * contact with a craft is lost `lostVesselId` names it, and the last reading
 * for it stands with or without a question.
 */
export function useSiteSurvey(
  question: SiteQuestion | undefined,
  viewUt: number,
  lostVesselId?: string,
): SiteAnswer | undefined {
  // A question the widget asks by itself, with no control to draw it
  const { dangerouslySendWithoutInput: send } = useCommand(
    "system.terrain.site",
    { rail: false },
  );
  const sendNow = useRef(send);
  sendNow.current = send;
  const clock = useRef(viewUt);
  clock.current = viewUt;
  const wanted = useRef(question);
  wanted.current = question;
  const [held, setHeld] = useState<SiteAnswer>();
  const holding = useRef(held);
  holding.current = held;

  useEffect(() => {
    const asker = Math.random().toString(36).slice(2);
    let pending: SiteQuestion | undefined;
    let flying = false;
    let askedAt = Number.NEGATIVE_INFINITY;
    let wait = ASK_SECONDS;
    const failed = () => {
      pending = undefined;
      askedAt = clock.current;
      wait = FAILED_SECONDS;
    };
    let mounted = true;
    const look = async () => {
      const now = wanted.current;
      if (flying || now === undefined) return;
      if (pending === undefined) {
        // A clock behind the last ask is a loaded save, which asks at once
        const since = clock.current - askedAt;
        if (since >= 0 && since < wait) return;
        if (!needsSurvey(holding.current, now)) return;
        pending = now;
        askedAt = clock.current;
        wait = ASK_SECONDS;
      }
      const asked = pending;
      flying = true;
      try {
        const reply = await sendNow.current({
          asker,
          body: asked.body,
          latitude: asked.latitude,
          longitude: asked.longitude,
          fromLatitude: asked.fromLatitude,
          fromLongitude: asked.fromLongitude,
          heightAboveTerrain: asked.heightAboveTerrain,
          verticalSpeed: asked.verticalSpeed,
          surfaceSpeed: asked.surfaceSpeed,
        });
        if (!mounted) return;
        // A mod without the command, or a body with no ground: the mod's own site stands
        if (!reply.success || !reply.payload) return failed();
        if (!reply.payload.ready) return;
        pending = undefined;
        setHeld({ asked, site: reply.payload });
      } catch {
        failed();
      } finally {
        flying = false;
      }
    };
    const stopLooking = lookRepeatedly(() => void look());
    return () => {
      mounted = false;
      stopLooking();
      shown = undefined;
    };
  }, []);

  const vesselId = question?.vesselId ?? lostVesselId;
  const answer =
    vesselId !== undefined && held?.asked.vesselId === vesselId
      ? held
      : undefined;
  shown = answer;
  return answer;
}
