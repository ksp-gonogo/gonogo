import { Quality, Situation } from "@ksp-gonogo/sitrep-sdk";
import type { LiveRun } from "@ksp-gonogo/sitrep-sdk/spine";
import {
  greatCircleMeters,
  groundTrackDistances,
  groundTrackElevations,
  type Relief,
  SITE_GRID_SIZE,
  siteGridHalfExtent,
  siteGridHeights,
  trackExtent,
} from "./landingDescentModel";

/*
 * A shallow approach to the Mun, east along the equator at 520 m/s and 48 m/s
 * down. The last reading heard has the craft 2.4 km up with 26 km to go, and
 * the prediction flown from it has the craft on the ground 50 s later.
 */
export const HEARD_AT = 85_000;
export const DOWN_AT = HEARD_AT + 50;
const MUN = { index: 2, radius: 200_000, mu: 65_138_397_520.78069 };
const FALL = 48;
const ALONG = 520;
const GROUND = 2_600;
const METRES_PER_DEGREE = (MUN.radius * Math.PI) / 180;
const SITE_LON = 20;
const SPEED = Math.hypot(FALL, ALONG);

const heightAt = (ut: number) => FALL * (DOWN_AT - Math.min(ut, DOWN_AT));
const lonAt = (ut: number) =>
  SITE_LON - (ALONG * (DOWN_AT - Math.min(ut, DOWN_AT))) / METRES_PER_DEGREE;

/** The longitude the craft was last heard at, in degrees. */
export const HEARD_LON = lonAt(HEARD_AT);

/** Rolling ground about the site, fixed to the body. */
const RELIEF: Relief = (east, north) =>
  220 * Math.sin(east / 2_900) * Math.cos(north / 2_300) +
  60 * Math.sin(east / 700 + 1);

const elementsAt = (ut: number) => {
  const r = MUN.radius + GROUND + heightAt(ut);
  const sma = 1 / (2 / r - SPEED ** 2 / MUN.mu);
  return {
    referenceBodyIndex: MUN.index,
    sma,
    ecc: r / sma - 1,
    inc: 0,
    lan: 0,
    argPe: 0,
    meanAnomalyAtEpoch: Math.PI,
    mu: MUN.mu,
  };
};

/** The prediction flown from the last reading heard. It goes on past the touchdown with the craft at rest. */
export const LOSS_RUN: LiveRun = {
  startUt: HEARD_AT,
  endUt: HEARD_AT + 1_200,
  endReason: "the craft is on the ground",
  gaps: [],
  events: [],
  outcome: {
    kind: "impact",
    ut: DOWN_AT,
    latitude: 0,
    longitude: SITE_LON,
    speed: SPEED,
    bodyIndex: MUN.index,
  },
  stateAt: (ut) => ({
    ...elementsAt(ut),
    altitudeAsl: GROUND + heightAt(ut),
    orbitalSpeed: SPEED,
  }),
  figuresAt: (ut) => ({
    latitude: 0,
    longitude: lonAt(ut),
    verticalSpeed: -FALL,
    surfaceSpeed: SPEED,
    altitudeTerrain: heightAt(ut),
  }),
  spreadAt: () => undefined,
};

/** What `system.terrain.site` is asked, as it goes over the wire: each quantity a plain number. */
export interface AskedSite {
  latitude: number;
  longitude: number;
  fromLatitude: number;
  fromLongitude: number;
  heightAboveTerrain: number;
}

/** Whether a command's arguments are a question about the ground. */
export const isAskedSite = (args: unknown): args is AskedSite =>
  typeof args === "object" && args !== null && "fromLongitude" in args;

/** The ground as the game reads it for a question: a square about the site, one about the craft's circle of view, and the strip from the craft to the site, at `ground` metres above sea level under the relief. */
export function terrainAnswer(asked: AskedSite, ground = GROUND) {
  const drift = greatCircleMeters(
    asked.fromLatitude,
    asked.fromLongitude,
    asked.latitude,
    asked.longitude,
    MUN.radius,
  );
  const height = asked.heightAboveTerrain;
  const extent = trackExtent(-height, height, height, drift);
  const distances = groundTrackDistances(extent.behind, extent.ahead);
  const half = siteGridHalfExtent(drift, height);
  /* About what the vessel can see: three heights round the point under it. */
  const viewHalf = Math.max(60, 3 * height);
  return {
    ready: true,
    latitude: asked.latitude,
    longitude: asked.longitude,
    terrainElevation: ground,
    slopeAngle: 9,
    slopeHeading: 110,
    roughness: 30,
    roughnessFootprintMeters: 100,
    biome: "Midlands",
    groundTrackDistances: distances,
    groundTrackElevations: groundTrackElevations(
      distances,
      drift,
      ground,
      RELIEF,
    ),
    siteHeights: siteGridHeights(half, ground, RELIEF),
    siteHeightsSize: SITE_GRID_SIZE,
    siteHeightsExtentMeters: 2 * half,
    viewHeights: siteGridHeights(viewHalf, ground, RELIEF, {
      east: -drift,
      north: 0,
    }),
    viewHeightsSize: SITE_GRID_SIZE,
    viewHeightsExtentMeters: 2 * viewHalf,
    viewHeightsLatitude: asked.fromLatitude,
    viewHeightsLongitude: asked.fromLongitude,
  };
}

export interface LossEmit {
  channel: string;
  value: unknown;
  meta: { validAt: number; quality: Quality };
}

const metaAt = (ut: number) => ({ validAt: ut, quality: Quality.Loaded });

/** The bodies, which the game sends again every 30 s and which need no link to the craft. */
export const bodiesAt = (ut: number): LossEmit => ({
  channel: "trackingStation.bodies",
  value: {
    bodies: [
      {
        name: "Mun",
        index: MUN.index,
        parentIndex: 1,
        radius: MUN.radius,
        gravParameter: MUN.mu,
        hasAtmosphere: false,
        orbit: null,
      },
    ],
  },
  meta: metaAt(ut),
});

export const linkAt = (ut: number, connected: boolean): LossEmit => ({
  channel: "comms.link",
  value: { connected },
  meta: metaAt(ut),
});

/** One whole reading of the descent, as it was at `ut`. */
export function readingAt(ut: number): LossEmit[] {
  const meta = metaAt(ut);
  const site = terrainAnswer({
    latitude: 0,
    longitude: SITE_LON,
    fromLatitude: 0,
    fromLongitude: lonAt(ut),
    heightAboveTerrain: heightAt(ut),
  });
  const values: Record<string, unknown> = {
    "vessel.identity": {
      vesselId: "lander",
      name: "Lander",
      vesselType: 0,
      situation: Situation.SubOrbital,
      parentBodyIndex: MUN.index,
      launchUt: null,
    },
    "vessel.orbit": { ...elementsAt(ut), epoch: ut },
    "vessel.flight": {
      latitude: 0,
      longitude: lonAt(ut),
      altitudeAsl: GROUND + heightAt(ut),
      altitudeTerrain: heightAt(ut),
      verticalSpeed: -FALL,
      surfaceSpeed: SPEED,
      orbitalSpeed: SPEED,
      atmDensity: 0,
    },
    "vessel.surface": {
      biome: "Midlands",
      landedAt: null,
      heightFromTerrain: heightAt(ut),
    },
    "vessel.propulsion": {
      availableThrust: 200,
      currentThrust: 0,
      totalMass: 4,
      dryMass: 2,
    },
    "vessel.attitude": {
      pitch: 10,
      heading: 270,
      roll: 0,
      pitchRootFrame: 10,
      headingRootFrame: 270,
      rollRootFrame: 0,
    },
    "comms.delay": { source: 1, oneWaySeconds: 2 },
    "vessel.landing": {
      outcome: "terrain-assessed",
      sampleSource: "predicted",
      predictedLatitude: site.latitude,
      predictedLongitude: site.longitude,
      predictedTerrainElevation: site.terrainElevation,
      predictedSlopeAngle: site.slopeAngle,
      predictedSlopeHeading: site.slopeHeading,
      predictedRoughness: site.roughness,
      predictedBiome: site.biome,
      roughnessFootprintMeters: site.roughnessFootprintMeters,
      slopeSampleRadiusMeters: 100,
      groundTrackDistances: site.groundTrackDistances,
      groundTrackElevations: site.groundTrackElevations,
      siteHeights: site.siteHeights,
      siteHeightsSize: site.siteHeightsSize,
      siteHeightsExtentMeters: site.siteHeightsExtentMeters,
      viewHeights: site.viewHeights,
      viewHeightsSize: site.viewHeightsSize,
      viewHeightsExtentMeters: site.viewHeightsExtentMeters,
      viewHeightsLatitude: site.viewHeightsLatitude,
      viewHeightsLongitude: site.viewHeightsLongitude,
    },
  };
  return Object.entries(values).map(([channel, value]) => ({
    channel,
    value,
    meta,
  }));
}
