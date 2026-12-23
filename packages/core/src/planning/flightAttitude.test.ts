// @vitest-environment node

import { type PlanStep, predict } from "@ksp-gonogo/prediction";
import { conicPlaces, keplerSource } from "@ksp-gonogo/prediction/testing";
import type { VesselAttitude, VesselFlightModel } from "@ksp-gonogo/sitrep-sdk";
import { value, wrapTopicPayload } from "@ksp-gonogo/sitrep-sdk";
import { describe, expect, it } from "vitest";
import { editorWire } from "./editorFixture";
import { flightPredictionInput, startTurn } from "./flightAdapter";
import { flightWire } from "./flightFixture";
import { stockPowerModel } from "./stockPower";

const UT = 50_000;

const bodies = () => ({
  bodies: [
    {
      name: "Sun",
      index: 0,
      parentIndex: null,
      radius: 261_600_000,
      gravParameter: 1.1723327948324905e18,
      rotationPeriod: 432_000,
      initialRotation: 0,
      atmosphere: null,
    },
    {
      name: "Kerbin",
      index: 1,
      parentIndex: 0,
      radius: 600_000,
      gravParameter: 3_531_599_999_999.9995,
      sphereOfInfluence: 84_159_286.47963049,
      rotationPeriod: 21_549.425183089825,
      initialRotation: 90,
      atmosphere: { depth: 70_000 },
      orbit: {
        sma: 13_599_840_256,
        ecc: 0,
        inc: 0,
        lan: 0,
        argPe: 0,
        meanAnomalyAtEpoch: 3.14000010490417,
        epoch: 0,
      },
    },
  ],
});

const isFlightModel = (v: unknown): v is VesselFlightModel =>
  typeof v === "object" && v !== null && "rootPartId" in v;

const isWireParts = (v: unknown): v is { parts: { id: string }[] } =>
  typeof v === "object" && v !== null && "parts" in v && Array.isArray(v.parts);

/** The run of a craft with one fixed panel through a Flight Plan that steers nothing, starting from `attitude` as the game read it. */
const flownFrom = async (pointing: {
  heading: number;
  pitch: number;
  roll: number;
}) => {
  const attitude = wrapTopicPayload<VesselAttitude>("vessel.attitude", {
    ...pointing,
    pitchRootFrame: 0,
    headingRootFrame: 0,
    rollRootFrame: 0,
    meta: { source: "vessel:fixture" },
  });
  const wire = flightWire(
    editorWire("editor-two-stage"),
    bodies() as never,
    UT,
  );
  const flight = wire["vessel.flightModel"];
  const read = wire["vessel.parts"];
  if (!isFlightModel(flight) || !isWireParts(read))
    throw new Error("the flight wire has no parts or flight model");
  const root = flight.parts[0].id;
  const model = {
    ...flight,
    parts: flight.parts.map((p) => ({
      ...p,
      power:
        p.id === root
          ? [
              {
                module: "solarPanel",
                kind: "solarPanel",
                rate: 0.005,
                onByDefault: true,
                demand: "constant",
                panel: {
                  shape: "flat",
                  tracking: false,
                  normal: { x: 0, y: 1, z: 0 },
                  sunCurve: [],
                },
              },
            ]
          : [],
    })),
  } as never as VesselFlightModel;
  /* The craft's batteries hold 10 of the 10 000 they could, so no run fills them. */
  const parts = {
    ...read,
    parts: read.parts.map((p) => ({
      ...p,
      resources:
        p.id === root
          ? { ElectricCharge: { amount: 10, maxAmount: 10_000 } }
          : {},
    })),
  } as never;
  const power = stockPowerModel(parts, model as never, true);
  if (!power) throw new Error("no power model");
  const wait: PlanStep = {
    id: "coast",
    kind: "wait",
    inputs: { until: "game time", ut: value("ut", UT + 3_000) },
  };
  const made = flightPredictionInput(
    {
      orbit: wire["vessel.orbit"] as never,
      parts,
      model,
      stage: 0,
      bodies: bodies() as never,
      attitude,
    },
    UT,
    [wait],
  );
  if (typeof made === "string") throw new Error(made);
  const prediction = await predict(
    {
      ...made.input,
      system: made.input.system && {
        ...made.input.system,
        ephemeris: conicPlaces(made.input.system),
      },
      models: [power],
    },
    { paths: keplerSource, batches: 0 },
  );
  if (!prediction) throw new Error("cancelled");
  return prediction.runs[prediction.centre];
};

/** The most charge a craft with one fixed panel reaches in `run`, which starts with 10 of its 10 000. */
const chargeReached = (run: Awaited<ReturnType<typeof flownFrom>>) =>
  Math.max(
    ...(run.resources ?? []).map((r) => r.amounts.ElectricCharge?.current ?? 0),
  );

describe("a flying craft's parts as the flight model's input", () => {
  it("gives a part's inertia as the game does, and leaves it out where the game gave none", () => {
    const wire = flightWire(
      editorWire("editor-two-stage"),
      bodies() as never,
      UT,
    );
    const flight = wire["vessel.flightModel"];
    const read = wire["vessel.parts"];
    if (!isFlightModel(flight) || !isWireParts(read))
      throw new Error("the flight wire has no parts or flight model");
    const [first, second, ...rest] = flight.parts;
    const tensor = [0.4, 0.2, 0.3, 0.05, 0.06, 0.07];
    const made = flightPredictionInput(
      {
        orbit: wire["vessel.orbit"] as never,
        parts: read as never,
        model: wrapTopicPayload<VesselFlightModel>("vessel.flightModel", {
          ...flight,
          parts: [
            { ...first, inertia: tensor },
            { ...second, inertia: null },
            ...rest,
          ],
        } as never),
        stage: 0,
        bodies: bodies() as never,
      },
      UT,
      [],
    );
    if (typeof made === "string") throw new Error(made);
    const of = (id: string) =>
      made.input.craft.parts.find((p) => p.id === id)?.inertia;
    expect(of(first.id)).toEqual(tensor);
    expect(of(second.id)).toBeUndefined();
  });
});

describe("a Flight Plan in flight starts from the craft's own attitude", () => {
  it("makes less charge from a fixed panel at a roll that shades it than at one that faces the sun", async () => {
    const reached = await Promise.all(
      [0, 90, 180, 270].map(async (roll) =>
        chargeReached(await flownFrom({ heading: 90, pitch: 0, roll })),
      ),
    );
    expect(Math.min(...reached)).toBeLessThan(Math.max(...reached));
  });

  it("keeps pointing where the craft was read through a coast no step steers, rather than along its path", async () => {
    const run = await flownFrom({
      heading: 0,
      pitch: 30,
      roll: 0,
    });
    const early = run.samples.filter((x) => x.t <= 60).at(-1);
    expect(early?.attitude.pitch).toBeCloseTo(30, -1);
    /* A heading of north reads as a few degrees either side of zero. */
    const heading = early?.attitude.heading ?? 90;
    expect(Math.min(heading, 360 - heading)).toBeLessThan(15);
  });
});

describe("how a run starts a craft turning", () => {
  const read = (rates: Record<string, number>) =>
    startTurn(
      wrapTopicPayload<VesselAttitude>("vessel.attitude", {
        heading: 90,
        pitch: 0,
        roll: 0,
        ...rates,
      } as never),
    );

  it("is as the game reads it, with the roll the other way round", () => {
    expect(read({ pitchRate: 0.01, yawRate: -0.02, rollRate: 0.03 })).toEqual({
      pitch: 0.01,
      yaw: -0.02,
      roll: -0.03,
    });
  });

  it("is not stated where the game gives no rates, or not all three", () => {
    expect(startTurn(undefined)).toBeUndefined();
    expect(read({})).toBeUndefined();
    expect(read({ pitchRate: 0.01, yawRate: 0 })).toBeUndefined();
  });
});
