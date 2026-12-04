import { isValue, Quality, setPathSource, value } from "@ksp-gonogo/sitrep-sdk";
import { pathSourceStandIn } from "@ksp-gonogo/sitrep-sdk/testing";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { registerLegacyCoreReckoners } from "./legacy-reckoners";
import { clearReckoners, registerCoreReckoners } from "./reckoners";
import { makeMeta } from "./stub-transport";
import { ClientTimeline, type TimelinePoint } from "./timeline";
import { type GapModel, TimelineStore } from "./timeline-store";
import { ViewClock } from "./view-clock";

/**
 * What a topic's own model says happened across the part of a gap nothing
 * observed. The two ways it can go wrong fail in opposite directions: refusing a
 * quiet 1x channel because its gap is longer than the model reaches, and
 * handing a warped one to the chart as carried when the model was never asked.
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

const magnitudes = (gap: GapModel | undefined) =>
  gap?.carried ? gap.v.map((v) => (isValue(v) ? v.magnitude : Number.NaN)) : [];

/** Lets the propagation provider answer what the last read of a span asked it. */
const providerAnswers = () => new Promise<void>((done) => setTimeout(done, 0));

beforeEach(() => {
  clearReckoners();
  registerLegacyCoreReckoners();
  setPathSource(pathSourceStandIn);
});

afterEach(() => {
  setPathSource(undefined);
});

describe("TimelineStore.gapModel", () => {
  it("reads the warp in force at the gap without copying the warp record", () => {
    const s = store();
    for (let ut = 0; ut < 500; ut += 1) {
      s.ingest("time.warp", point(ut, warp(ut < 250 ? 1 : AT_100000X)));
    }
    s.ingest("vessel.dock", point(100, dock(100)));
    s.ingest("vessel.dock", point(101, dock(100.5)));
    s.beginFrame();
    const [before, after] =
      s.sampleRange<unknown>("vessel.dock.distance", 0, 500) ?? [];
    if (!before || !after) throw new Error("the scene needs two samples");

    const ranged = vi.spyOn(ClientTimeline.prototype, "range");
    const gap = s.gapModel("vessel.dock.distance", before, after);
    const wholeRecordReads = ranged.mock.calls.filter(
      ([fromUt]) => fromUt === Number.NEGATIVE_INFINITY,
    );
    ranged.mockRestore();

    // The warp at UT 101 is 1x, whatever it became later.
    expect(gap).toMatchObject({ carried: true });
    expect(wholeRecordReads).toHaveLength(0);
  });

  it("withdraws a dead-reckoned distance across a tick nothing observed", () => {
    const s = store();
    s.ingest("time.warp", point(0, warp(AT_100000X)));
    s.ingest("vessel.dock", point(0, dock(100)));
    s.ingest("vessel.dock", point(AT_100000X, dock(1100)));

    expect(gapAt(s, "vessel.dock.distance")).toEqual({ carried: false });
  });

  it("carries the same distance at 1x, across the one second between samples", () => {
    const s = store();
    s.ingest("time.warp", point(0, warp(1)));
    s.ingest("vessel.dock", point(0, dock(100)));
    s.ingest("vessel.dock", point(1, dock(100.5)));

    expect(gapAt(s, "vessel.dock.distance")).toMatchObject({
      carried: true,
      basis: "linear-dead-reckoning",
    });
  });

  /**
   * The model declines past thirty seconds, and this gap is forty, but at 1x
   * the mod looked every second: the record was confirmed unchanged until the
   * last second, so that second is the span, asked from where it opens.
   */
  it("asks a quiet 1x channel about its last second only, from where it opens", () => {
    const s = store();
    s.ingest("time.warp", point(0, warp(1)));
    s.ingest("vessel.dock", point(0, dock(100)));
    s.ingest("vessel.dock", point(40, dock(100.5)));

    const gap = gapAt(s, "vessel.dock.distance");
    expect(gap).toMatchObject({ carried: true });
    if (!gap?.carried) throw new Error("unreachable");
    expect(Math.min(...gap.t)).toBeGreaterThan(39);
    expect(Math.max(...gap.t)).toBeLessThan(40);
  });

  /**
   * Carried, and carried as what it is: the craft goes round once in the span,
   * so the model's own answers sweep the whole orbit, where the chord between
   * the two samples moves by one radian.
   */
  it("hands back an on-rails conic's own path across a warped tick", () => {
    // A tick longer than this orbit's 9458 s period.
    const s = store();
    s.ingest("time.warp", point(0, warp(10_000)));
    s.ingest("trackingStation.bodies", point(0, { bodies: [] }));
    s.ingest("vessel.orbit", point(0, orbit()));
    s.ingest(
      "vessel.orbit",
      point(10_000, orbit({ meanAnomalyAtEpoch: value("rad", 1) })),
    );

    const gap = gapAt(s, "vessel.orbit.meanAnomalyAtEpoch");
    expect(gap).toMatchObject({ carried: true, basis: "kepler-propagation" });
    const phases = magnitudes(gap);
    expect(Math.max(...phases) - Math.min(...phases)).toBeGreaterThan(Math.PI);
  });

  it("withdraws the conic where the patch ends inside the tick", () => {
    const s = store();
    s.ingest("time.warp", point(0, warp(AT_100000X)));
    s.ingest("trackingStation.bodies", point(0, { bodies: [] }));
    s.ingest(
      "vessel.orbit",
      point(0, orbit({ encounter: { transitionUt: value("ut", 5000) } })),
    );
    s.ingest(
      "vessel.orbit",
      point(AT_100000X, orbit({ meanAnomalyAtEpoch: value("rad", 1) })),
    );

    expect(gapAt(s, "vessel.orbit.meanAnomalyAtEpoch")).toEqual({
      carried: false,
    });
  });

  /**
   * Both ends are at apoapsis, well above the air, and the periapsis between
   * them is inside it. Only asking across the span finds that.
   */
  it("withdraws the conic where it dips into air between two samples above it", () => {
    const s = store();
    const period = 2 * Math.PI * Math.sqrt(2_000_000 ** 3 / PLANET_MU);
    const apo = {
      ecc: value("1", 0.5),
      meanAnomalyAtEpoch: value("rad", Math.PI),
    };
    s.ingest("time.warp", point(0, warp(10_000)));
    s.ingest(
      "trackingStation.bodies",
      point(0, {
        bodies: [{ index: 1, radius: 900_000, atmosphere: { depth: 200_000 } }],
      }),
    );
    s.ingest("vessel.orbit", point(0, orbit(apo)));
    s.ingest("vessel.orbit", point(period, orbit(apo)));

    expect(gapAt(s, "vessel.orbit.epoch")).toEqual({ carried: false });
  });

  /**
   * Judged once per pair of samples, not once per frame: a 1x chart holds
   * hundreds of them, and each is a model asked two dozen times.
   */
  it("keeps a judgement across frames while nothing it was judged from moves", () => {
    const s = store();
    s.ingest("time.warp", point(0, warp(1)));
    s.ingest("vessel.dock", point(0, dock(100)));
    s.ingest("vessel.dock", point(1, dock(100.5)));

    expect(gapAt(s, "vessel.dock.distance")).toBe(
      gapAt(s, "vessel.dock.distance"),
    );
  });

  /**
   * An input that lands after the first judgement is asked about again. Here
   * the input is the body roster under an altitude: the altitude is measured
   * from the body's radius, which only the roster publishes, so without it the
   * flight model declines at the sample and makes no claim, the warped span is
   * unclaimed, and a judgement kept from then would say so for as long as the
   * sample stays in the window.
   */
  it("asks again once a declared input arrives", async () => {
    const s = store();
    const flight = (altitude: number) => ({
      altitudeAsl: value("m", altitude),
      atmDensity: 0,
    });
    s.ingest("time.warp", point(0, warp(AT_100000X)));
    s.ingest("vessel.orbit", point(0, orbit()));
    s.ingest("vessel.flight", point(0, flight(1_400_000)));
    s.ingest("vessel.flight", point(AT_100000X, flight(1_400_000 + 1)));
    expect(gapAt(s, "vessel.flight.altitudeAsl")).toEqual({
      carried: false,
      unclaimed: true,
    });

    s.ingest(
      "trackingStation.bodies",
      point(0, { bodies: [{ index: 1, radius: 600_000 }] }),
    );
    // The craft's place across the span is the provider's to say, and it has not answered yet.
    expect(gapAt(s, "vessel.flight.altitudeAsl")).toEqual({ carried: false });
    await providerAnswers();
    expect(gapAt(s, "vessel.flight.altitudeAsl")).toMatchObject({
      carried: true,
    });
  });

  /**
   * A craft sitting on the ground publishes fresh elements every sample, each
   * one a free fall from where it stands. Asked about a span a minute back
   * with the newest elements, the conic puts the craft a kilometre below where
   * it was measured, a path it never took. A model whose inputs moved after
   * the span makes no claim about it.
   */
  it("makes no claim about a past span from inputs published after it", () => {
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

  /**
   * The dock model carries `relativeVelocity` verbatim, which is no claim about
   * the gap, so a warped span across it is unclaimed like any other.
   */
  it("leaves a warped span unclaimed for a field the model copies rather than moves", () => {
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

describe("TimelineStore.gapModel with core's own models and no live run", () => {
  const AT_1000X = 100;
  const RADIUS = 600_000;
  const flight = (altitudeAsl: number) => ({
    altitudeAsl: value("m", altitudeAsl),
    orbitalSpeed: value("m/s", 1300),
  });

  beforeEach(() => {
    clearReckoners();
    registerCoreReckoners();
  });

  /**
   * The model that carries a span declines with any input missing, and a chart
   * drawn alone subscribes nothing but what the store names for its Topic.
   */
  it("names the span model's inputs among the Topics a read subscribes", () => {
    const topics = store().reckonerDepTopics("vessel.flight.altitudeAsl");
    expect(topics).toContain("vessel.orbit");
    expect(topics).toContain("trackingStation.bodies");
  });

  /**
   * A chart of altitude over an orbit at 1000x holds one sample every hundred
   * seconds. Each pair has to come back carried, or the chart breaks its line
   * at every sample and draws them as separate points.
   */
  it("carries on-rails altitude along the orbit across every warp-thinned span", async () => {
    const s = store();
    const elements = orbit({ ecc: value("1", 0.05) });
    s.ingest("time.warp", point(0, warp(AT_1000X)));
    s.ingest(
      "trackingStation.bodies",
      point(0, { bodies: [{ index: 1, radius: RADIUS }] }),
    );
    s.ingest("vessel.orbit", point(0, elements));
    for (let ut = 0; ut <= 2000; ut += AT_1000X) {
      s.ingest("vessel.flight", point(ut, flight(1_300_000)));
    }
    s.beginFrame();
    const samples =
      s.sampleRange<unknown>("vessel.flight.altitudeAsl", 0, 2000) ?? [];
    expect(samples).toHaveLength(21);

    const judge = () =>
      samples
        .slice(1)
        .map((after, i) =>
          s.gapModel("vessel.flight.altitudeAsl", samples[i], after),
        );
    /*
     * The first read asks the provider where the craft was and joins nothing,
     * so the chart draws the samples as dots. The answer moves the store's
     * revision, which is what makes a chart read again, and that read joins.
     */
    const generation = s.dataRevision();
    for (const gap of judge()) expect(gap?.carried).toBe(false);
    await providerAnswers();
    expect(s.dataRevision()).not.toBe(generation);
    const gaps = judge();
    for (const gap of gaps) {
      expect(gap).toMatchObject({
        carried: true,
        basis: "kepler-propagation",
      });
    }
    // The path is the orbit's own: periapsis is at UT 0 and the craft climbs from it.
    const [first, last] = [magnitudes(gaps[0]), magnitudes(gaps[9])];
    expect(first[0]).toBeGreaterThan(2_000_000 * 0.95 - RADIUS - 1);
    expect(last[0]).toBeGreaterThan(first[0]);
  });

  /** With no propagation provider elected, nothing says where the craft was, and the app does not work it out itself. */
  it("carries no on-rails altitude with no propagation provider to ask", async () => {
    setPathSource(undefined);
    const s = store();
    s.ingest("time.warp", point(0, warp(AT_1000X)));
    s.ingest(
      "trackingStation.bodies",
      point(0, { bodies: [{ index: 1, radius: RADIUS }] }),
    );
    s.ingest("vessel.orbit", point(0, orbit()));
    s.ingest("vessel.flight", point(0, flight(1_300_000)));
    s.ingest("vessel.flight", point(AT_1000X, flight(1_300_000)));

    expect(gapAt(s, "vessel.flight.altitudeAsl")).toEqual({ carried: false });
    await providerAnswers();
    expect(gapAt(s, "vessel.flight.altitudeAsl")).toEqual({ carried: false });
  });

  it("carries a docking distance across the one second between samples", () => {
    const s = store();
    s.ingest("time.warp", point(0, warp(1)));
    s.ingest("vessel.dock", point(0, dock(100)));
    s.ingest("vessel.dock", point(1, dock(100.5)));

    expect(gapAt(s, "vessel.dock.distance")).toMatchObject({
      carried: true,
      basis: "linear-dead-reckoning",
    });
  });

  it("carries a target's relative position across the one second between samples", () => {
    const s = store();
    s.ingest("time.warp", point(0, warp(1)));
    s.ingest("vessel.target", point(0, dock(100)));
    s.ingest("vessel.target", point(1, dock(100.5)));

    expect(gapAt(s, "vessel.target.relativePosition")).toMatchObject({
      carried: true,
      basis: "linear-dead-reckoning",
    });
  });
});
