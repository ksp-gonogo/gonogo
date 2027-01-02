#!/usr/bin/env tsx
/**
 * Regenerate every generated Landing Status scene in the `_stream` Sitrep
 * format, so a regeneration reproduces the committed files exactly:
 *
 * - the `__fixtures__` scenes (five Mun descents built from the shared
 *   `streamFixture(frame)`, and a hand-built Kerbin atmospheric reentry whose
 *   different body and atmosphere fields take the widget's atmospheric board
 *   rather than the vacuum reticle), plus the same descent with its stream gone
 *   quiet
 * - the five `__render__` descents and six `__render_terrains__` showcase scenes
 *   from `synthesize-landing-descent.ts`
 * - the three `__render_currency__` scenes (one approach, current, without a
 *   link, and with its readings gone stale) and the Kerbin chute scene
 *
 * `generatedScenes()` is the whole set, which `generatedScenes.test.ts` holds
 * the committed files to.
 *
 * Run, then format: pnpm --filter @ksp-gonogo/components exec tsx scripts/gen-landing-status-fixtures.ts && pnpm exec biome format --write packages/components/src/LandingStatus
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import {
  atmosphereStream,
  ENTRY_DESCENT,
  integrateAtmosphere,
  LOW_DESCENT,
} from "./landingAtmosphereModel";
import {
  coneFootprint,
  DEG,
  type Frame,
  greatCircleMeters,
  groundTrackDistances,
  groundTrackElevations,
  horizonAngles,
  R,
  type Relief,
  roundedScene,
  SITE_GRID_SIZE,
  sceneMeta,
  siteGridHalfExtent,
  siteGridHeights,
  streamFixture,
  trackExtent,
} from "./landingDescentModel";
import { DERIVED_NOTES } from "./landingFixtureProse";
import {
  descentScenes,
  type GeneratedScene,
  showcaseScenes,
} from "./synthesize-landing-descent";

const ROOT = resolve(import.meta.dirname, "../src/LandingStatus");

type Json = Record<string, unknown>;

/** A Mun descent frame (vDown is positive-down, matching Frame). */
function munFrame(over: Partial<Frame>): Frame {
  return {
    t: 0,
    aglMeters: 1000,
    vDown: 20,
    vHoriz: 0,
    lat: 0,
    lon: 0,
    burning: false,
    ...over,
  };
}

/** The stream block of a scene, which every generated scene carries. */
function streamOf(fixture: Json): { emits: Json[] } & Json {
  const stream = fixture._stream;
  if (
    typeof stream !== "object" ||
    stream === null ||
    !("emits" in stream) ||
    !Array.isArray(stream.emits)
  ) {
    throw new Error("the scene carries no stream");
  }
  return stream as { emits: Json[] } & Json;
}

export function isRecord(value: unknown): value is Json {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The record at `key` of a scene's block, asserted present. */
export function recordAt(parent: Json, key: string): Json {
  const found = parent[key];
  if (!isRecord(found)) throw new Error(`the scene carries no ${key}`);
  return found;
}

/** The number at `key` of a scene's block, asserted present. */
export function numberAt(parent: Json, key: string): number {
  const found = parent[key];
  if (typeof found !== "number") {
    throw new Error(`the scene carries no number ${key}`);
  }
  return found;
}

/** The emit a scene carries for one channel, asserted present. */
export function emitOf(fixture: Json, channel: string): Json {
  const stream = streamOf(fixture);
  const found = stream.emits.find((e) => e.channel === channel);
  if (!found) throw new Error(`the scene carries no ${channel}`);
  return found;
}

/** The first body of a scene's `trackingStation.bodies`, which the stock descents leave without its gravity and rotation. */
function withBodyFigures(
  fixture: Json,
  figures: { surfaceGravity: number; rotationPeriod: number },
): Json {
  const bodies = recordAt(
    emitOf(fixture, "trackingStation.bodies"),
    "value",
  ).bodies;
  if (!Array.isArray(bodies)) throw new Error("the scene carries no bodies");
  Object.assign(bodies[0], figures);
  return fixture;
}

// ── The Mun scenarios (built from the shared streamFixture) ───────────────────
const MUN_FIGURES = {
  surfaceGravity: 0.166056700098353,
  rotationPeriod: 138984.376574476,
};

/** A pressure-fed engine whose thrust takes about a second to build, as the only engine lit. */
const SLOW_THRUST = [
  {
    thrustShare: 1,
    response: {
      responseRate: 1,
      igniteLevelMultiplier: 1,
      startupMultiplier: 1,
      startedMultiplier: 1,
      clamp: 0.005,
      pressureFedStartupMultiplier: 5,
      pressureFed: true,
      instant: false,
    },
  },
];

const MUN: Array<{
  scenario: string;
  oneWay: number;
  notes: string;
  frame: Frame;
  /** How the lit engines' thrust builds, left out for engines that give it all at once. */
  thrustBuildUp?: Json[];
}> = [
  {
    scenario: "pre-burn-cruise",
    oneWay: 4,
    notes:
      "High cruise above the Mun (~45 km AGL), coasting toward the predicted site far downrange: the full descent picture with the site near the reticle rim, well before the burn.",
    frame: munFrame({ aglMeters: 45000, vDown: 18.3, vHoriz: 200 }),
  },
  {
    scenario: "suicide-burn-approaching",
    oneWay: 4,
    notes:
      "Mid descent (~2.8 km AGL, 42 m/s down) under STAGED delay: the commit clock is live and the burn is coming up; full metric grid, terrain + cross-section, commit point.",
    frame: munFrame({
      aglMeters: 2800,
      vDown: 42.5,
      vHoriz: 50,
    }),
    thrustBuildUp: SLOW_THRUST,
  },
  {
    scenario: "final-approach-mun",
    oneWay: 0,
    notes:
      "Very low final approach (~180 m AGL, 8 m/s down) on a LIVE link: the suicide-burn ignition countdown is urgent (role=alert), the vessel sits low over the site.",
    frame: munFrame({ aglMeters: 180, vDown: 8.1, vHoriz: 2, burning: true }),
  },
  {
    scenario: "descending-too-fast-to-stop",
    oneWay: 4,
    notes:
      "Very high vertical speed on the Mun (~12 km AGL, 350 m/s down): far too fast for the available thrust to arrest in the remaining altitude, so the board reads a hard DIVERT / over-speed descent.",
    frame: munFrame({ aglMeters: 12000, vDown: 350, vHoriz: 100 }),
  },
  {
    scenario: "landed-mun",
    oneWay: 4,
    notes:
      "Touched down on the Mun: situation Landed, motion nulled. The touchdown-confirmed view: LANDED hero, TWR + fuel, no plots and no live countdowns, since the game predicts no landing for a craft already down.",
    frame: munFrame({
      aglMeters: 0,
      vDown: 0,
      vHoriz: 0,
      burning: false,
      landed: true,
    }),
  },
];

/** How much wider than the circle the square of ground read over it is, the cell at which the site's own square is fine enough, and how much coarser than the circle's it may be: `Margin`, `FineCellMeters` and `CoarseToStart` in `LandingViewGrid`. */
const VIEW_MARGIN = 1.15;
const FINE_CELL_M = 10;
const COARSE_TO_START = 1.5;
/** How many rays round the circle are followed to the ground. */
const VIEW_RAYS = 64;

/** Where the circle the craft sees falls on ground level with the site, metres east and north of it, one point per ray; a ray over the horizon ends at the horizon. Mirrors `LandingViewGrid.Seen`. */
function viewOnGround(
  drift: number,
  height: number,
): { east: number; north: number }[] {
  const bend = 1 / (2 * R);
  const down = -bend * drift * drift - height;
  const length = Math.hypot(drift, down);
  const [ahead, rise] = [drift / length, down / length];
  const fov = 20 + (50 * height) / (height + 1500);
  const tan = Math.tan((fov / 2) * DEG);
  return Array.from({ length: VIEW_RAYS }, (_, i) => {
    const turn = (2 * Math.PI * i) / VIEW_RAYS;
    const [across, up] = [tan * Math.cos(turn), tan * Math.sin(turn)];
    const along = ahead - up * rise;
    const climb = rise + up * ahead;
    const level = along * along + across * across;
    const root = climb * climb - 4 * bend * level * height;
    const reach =
      climb < 0 && root >= 0
        ? (2 * height) / (-climb + Math.sqrt(root))
        : Math.sqrt(height / (bend * level));
    return { east: reach * along - drift, north: -reach * across };
  });
}

/**
 * The square of ground read over the circle the craft sees, as the landing
 * group sends it, or nothing where the square about the site holds the circle
 * finely enough. Mirrors `LandingViewGrid` for a craft flying due east along the
 * equator, over ground level with the site.
 */
function viewGrid(flight: Json, landing: Json): Json {
  const height = numberAt(flight, "altitudeTerrain");
  if (height <= 0) return {};
  const siteElevation = numberAt(landing, "predictedTerrainElevation");
  const siteLongitude = numberAt(landing, "predictedLongitude");
  const ring = viewOnGround(
    (siteLongitude - numberAt(flight, "longitude")) * DEG * R,
    height,
  );
  const east = ring.map((at) => at.east);
  const [west, far] = [Math.min(...east), Math.max(...east)];
  // The circle is as wide to the north of the equator as to the south.
  const across = Math.max(...ring.map((at) => at.north));
  const middleEast = (west + far) / 2;
  const rim = 1 - 1 / SITE_GRID_SIZE;
  const half = (Math.max((far - west) / 2, across) * VIEW_MARGIN) / rim;
  const siteHalf = numberAt(landing, "siteHeightsExtentMeters") / 2;
  const held =
    Math.max(-west, far, across) <= siteHalf * rim &&
    ((2 * siteHalf) / SITE_GRID_SIZE <= FINE_CELL_M ||
      siteHalf <= COARSE_TO_START * half);
  if (held) return {};
  return roundedScene({
    viewHeights: siteGridHeights(half, siteElevation, undefined, {
      east: middleEast,
      north: 0,
    }),
    viewHeightsSize: SITE_GRID_SIZE,
    viewHeightsExtentMeters: 2 * half,
    viewHeightsLatitude: 0,
    viewHeightsLongitude: siteLongitude + middleEast / R / DEG,
  });
}

function munScenes(): GeneratedScene[] {
  return MUN.map(({ scenario, oneWay, notes, frame, thrustBuildUp }) => {
    const fixture = withBodyFigures(
      streamFixture(frame, oneWay, scenario, notes),
      MUN_FIGURES,
    );
    if (thrustBuildUp) {
      recordAt(emitOf(fixture, "vessel.propulsion"), "value").thrustBuildUp =
        structuredClone(thrustBuildUp);
    }
    const landing = recordAt(emitOf(fixture, "vessel.landing"), "value");
    Object.assign(
      landing,
      viewGrid(recordAt(emitOf(fixture, "vessel.flight"), "value"), landing),
    );
    return { path: `__fixtures__/${scenario}.json`, fixture };
  });
}

/** A scene of a craft already down, for which the game predicts no landing. */
function withNoLanding(scene: GeneratedScene): GeneratedScene {
  emitOf(scene.fixture, "vessel.landing").value = null;
  return scene;
}

/** The scenes of a craft already down. */
const DOWN = [
  "__fixtures__/landed-mun.json",
  "__fixtures__/splashed-ocean.json",
  "__render__/descent-landed.json",
];

/** The approaching descent with its stream gone quiet: the same readings, flagged as no longer arriving. */
function linkLostScene(approaching: Json): GeneratedScene {
  const scenario = "suicide-burn-approaching-link-lost";
  const stream = streamOf(approaching);
  return {
    path: `__fixtures__/${scenario}.json`,
    fixture: {
      _meta: sceneMeta(scenario, DERIVED_NOTES[scenario]),
      _stream: { ...stream, stopsArriving: true },
    },
  };
}

// ── The Kerbin atmospheric scenes (hand-built; different body + atmosphere) ───
const EMITTED = [
  "trackingStation.bodies",
  "vessel.identity",
  "vessel.orbit",
  "vessel.flight",
  "vessel.surface",
  "vessel.propulsion",
  "vessel.control",
  "dv.summary",
  "comms.delay",
  "vessel.landing",
];

const KERBIN_INDEX = 1;
const KERBIN_MU = 3.5316e12;
const KERBIN_RADIUS = 600000;

interface KerbinScene {
  scenario: string;
  path: string;
  /** Extra figures on the body, where the scene states them. */
  bodyFigures?: { surfaceGravity: number; rotationPeriod: number };
  vesselId: string;
  vesselName: string;
  orbit: { sma: number; ecc: number };
  flight: Json;
  surface: Json;
  gear: boolean;
  /** The landing group, before any ground-track strip is added. */
  landing: Json;
  /** Whether the scene states a predicted site, and so carries a ground-track strip along the way to it. */
  strip?: boolean;
  /** The ground around the predicted site, which the horizon seen from the craft is then read from too; the stock hills, with no horizon, when omitted. */
  relief?: Relief;
}

/** Ground with no rise or fall in it. */
const FLAT: Relief = () => 0;

function kerbinScene(spec: KerbinScene): GeneratedScene {
  const flight = spec.flight as { latitude: number; longitude: number };
  const landing: Json = { ...spec.landing };
  if (spec.strip) {
    const drift = greatCircleMeters(
      flight.latitude,
      flight.longitude,
      numberAt(landing, "predictedLatitude"),
      numberAt(landing, "predictedLongitude"),
      KERBIN_RADIUS,
    );
    const siteElevation = numberAt(landing, "predictedTerrainElevation");
    const height = numberAt(spec.surface, "heightFromTerrain");
    const footprint = coneFootprint(
      height,
      -numberAt(spec.flight, "verticalSpeed"),
      Math.sqrt(
        Math.max(
          0,
          numberAt(spec.flight, "surfaceSpeed") ** 2 -
            numberAt(spec.flight, "verticalSpeed") ** 2,
        ),
      ),
      KERBIN_RADIUS,
    );
    const extent = trackExtent(
      footprint.behind,
      footprint.ahead,
      height,
      drift,
    );
    const distances = groundTrackDistances(extent.behind, extent.ahead);
    const halfExtent = siteGridHalfExtent(drift, height);
    landing.groundTrackDistances = roundedScene(distances);
    landing.groundTrackElevations = roundedScene(
      groundTrackElevations(distances, drift, siteElevation, spec.relief),
    );
    landing.siteHeights = roundedScene(
      siteGridHeights(halfExtent, siteElevation, spec.relief),
    );
    landing.siteHeightsSize = SITE_GRID_SIZE;
    landing.siteHeightsExtentMeters = roundedScene(2 * halfExtent);
    landing.siteHeightsLatitude = landing.predictedLatitude;
    landing.siteHeightsLongitude = landing.predictedLongitude;
    const { relief } = spec;
    if (relief) {
      landing.horizonAngles = roundedScene(
        horizonAngles(
          {
            east: -drift,
            north: 0,
            altitude: numberAt(spec.flight, "altitudeAsl"),
          },
          (east, north) => siteElevation + relief(east, north) - relief(0, 0),
          KERBIN_RADIUS,
          height,
        ),
      );
    }
  }
  const channels: Record<string, unknown> = {
    "trackingStation.bodies": {
      bodies: [
        {
          name: "Kerbin",
          index: KERBIN_INDEX,
          parentIndex: 0,
          radius: KERBIN_RADIUS,
          orbit: null,
          ...spec.bodyFigures,
        },
      ],
    },
    "vessel.identity": {
      vesselId: spec.vesselId,
      name: spec.vesselName,
      vesselType: 0,
      situation: 6, // SubOrbital
      parentBodyIndex: KERBIN_INDEX,
      launchUt: null,
    },
    "vessel.orbit": {
      referenceBodyIndex: KERBIN_INDEX,
      sma: spec.orbit.sma,
      ecc: spec.orbit.ecc,
      inc: 0,
      lan: 0,
      argPe: 0,
      meanAnomalyAtEpoch: 0,
      epoch: 10,
      mu: KERBIN_MU,
      horizon: { kind: 1, trajectoryKind: 1 },
    },
    "vessel.flight": spec.flight,
    "vessel.surface": spec.surface,
    "vessel.propulsion": {
      totalMass: 5,
      dryMass: 3,
      currentThrust: 0,
      availableThrust: 18,
    },
    "vessel.control": { gear: spec.gear, brakes: false },
    "dv.summary": { totalDvActual: 400, totalDvVac: 450 },
    "comms.delay": { source: 1, oneWaySeconds: 1.2 },
    // Atmospheric-aware landing estimate (terminal-velocity model): the presence
    // of terminalVelocity flips the widget to its atmospheric board (aerobraking
    // note + ambient section), NOT the vacuum suicide-burn reticle.
    "vessel.landing": landing,
  };
  const emits = EMITTED.map((channel) =>
    channel === "vessel.orbit"
      ? { channel, value: channels[channel], meta: { quality: 1 } }
      : { channel, value: channels[channel] },
  );
  return {
    path: spec.path,
    fixture: {
      _meta: sceneMeta(spec.scenario, DERIVED_NOTES[spec.scenario]),
      _stream: { pinnedUt: 10, emits },
    },
  };
}

function kerbinScenes(): GeneratedScene[] {
  return [
    kerbinScene({
      scenario: "kerbin-reentry-atmospheric",
      path: "__fixtures__/kerbin-reentry-atmospheric.json",
      bodyFigures: {
        surfaceGravity: 1.00034160493135,
        rotationPeriod: 21549.4251830899,
      },
      vesselId: "synthetic-reentry",
      vesselName: "Synthetic Reentry",
      orbit: { sma: 680000, ecc: 0.12 },
      flight: {
        latitude: -0.047,
        longitude: -74.623,
        altitudeAsl: 28000,
        altitudeTerrain: 28000,
        verticalSpeed: -210.4,
        surfaceSpeed: 220,
        orbitalSpeed: 220,
        atmDensity: 0.087,
        atmosphericTemperature: 240.15,
        externalTemperature: 1850,
        mach: 0.708,
      },
      surface: { biome: "Shores", landedAt: null, heightFromTerrain: 28000 },
      gear: false,
      landing: {
        outcome: "atmosphere-modelled",
        sampleSource: null,
        terminalVelocity: 220,
        // On the drag of a craft with its chutes still packed: 220 m/s scaled by the root of 0.087 over a sea-level 1.225 kg/m³.
        projectedTouchdownSpeed: 58.6,
        atmosphericTimeToImpact: 95,
        // The last 1000 m at 8.4 m/s instead of 58.6 adds 102 s.
        fullDeployTouchdownSpeed: 8.4,
        fullDeployTimeToImpact: 197,
        descentRegime: "hypersonic",
        parachuteState: "armed",
        // Armed high, as a capsule's chutes are set before reentry: at 210 m/s the game would rate opening them safe, and they open fully at 1000 m.
        parachuteDeployment: "armed",
        parachuteDeploySafety: "safe",
        parachuteFullDeployAltitude: 1000,
        // A Mk1 pod standing on its own base: the crash tolerance the stock part has.
        touchdownLimit: 14,
        touchdownLimitUnderParachutes: 14,
        dragToWeightRatio: 1,
      },
    }),
    kerbinScene({
      scenario: "kerbin-powered-descent",
      path: "__fixtures__/kerbin-powered-descent.json",
      vesselId: "powered-descent",
      vesselName: "Kerbin Hopper",
      orbit: { sma: 600100, ecc: 0.99 },
      flight: {
        latitude: -0.05,
        longitude: -74.6,
        altitudeAsl: 100,
        altitudeTerrain: 100,
        verticalSpeed: -10,
        surfaceSpeed: 10,
        orbitalSpeed: 175,
        atmDensity: 1.2,
        atmosphericTemperature: 287.15,
        externalTemperature: 287.15,
        mach: 0.029,
      },
      surface: { biome: "Grasslands", landedAt: null, heightFromTerrain: 100 },
      gear: true,
      landing: {
        outcome: "atmosphere-modelled",
        sampleSource: "predicted",
        // Coming straight down, so the ground it meets is the ground below it.
        predictedLatitude: -0.05,
        predictedLongitude: -74.6,
        predictedTerrainElevation: 0,
        predictedSlopeAngle: 0,
        predictedSlopeHeading: null,
        predictedRoughness: 0,
        roughnessFootprintMeters: 100,
        slopeSampleRadiusMeters: 100,
        predictedBiome: "Grasslands",
        // A 4 t craft with a drag area of 1 m²: 0.06 kN of drag at 10 m/s against 39.2 kN of weight.
        terminalVelocity: 255,
        projectedTouchdownSpeed: 253,
        atmosphericTimeToImpact: 0.4,
        descentRegime: "accelerating",
        parachuteState: "none",
        parachuteDeployment: "none",
        touchdownLimit: 12,
        dragToWeightRatio: 0.0015,
        // The engine carries the rest of the weight, so the craft keeps its 10 m/s to the ground.
        upwardThrustToWeight: 0.9985,
        poweredTouchdownSpeed: 10,
        poweredTimeToImpact: 10,
      },
      strip: true,
      relief: FLAT,
    }),
    kerbinScene({
      scenario: "kerbin-landing-on-wheels",
      path: "__fixtures__/kerbin-landing-on-wheels.json",
      vesselId: "landing-on-wheels",
      vesselName: "Kerbin Glider",
      orbit: { sma: 600040, ecc: 0.99 },
      flight: {
        latitude: -0.05,
        longitude: -74.6,
        altitudeAsl: 40,
        altitudeTerrain: 40,
        verticalSpeed: -2,
        surfaceSpeed: 73,
        orbitalSpeed: 240,
        atmDensity: 1.22,
        atmosphericTemperature: 287.15,
        externalTemperature: 287.15,
        mach: 0.215,
      },
      surface: { biome: "Grasslands", landedAt: null, heightFromTerrain: 40 },
      gear: true,
      landing: {
        outcome: "atmosphere-modelled",
        sampleSource: "predicted",
        // The mod's own drag-free walk to the ground: 2.66 s of fall from 40 m, 194 m further east.
        predictedLatitude: -0.05,
        predictedLongitude: -74.5814722,
        predictedTerrainElevation: 0,
        predictedSlopeAngle: 0,
        predictedSlopeHeading: null,
        predictedRoughness: 0,
        roughnessFootprintMeters: 100,
        slopeSampleRadiusMeters: 100,
        predictedBiome: "Grasslands",
        terminalVelocity: 73,
        projectedTouchdownSpeed: 73,
        atmosphericTimeToImpact: 20,
        descentRegime: "at-terminal",
        parachuteState: "none",
        parachuteDeployment: "none",
        // The landing gear's own crash tolerance, which its tyres are never tested against.
        touchdownLimit: 50,
        touchdownSinkSpeed: 2,
        touchdownSinkLimit: 12,
        dragToWeightRatio: 1,
      },
      strip: true,
      relief: FLAT,
    }),
    kerbinScene({
      scenario: "atmospheric-final-approach-chute",
      path: "__render_atmospheric__/final-approach-chute.json",
      vesselId: "atmo-final",
      vesselName: "Reentry Capsule",
      orbit: { sma: 610000, ecc: 0.005 },
      flight: {
        latitude: -0.05,
        longitude: -74.6,
        altitudeAsl: 1500,
        altitudeTerrain: 1500,
        verticalSpeed: -9,
        surfaceSpeed: 11,
        orbitalSpeed: 11,
        atmDensity: 1,
        atmosphericTemperature: 287.15,
        externalTemperature: 295,
        mach: 0.032,
      },
      surface: {
        biome: "Grasslands",
        landedAt: null,
        heightFromTerrain: 1500,
      },
      gear: true,
      landing: {
        outcome: "atmosphere-modelled",
        sampleSource: "predicted",
        predictedLatitude: -0.048,
        predictedLongitude: -74.585,
        predictedTerrainElevation: 70,
        predictedSlopeAngle: 4.5,
        predictedSlopeHeading: 120,
        predictedRoughness: 40,
        roughnessFootprintMeters: 60,
        slopeSampleRadiusMeters: 100,
        predictedBiome: "Grasslands",
        terminalVelocity: 9.5,
        projectedTouchdownSpeed: 8.2,
        atmosphericTimeToImpact: 165,
        descentRegime: "at-terminal",
        parachuteState: "deployed",
        dragToWeightRatio: 1.341,
      },
      strip: true,
    }),
  ];
}

// ── The currency scenes: the final approach, with what the link says changed ──
/** The `__render__` approach scene, restated as a currency scene. */
function currencyScene(
  approach: Json,
  scenario: string,
  file: string,
  change: (stream: { emits: Json[] }) => void,
): GeneratedScene {
  const copy = structuredClone(approach) as Json;
  const stream = streamOf(copy);
  change(stream);
  return {
    path: `__render_currency__/${file}.json`,
    fixture: {
      _meta: sceneMeta(scenario, DERIVED_NOTES[scenario]),
      _stream: stream,
    },
  };
}

function currencyScenes(approach: Json): GeneratedScene[] {
  return [
    currencyScene(approach, "currency-live", "live-descent", () => {}),
    currencyScene(approach, "currency-no-link", "no-link", (stream) => {
      const delay = stream.emits.find((e) => e.channel === "comms.delay");
      if (!delay) throw new Error("the scene carries no comms.delay");
      recordAt(delay, "value").oneWaySeconds = null;
    }),
    currencyScene(
      approach,
      "currency-stale-mid-descent",
      "readings-gone-stale-mid-descent",
      (stream) => {
        for (const channel of ["vessel.flight", "vessel.surface"]) {
          const emit = stream.emits.find((e) => e.channel === channel);
          if (emit) emit.meta = { validAt: -600, deliveredAt: -600 };
        }
      },
    ),
  ];
}

/** A capsule under canopy over the ocean: the one scene whose ground is a sea floor, so its body has an ocean and its surface is water. */
function oceanScene(): GeneratedScene {
  const frames = integrateAtmosphere({ ocean: true }, LOW_DESCENT);
  const frame = frames.find((f) => !f.landed && f.aglMeters <= 300);
  if (!frame) throw new Error("the ocean descent never reaches 300 m");
  return {
    path: "__fixtures__/ocean-splashdown.json",
    fixture: atmosphereStream(
      frame,
      4,
      { ocean: true },
      "ocean-splashdown",
      "A capsule under canopy over Kerbin's ocean; the ground strip and site grid read the sea floor.",
    ),
  };
}

/** The same capsule once it is down on the water: situation Splashed, motion nulled. */
function splashedScene(): GeneratedScene {
  const frames = integrateAtmosphere({ ocean: true }, LOW_DESCENT);
  const frame = frames.find((f) => f.landed);
  if (!frame) throw new Error("the ocean descent never reaches the water");
  return {
    path: "__fixtures__/splashed-ocean.json",
    fixture: atmosphereStream(
      frame,
      4,
      { ocean: true },
      "splashed-ocean",
      "A capsule down in Kerbin's ocean: situation Splashed, motion nulled, with no plots since the game predicts no landing for a craft already down.",
    ),
  };
}

/** The same capsule still falling from orbit, low enough for the site to be drawn and with its parachute armed. */
function deorbitScene(): GeneratedScene {
  const frames = integrateAtmosphere({ ocean: true }, ENTRY_DESCENT);
  const frame = frames.find((f) => !f.landed && f.aglMeters <= 9_000);
  if (!frame) throw new Error("the deorbit never reaches 9 km");
  const fixture = atmosphereStream(
    frame,
    4,
    { ocean: true },
    "deorbit-through-air",
    "A capsule falling from orbit through Kerbin's air with its parachute armed; the ground strip and site grid read the sea floor.",
  );
  // Level water has no downhill, and the mod states none.
  recordAt(emitOf(fixture, "vessel.landing"), "value").predictedSlopeHeading =
    null;
  return { path: "__fixtures__/deorbit-through-air.json", fixture };
}

/** Every generated scene, by path under `src/LandingStatus`. */
export function generatedScenes(): GeneratedScene[] {
  const descents = descentScenes();
  const approach = descents.find(
    (s) => s.path === "__render__/descent-approach.json",
  );
  const mun = munScenes();
  const approaching = mun.find(
    (s) => s.path === "__fixtures__/suicide-burn-approaching.json",
  );
  if (!approach || !approaching) {
    throw new Error("the scenes the derived ones start from are missing");
  }
  return [
    ...mun,
    linkLostScene(approaching.fixture),
    ...kerbinScenes(),
    oceanScene(),
    splashedScene(),
    deorbitScene(),
    ...descents,
    ...showcaseScenes(),
    ...currencyScenes(approach.fixture),
  ].map((scene) => (DOWN.includes(scene.path) ? withNoLanding(scene) : scene));
}

if (process.argv[1]?.includes("gen-landing-status-fixtures")) {
  for (const { path, fixture } of generatedScenes()) {
    const file = resolve(ROOT, path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, `${JSON.stringify(fixture, null, 2)}\n`);
    console.log(`wrote ${path}`);
  }
}
