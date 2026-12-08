import { Quality, value } from "@ksp-gonogo/sitrep-sdk";
import { beforeEach, describe, expect, it } from "vitest";
import { registerLegacyCoreReckoners } from "./legacy-reckoners";
import { clearReckoners, registerCoreReckoners } from "./reckoners";
import { makeMeta } from "./stub-transport";
import type { TimelinePoint } from "./timeline";
import { type GapModel, TimelineStore } from "./timeline-store";
import { ViewClock } from "./view-clock";

/**
 * What is said about the part of a gap nothing observed. The two ways it can
 * go wrong fail in opposite directions: breaking a quiet 1x channel's line
 * because its gap is long, and handing a warped one to the chart as carried
 * when nothing flew it.
 */

const PLANET_MU = 3.5316e12;

function point<Payload>(
  validAt: number,
  payload: Payload,
  quality = Quality.OnRails,
) {
  return {
    validAt,
    payload,
    meta: makeMeta({
      validAt,
      deliveredAt: validAt,
      source: "vessel:probe",
      quality,
    }),
    epoch: 0,
  } as TimelinePoint<Payload>;
}

/**
 * A `time.warp` sample stating `observationQuantumUt`, beside the mod's
 * one-second `sampleIntervalUt`. 10,000 is the capped quantum at 100,000x, a
 * tenth of a real second of game time.
 */
function warp(
  observationQuantumUt: number | null,
  sampleIntervalUt: number | null = 1,
) {
  return { warpRate: 1, observationQuantumUt, sampleIntervalUt };
}

const AT_100000X = 10_000;

function dock(distance: number) {
  return {
    relativePosition: { x: distance, y: 0, z: 0 },
    relativeVelocity: { x: 0.5, y: 0, z: 0 },
    distance,
  };
}

function orbit(extra: Record<string, unknown> = {}) {
  return {
    referenceBodyIndex: 1,
    sma: value("m", 2_000_000),
    ecc: value("1", 0),
    inc: value("°", 0),
    lan: value("°", 0),
    argPe: value("°", 0),
    meanAnomalyAtEpoch: value("rad", 0),
    epoch: value("ut", 0),
    mu: value("m³/s²", PLANET_MU),
    horizon: { kind: 1, trajectoryKind: 1 },
    ...extra,
  };
}

function store() {
  const clock = new ViewClock({
    nowWall: () => 0,
    warpRate: () => 1,
    delaySeconds: () => 0,
  });
  const s = new TimelineStore(clock);
  s.setTransportConnected(false);
  return s;
}

/** The judgement on the gap between the only two samples of `topic`. */
function gapAt(s: TimelineStore, topic: string): GapModel | undefined {
  s.beginFrame();
  const [before, after] = s.sampleRange<unknown>(
    topic,
    Number.NEGATIVE_INFINITY,
    Number.POSITIVE_INFINITY,
  ) ?? [undefined, undefined];
  if (!before || !after) throw new Error("the scene needs two samples");
  return s.gapModel(topic, before, after);
}

beforeEach(() => {
  clearReckoners();
  registerLegacyCoreReckoners();
});

describe("TimelineStore.gapModel", () => {
  /**
   * The game publishes a sample every second while warp is not thinning them.
   * A span that narrow is the chord a chart always drew.
   */
  it("leaves a one-second span of on-rails altitude to the chart", () => {
    const s = store();
    const flight = (altitude: number) => ({
      altitudeAsl: value("m", altitude),
      atmDensity: 0,
    });
    const muMu = 6.5138398e10;
    const fall = (epoch: number) =>
      orbit({
        sma: value("m", 177_076),
        ecc: value("1", 0.1529),
        meanAnomalyAtEpoch: value("rad", Math.PI),
        epoch: value("ut", epoch),
        mu: value("m³/s²", muMu),
      });
    s.ingest("time.warp", point(0, warp(1)));
    s.ingest(
      "trackingStation.bodies",
      point(0, { bodies: [{ index: 1, radius: 200_000 }] }),
    );
    s.ingest("vessel.orbit", point(60, fall(60)));
    s.ingest("vessel.flight", point(60, flight(4152)));
    s.ingest("vessel.flight", point(61, flight(4152.1)));
    s.ingest("vessel.orbit", point(120, fall(120)));

    expect(gapAt(s, "vessel.flight.altitudeAsl")).toBeUndefined();
  });

  /** With nothing to fly the span, a warped one is unclaimed like any other. */
  it("leaves a warped span unclaimed where nothing flies it", () => {
    const s = store();
    s.ingest("time.warp", point(0, warp(AT_100000X)));
    s.ingest("vessel.dock", point(0, dock(100)));
    s.ingest("vessel.dock", point(AT_100000X, dock(1100)));

    expect(gapAt(s, "vessel.dock.relativeVelocity")).toEqual({
      carried: false,
      unclaimed: true,
    });
  });

  it("makes no claim where the host reported no quantum", () => {
    const s = store();
    s.ingest("time.warp", point(0, warp(null)));
    s.ingest("vessel.dock", point(0, dock(100)));
    s.ingest("vessel.dock", point(AT_100000X, dock(1100)));

    expect(gapAt(s, "vessel.dock.distance")).toBeUndefined();
  });
});

describe("TimelineStore.gapModel where no model claims the value", () => {
  const charge = (current: number) => ({
    resources: { ElectricCharge: { current, max: 200, active: true } },
  });
  const topic = "vessel.resources.resources.ElectricCharge.current";

  /**
   * Five orbits of charge and discharge fit between these two samples, and
   * nothing models electric charge, so nothing stands behind a chord.
   */
  it("calls a warped span nothing claims unclaimed", () => {
    const s = store();
    s.ingest("time.warp", point(0, warp(AT_100000X)));
    s.ingest("vessel.resources", point(0, charge(40)));
    s.ingest("vessel.resources", point(AT_100000X, charge(150)));

    expect(gapAt(s, topic)).toEqual({ carried: false, unclaimed: true });
  });

  /** At 1x the span is the one-second resolution every chart has always drawn. */
  it("leaves the same value alone at the sampling's own resolution", () => {
    const s = store();
    s.ingest("time.warp", point(0, warp(1)));
    s.ingest("vessel.resources", point(0, charge(40)));
    s.ingest("vessel.resources", point(1, charge(40.4)));

    expect(gapAt(s, topic)).toBeUndefined();
  });

  /** A quiet 1x channel was looked at every second; only its last one was missed. */
  it("leaves a quiet 1x channel alone however long its gap", () => {
    const s = store();
    s.ingest("time.warp", point(0, warp(1)));
    s.ingest("vessel.resources", point(0, charge(40)));
    s.ingest("vessel.resources", point(40, charge(40.4)));

    expect(gapAt(s, topic)).toBeUndefined();
  });

  it("makes no claim where the host states no warp-free interval", () => {
    const s = store();
    s.ingest("time.warp", point(0, warp(AT_100000X, null)));
    s.ingest("vessel.resources", point(0, charge(40)));
    s.ingest("vessel.resources", point(AT_100000X, charge(150)));

    expect(gapAt(s, topic)).toBeUndefined();
  });
});

describe("TimelineStore.gapModel of a Topic the prediction engine flies", () => {
  beforeEach(() => {
    clearReckoners();
    registerCoreReckoners();
  });

  /**
   * A span is flown from the craft as it stood when the span opened, and a
   * chart drawn alone subscribes nothing but what the store names for its Topic.
   */
  it("names what a span is flown from among the Topics a chart subscribes", () => {
    const topics = store().spanRunTopics("vessel.flight.altitudeAsl");
    expect(topics).toContain("vessel.orbit");
    expect(topics).toContain("vessel.parts");
    expect(topics).toContain("trackingStation.bodies");
  });

  /* A point read flies no span, so letting go of the last reader of a control input must reach the wire. */
  it("holds none of them up for a point read", () => {
    const topics = store().reckonerDepTopics("vessel.orbit");
    expect(topics).not.toContain("vessel.control");
    expect(store().spanRunTopics("time.warp")).toEqual([]);
  });
});
