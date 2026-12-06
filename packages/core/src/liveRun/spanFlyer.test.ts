import { predict } from "@ksp-gonogo/prediction";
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
  setSpanFlyer,
} from "@ksp-gonogo/sitrep-sdk/spine";
import { makeMeta } from "@ksp-gonogo/sitrep-sdk/testing";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { editorWire } from "../planning/editorFixture";
import { flightWire } from "../planning/flightFixture";
import { watchModels } from "../planning/planningRun";
import { heldBodyPlaces } from "./bodyPlaces";
import { kerbolBodies } from "./recording";
import { spanFlyerOf } from "./spanFlyer";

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

/** A store holding the craft as it stood at `UT`, less any Topic named in `leaving`. */
function storeOf(leaving: readonly string[] = []) {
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
  for (const [topic, payload] of Object.entries(heard))
    if (!leaving.includes(topic)) s.ingest(topic, point(topic, UT, payload));
  return s;
}

/** The judgement on a span of `vessel.flight.altitudeAsl` from `from` to `to`, read until the engine has answered. */
async function spanOf(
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
  const judge = () => {
    s.beginFrame();
    const [before, after] =
      s.sampleRange<unknown>("vessel.flight.altitudeAsl", from, to) ?? [];
    if (!before || !after) throw new Error("the span needs both samples");
    return s.gapModel("vessel.flight.altitudeAsl", before, after);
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

const magnitudes = (gap: GapModel | undefined) =>
  gap?.carried ? gap.v.map((v) => (isValue(v) ? v.magnitude : Number.NaN)) : [];

let models: ReturnType<typeof watchModels>;
let unset: () => void;

beforeEach(() => {
  clearReckoners();
  registerCoreReckoners();
  models = watchModels(
    () => () => {},
    [],
    () => {},
  );
  models.start();
  unset = setSpanFlyer(
    spanFlyerOf({
      client: {
        predict: async (request) =>
          predict(request.input, {
            paths: request.paths,
            batches: request.batches,
            maxTime: request.maxTime,
          }),
      },
      paths: () => keplerSource,
      models: () => models.build(),
      aeroOf: (aerodynamics) => models.aero(aerodynamics, undefined),
      bodyPlaces: heldBodyPlaces(),
      stopped: () => false,
    }),
  );
});

afterEach(() => {
  unset();
  models.stop();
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
});
