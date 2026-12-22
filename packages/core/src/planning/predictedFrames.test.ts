// @vitest-environment node

import {
  type PlanStep,
  type PredictionInput,
  predict,
} from "@ksp-gonogo/prediction";
import { conicPlaces, keplerSource } from "@ksp-gonogo/prediction/testing";
import {
  PropagationHorizonKind,
  Situation,
  type SystemBodies,
  TrajectoryKind,
  value,
  wrapTopicPayload,
} from "@ksp-gonogo/sitrep-sdk";
import { describe, expect, it } from "vitest";
import { predictionInput, systemOf } from "./editorAdapter";
import { editorReadings } from "./editorFixture";
import { marksOf } from "./planningRun";
import { planningFrames } from "./predictedFrames";

const steps: PlanStep[] = [
  {
    id: "up",
    kind: "launch",
    inputs: { heading: value("°", 90), clearAltitude: value("m", 10_000) },
  },
  {
    id: "orbit",
    kind: "reach-orbit",
    inputs: { body: "Kerbin", periapsis: value("m", 80_000) },
  },
];

interface Frame {
  topic: string;
  payload: {
    parentBodyIndex?: number | null;
    referenceBodyIndex?: number | null;
    situation?: number;
    parts?: Array<{
      id: string;
      resources?: Record<string, { amount: number }>;
      moduleStates?: { type: string; state: string }[];
    }>;
    currentStage?: number;
    angleOfAttack?: number;
    resources?: Record<string, { current: number }>;
  };
  meta: { validAt: number };
}

/* The bodies as Planning hands them to a flight: with the provider's table of where they are, here the stand-in's. */
const placedSystem = () => {
  const system = systemOf(BODIES, 1_000);
  return { ...system, ephemeris: conicPlaces(system) };
};

describe("a predicted flight as Topic frames", () => {
  it("drops a stage's parts from vessel.parts when it fires, and drains the tanks as the model does", async () => {
    const { craft, parts, physics, launch, body } =
      editorReadings("editor-two-stage");
    const input = predictionInput(craft, parts, physics, launch, body, steps);
    if (typeof input === "string") throw new Error(input);
    const prediction = await predict(input, {
      paths: keplerSource,
      batches: 0,
    });
    if (!prediction) throw new Error("cancelled");
    const run = prediction.runs[prediction.centre];
    const frames: Frame[] = planningFrames({
      baseUt: 1_000,
      craft,
      parts,
      body: { name: "Kerbin", index: 1, atmosphereDepth: 70_000 },
      run,
      steps,
    }).frames.map((f) => JSON.parse(f));

    const partFrames = frames.filter((f) => f.topic === "vessel.parts");
    const staged = run.stages[1];
    const before = partFrames.filter((f) => f.meta.validAt < 1_000 + staged.t);
    const after = partFrames.filter((f) => f.meta.validAt >= 1_000 + staged.t);
    expect(before.every((f) => f.payload.parts?.length === 25)).toBe(true);
    /* The decoupler takes the lower tank, its engine and twelve fins: fifteen parts. */
    expect(after.length).toBeGreaterThan(0);
    expect(after.every((f) => f.payload.parts?.length === 10)).toBe(true);
    /* The first frame after the stage fires arrives with it, not seconds later. */
    expect(after[0].meta.validAt - (1_000 + staged.t)).toBeLessThan(0.6);

    const lowerTank = (f: Frame) =>
      f.payload.parts?.find((p) => (p.resources?.LiquidFuel?.amount ?? 0) > 100)
        ?.resources?.LiquidFuel?.amount;
    expect(lowerTank(before[0])).toBe(180);
    const fuel = (f: Frame) =>
      (f.payload.parts ?? []).reduce(
        (sum, p) => sum + (p.resources?.LiquidFuel?.amount ?? 0),
        0,
      );
    expect(fuel(before[before.length - 1])).toBeLessThan(fuel(before[0]) / 2);
    expect(fuel(after[after.length - 1])).toBeCloseTo(0, 3);

    /* The simulation's own angle of attack rides on vessel.attitude, sample for sample. */
    const attitude = frames.filter((f) => f.topic === "vessel.attitude");
    expect(attitude.length).toBeGreaterThan(0);
    for (const f of attitude) {
      const sample = run.samples.find(
        (s) => Math.abs(1_000 + s.t - f.meta.validAt) < 1e-6,
      );
      expect(f.payload.angleOfAttack).toBe(sample?.attitude.angleOfAttack);
    }
  });

  it("carries the game's display name of a resource in vessel.resources where it is given", async () => {
    const { craft, parts, physics, launch, body } =
      editorReadings("editor-two-stage");
    const input = predictionInput(craft, parts, physics, launch, body, steps);
    if (typeof input === "string") throw new Error(input);
    const prediction = await predict(input, { batches: 0 });
    if (!prediction) throw new Error("cancelled");
    const frames = planningFrames({
      baseUt: 1_000,
      craft,
      parts,
      body: { name: "Kerbin", index: 1, atmosphereDepth: 70_000 },
      run: prediction.runs[prediction.centre],
      steps,
      resourceNames: { LiquidFuel: "Combustible líquido" },
    }).frames.map((f) => JSON.parse(f));
    const held = frames.find((f) => f.topic === "vessel.resources");
    expect(held.payload.resources.LiquidFuel?.displayName).toBe(
      "Combustible líquido",
    );
    expect(held.payload.resources.Oxidizer?.displayName).toBeUndefined();
  }, 60_000);

  it("says the situation KSP would of a path that leaves its body or dips into another body's air", async () => {
    const { craft, parts, physics, launch, body } =
      editorReadings("editor-two-stage");
    const input = predictionInput(craft, parts, physics, launch, body, steps);
    if (typeof input === "string") throw new Error(input);
    const prediction = await predict(input, {
      paths: keplerSource,
      batches: 0,
    });
    if (!prediction) throw new Error("cancelled");
    const run = prediction.runs[prediction.centre];
    const last = run.samples[run.samples.length - 1];
    const at = (
      t: number,
      where: string,
      orbit: { sma: number; ecc: number; periapsis: number },
    ) => ({
      ...last,
      t: last.t + t,
      body: where,
      flight: { ...last.flight, atmDensity: 0 },
      orbit: { ...last.orbit, ...orbit },
    });
    const situations = planningFrames({
      baseUt: 1_000,
      craft,
      parts,
      body: { name: "Kerbin", index: 1, atmosphereDepth: 70_000 },
      bodies: [
        { name: "Kerbin", index: 1, atmosphereDepth: 70_000 },
        { name: "Duna", index: 6, atmosphereDepth: 50_000 },
        { name: "Eve", index: 5 },
      ],
      run: {
        ...run,
        samples: [
          at(10, "Kerbin", { sma: -2e7, ecc: 1.2, periapsis: 100_000 }),
          at(20, "Duna", { sma: 4e5, ecc: 0.3, periapsis: 20_000 }),
          at(30, "Eve", { sma: 1.2e6, ecc: 0.3, periapsis: 20_000 }),
        ],
      },
      steps,
    })
      .frames.map((f): Frame => JSON.parse(f))
      .filter((f) => f.topic === "vessel.identity")
      .map((f) => f.payload.situation);
    expect(situations.slice(-3)).toEqual([
      Situation.Escaping,
      Situation.SubOrbital,
      Situation.Unknown,
    ]);
  }, 60_000);

  it.each([
    ["with no step to fly", [], [Situation.PreLaunch]],
    [
      "until its launch moves it",
      steps,
      [Situation.PreLaunch, Situation.Flying],
    ],
  ])(
    "keeps a craft waiting on the pad before launch %s",
    async (_how, flown, opening) => {
      const { craft, parts, physics, launch, body } =
        editorReadings("editor-two-stage");
      const input = predictionInput(craft, parts, physics, launch, body, flown);
      if (typeof input === "string") throw new Error(input);
      const prediction = await predict(input, {
        paths: keplerSource,
        batches: 0,
      });
      if (!prediction) throw new Error("cancelled");
      const situations = planningFrames({
        baseUt: 1_000,
        craft,
        parts,
        body: { name: "Kerbin", index: 1, atmosphereDepth: 70_000 },
        run: prediction.runs[prediction.centre],
        steps: flown,
        flying: {
          vesselId: "v1",
          launchUt: null,
          situation: Situation.PreLaunch,
          nodes: [],
          planner: null,
        },
      })
        .frames.map((f): Frame => JSON.parse(f))
        .filter((f) => f.topic === "vessel.identity")
        .map((f) => f.payload.situation);
      expect(situations.slice(0, opening.length)).toEqual(opening);
    },
    60_000,
  );

  it("opens the craft's parachutes in vessel.parts as the flight opens them", async () => {
    const { craft, parts, physics, launch, body } = editorReadings();
    const input = predictionInput(craft, parts, physics, launch, body, [
      steps[0],
    ]);
    if (typeof input === "string") throw new Error(input);
    const prediction = await predict(input, {
      paths: keplerSource,
      batches: 0,
    });
    if (!prediction) throw new Error("cancelled");
    const run = prediction.runs[prediction.centre];
    const opened = run.parachutes?.[0];
    if (!opened) throw new Error("the flight opened no parachute");
    const chutes = planningFrames({
      baseUt: 1_000,
      craft,
      parts,
      body: { name: "Kerbin", index: 1, atmosphereDepth: 70_000 },
      run,
      steps: [steps[0]],
    })
      .frames.map((f): Frame => JSON.parse(f))
      .filter((f) => f.topic === "vessel.parts" && f.meta.validAt > 1_000)
      .map((f) => ({
        t: f.meta.validAt - 1_000,
        state: f.payload.parts
          ?.find((p) => p.id === opened.partId)
          ?.moduleStates?.find((m) => m.type === "parachute")?.state,
      }));
    /* This flight fires the parachute's stage where it already opens, so it is never seen armed. */
    expect([...new Set(chutes.map((c) => c.state))]).toEqual([
      "stowed",
      "extended",
    ]);
    const out = chutes.find((c) => c.state === "extended");
    expect(Math.abs((out?.t ?? 0) - opened.t)).toBeLessThan(0.6);
  }, 60_000);

  it("leaves every stage still to fire on the pad, and fires the first at launch", async () => {
    const { craft, parts, physics, launch, body } =
      editorReadings("editor-two-stage");
    const input = predictionInput(craft, parts, physics, launch, body, steps);
    if (typeof input === "string") throw new Error(input);
    const prediction = await predict(input, {
      paths: keplerSource,
      batches: 0,
    });
    if (!prediction) throw new Error("cancelled");
    const stages = planningFrames({
      baseUt: 1_000,
      craft,
      parts,
      body: { name: "Kerbin", index: 1, atmosphereDepth: 70_000 },
      run: prediction.runs[prediction.centre],
      steps,
    })
      .frames.map((f): Frame => JSON.parse(f))
      .filter((f) => f.topic === "vessel.structure")
      .map((f) => f.payload.currentStage);
    /* The craft's stages are numbered 1 and 0, and the game's counter stands one above the next to fire. */
    expect(stages.slice(0, 2)).toEqual([2, 1]);
    expect(stages.at(-1)).toBe(0);
  }, 60_000);

  it("leaves the reference body out of vessel.orbit while it is not known, as the contract has no null for it", async () => {
    const { craft, parts, physics, launch, body } =
      editorReadings("editor-two-stage");
    const input = predictionInput(craft, parts, physics, launch, body, steps);
    if (typeof input === "string") throw new Error(input);
    const prediction = await predict(input, {
      paths: keplerSource,
      batches: 0,
    });
    if (!prediction) throw new Error("cancelled");
    const orbits = planningFrames({
      baseUt: 1_000,
      craft,
      parts,
      run: prediction.runs[prediction.centre],
      steps,
    })
      .frames.map((f): Frame => JSON.parse(f))
      .filter((f) => f.topic === "vessel.orbit");
    expect(orbits.length).toBeGreaterThan(0);
    expect(orbits.some((f) => "referenceBodyIndex" in f.payload)).toBe(false);
  }, 60_000);

  it("states the node of each orbit on the game's axes where the run's axes are turned from them", async () => {
    const { craft, parts, physics, launch, body } =
      editorReadings("editor-two-stage");
    const input = predictionInput(craft, parts, physics, launch, body, steps);
    if (typeof input === "string") throw new Error(input);
    const prediction = await predict(input, {
      paths: keplerSource,
      batches: 0,
    });
    if (!prediction) throw new Error("cancelled");
    const run = prediction.runs[prediction.centre];
    const lans = (axesTurn?: number) =>
      planningFrames({
        baseUt: 1_000,
        craft,
        parts,
        body: { name: "Kerbin", index: 1, atmosphereDepth: 70_000 },
        ...(axesTurn === undefined ? {} : { axesTurn }),
        run,
        steps,
      })
        .frames.map((f): { topic: string; payload: { lan: number } } =>
          JSON.parse(f),
        )
        .filter((f) => f.topic === "vessel.orbit")
        .map((f) => f.payload.lan);
    const plain = lans();
    const turned = lans(90);
    expect(turned).toHaveLength(plain.length);
    for (const [i, lan] of turned.entries()) {
      const apart = (((lan - plain[i]) % 360) + 360) % 360;
      expect(apart).toBeCloseTo(90, 6);
    }
  }, 60_000);

  it("gives each moment's orbit the time its elements were taken at, and says they are a conic", async () => {
    const { craft, parts, physics, launch, body } =
      editorReadings("editor-two-stage");
    const input = predictionInput(craft, parts, physics, launch, body, steps);
    if (typeof input === "string") throw new Error(input);
    const prediction = await predict(input, {
      paths: keplerSource,
      batches: 0,
    });
    if (!prediction) throw new Error("cancelled");
    const run = prediction.runs[prediction.centre];
    const orbits = planningFrames({
      baseUt: 1_000,
      craft,
      parts,
      body: { name: "Kerbin", index: 1, atmosphereDepth: 70_000 },
      run,
      steps,
    })
      .frames.map(
        (
          f,
        ): {
          topic: string;
          payload: Record<string, unknown>;
          meta: { validAt: number };
        } => JSON.parse(f),
      )
      .filter((f) => f.topic === "vessel.orbit");

    expect(orbits).toHaveLength(run.samples.length);
    for (const [i, frame] of orbits.entries()) {
      expect(frame.payload.epoch).toBe(frame.meta.validAt);
      expect(frame.payload.meanAnomalyAtEpoch).toBe(
        run.samples[i].orbit.meanAnomalyAtEpoch,
      );
      expect(frame.payload.horizon).toEqual({
        kind: PropagationHorizonKind.Unbounded,
        trajectoryKind: TrajectoryKind.Analytic,
      });
      expect(frame.payload.patches).toEqual([]);
    }
  });
});

/** Kerbin and the Mun as a stock game lists them in `trackingStation.bodies`. */
const BODIES = wrapTopicPayload<SystemBodies>("trackingStation.bodies", {
  bodies: [
    {
      name: "Kerbin",
      index: 1,
      parentIndex: 0,
      radius: 600_000,
      gravParameter: 3_531_600_000_000,
      sphereOfInfluence: 84_159_286.47963049,
      atmosphere: { depth: 70_000 },
      rotationPeriod: 21_549.425183089825,
      initialRotation: 90,
      orbit: {
        sma: 13_599_840_256,
        ecc: 0,
        inc: 0,
        lan: 0,
        argPe: 0,
        meanAnomalyAtEpoch: 3.14000010490417,
        epoch: 0,
      },
      horizon: { kind: 1, trajectoryKind: 1, untilUt: null },
    },
    {
      name: "Mun",
      index: 2,
      parentIndex: 1,
      radius: 200_000,
      gravParameter: 65_138_397_520.78069,
      sphereOfInfluence: 2_429_559.1165647474,
      atmosphere: null,
      rotationPeriod: 138_984.37657447575,
      initialRotation: 230,
      orbit: {
        sma: 12_000_000,
        ecc: 0,
        inc: 0,
        lan: 0,
        argPe: 0,
        meanAnomalyAtEpoch: 1.70000004768372,
        epoch: 0,
      },
      horizon: { kind: 1, trajectoryKind: 1, untilUt: null },
    },
  ],
} as never);

/** The input with the upper tank's propellant made six times, the lower's three, and the lower engine's thrust doubled: a craft with the Δv to reach the Mun. */
function toTheMun(input: PredictionInput): PredictionInput {
  const by: Record<string, number> = {
    fuelTankSmallFlat: 6,
    "fuelTank.long": 3,
  };
  return {
    ...input,
    craft: {
      ...input.craft,
      parts: input.craft.parts.map((p) => ({
        ...p,
        resources: p.resources.map((r) => ({
          ...r,
          amount: r.amount * (by[p.name] ?? 1),
          maxAmount: r.maxAmount * (by[p.name] ?? 1),
        })),
        engine:
          p.engine && p.name === "liquidEngine2.v2"
            ? { ...p.engine, maxThrust: p.engine.maxThrust * 2 }
            : p.engine,
      })),
    },
  };
}

describe("a predicted transfer as Topic frames", () => {
  it("lists the game's bodies by name, with each parent named and every figure as a bare number", () => {
    const system = systemOf(BODIES, 500);
    expect(system.ut).toBe(500);
    expect(system.bodies.map((b) => [b.name, b.parent])).toEqual([
      ["Kerbin", undefined],
      ["Mun", "Kerbin"],
    ]);
    expect(system.bodies[1]).toMatchObject({
      radius: 200_000,
      soi: 2_429_559.1165647474,
      initialRotation: 230,
      orbit: { sma: 12_000_000, meanAnomalyAtEpoch: 1.70000004768372 },
    });
  });

  it("moves the craft's parent and reference body to the Mun as it enters the Mun's sphere of influence", async () => {
    const { craft, parts, physics, launch, body } =
      editorReadings("editor-two-stage");
    const plan: PlanStep[] = [
      ...steps,
      {
        id: "mun",
        kind: "transfer",
        inputs: { to: "Mun", arrivalPeriapsis: value("m", 15_000) },
      },
    ];
    const made = predictionInput(craft, parts, physics, launch, body, plan);
    if (typeof made === "string") throw new Error(made);
    const input = { ...toTheMun(made), system: placedSystem() };
    const prediction = await predict(input, {
      paths: keplerSource,
      batches: 0,
    });
    if (!prediction) throw new Error("cancelled");
    const run = prediction.runs[prediction.centre];
    const entered = run.events.find((e) => e.text === "Enter Mun SOI");
    expect(entered).toBeDefined();
    const frames: Frame[] = planningFrames({
      baseUt: 1_000,
      craft,
      parts,
      body: { name: "Kerbin", index: 1, atmosphereDepth: 70_000 },
      bodies: [
        { name: "Kerbin", index: 1 },
        { name: "Mun", index: 2 },
      ],
      run,
      steps: plan,
    }).frames.map((f) => JSON.parse(f));
    const at = 1_000 + (entered?.t ?? 0);
    const orbits = frames.filter((f) => f.topic === "vessel.orbit");
    expect(
      orbits
        .filter((f) => f.meta.validAt < at)
        .every((f) => f.payload.referenceBodyIndex === 1),
    ).toBe(true);
    const after = orbits.filter((f) => f.meta.validAt >= at);
    expect(after.length).toBeGreaterThan(0);
    expect(after.every((f) => f.payload.referenceBodyIndex === 2)).toBe(true);
    const identities = frames.filter((f) => f.topic === "vessel.identity");
    const last = identities[identities.length - 1];
    expect(last.payload.parentBodyIndex).toBe(2);
    /* The craft passes the Mun on a path that does not close about it. */
    expect(last.payload.situation).toBe(Situation.Escaping);
    expect(last.meta.validAt).toBeCloseTo(at, 6);
  }, 30_000);

  it("says the craft is landed on the Mun from the moment a flight that met its landing came down", async () => {
    const { craft, parts, physics, launch, body } =
      editorReadings("editor-two-stage");
    const plan: PlanStep[] = [
      ...steps,
      {
        id: "mun",
        kind: "transfer",
        inputs: { to: "Mun", arrivalPeriapsis: value("m", 15_000) },
      },
      {
        id: "capture",
        kind: "reach-orbit",
        inputs: { body: "Mun", periapsis: value("m", 10_000) },
      },
      { id: "land", kind: "land", inputs: { on: "Mun" } },
    ];
    const made = predictionInput(craft, parts, physics, launch, body, plan);
    if (typeof made === "string") throw new Error(made);
    const input = { ...toTheMun(made), system: placedSystem() };
    const prediction = await predict(input, {
      paths: keplerSource,
      batches: 0,
    });
    if (!prediction) throw new Error("cancelled");
    const run = prediction.runs[prediction.centre];
    expect(run.outcome).toMatchObject({ kind: "impact", body: "Mun" });
    const framesFor = (flown: PlanStep[]): Frame[] =>
      planningFrames({
        baseUt: 1_000,
        craft,
        parts,
        body: { name: "Kerbin", index: 1, atmosphereDepth: 70_000 },
        bodies: [
          { name: "Kerbin", index: 1 },
          { name: "Mun", index: 2 },
        ],
        run,
        steps: flown,
      })
        .frames.map((f): Frame => JSON.parse(f))
        .filter((f) => f.topic === "vessel.identity");
    const last = framesFor(plan).at(-1);
    expect(last?.payload.situation).toBe(Situation.Landed);
    expect(last?.payload.parentBodyIndex).toBe(2);
    expect(last?.meta.validAt).toBe(1_000 + run.outcome.t);
    /* The same flight under a plan with no step to land is not called landed: coming down is all the model says of it. */
    const unplanned = framesFor(plan.slice(0, -1)).at(-1);
    expect(unplanned?.payload.situation).not.toBe(Situation.Landed);
  }, 60_000);
});

describe("a long coast as Topic frames", () => {
  it("is given a bounded number of frames however long it runs, keeping every burn and stage", async () => {
    const { craft, parts, physics, launch, body } =
      editorReadings("editor-two-stage");
    const days = (n: number) => [
      ...steps,
      {
        id: "wait",
        kind: "wait",
        inputs: { duration: value("s", n * 86_400) },
      },
    ];
    const framesOf = async (n: number) => {
      const made = predictionInput(
        craft,
        parts,
        physics,
        launch,
        body,
        days(n),
      );
      if (typeof made === "string") throw new Error(made);
      const input = { ...toTheMun(made), system: placedSystem() };
      const prediction = await predict(input, {
        paths: keplerSource,
        batches: 0,
      });
      if (!prediction) throw new Error("cancelled");
      const run = prediction.runs[prediction.centre];
      const untouched = structuredClone(run);
      const framed = planningFrames({
        baseUt: 1_000,
        craft,
        parts,
        body: { name: "Kerbin", index: 1, atmosphereDepth: 70_000 },
        run,
        steps: days(n),
      }).frames;
      return {
        run,
        untouched,
        made: framed,
        frames: framed.map((f): Frame => JSON.parse(f)),
      };
    };
    const short = await framesOf(1);
    const long = await framesOf(3);
    expect(long.run.steps.at(-1)?.reachedAt).toBeGreaterThan(3 * 86_400);
    const bytes = (made: readonly string[]) =>
      made.reduce((n, f) => n + f.length, 0);
    /* Three days of coast cost no more than one, give or take the ascent. */
    expect(long.made.length).toBeLessThan(short.made.length * 1.2);
    expect(bytes(long.made)).toBeLessThan(bytes(short.made) * 1.2);

    /* The Timeline's marks and the planning resources Supplies reads are the run's, which the frames leave as they were. */
    expect(long.run).toEqual(long.untouched);
    expect(marksOf(long.run, 1_000, days(3))).toEqual(
      marksOf(long.untouched, 1_000, days(3)),
    );

    /* The parts are the largest frames by far, and a screen holds them all: however long the coast, they stay within what a flight is allowed of them, give or take a stage firing. */
    const partsBytes = (made: readonly string[]) =>
      bytes(made.filter((f) => f.includes('"topic":"vessel.parts"')));
    expect(partsBytes(long.made)).toBeLessThan(6_500_000);
    expect(partsBytes(short.made)).toBeLessThan(6_500_000);
    /* The parts still follow the flight to its end, and through the ascent as closely as before. */
    const partsAt = long.frames
      .filter((f) => f.topic === "vessel.parts")
      .map((f) => f.meta.validAt - 1_000);
    const burning = long.run.samples.filter(
      (s) => s.propulsion.currentThrust > 0,
    );
    const burnout = burning[burning.length - 1].t;
    expect(partsAt.filter((t) => t > 0 && t <= burnout).length).toBeGreaterThan(
      burnout / 10,
    );
    expect(partsAt[partsAt.length - 1]).toBeGreaterThan(2.9 * 86_400);

    const at = (f: Frame) => f.meta.validAt - 1_000;
    const flight = long.frames.filter((f) => f.topic === "vessel.flight");
    /* Every event of the flight still has a frame at or just after it. */
    for (const e of long.run.events) {
      const next = long.run.samples.find((x) => x.t >= e.t);
      if (next)
        expect(flight.some((f) => Math.abs(at(f) - next.t) < 1e-6)).toBe(true);
    }
    /* Every sample with the engines lit is still a frame. */
    const lit = long.run.samples.filter((s) => s.propulsion.currentThrust > 0);
    expect(lit.length).toBeGreaterThan(0);
    for (const s of lit)
      expect(flight.some((f) => Math.abs(at(f) - s.t) < 1e-6)).toBe(true);
    /* The frames run to the end of the flight, with no gap on the coast longer than a fraction of an orbit. */
    expect(at(flight[flight.length - 1])).toBeCloseTo(
      long.run.samples[long.run.samples.length - 1].t,
      6,
    );
    const gaps = flight.slice(1).map((f, i) => at(f) - at(flight[i]));
    expect(Math.max(...gaps)).toBeLessThan(200);
    /* The first parts frame after a stage fires still arrives with it. */
    const staged = long.run.stages[1];
    const partsAfter = long.frames.filter(
      (f) => f.topic === "vessel.parts" && at(f) >= staged.t,
    );
    expect(at(partsAfter[0]) - staged.t).toBeLessThan(0.6);
  }, 120_000);

  it("sends the first turn of a coast closely enough to draw it, however long the run", async () => {
    const { craft, parts, physics, launch, body } =
      editorReadings("editor-two-stage");
    const plan: PlanStep[] = [
      ...steps,
      { id: "wait", kind: "wait", inputs: { duration: value("s", 86_400) } },
    ];
    const made = predictionInput(craft, parts, physics, launch, body, plan);
    if (typeof made === "string") throw new Error(made);
    const prediction = await predict(
      { ...toTheMun(made), system: placedSystem() },
      { paths: keplerSource, batches: 0 },
    );
    if (!prediction) throw new Error("cancelled");
    const flown = prediction.runs[prediction.centre];
    const last = flown.samples[flown.samples.length - 1];
    /* The same flight ending 200 days on, so its coasts are sent an orbit and more apart. */
    const run = {
      ...flown,
      samples: [...flown.samples, { ...last, t: 200 * 86_400 }],
    };
    const sentAt = planningFrames({
      baseUt: 1_000,
      craft,
      parts,
      body: { name: "Kerbin", index: 1, atmosphereDepth: 70_000 },
      run,
      steps: plan,
    })
      .frames.map((f): Frame => JSON.parse(f))
      .filter((f) => f.topic === "vessel.orbit")
      .map((f) => f.meta.validAt - 1_000);
    const lit = run.samples.filter((s) => s.propulsion.currentThrust > 0);
    const burnout = lit[lit.length - 1].t;
    const period = 2 * Math.PI * Math.sqrt(last.orbit.sma ** 3 / 3.5316e12);
    const turn = sentAt
      .filter((t) => t >= burnout && t <= burnout + 1.2 * period)
      .slice(0, 20);
    const placeAt = (t: number) => {
      const s = run.samples.find((x) => Math.abs(x.t - t) < 1e-6);
      if (!s) throw new Error(`nothing flown at ${t}`);
      return s.state.position;
    };
    const turned = turn.slice(1).map((t, i) => {
      const [a, b] = [placeAt(turn[i]), placeAt(t)];
      const cos =
        (a[0] * b[0] + a[1] * b[1] + a[2] * b[2]) /
        (Math.hypot(...a) * Math.hypot(...b));
      return (Math.acos(Math.min(1, cos)) * 180) / Math.PI;
    });
    expect(turned.length).toBeGreaterThan(8);
    expect(Math.max(...turned)).toBeLessThan(40);
    /* The turn is sent whole, so the ring drawn from it closes. */
    expect(turned.reduce((sum, t) => sum + t, 0)).toBeGreaterThanOrEqual(360);
    /* Later turns are the same ring, and stay as thin as the length of the run makes them. */
    const later = sentAt.filter((t) => t > burnout + 2 * period && t <= last.t);
    const thinnest = (200 * 86_400) / 4_000;
    expect(later.length).toBeLessThanOrEqual(last.t / thinnest);
  }, 60_000);

  it("sends every sample of a flight that ends in orbit within minutes", async () => {
    const { craft, parts, physics, launch, body } =
      editorReadings("editor-two-stage");
    const made = predictionInput(craft, parts, physics, launch, body, steps);
    if (typeof made === "string") throw new Error(made);
    const prediction = await predict(
      { ...toTheMun(made), system: placedSystem() },
      { paths: keplerSource, batches: 0 },
    );
    if (!prediction) throw new Error("cancelled");
    const run = prediction.runs[prediction.centre];
    expect(run.outcome.kind).toBe("orbit");
    const frames: Frame[] = planningFrames({
      baseUt: 1_000,
      craft,
      parts,
      body: { name: "Kerbin", index: 1, atmosphereDepth: 70_000 },
      run,
      steps,
    }).frames.map((f) => JSON.parse(f));
    const sent = (topic: string) =>
      frames
        .filter((f) => f.topic === topic)
        .map((f) => f.meta.validAt - 1_000);
    for (const topic of ["vessel.flight", "vessel.resources"]) {
      const times = sent(topic).slice(0, run.samples.length);
      expect(times.length).toBe(run.samples.length);
      for (const [i, t] of times.entries())
        expect(t).toBeCloseTo(run.samples[i].t, 6);
    }
  }, 60_000);
});

describe("a predicted flight's power as Topic frames", () => {
  it("gives each part's charge flow on its row, and carries the charge on along the orbit past the end of the flight", async () => {
    const { craft, parts, physics, launch, body } =
      editorReadings("editor-two-stage");
    const made = predictionInput(craft, parts, physics, launch, body, steps);
    if (typeof made === "string") throw new Error(made);
    const probe = parts.parts.find((p) => p.name.startsWith("probeCoreOcto"));
    if (!probe) throw new Error("no probe core");
    const input = {
      ...toTheMun(made),
      system: placedSystem(),
      models: [
        {
          id: "test.drain",
          resources: [
            {
              partId: probe.id,
              resource: "ElectricCharge",
              perSecond: -0.05,
            },
          ],
          conditions: [
            {
              id: "flat",
              resource: "ElectricCharge",
              atOrBelow: 0,
              supplyBelow: 1,
              effects: ["no-sas" as const],
              mark: "Out of power",
            },
          ],
        },
      ],
    };
    const prediction = await predict(input, {
      paths: keplerSource,
      batches: 0,
    });
    if (!prediction) throw new Error("cancelled");
    const run = prediction.runs[prediction.centre];
    expect(run.outcome.kind).toBe("orbit");
    const frames: Frame[] = planningFrames({
      baseUt: 1_000,
      craft,
      parts,
      body: { name: "Kerbin", index: 1, atmosphereDepth: 70_000 },
      run,
      steps,
    }).frames.map((f) => JSON.parse(f));

    const flows = frames
      .filter((f) => f.topic === "vessel.parts")
      .map(
        (f) =>
          (
            f.payload.parts?.find((p) => p.id === probe.id)?.resources as
              | Record<string, { flow?: number }>
              | undefined
          )?.ElectricCharge?.flow,
      );
    expect(flows.filter((f) => f === -0.05).length).toBeGreaterThan(0);
    /* The pad's rows are the editor's own, which carry no flow. */
    expect(flows.every((f) => f == null || f === -0.05)).toBe(true);

    const charge = frames
      .filter((f) => f.topic === "vessel.resources")
      .map((f) => ({
        at: f.meta.validAt - 1_000,
        current: f.payload.resources?.ElectricCharge?.current,
      }));
    const last = charge[charge.length - 1];
    /* The flight ends in orbit within minutes; the charge runs on until it is gone, past four thousand seconds. */
    expect(last.at).toBeGreaterThan(
      (run.steps.at(-1)?.reachedAt ?? run.outcome.t) + 3_000,
    );
    expect(last.current).toBe(0);
    expect(charge.every((c, i) => i === 0 || c.at >= charge[i - 1].at)).toBe(
      true,
    );
  }, 60_000);
});

describe("a resource the run does not know", () => {
  it("carries no figure for it: out of vessel.resources, and null with no flow on the parts", async () => {
    const { craft, parts, physics, launch, body } =
      editorReadings("editor-two-stage");
    const made = predictionInput(craft, parts, physics, launch, body, steps);
    if (typeof made === "string") throw new Error(made);
    const probe = parts.parts.find((p) => p.name.startsWith("probeCoreOcto"));
    if (!probe) throw new Error("no probe core");
    const input = {
      ...toTheMun(made),
      system: placedSystem(),
      models: [
        {
          id: "test.unknown-scanner",
          switches: [{ id: "scanner", partId: probe.id, label: "Scanner" }],
          resources: [
            {
              partId: probe.id,
              resource: "ElectricCharge",
              perSecond: -0.05,
              switch: "scanner",
            },
          ],
        },
      ],
    };
    const prediction = await predict(input, {
      batches: 0,
      paths: keplerSource,
    });
    if (!prediction) throw new Error("cancelled");
    const run = prediction.runs[prediction.centre];
    expect(run.unknown?.map((u) => u.resource)).toEqual(["ElectricCharge"]);
    const frames: Frame[] = planningFrames({
      baseUt: 1_000,
      craft,
      parts,
      body: { name: "Kerbin", index: 1, atmosphereDepth: 70_000 },
      run,
      steps,
    }).frames.map((f) => JSON.parse(f));
    const after = frames.filter(
      (f) => f.topic === "vessel.resources" && f.meta.validAt > 1_000,
    );
    expect(after.length).toBeGreaterThan(0);
    expect(
      after.every((f) => f.payload.resources?.ElectricCharge === undefined),
    ).toBe(true);
    const rows = frames
      .filter((f) => f.topic === "vessel.parts" && f.meta.validAt > 1_000)
      .map(
        (f) =>
          f.payload.parts?.find((p) => p.id === probe.id)?.resources as
            | Record<string, { amount?: number | null; flow?: number }>
            | undefined,
      );
    expect(rows.length).toBeGreaterThan(0);
    expect(
      rows.every(
        (r) =>
          r?.ElectricCharge === undefined ||
          (r.ElectricCharge.amount === null && r.ElectricCharge.flow == null),
      ),
    ).toBe(true);
  }, 60_000);
});

describe("a resource the two ends of a model fly part on", () => {
  it("carries no one figure for it once they part, in vessel.resources, though the band is in the run", async () => {
    const { craft, parts, physics, launch, body } =
      editorReadings("editor-two-stage");
    const made = predictionInput(craft, parts, physics, launch, body, steps);
    if (typeof made === "string") throw new Error(made);
    const probe = parts.parts.find((p) => p.name.startsWith("probeCoreOcto"));
    if (!probe) throw new Error("no probe core");
    const draws = (perSecond: number) => ({
      id: "test.ends",
      resources: [
        { partId: probe.id, resource: "ElectricCharge", perSecond: -perSecond },
      ],
    });
    const input = {
      ...toTheMun(made),
      system: placedSystem(),
      models: [
        { ...draws(0.05), bounds: { least: draws(0.04), most: draws(0.06) } },
      ],
    };
    const prediction = await predict(input, {
      batches: 0,
      paths: keplerSource,
    });
    if (!prediction) throw new Error("cancelled");
    const run = prediction.runs[prediction.centre];
    const parted = run.resources?.find(
      (s) => s.amounts.ElectricCharge?.low !== s.amounts.ElectricCharge?.high,
    );
    expect(parted).toBeDefined();
    const frames: Frame[] = planningFrames({
      baseUt: 1_000,
      craft,
      parts,
      body: { name: "Kerbin", index: 1, atmosphereDepth: 70_000 },
      run,
      steps,
    }).frames.map((f) => JSON.parse(f));
    const after = frames.filter(
      (f) =>
        f.topic === "vessel.resources" &&
        f.meta.validAt > 1_000 + (parted?.t ?? 0),
    );
    expect(after.length).toBeGreaterThan(0);
    expect(
      after.every((f) => f.payload.resources?.ElectricCharge === undefined),
    ).toBe(true);
  }, 60_000);
});

describe("the craft a planned flight is about", () => {
  const { craft, parts } = editorReadings("editor-two-stage");
  const activeIn = (frames: readonly string[]) =>
    frames
      .map((f) => JSON.parse(f))
      .filter((f) => f.topic === "ksp.activeVessel")
      .map((f) => f.payload);
  const flying = {
    vesselId: "probe",
    launchUt: null,
    situation: Situation.Orbiting,
    nodes: [],
    planner: null,
  };

  it("is stated as the active one when it is already flying", () => {
    const { frames } = planningFrames({ baseUt: 1_000, craft, parts, flying });
    expect(activeIn(frames)).toEqual([{ vesselId: "probe", name: craft.name }]);
  });

  it("is not stated for the editor's craft, which is no vessel in the game", () => {
    const { frames } = planningFrames({ baseUt: 1_000, craft, parts });
    expect(activeIn(frames)).toEqual([]);
  });

  it("is not stated while its name or id is not known", () => {
    for (const lacking of [
      { craft: { ...craft, name: "" }, flying },
      { craft, flying: { ...flying, vesselId: "" } },
    ]) {
      const { frames } = planningFrames({ baseUt: 1_000, parts, ...lacking });
      expect(activeIn(frames)).toEqual([]);
    }
  });
});

describe("a predicted flight's heating", () => {
  /* The stock figures for every part of the two-stage craft: its heat terms, and the box of each part's drag cube from the game's part database, by the part's title. */
  const HEAT = {
    thermalMassModifier: 1,
    skinThermalMassModifier: 1,
    skinMassPerArea: 1,
    heatConductivity: 0.12,
    skinInternalConductionMult: 1,
    skinSkinConductionMult: 1,
    heatConvectiveConstant: 1,
    emissiveConstant: 0.4,
    absorptiveConstant: 0.4,
    shieldedFromAirstream: false,
    ablator: null,
  };
  const BOXES: Record<string, { center: number[]; size: number[] }> = {
    "Probodobodyne OKTO": { center: [0, 0, 0], size: [0.6866, 0.3848, 0.6866] },
    "CX-4181 Scriptable Control System": {
      center: [0, 0, 0],
      size: [1.207, 0.35, 1.207],
    },
    "FL-T100 Fuel Tank": { center: [0, 0, 0], size: [1.25, 0.68, 1.25] },
    'LV-909 "Terrier" Liquid Fuel Engine': {
      center: [0, -0.4028, 0],
      size: [1.269, 0.83, 1.269],
    },
    "TD-12 Decoupler": { center: [0, 0, 0], size: [1.25, 0.16, 1.25] },
    "FL-T800 Fuel Tank": {
      center: [0, -0.006252, 0],
      size: [1.25, 3.818, 1.25],
    },
    'LV-T45 "Swivel" Liquid Fuel Engine': {
      center: [0, 0.08432, 0],
      size: [1.25, 1.631, 1.25],
    },
    "Z-100 Rechargeable Battery Pack": {
      center: [0, 0.03356, -0.1084],
      size: [0.2752, 0.4126, 0.2883],
    },
  };

  const fly = async (boxed: boolean) => {
    const { craft, parts, physics, launch, body } =
      editorReadings("editor-two-stage");
    const named = new Map(parts.parts.map((p) => [p.id, p.title]));
    const heated = {
      ...physics,
      parts: physics.parts.map((p) => {
        if (!p.dragCube) return p;
        const box = BOXES[named.get(p.id) ?? ""];
        return {
          ...p,
          thermal: HEAT,
          dragCube: boxed && box ? { ...p.dragCube, ...box } : p.dragCube,
        };
      }),
    } as typeof physics;
    if (!launch.atmosphere) throw new Error("the pad has no air");
    const air = {
      ...launch,
      atmosphere: {
        ...launch.atmosphere,
        convectionMultiplier: value("1", 1),
        shockTemperatureMultiplier: value("1", 1),
        reentryHeatScale: value("1", 1),
      },
    };
    const input = predictionInput(craft, parts, heated, air, body, steps);
    if (typeof input === "string") throw new Error(input);
    const bodies: SystemBodies = {
      ...BODIES,
      solarLuminosity: value("W", 1360 * 4 * Math.PI * 13_599_840_256 ** 2),
      spaceTemperature: value("K", 4),
    };
    const system = systemOf(bodies, 1_000);
    const prediction = await predict(
      { ...input, system: { ...system, ephemeris: conicPlaces(system) } },
      { paths: keplerSource, batches: 0 },
    );
    if (!prediction) throw new Error("cancelled");
    return prediction.runs[prediction.centre];
  };

  it("flies the stock craft to orbit with no part overheating", async () => {
    const run = await fly(true);
    expect(run.samples.some((s) => s.thermal)).toBe(true);
    expect(run.events.filter((e) => e.text.endsWith("overheats"))).toEqual([]);
  });

  it("heats no part while a heated part's drag cube has no box", async () => {
    const run = await fly(false);
    expect(run.samples.some((s) => s.thermal)).toBe(false);
  });
});
