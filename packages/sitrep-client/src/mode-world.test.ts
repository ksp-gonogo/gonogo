import {
  isKeptAtHomeTopic,
  isWorldTopic,
  readDeclaredDelayRoles,
  readingSource,
} from "@ksp-gonogo/sitrep-sdk";
import { overlayCovers } from "@ksp-gonogo/sitrep-sdk/spine";
import { describe, expect, it } from "vitest";
import splash from "../../components/src/FlightPlan/__fixtures__/rig/planning-splash-flight.replay.json";
import {
  buildModeLayer,
  type ModeLayer,
  modeFrames,
  modeRuns,
  sampleModeBands,
  withModeRuns,
} from "./mode-layer";

const frame = (topic: string, validAt: number, payload: unknown): string =>
  JSON.stringify({
    type: "stream-data",
    topic,
    payload,
    meta: {
      source: "system",
      validAt,
      deliveredAt: validAt,
      seq: validAt,
      vantage: "meta",
      active: true,
      staleness: 0,
      timelineEpoch: 4,
      mode: "test.flight",
    },
  });

const orbit = { sma: 700_000, ecc: 0, referenceBodyIndex: 1 };

describe("which Topics are the world's", () => {
  it("takes it from the delay role the contract gives each Topic", () => {
    // Read with no signal delay, or held at the home command: not a craft's.
    expect(isWorldTopic("trackingStation.bodies")).toBe(true);
    expect(isWorldTopic("time.calendar")).toBe(true);
    expect(isWorldTopic("career.status")).toBe(true);
    expect(isWorldTopic("time.warp.warpRate")).toBe(true);
    // Delayed, the default: a craft's telemetry.
    expect(isWorldTopic("vessel.orbit")).toBe(false);
    expect(isWorldTopic("vessel.flight.altitudeAsl")).toBe(false);
    // Addressed to a command centre: the craft's link as that centre had it.
    expect(isWorldTopic("comms.delay")).toBe(false);
    expect(isWorldTopic("commandCentre.roster")).toBe(false);
    // Each entry is a craft with its contact, crew and link as this centre last had them, so a recording or a prediction must not show today's.
    expect(isWorldTopic("trackingStation.catalog")).toBe(false);
    // Read with no delay, but it names the craft: never the world's.
    expect(isWorldTopic("ksp.activeVessel")).toBe(false);
  });

  it("covers an Uplink's Topics once the mod has stated their roles", () => {
    const roles = readDeclaredDelayRoles({
      delayRoles: {
        trueNow: ["weather.forecast"],
        heldAtHome: [],
        trueNowPrefixes: ["weather.site."],
        addressed: [],
      },
    });
    expect(isWorldTopic("weather.forecast")).toBe(false);
    expect(isWorldTopic("weather.forecast", roles)).toBe(true);
    expect(isWorldTopic("weather.site.ksc", roles)).toBe(true);
    expect(isWorldTopic("weather.craft", roles)).toBe(false);
  });
});

describe("Topics the mod keeps at home once delivered", () => {
  const roles = readDeclaredDelayRoles({
    delayRoles: {
      trueNow: [],
      heldAtHome: [],
      trueNowPrefixes: [],
      addressed: [],
      keptAtHome: ["scan.available"],
      keptAtHomePrefixes: ["scan.biome."],
    },
  });

  it("names a Topic, its field paths and a namespace, and no craft Topic", () => {
    expect(isKeptAtHomeTopic("scan.available", roles)).toBe(true);
    expect(isKeptAtHomeTopic("scan.available.flag", roles)).toBe(true);
    expect(isKeptAtHomeTopic("scan.biome.Kerbin.map", roles)).toBe(true);
    expect(isKeptAtHomeTopic("scan.vessels", roles)).toBe(false);
    expect(isKeptAtHomeTopic("scan.biome.Kerbin.map", undefined)).toBe(false);
  });

  it("is not a world Topic, and reads as one a mode leaves to the live game", () => {
    expect(isWorldTopic("scan.biome.Kerbin.map", roles)).toBe(false);
    const overlay = buildModeLayer(
      {
        mode: "test.flight",
        entry: 1,
        modelled: true,
        frames: [frame("vessel.orbit", 1000, orbit)],
      },
      {
        isWorld: (topic) => isWorldTopic(topic, roles),
        isKeptAtHome: (topic) => isKeptAtHomeTopic(topic, roles),
        held: [],
      },
    );
    if (!overlay) throw new Error("no layer");
    expect(overlayCovers(overlay, "scan.biome.Kerbin.map")).toBe(false);
    expect(overlayCovers(overlay, "scan.available")).toBe(false);
    expect(overlayCovers(overlay, "scan.vessels")).toBe(true);
  });
});

describe("a mode's layer and the world", () => {
  const layer: ModeLayer = {
    mode: "test.flight",
    entry: 1,
    modelled: true,
    frames: [
      frame("vessel.orbit", 1000, orbit),
      frame("spaceCenter.scene", 1000, { scene: "Flight" }),
    ],
  };

  it("leaves a world Topic to the live game unless the mode holds it, and answers every craft Topic", () => {
    const overlay = buildModeLayer(layer);
    if (!overlay) throw new Error("no layer");
    // A craft's: the mode's, whether or not it holds a value.
    expect(overlayCovers(overlay, "vessel.orbit")).toBe(true);
    expect(overlayCovers(overlay, "vessel.flight")).toBe(true);
    expect(overlayCovers(overlay, "comms.delay")).toBe(true);
    // The world's: the live game's.
    expect(overlayCovers(overlay, "trackingStation.bodies")).toBe(false);
    expect(overlayCovers(overlay, "career.status")).toBe(false);
    // The world's, and the mode states it: the scene the flight was in.
    expect(overlayCovers(overlay, "spaceCenter.scene")).toBe(true);
    // The dashboard's own, as before.
    expect(overlayCovers(overlay, "mode.state")).toBe(false);
  });

  it("hands its own store the live world it lacks, in force from its first moment, and still leaves reads of it to the live game", () => {
    const overlay = buildModeLayer(layer, {
      isWorld: (topic) => isWorldTopic(topic),
      held: [
        {
          topic: "trackingStation.bodies",
          payload: { bodies: [] },
          // The live game's own time and timeline, long after the layer's.
          meta: {
            validAt: 9_000_000,
            deliveredAt: 9_000_000,
            timelineEpoch: 9,
          },
        },
        {
          topic: "spaceCenter.scene",
          payload: { scene: "SpaceCenter" },
          meta: {
            validAt: 9_000_000,
            deliveredAt: 9_000_000,
            timelineEpoch: 9,
          },
        },
        {
          topic: "ksp.activeVessel",
          payload: { vesselId: "the-live-craft", name: "Live" },
          meta: {
            validAt: 9_000_000,
            deliveredAt: 9_000_000,
            timelineEpoch: 9,
          },
        },
        {
          topic: "vessel.flight",
          payload: { altitudeAsl: 5 },
          meta: {
            validAt: 9_000_000,
            deliveredAt: 9_000_000,
            timelineEpoch: 9,
          },
        },
      ],
    });
    if (!overlay) throw new Error("no layer");
    overlay.store.clock.scrubTo(1000);
    overlay.store.beginFrame();
    expect(overlay.store.sampleReading("trackingStation.bodies").state).toBe(
      "observed",
    );
    // The scene is the mode's own, and the live craft's telemetry is never taken.
    const scene = overlay.store.sampleReading("spaceCenter.scene");
    expect(scene.state === "observed" ? scene.value : undefined).toMatchObject({
      scene: "Flight",
    });
    expect(overlay.store.sampleReading("vessel.flight").state).toBe("pending");
    // Nor the live game's word on which craft is active, which the store would judge the mode's own craft against.
    expect(overlay.store.sampleReading("ksp.activeVessel").state).toBe(
      "pending",
    );
    expect(overlayCovers(overlay, "trackingStation.bodies")).toBe(false);
  });
});

const recordedFlight = splash.frames
  .map((raw): { type: string; topic: string; payload: object } =>
    JSON.parse(raw),
  )
  .find(
    (m) => m.type === "stream-data" && m.topic === "vessel.flight",
  )?.payload;

/** A whole `vessel.flight` payload, since a mode's sample must have every field: one as the game sent it, with null for the field the recording does not carry. */
const flight = { ...recordedFlight, altitudeAslCentreOfMass: null };

describe("the bands a mode's source states", () => {
  it("reach a reading of the sample as the bands a reckoning carries, each end in the figure's own unit", () => {
    const built = modeFrames("test.flight", [
      {
        topic: "vessel.flight",
        validAt: 1000,
        payload: flight,
        bands: {
          // Either side of where the craft is, on the pad at the KSC.
          latitude: { lo: -0.5, hi: 0.3 },
          longitude: { lo: -75.1, hi: -74.2 },
        },
      },
      { topic: "vessel.flight", validAt: 1010, payload: flight },
    ]);
    if ("refused" in built) throw new Error(built.refused);
    const overlay = buildModeLayer({
      mode: "test.flight",
      entry: 1,
      modelled: true,
      frames: built.frames,
    });
    if (!overlay) throw new Error("no layer");
    const at = (ut: number) => {
      overlay.store.clock.scrubTo(ut);
      overlay.store.beginFrame();
      const reading = overlay.store.sampleReading("vessel.flight");
      return readingSource(reading);
    };
    const stated = at(1005)?.bands;
    expect(stated?.latitude?.kind).toBe("bound");
    expect(stated?.latitude?.lo.unit).toBe("°");
    expect([
      stated?.latitude?.lo.magnitude,
      stated?.latitude?.hi.magnitude,
    ]).toEqual([-0.5, 0.3]);
    expect([
      stated?.longitude?.lo.magnitude,
      stated?.longitude?.hi.magnitude,
    ]).toEqual([-75.1, -74.2]);
    // A sample that states none carries none.
    expect(at(1015)?.modelled).toBe(true);
    expect(at(1015)?.bands).toBeUndefined();
  });
});

describe("a mode that holds several runs of the craft", () => {
  const at = (validAt: number, latitude: number): string =>
    JSON.stringify({
      type: "stream-data",
      topic: "vessel.flight",
      payload: {
        ...(typeof flight === "object" ? flight : {}),
        latitude,
      },
      meta: {
        source: "system",
        validAt,
        deliveredAt: validAt,
        seq: validAt,
        vantage: "meta",
        active: true,
        staleness: 0,
        timelineEpoch: 0,
        mode: "test.flight",
      },
    });
  const run = (weight: number, first: number, second: number) => ({
    weight,
    samples: [
      { topic: "vessel.flight", validAt: 1010, payload: { latitude: second } },
      { topic: "vessel.flight", validAt: 1000, payload: { latitude: first } },
    ],
  });
  const overlay = buildModeLayer({
    mode: "test.flight",
    entry: 1,
    modelled: true,
    frames: [at(1000, -1.0), at(1010, -1.2)],
    runs: [run(0.25, -1.1, -1.6), run(0.5, -0.9, -1.3)],
  });
  if (!overlay) throw new Error("no layer");
  const reading = (ut: number) => {
    overlay.store.clock.scrubTo(ut);
    overlay.store.beginFrame();
    return overlay.store.sampleReading<{ latitude: { magnitude: number } }>(
      "vessel.flight",
    );
  };
  const band = (ut: number) => {
    const now = reading(ut);
    const stated = readingSource(now)?.bands?.latitude;
    return stated ? [stated.lo.magnitude, stated.hi.magnitude] : undefined;
  };

  it("fills its store from the main run alone, and keeps the others, weighted and in time order, for a tile that draws them", () => {
    const now = reading(1012);
    expect(
      now.state === "observed" ? now.value.latitude.magnitude : undefined,
    ).toBe(-1.2);
    expect(
      overlay
        .runs?.("vessel.flight")
        .map((r) => [r.weight, r.samples.map((sample) => sample.validAt)]),
    ).toEqual([
      [0.25, [1000, 1010]],
      [0.5, [1000, 1010]],
    ]);
    expect(overlay.runs?.("vessel.orbit")).toEqual([]);
  });

  it("gives each figure of the main run the least and greatest of the runs as its band", () => {
    expect(band(1012)).toEqual([-1.6, -1.2]);
    expect(band(1002)).toEqual([-1.1, -0.9]);
    // A figure every run agrees on has no band.
    const now = reading(1012);
    expect(readingSource(now)?.bands?.longitude).toBeUndefined();
  });

  it("gives a field's series the least and greatest of the runs at each point, by the point's time", () => {
    const spread = sampleModeBands(
      overlay.store,
      "vessel.flight.latitude",
      0,
      2000,
    );
    expect(spread?.get(1000)).toEqual({ lo: -1.1, hi: -0.9 });
    // The ends are the other runs' own: the main run's figure joins them where the chart draws.
    expect(spread?.get(1010)).toEqual({ lo: -1.6, hi: -1.3 });
    // A whole Topic has none.
    expect(
      sampleModeBands(overlay.store, "vessel.flight", 0, 2000),
    ).toBeUndefined();
  });

  it("takes more runs as they arrive over the same store, and the bands follow", () => {
    const more = withModeRuns(overlay, [
      run(0.25, -1.1, -1.6),
      run(0.5, -0.9, -1.3),
      run(0.25, -0.7, -2.0),
    ]);
    expect(more.store).toBe(overlay.store);
    expect(more.runs?.("vessel.flight")).toHaveLength(3);
    // A later frame, as the next tick of the Timeline is: the band is read afresh.
    expect(band(1013)).toEqual([-2.0, -1.2]);
  });

  it("counts a run with no weight as 1", () => {
    expect(
      modeRuns([{ samples: [] }, { weight: 0.2, samples: [] }]).map(
        (r) => r.weight,
      ),
    ).toEqual([1, 0.2]);
  });
});
