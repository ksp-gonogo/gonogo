import { isValue, Quality, setPathSource, value } from "@ksp-gonogo/sitrep-sdk";
import { setLiveRun } from "@ksp-gonogo/sitrep-sdk/spine";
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
   * The game publishes a sample every second while warp is not thinning them.
   * A span that narrow is the chord a chart always drew, and the propagation
   * provider is not asked about it.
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
    const path = gaps.flatMap(magnitudes);
    expect(path.length).toBeGreaterThan(8);
    expect(path[0]).toBeGreaterThan(2_000_000 * 0.95 - RADIUS - 1);
    expect(path.at(-1)).toBeGreaterThan(path[0]);
  });

  /**
   * The game publishes `vessel.orbit` beside every `vessel.flight` sample, so
   * by the time a chart reads a span the newest elements are always later than
   * the sample that opened it. Each span is answered from the elements as they
   * stood when it opened.
   */
  it("carries on-rails altitude where the orbit is published with every sample", async () => {
    const s = store();
    s.ingest("time.warp", point(0, warp(AT_1000X)));
    s.ingest(
      "trackingStation.bodies",
      point(0, { bodies: [{ index: 1, radius: RADIUS }] }),
    );
    for (let ut = 0; ut <= 2000; ut += AT_1000X) {
      s.ingest(
        "vessel.orbit",
        point(ut, orbit({ ecc: value("1", 0.05), trueAnomaly: ut })),
      );
      s.ingest("vessel.flight", point(ut, flight(1_300_000)));
    }
    s.beginFrame();
    const samples =
      s.sampleRange<unknown>("vessel.flight.altitudeAsl", 0, 2000) ?? [];
    const judge = () =>
      samples
        .slice(1)
        .map((after, i) =>
          s.gapModel("vessel.flight.altitudeAsl", samples[i], after),
        );
    judge();
    await providerAnswers();
    const gaps = judge();
    expect(gaps).toHaveLength(20);
    for (const gap of gaps) {
      expect(gap).toMatchObject({
        carried: true,
        basis: "kepler-propagation",
      });
    }
  });

  /**
   * A screen that asks the host for history keeps only the window a reader
   * holds of each Topic. A chart holds its window of `vessel.flight`, and the
   * orbit each span opened on has to be kept as long, or every span older than
   * the newest few loses the elements it is answered from.
   */
  it("carries on-rails altitude across a chart's whole window at 50x", async () => {
    const AT_50X = 5;
    const s = store();
    s.setHistorySource({ request: async () => [] });
    s.holdWindow("vessel.flight.altitudeAsl", 300);
    s.ingest("time.warp", point(0, warp(AT_50X)));
    s.ingest(
      "trackingStation.bodies",
      point(0, { bodies: [{ index: 1, radius: RADIUS }] }),
    );
    for (let ut = 0; ut <= 300; ut += AT_50X) {
      s.ingest(
        "vessel.orbit",
        point(ut, orbit({ ecc: value("1", 0.05), trueAnomaly: ut })),
      );
      s.ingest("vessel.flight", point(ut, flight(1_300_000 + ut)));
    }
    s.beginFrame();
    const samples =
      s.sampleRange<unknown>("vessel.flight.altitudeAsl", 0, 300) ?? [];
    const judge = () =>
      samples
        .slice(1)
        .map((after, i) =>
          s.gapModel("vessel.flight.altitudeAsl", samples[i], after),
        );
    judge();
    await providerAnswers();
    const gaps = judge();
    expect(gaps).toHaveLength(60);
    expect(gaps.filter((gap) => gap?.carried)).toHaveLength(60);
  });

  /**
   * Warp brings a new span ten times a second. Spans that arrive within a
   * quarter of a second of the last call to the provider go to it together.
   */
  it("sends spans that arrive close together to the provider in one call", async () => {
    let calls = 0;
    setPathSource({
      ...pathSourceStandIn,
      paths: (asks) => {
        calls++;
        return pathSourceStandIn.paths(asks);
      },
    });
    const s = store();
    s.ingest("time.warp", point(0, warp(AT_1000X)));
    s.ingest(
      "trackingStation.bodies",
      point(0, { bodies: [{ index: 1, radius: RADIUS }] }),
    );
    const judgeNewest = async (ut: number) => {
      s.ingest(
        "vessel.orbit",
        point(ut, orbit({ ecc: value("1", 0.05), trueAnomaly: ut })),
      );
      s.ingest("vessel.flight", point(ut, flight(1_300_000 + ut)));
      s.beginFrame();
      const samples =
        s.sampleRange<unknown>("vessel.flight.altitudeAsl", 0, ut) ?? [];
      const gaps = samples
        .slice(1)
        .map((after, i) =>
          s.gapModel("vessel.flight.altitudeAsl", samples[i], after),
        );
      await providerAnswers();
      return gaps;
    };
    await judgeNewest(0);
    await judgeNewest(100);
    expect(calls).toBe(1);
    await judgeNewest(200);
    await judgeNewest(300);
    expect(calls).toBe(1);
    await new Promise((done) => setTimeout(done, 300));
    expect(calls).toBe(2);
    const gaps = await judgeNewest(300);
    expect(gaps.filter((gap) => gap?.carried)).toHaveLength(3);
  });

  /** Counts what reaches the provider, and holds each answer back for `answerMs`. */
  const countingProvider = (answerMs = 0) => {
    const seen = { calls: 0, asks: 0, out: 0, mostOut: 0 };
    setPathSource({
      ...pathSourceStandIn,
      paths: async (asks) => {
        seen.calls++;
        seen.asks += asks.length;
        seen.out++;
        seen.mostOut = Math.max(seen.mostOut, seen.out);
        if (answerMs > 0) {
          await new Promise((done) => setTimeout(done, answerMs));
        }
        const answers = await pathSourceStandIn.paths(asks);
        seen.out--;
        return answers;
      },
    });
    return seen;
  };

  /**
   * The same orbit as the game restates it at a keyframe: from a new epoch,
   * with the mean anomaly the craft has reached by then.
   */
  const restated = (epoch: number, ecc = 0.05) =>
    orbit({
      ecc: value("1", ecc),
      epoch: value("ut", epoch),
      meanAnomalyAtEpoch: value(
        "rad",
        (Math.sqrt(PLANET_MU / 2_000_000 ** 3) * epoch) % (2 * Math.PI),
      ),
    });

  const judgeWindow = (s: TimelineStore, newest: number, window: number) => {
    s.beginFrame();
    const samples =
      s.sampleRange<unknown>(
        "vessel.flight.altitudeAsl",
        newest - window,
        newest,
      ) ?? [];
    return samples
      .slice(1)
      .map((after, i) =>
        s.gapModel("vessel.flight.altitudeAsl", samples[i], after),
      );
  };

  /**
   * Ninety real seconds at 50x fill a one-hour chart with seven hundred spans
   * of one orbit. Asked at instants of its own, each span sent for twenty-six
   * places, more than are kept, so the oldest were dropped and sent for again
   * and the app sent the game about two megabytes a second.
   */
  it("sends for an orbit's places once across a long stretch at 50x", async () => {
    const AT_50X = 5;
    const WINDOW = 3600;
    const seen = countingProvider();
    const s = store();
    s.ingest("time.warp", point(0, warp(AT_50X)));
    s.ingest(
      "trackingStation.bodies",
      point(0, { bodies: [{ index: 1, radius: RADIUS }] }),
    );
    for (let ut = 0; ut <= 4500; ut += AT_50X) {
      if (ut % 30 === 0) s.ingest("vessel.orbit", point(ut, restated(ut)));
      s.ingest("vessel.flight", point(ut, flight(1_300_000 + ut)));
      if (ut % 50 === 0) {
        judgeWindow(s, ut, WINDOW);
        await providerAnswers();
      }
    }
    await new Promise((done) => setTimeout(done, 300));
    judgeWindow(s, 4500, WINDOW);
    await new Promise((done) => setTimeout(done, 300));
    const settled = seen.asks;
    const gaps = judgeWindow(s, 4500, WINDOW);
    expect(gaps).toHaveLength(720);
    expect(gaps.filter((gap) => gap?.carried)).toHaveLength(720);
    // One orbit is 9,457 s and is asked at 48 instants, so 4,500 s of it is 23 of them.
    expect(seen.asks).toBeLessThan(60);
    await new Promise((done) => setTimeout(done, 300));
    judgeWindow(s, 4500, WINDOW);
    expect(seen.asks).toBe(settled);
  });

  /**
   * At 100,000x a sample arrives every tenth of a real second and the provider
   * takes longer than that to answer, so a span asked about only once it exists
   * is drawn as two points for as long as warp runs. The path past the newest
   * sample is asked for ahead, and the next span is joined by the read that
   * first sees it.
   */
  it("joins a span at 100,000x in the first read that sees it", async () => {
    countingProvider();
    const s = store();
    s.ingest("time.warp", point(0, warp(AT_100000X)));
    s.ingest(
      "trackingStation.bodies",
      point(0, { bodies: [{ index: 1, radius: RADIUS }] }),
    );
    const sampleAt = (ut: number) => {
      s.ingest("vessel.orbit", point(ut, restated(ut, 0.3)));
      s.ingest("vessel.flight", point(ut, flight(1_300_000 + ut)));
    };
    sampleAt(0);
    sampleAt(AT_100000X);
    judgeWindow(s, AT_100000X, 86_400);
    await new Promise((done) => setTimeout(done, 300));
    judgeWindow(s, AT_100000X, 86_400);
    await new Promise((done) => setTimeout(done, 300));

    for (const ut of [2, 3, 4].map((n) => n * AT_100000X)) {
      sampleAt(ut);
      const newest = judgeWindow(s, ut, 86_400).at(-1);
      expect(newest).toMatchObject({ carried: true });
      // The orbit is 9,457 s round, so each span holds a whole turn of it.
      expect(magnitudes(newest).length).toBeGreaterThan(40);
      const [low, high] = [
        Math.min(...magnitudes(newest)),
        Math.max(...magnitudes(newest)),
      ];
      expect(high - low).toBeGreaterThan(1_000_000);
    }
  });

  /**
   * The live run is flown from readings a moment old and covers a set time
   * past them, so at 100,000x it ends many samples behind the newest one. A
   * span between two recorded samples is answered from the orbit as it was
   * recorded, which the run has no part in.
   */
  it("joins a span at 100,000x that lies past the end of the live run", async () => {
    countingProvider();
    const s = store();
    s.ingest("time.warp", point(0, warp(AT_100000X)));
    s.ingest(
      "trackingStation.bodies",
      point(0, { bodies: [{ index: 1, radius: RADIUS }] }),
    );
    const sampleAt = (ut: number) => {
      s.ingest("vessel.orbit", point(ut, restated(ut, 0.3)));
      s.ingest("vessel.flight", point(ut, flight(1_300_000 + ut)));
    };
    sampleAt(0);
    sampleAt(AT_100000X);
    judgeWindow(s, AT_100000X, 86_400);
    await new Promise((done) => setTimeout(done, 300));
    judgeWindow(s, AT_100000X, 86_400);
    await new Promise((done) => setTimeout(done, 300));

    setLiveRun({
      startUt: 0,
      endUt: AT_100000X / 2,
      endReason: "the run covers no more time than this",
      endsForWantOfTime: true,
      gaps: [],
      stateAt: () => undefined,
      spreadAt: () => undefined,
    });
    try {
      for (const ut of [2, 3, 4].map((n) => n * AT_100000X)) {
        sampleAt(ut);
        const newest = judgeWindow(s, ut, 86_400).at(-1);
        expect(newest).toMatchObject({ carried: true });
      }
    } finally {
      setLiveRun(undefined);
    }
  });

  /**
   * On rails at 100,000x the game states the orbit again with every keyframe
   * and from the epoch it first gave, so nothing in the elements shows the
   * later statement to be a later one.
   */
  it("joins a span at 100,000x where the orbit is stated again from the same epoch", async () => {
    countingProvider();
    const s = store();
    s.ingest("time.warp", point(0, warp(AT_100000X)));
    s.ingest(
      "trackingStation.bodies",
      point(0, { bodies: [{ index: 1, radius: RADIUS }] }),
    );
    const sampleAt = (ut: number) => {
      s.ingest("vessel.orbit", point(ut, restated(0, 0.3)));
      s.ingest("vessel.flight", point(ut, flight(1_300_000 + ut)));
    };
    sampleAt(0);
    sampleAt(AT_100000X);
    judgeWindow(s, AT_100000X, 86_400);
    await new Promise((done) => setTimeout(done, 300));
    judgeWindow(s, AT_100000X, 86_400);
    await new Promise((done) => setTimeout(done, 300));

    for (const ut of [2, 3, 4].map((n) => n * AT_100000X)) {
      sampleAt(ut);
      const newest = judgeWindow(s, ut, 86_400).at(-1);
      expect(newest).toMatchObject({ carried: true });
      expect(magnitudes(newest).length).toBeGreaterThan(40);
    }
  });

  /**
   * The provider answers one call at a time. A call sent while another is out
   * waits behind it, and at warp every later one waits longer.
   */
  it("sends the provider one call at a time", async () => {
    const seen = countingProvider(400);
    const s = store();
    s.ingest("time.warp", point(0, warp(AT_1000X)));
    s.ingest(
      "trackingStation.bodies",
      point(0, { bodies: [{ index: 1, radius: RADIUS }] }),
    );
    for (let ut = 0; ut <= 6000; ut += AT_1000X) {
      s.ingest("vessel.orbit", point(ut, restated(ut, 0.3 + ut / 100_000)));
      s.ingest("vessel.flight", point(ut, flight(1_300_000 + ut)));
      judgeWindow(s, ut, 3600);
      await new Promise((done) => setTimeout(done, 30));
    }
    await new Promise((done) => setTimeout(done, 900));
    expect(seen.calls).toBeGreaterThan(1);
    expect(seen.mostOut).toBe(1);
    const gaps = judgeWindow(s, 6000, 3600);
    expect(gaps.filter((gap) => gap?.carried)).toHaveLength(gaps.length);
  });

  /**
   * An orbit that moves with every sample, as one under another body's pull
   * does, has no path ahead worth asking for: each sample would send for the
   * whole of it again.
   */
  it("asks nothing ahead along an orbit that moves with every sample", async () => {
    const seen = countingProvider();
    const s = store();
    s.ingest("time.warp", point(0, warp(AT_100000X)));
    s.ingest(
      "trackingStation.bodies",
      point(0, { bodies: [{ index: 1, radius: RADIUS }] }),
    );
    for (let n = 0; n <= 8; n++) {
      const ut = n * AT_100000X;
      s.ingest("vessel.orbit", point(ut, restated(ut, 0.3 + n / 1000)));
      s.ingest("vessel.flight", point(ut, flight(1_300_000 + ut)));
      judgeWindow(s, ut, 86_400);
      await new Promise((done) => setTimeout(done, 300));
    }
    // Eight spans of a little over a turn each, at 48 instants a turn, and none past the newest sample.
    expect(seen.asks).toBeLessThan(8 * 60);
    const gaps = judgeWindow(s, 8 * AT_100000X, 86_400);
    expect(gaps.filter((gap) => gap?.carried)).toHaveLength(8);
  });

  /**
   * A craft standing on the ground publishes elements too, the fall it would
   * make with no ground under it. No span of it is carried along that fall.
   */
  it("carries no altitude for a craft standing on the ground", async () => {
    const s = store();
    s.ingest("time.warp", point(0, warp(AT_1000X)));
    s.ingest(
      "trackingStation.bodies",
      point(0, { bodies: [{ index: 1, radius: RADIUS }] }),
    );
    const standing = (altitude: number) => ({
      ...flight(altitude),
      surfaceSpeed: value("m/s", 0),
      verticalSpeed: value("m/s", 0),
    });
    for (let ut = 0; ut <= 200; ut += AT_1000X) {
      s.ingest(
        "vessel.orbit",
        point(ut, orbit({ ecc: value("1", 0.05), trueAnomaly: ut })),
      );
      s.ingest("vessel.flight", point(ut, standing(1_300_000 + ut)));
    }
    s.beginFrame();
    const samples =
      s.sampleRange<unknown>("vessel.flight.altitudeAsl", 0, 200) ?? [];
    const judge = () =>
      s.gapModel("vessel.flight.altitudeAsl", samples[0], samples[1]);
    judge();
    await providerAnswers();
    expect(judge()).toEqual({ carried: false, unclaimed: true });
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
