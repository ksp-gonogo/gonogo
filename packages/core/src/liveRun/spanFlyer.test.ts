import { keplerSource } from "@ksp-gonogo/prediction/testing";
import {
  type GapModel,
  type TimelinePoint,
  TimelineStore,
  ViewClock,
} from "@ksp-gonogo/sitrep-client";
import { isValue, Quality, wrapTopicPayload } from "@ksp-gonogo/sitrep-sdk";
import {
  clearReckoners,
  registerCoreReckoners,
} from "@ksp-gonogo/sitrep-sdk/spine";
import { makeMeta } from "@ksp-gonogo/sitrep-sdk/testing";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { editorWire } from "../planning/editorFixture";
import { flightWire } from "../planning/flightFixture";
import { kerbolBodies } from "./recording";
import { flySpansOn } from "./spanFlyer";

const UT = 50_000;
const KERBIN_RADIUS = 600_000;
const KERBIN_MU = 3.5316e12;

/**
 * A Kerbin orbit from 100 km at periapsis to 700 km at apoapsis, with the craft
 * at apoapsis at `UT`, so periapsis falls half an orbit later.
 */
const SMA = 1_000_000;
const ECC = 0.3;
const PERIOD = 2 * Math.PI * Math.sqrt(SMA ** 3 / KERBIN_MU);
const PERIAPSIS_UT = UT + PERIOD / 2;
const PERIAPSIS_ALTITUDE = SMA * (1 - ECC) - KERBIN_RADIUS;

const craft = () =>
  flightWire(editorWire("editor-two-stage"), kerbolBodies() as never, UT, {
    node: false,
  });

function point(topic: string, validAt: number, wire: unknown) {
  return {
    validAt,
    payload:
      wire === null ? null : wrapTopicPayload(topic as never, wire as never),
    meta: makeMeta({
      validAt,
      deliveredAt: validAt,
      source: "vessel:fixture",
      quality: Quality.OnRails,
    }),
    epoch: 0,
  } as TimelinePoint<unknown>;
}

/** A store holding the craft as it stood at `UT`, less any Topic named in `leaving`, with any in `over` heard instead. */
function storeOf(
  leaving: readonly string[] = [],
  over: Readonly<Record<string, unknown>> = {},
) {
  const s = new TimelineStore(
    new ViewClock({
      nowWall: () => 0,
      warpRate: () => 1,
      delaySeconds: () => 0,
    }),
  );
  s.setTransportConnected(false);
  const wire = craft();
  const heard: Record<string, unknown> = {
    "time.warp": {
      warpRate: 1000,
      observationQuantumUt: 1000,
      sampleIntervalUt: 1,
    },
    "trackingStation.bodies": kerbolBodies(),
    "vessel.parts": wire["vessel.parts"],
    "vessel.flightModel": wire["vessel.flightModel"],
    "vessel.structure": wire["vessel.structure"],
    "vessel.identity": wire["vessel.identity"],
    "vessel.control": {
      sas: false,
      throttle: 0,
      flyByWire: false,
      pitch: 0,
      yaw: 0,
      roll: 0,
    },
    "vessel.attitude": { heading: 90, pitch: 0, roll: 0 },
    "system.uplink.pending": { pending: [] },
    "dv.stages": [{ stage: 0, burnTime: 60 }],
    "vessel.target": null,
    "vessel.orbit": {
      ...wire["vessel.orbit"],
      sma: SMA,
      ecc: ECC,
      meanAnomalyAtEpoch: Math.PI,
    },
  };
  for (const [topic, payload] of Object.entries({ ...heard, ...over }))
    if (!leaving.includes(topic)) s.ingest(topic, point(topic, UT, payload));
  return s;
}

/** The judgement on a span of `key` from `from` to `to`, read until the engine has answered. */
async function carried(
  s: TimelineStore,
  key: string,
  from: number,
  to: number,
): Promise<GapModel | undefined> {
  const judge = () => {
    s.beginFrame();
    const [before, after] = s.sampleRange<unknown>(key, from, to) ?? [];
    if (!before || !after) throw new Error("the span needs both samples");
    return s.gapModel(key, before, after);
  };
  expect(judge()).toEqual({ carried: false });
  let answer: GapModel | undefined;
  await vi.waitFor(
    () => {
      answer = judge();
      expect(answer?.carried).toBe(true);
    },
    { timeout: 5000 },
  );
  return answer;
}

/** The judgement on a span of `vessel.flight.altitudeAsl` from `from` to `to`, read until the engine has answered. */
function spanOf(
  s: TimelineStore,
  from: number,
  to: number,
): Promise<GapModel | undefined> {
  /* Sea level is the ground here, so the height above it is the height above the ground. */
  const altitude = (at: number) => ({
    latitude: 0,
    longitude: 0,
    altitudeAsl: at,
    altitudeAslCentreOfMass: at,
    altitudeTerrain: at,
    orbitalSpeed: 0,
  });
  s.ingest("vessel.flight", point("vessel.flight", from, altitude(700_000)));
  s.ingest("vessel.flight", point("vessel.flight", to, altitude(700_000)));
  return carried(s, "vessel.flight.altitudeAsl", from, to);
}

/** Where a craft on the span tests' orbit stands in its orbit's plane at `ut`, from its mean anomaly at `UT`. */
function inPlane(meanAnomalyAtUt: number, ut: number): [number, number] {
  const m = meanAnomalyAtUt + (2 * Math.PI * (ut - UT)) / PERIOD;
  let e = m;
  for (let i = 0; i < 50; i++)
    e -= (e - ECC * Math.sin(e) - m) / (1 - ECC * Math.cos(e));
  return [
    SMA * (Math.cos(e) - ECC),
    SMA * Math.sqrt(1 - ECC ** 2) * Math.sin(e),
  ];
}

/** The target's mean anomaly at `UT`: a little behind the craft on the same orbit. */
const TARGET_ANOMALY = Math.PI - 0.4;

const rangeAt = (ut: number) => {
  const [cx, cy] = inPlane(Math.PI, ut);
  const [tx, ty] = inPlane(TARGET_ANOMALY, ut);
  return Math.hypot(tx - cx, ty - cy);
};

/** The craft's target as the game reads it, on the craft's own orbit with a mean anomaly of `TARGET_ANOMALY`. */
function targetOf(wire: ReturnType<typeof craft>, at: number) {
  const [cx, cy] = inPlane(Math.PI, at);
  const [tx, ty] = inPlane(TARGET_ANOMALY, at);
  const v = (n: number) => ({ x: n, y: 0, z: 0 });
  return {
    name: "Target",
    kind: 0,
    vesselId: "target-1",
    bodyIndex: null,
    relativePosition: null,
    relativeVelocity: null,
    orbitRelativePosition: { x: tx - cx, y: ty - cy, z: 0 },
    orbitRelativeVelocity: v(0),
    orbit: {
      ...wire["vessel.orbit"],
      sma: SMA,
      ecc: ECC,
      meanAnomalyAtEpoch: TARGET_ANOMALY,
    },
  };
}

const magnitudes = (gap: GapModel | undefined) =>
  gap?.carried ? gap.v.map((v) => (isValue(v) ? v.magnitude : Number.NaN)) : [];

let unset: () => void;

beforeEach(() => {
  clearReckoners();
  registerCoreReckoners();
  unset = flySpansOn(keplerSource);
});

afterEach(() => unset());

describe("a span of the craft's height above the ground", () => {
  /** Ground a thousand metres up everywhere, counting the calls made for it. */
  const plateau = () => {
    let calls = 0;
    const source = {
      label: "terrain",
      heights: async (
        _body: string,
        points: readonly { latitude: number; longitude: number }[],
      ) => {
        calls += 1;
        return points.map(() => 1_000);
      },
    };
    return { source, calls: () => calls };
  };

  /** The judgement on a span of `vessel.flight.altitudeTerrain` across periapsis, once the span's run has landed. */
  const acrossPeriapsis = async () => {
    const from = PERIAPSIS_UT - 100;
    const to = PERIAPSIS_UT + 100;
    const s = storeOf();
    const gap = await spanOf(s, from, to);
    expect(gap?.carried).toBe(true);
    s.beginFrame();
    const [before, after] =
      s.sampleRange<unknown>("vessel.flight.altitudeTerrain", from, to) ?? [];
    if (!before || !after) throw new Error("the span needs both samples");
    return s.gapModel("vessel.flight.altitudeTerrain", before, after);
  };

  it("is drawn on the run's height less the ground the game gives under its track", async () => {
    unset();
    const ground = plateau();
    unset = flySpansOn(keplerSource, undefined, ground.source);
    const gap = await acrossPeriapsis();
    expect(gap).toMatchObject({ carried: true, basis: "live-run" });
    const path = magnitudes(gap);
    /* The run passes periapsis in the middle of the span, a thousand metres of ground under it. */
    expect(Math.min(...path)).toBeGreaterThan(PERIAPSIS_ALTITUDE - 1_000 - 50);
    expect(Math.min(...path)).toBeLessThan(PERIAPSIS_ALTITUDE - 1_000 + 500);
    expect(ground.calls()).toBe(1);
  });

  it("reads the ground at the places the run itself passes over on an inclined orbit", async () => {
    unset();
    /* Ground that rises with latitude and turns with longitude, so a track over the wrong place reads the wrong height. */
    const heightAt = (latitude: number, longitude: number) =>
      100 * latitude + 500 * Math.cos((longitude * Math.PI) / 180);
    unset = flySpansOn(keplerSource, undefined, {
      label: "terrain",
      heights: async (_body, points) =>
        points.map((p) => heightAt(p.latitude, p.longitude)),
    });
    const from = PERIAPSIS_UT - 100;
    const to = PERIAPSIS_UT + 100;
    const s = storeOf([], {
      "vessel.orbit": {
        ...craft()["vessel.orbit"],
        sma: SMA,
        ecc: ECC,
        meanAnomalyAtEpoch: Math.PI,
        inc: 60,
        argPe: 40,
      },
    });
    await spanOf(s, from, to);
    s.beginFrame();
    const read = (field: string) => {
      const key = `vessel.flight.${field}`;
      const [before, after] = s.sampleRange<unknown>(key, from, to) ?? [];
      if (!before || !after) throw new Error("the span needs both samples");
      return magnitudes(s.gapModel(key, before, after));
    };
    const latitude = read("latitude");
    const longitude = read("longitude");
    const sea = read("altitudeAsl");
    const ground = read("altitudeTerrain");
    expect(ground.length).toBeGreaterThan(10);
    expect(Math.max(...latitude) - Math.min(...latitude)).toBeGreaterThan(5);
    for (let n = 0; n < ground.length; n++)
      expect(
        Math.abs(sea[n] - ground[n] - heightAt(latitude[n], longitude[n])),
      ).toBeLessThan(5);
  });

  it("is not carried where nothing gives the ground", async () => {
    expect(await acrossPeriapsis()).toEqual({ carried: false });
  });
});

describe("a span between two recorded samples", () => {
  it("is drawn on the path the engine flies across periapsis, not the chord between its ends", async () => {
    const from = PERIAPSIS_UT - 600;
    const to = PERIAPSIS_UT + 600;
    const gap = await spanOf(storeOf(), from, to);
    expect(gap).toMatchObject({ carried: true, basis: "live-run" });
    if (!gap?.carried) return;
    const path = magnitudes(gap);
    expect(path).toHaveLength(gap.t.length);
    const lowest = Math.min(...path);
    /* Both ends read 700 km, so a chord would stay there; the run dips to periapsis between them. */
    expect(lowest).toBeCloseTo(PERIAPSIS_ALTITUDE, -4);
    const atLowest = gap.t[path.indexOf(lowest)];
    expect(Math.abs(atLowest - PERIAPSIS_UT)).toBeLessThan(
      (to - from) / gap.t.length,
    );
  });

  it("holding more than one orbit carries the lowest and highest the value reaches, in place of a band", async () => {
    const gap = await spanOf(storeOf(), UT, UT + 3.5 * PERIOD);
    if (!gap?.carried) throw new Error("the span was not carried");
    const { swing } = gap;
    if (!swing || !isValue(swing.lo) || !isValue(swing.hi))
      throw new Error("the span carried no swing");
    expect(swing.lo.magnitude).toBeCloseTo(PERIAPSIS_ALTITUDE, -3);
    expect(swing.hi.magnitude).toBeCloseTo(SMA * (1 + ECC) - KERBIN_RADIUS, -3);
    expect(gap.band).toBeUndefined();
  });

  describe("on one orbit on rails", () => {
    let flights = 0;
    const flyCounted = () => {
      unset();
      unset = flySpansOn(keplerSource, (flyer) => (ask) => {
        flights++;
        return flyer(ask);
      });
    };
    beforeEach(() => {
      flights = 0;
      flyCounted();
    });
    const KEY = "vessel.flight.altitudeAsl";
    const withSamples = (at: readonly number[]) => {
      const s = storeOf();
      for (const t of at)
        s.ingest(
          "vessel.flight",
          point("vessel.flight", t, { altitudeAsl: 1 }),
        );
      return s;
    };
    const judged = (s: TimelineStore, from: number, to: number) => {
      const [before, after] = s.sampleRange<unknown>(KEY, from, to) ?? [];
      if (!before || !after) throw new Error("the span needs both samples");
      return s.gapModel(KEY, before, after);
    };
    const ends = [UT + 200, UT + 1400, UT + 2600, UT + 3800];
    const spans = ends.slice(1).map((to, i) => [ends[i], to] as const);
    const flownTogether = async () => {
      const together = withSamples(ends);
      const readAll = () => {
        together.beginFrame();
        return spans.map(([from, to]) => judged(together, from, to));
      };
      readAll();
      let grouped: (GapModel | undefined)[] = [];
      await vi.waitFor(() => {
        grouped = readAll();
        for (const gap of grouped) expect(gap?.carried).toBe(true);
      });
      return grouped;
    };

    it("are flown as one run, which answers each as flying it alone does", async () => {
      const grouped = await flownTogether();
      expect(flights).toBe(1);
      for (const [i, [from, to]] of spans.entries()) {
        /* A flyer set afresh holds nothing, so the span is flown alone. */
        flyCounted();
        const alone = await carried(withSamples([from, to]), KEY, from, to);
        expect(magnitudes(grouped[i])).toEqual(magnitudes(alone));
      }
      expect(flights).toBe(1 + spans.length);
    });

    it("answer a later span from the run already flown past them, with no flight of its own", async () => {
      await flownTogether();
      const from = UT + 3800;
      const to = UT + 5000;
      const later = withSamples([from, to]);
      later.beginFrame();
      expect(judged(later, from, to)?.carried).toBe(true);
      expect(flights).toBe(1);
    });
  });

  it("within one orbit carries no swing", async () => {
    const gap = await spanOf(storeOf(), UT, UT + 0.9 * PERIOD);
    if (!gap?.carried) throw new Error("the span was not carried");
    expect(gap.swing).toBeUndefined();
  });

  it("carries a band that opens at nothing and grows to what the run missed the closing sample by", async () => {
    const gap = await spanOf(storeOf(), UT + 200, UT + 1400);
    if (!gap?.carried) throw new Error("the span was not carried");
    const band = gap.band ?? [];
    expect(band).toHaveLength(gap.t.length);
    expect(band[0]).toBeLessThan(band.at(-1) ?? 0);
    for (let i = 1; i < band.length; i++)
      expect(band[i]).toBeGreaterThanOrEqual(band[i - 1]);
  });

  it("is a gap where the craft as it stood when the span opened is not known", async () => {
    const s = storeOf(["vessel.parts"]);
    const from = UT + 200;
    const to = UT + 1400;
    s.ingest("vessel.flight", point("vessel.flight", from, { altitudeAsl: 1 }));
    s.ingest("vessel.flight", point("vessel.flight", to, { altitudeAsl: 1 }));
    const judge = () => {
      s.beginFrame();
      const [before, after] =
        s.sampleRange<unknown>("vessel.flight.altitudeAsl", from, to) ?? [];
      if (!before || !after) throw new Error("the span needs both samples");
      return s.gapModel("vessel.flight.altitudeAsl", before, after);
    };
    expect(judge()).toEqual({ carried: false });
    const asked = s.dataRevision();
    await vi.waitFor(() => expect(s.dataRevision()).not.toBe(asked));
    expect(judge()).toEqual({ carried: false });
  });

  it("of the target's place is drawn on the range the two orbits keep, not the chord between its ends", async () => {
    const s = storeOf();
    const wire = craft();
    const from = UT + 200;
    const to = UT + 1400;
    for (const at of [from, to])
      s.ingest("vessel.target", point("vessel.target", at, targetOf(wire, at)));
    const gap = await carried(
      s,
      "vessel.target.orbitRelativePosition",
      from,
      to,
    );
    expect(gap).toMatchObject({ carried: true, basis: "live-run" });
    if (!gap?.carried) return;
    gap.t.forEach((at, i) => {
      const v = gap.v[i];
      const axes =
        typeof v === "object" && v !== null && "x" in v && "y" in v && "z" in v
          ? [v.x, v.y, v.z].filter(isValue)
          : [];
      expect(axes).toHaveLength(3);
      const range = Math.hypot(...axes.map((axis) => axis.magnitude));
      /* The run is read between its own samples, which costs it about a hundred metres on a range of hundreds of kilometres. */
      expect(Math.abs(range - rangeAt(at))).toBeLessThan(5);
    });
    /* The chord between the two readings misses the middle of the span by tens of kilometres. */
    const mid = (from + to) / 2;
    const chord = (rangeAt(from) + rangeAt(to)) / 2;
    expect(Math.abs(chord - rangeAt(mid))).toBeGreaterThan(10_000);
  });

  it("of the docking distance is drawn on how far the line between the two craft moves, not the chord between its ends", async () => {
    const holding = {
      sas: true,
      sasMode: 0,
      throttle: 0,
      flyByWire: false,
      pitch: 0,
      yaw: 0,
      roll: 0,
      translationX: 0,
      translationY: 0,
      translationZ: 0,
    };
    const s = storeOf([], { "vessel.control": holding });
    const wire = craft();
    const from = UT + 200;
    const to = UT + 1400;
    const axis = (x: number, y: number, z: number) => ({ x, y, z });
    /* The scene axes stand still above the height they turn with Kerbin below, so the run states the target in them. */
    const target = (at: number) => ({
      ...targetOf(wire, at),
      sceneTurn: 0.4,
      sceneTurnsBelow: 70_000,
    });
    /* Each reading puts the target at the own port, so the distance drawn is how far the line between the two has moved since the span opened. */
    const dock = {
      relativePosition: axis(0, 0, 0),
      relativeVelocity: axis(0, 0, 0),
      distance: 0,
      ownPortRight: axis(1, 0, 0),
      ownPortUp: axis(0, 1, 0),
      ownPortForward: axis(0, 0, 1),
      targetLoaded: true,
      targetSasOn: true,
      targetSasMode: 0,
      targetTranslating: false,
    };
    for (const at of [from, to]) {
      s.ingest("vessel.control", point("vessel.control", at, holding));
      s.ingest("vessel.target", point("vessel.target", at, target(at)));
      s.ingest("vessel.dock", point("vessel.dock", at, dock));
    }
    const gap = await carried(s, "vessel.dock.distance", from, to);
    expect(gap).toMatchObject({ carried: true, basis: "live-run" });
    if (!gap?.carried) return;
    const line = (at: number) => {
      const [cx, cy] = inPlane(Math.PI, at);
      const [tx, ty] = inPlane(TARGET_ANOMALY, at);
      return [tx - cx, ty - cy];
    };
    const [x0, y0] = line(from);
    const moved = (at: number) => {
      const [x, y] = line(at);
      return Math.hypot(x - x0, y - y0);
    };
    const drawn = magnitudes(gap);
    gap.t.forEach((at, i) => {
      expect(Math.abs(drawn[i] - moved(at))).toBeLessThan(5);
    });
  });
});
