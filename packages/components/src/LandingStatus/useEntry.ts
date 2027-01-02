import { useTelemetry } from "@ksp-gonogo/core";
import { useTimelineKey } from "@ksp-gonogo/data";
import { useFrameSelect, useFrameViewUt } from "@ksp-gonogo/sitrep-client";
import { value } from "@ksp-gonogo/sitrep-sdk";
import {
  type LiveRun,
  liveRunForReading,
  mag,
  useTelemetrySourceFor,
} from "@ksp-gonogo/sitrep-sdk/spine";
import { useEffect, useMemo, useRef } from "react";
import { pressureFor } from "../AtmosphereProfile/pressureCurve";
import { lastValue } from "../shared/drawnFrom";
import { bodyAtIndex, type StreamBody } from "../shared/streamBody";
import { useTrajectoryKind } from "../shared/useTrajectoryKind";
import type { EntryDrawing } from "./entryLayers";
import {
  chutesLeft,
  type EntryMoments,
  hasParachute,
  momentsOf,
} from "./entryMoments";
import {
  aheadFrom,
  alongGround,
  type EntryPath,
  flownFrom,
  leavesAir,
  pointAt,
  runOnPath,
  type StoredSample,
  touchdownUt,
} from "./entryPath";
import {
  type DescentView,
  ENTRY_TOP,
  nextView,
  type ViewHeld,
} from "./entryView";
import { survivableSpeedOf } from "./fullDeployFall";
import { surfaceGravityOf } from "./seaSurface";
import type { LandingModel } from "./useLandingModel";
import { RUN_KEPT_SECONDS, runAtBody } from "./useRunImpact";

/** How long of the flight is held onto, s: longer than the way down through any stock body's air. */
const KEPT_SECONDS = 1_800;

/**
 * How long the flight is still held after the widget goes, ms. A dashboard
 * changing between grid and list takes the widget down and draws it again, and
 * a screen that keeps only what is read would throw the way down away between.
 */
const LET_GO_AFTER_MS = 5_000;

const KEPT_TOPICS = [
  "vessel.flight",
  "vessel.parts",
  "vessel.landing",
  "vessel.propulsion",
] as const;

/** The share of the air's depth below which the plots close in on the rest of the way down, and the height they then reach up to. */
const CLOSE_BELOW = 3 / 7;
const CLOSE_CEILING = 16 / 35;

/** How far back above that height, as a share of it, the craft must climb for the plots to draw out again. */
const OPENS_AGAIN = 1.1;

/** The entry as the widget shows it. */
export interface Entry {
  drawing: EntryDrawing;
  /** The craft has a parachute, or the prediction opens one. */
  parachutes: boolean;
  /** How many rows it takes. */
  rows: number;
}

interface RunSeen {
  run: LiveRun | undefined;
  at: number;
  vesselId: string | undefined;
}

/** What is carried from one draw of an entry to the next. */
interface Carried {
  view: ViewHeld | undefined;
  moments: EntryMoments;
  close: boolean;
  seen: RunSeen | undefined;
}

const NOTHING: Carried = {
  view: undefined,
  moments: {},
  close: false,
  seen: undefined,
};

/** The run to draw: the one given, or the last one given through a gap between two. */
function standingRun(
  given: LiveRun | undefined,
  seen: RunSeen | undefined,
  viewUt: number,
  vesselId: string | undefined,
): RunSeen | undefined {
  if (given)
    return given.notKnown === undefined
      ? { run: given, at: viewUt, vesselId }
      : undefined;
  const gone = seen ? viewUt - seen.at : Number.NaN;
  return seen?.vesselId === vesselId && gone >= 0 && gone <= RUN_KEPT_SECONDS
    ? seen
    : undefined;
}

/**
 * The craft's way down through the air, for the plots and the rows that show
 * it, or nothing while the widget shows the ground under it instead: see
 * {@link nextView} for which. The line behind the craft is what was received,
 * and everything ahead of it is the live run's, read the same way every other
 * widget reads it. `stillDrawn` keeps the entry coming while it is on screen
 * after the view has moved on.
 */
export function useEntry(
  model: LandingModel,
  stillDrawn: boolean,
): {
  view: DescentView;
  entry: Entry | undefined;
} {
  const identity = lastValue(useTelemetry("vessel.identity"));
  const bodies = lastValue(useTelemetry("trackingStation.bodies"));
  const partsNow = lastValue(useTelemetry("vessel.parts"));
  const inOrbit = useTrajectoryKind() === "orbit";
  const viewUt = mag(useFrameViewUt());
  const timeline = useTimelineKey();
  const given = useFrameSelect(() => liveRunForReading());
  const { client, store } = useTelemetrySourceFor("vessel.flight");
  const body = bodyAtIndex(bodies, identity?.parentBodyIndex);
  const vesselId = identity?.vesselId;
  const airDepth = body?.hasAtmosphere ? (body.maxAtmosphere ?? 0) : 0;

  const kept = useRef(NOTHING);
  const before =
    kept.current.view?.vesselId === vesselId &&
    Object.is(kept.current.view?.timeline, timeline)
      ? kept.current
      : NOTHING;
  const altitude = model.flight?.altitudeAsl;
  const view = nextView(before.view, {
    vesselId,
    timeline,
    over: model.landed || model.crash !== undefined,
    airDepth,
    altitude,
    /* As received, never carried on by the prediction: it is the height the terrain plots themselves fill by, and they stay empty while nothing is heard. */
    height: model.heightFromTerrain ?? undefined,
    verticalSpeed: model.flight?.verticalSpeed,
    inOrbit,
  });
  const shown =
    body !== undefined && airDepth > 0 && (view.view === "entry" || stillDrawn);

  /* A descent is longer than the store keeps in full unless something says it is being read. */
  const inAir = airDepth > 0;
  useEffect(() => {
    if (!client || !store || !inAir) return;
    const releases = KEPT_TOPICS.flatMap((topic) => [
      client.subscribe(topic, () => {}),
      store.holdWindow(topic, KEPT_SECONDS),
    ]);
    return () => {
      setTimeout(() => {
        for (const release of releases) release();
      }, LET_GO_AFTER_MS);
    };
  }, [client, store, inAir]);

  const seen = standingRun(given, before.seen, viewUt, vesselId);
  const bodyIndex = identity?.parentBodyIndex;
  const seenRun = seen?.run;
  const run = useMemo(
    () => runAtBody(seenRun, bodyIndex),
    [seenRun, bodyIndex],
  );
  const heardUt = mag(
    model.flightReading.state === "observed"
      ? model.flightReading.atUt
      : model.flightReading.state === "held"
        ? model.flightReading.asOfUt
        : undefined,
  );

  /* A screen that joined partway is sent the older samples later, with nothing newer to announce them. */
  const oldestHeld = useFrameSelect(() =>
    shown && store
      ? KEPT_TOPICS.map(
          (topic) => store.getTimeline(topic).earliest()?.validAt,
        ).join()
      : undefined,
  );

  // biome-ignore lint/correctness/useExhaustiveDependencies: `heardUt`, `partsNow` and `oldestHeld` change when the store holds another sample, which is when what it holds must be read again
  const received = useMemo(() => {
    if (!shown || !store) return undefined;
    const from = viewUt - KEPT_SECONDS;
    const read = (topic: string): readonly StoredSample[] =>
      store.sampleRange(topic, from, viewUt) ?? [];
    return {
      flown: flownFrom(
        read("vessel.flight"),
        read("vessel.propulsion"),
        airDepth,
      ),
      parts: read("vessel.parts"),
      landing: read("vessel.landing"),
    };
  }, [
    shown,
    store,
    heardUt,
    partsNow,
    oldestHeld,
    airDepth,
    vesselId,
    timeline,
  ]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: `viewUt` stands in only until a first sample is held, so a new frame alone draws no new path
  const path = useMemo((): EntryPath | undefined => {
    if (!received) return undefined;
    const { flown } = received;
    const last = flown.at(-1);
    const ahead = run ? aheadFrom(run, last?.ut ?? viewUt, airDepth) : [];
    return {
      flown,
      ahead: last && ahead.length > 0 ? [last, ...ahead] : ahead,
    };
  }, [received, run, airDepth]);

  const onPath = useMemo(
    () => path && runOnPath(run, path, airDepth),
    [path, run, airDepth],
  );

  // biome-ignore lint/correctness/useExhaustiveDependencies: what was remembered is carried forward, and is not a reason to work the moments out again
  const moments = useMemo(
    () =>
      path && received
        ? momentsOf(path, received, onPath, before.moments)
        : before.moments,
    [path, received, onPath],
  );

  const closeBelow = airDepth * CLOSE_BELOW;
  const close =
    altitude?.lessThanOrEqual(closeBelow * (before.close ? OPENS_AGAIN : 1)) ===
    true;
  const next: Carried = {
    view,
    moments: shown ? moments : {},
    close,
    seen,
  };
  /* Kept only once the draw is on screen: one React repeats or drops must not count twice. */
  useEffect(() => {
    kept.current = next;
  });

  const along = useMemo(
    () => (path && body ? alongGround(path, body.radius) : undefined),
    [path, body?.radius, body],
  );
  if (!shown || !path) return { view: "site", entry: undefined };
  const opens = onPath?.events?.some((e) => e.kind === "parachute") === true;
  const parachutes = leavesAir(path, airDepth)
    ? opens || moments.chutesPart !== undefined
    : opens || hasParachute(partsNow);
  const entry: Entry = {
    parachutes,
    rows: parachutes ? 4 : 2,
    drawing: {
      path,
      moments,
      nowUt: viewUt,
      craft: pointAt(path, viewUt),
      along,
      touchesDown: touchdownUt(onPath) !== undefined,
      touchdownSpeed:
        onPath?.outcome?.kind === "impact" ? onPath.outcome.speed : undefined,
      touchdownLimit: limitOf(model, onPath),
      chuteSafe: chutesLeft(partsNow, run, viewUt) ? run?.chuteSafe : undefined,
      body: bodyDrawn(body, airDepth),
      ceiling: airDepth * (close ? CLOSE_CEILING : ENTRY_TOP),
    },
  };
  return { view: view.view, entry };
}

/** The speed the craft survives coming down at: as the game gives it now, or as the run carries it. */
function limitOf(model: LandingModel, run: LiveRun | undefined) {
  const { outcome } = run ?? {};
  const given = survivableSpeedOf(model.landing);
  if (given) return given;
  return outcome?.kind === "impact" && outcome.touchdownLimit !== undefined
    ? value("m/s", outcome.touchdownLimit)
    : undefined;
}

function bodyDrawn(body: StreamBody, airDepth: number): EntryDrawing["body"] {
  const ground = pressureFor(body, 0) ?? 0;
  return {
    airDepth,
    radius: body.radius,
    gravity: surfaceGravityOf(body),
    airAt: (altitude) =>
      ground > 0 ? (pressureFor(body, altitude) ?? 0) / ground : 0,
    tint: body.atmosphereColor,
  };
}
