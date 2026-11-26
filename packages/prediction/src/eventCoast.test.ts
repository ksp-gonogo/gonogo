import type { PredictionModel } from "@ksp-gonogo/sitrep-sdk";
import { value } from "@ksp-gonogo/sitrep-sdk";
import { describe, expect, it } from "vitest";
import { stockAero } from "./aero/stock";
import { planPilot } from "./pilot/planPilot";
import { simulate } from "./simulate";
import { munCraft } from "./test/fixtures";
import { stockSystem } from "./test/system";
import { conicPlaces, keplerPaths } from "./testing/keplerPaths";
import type { PlanStep, PredictionInput } from "./types";

const PROBE = "236635546";
const CHARGE = "Charge";
const WASTE = "Waste";

/**
 * A craft whose charge feeds a scrubber that keeps its waste air from building
 * up, with the crew lost half an hour after the waste passes its threshold.
 * The charge is drawn at 2 a second, plus the scrubber's share: it needs 0.02
 * waste a second to run flat out and the crew makes 0.01, so it runs at half
 * and draws 0.05 a second of charge.
 */
const scrubbed: PredictionModel = {
  id: "test.scrubbed",
  stores: [
    { resource: CHARGE, capacity: 1_000, amount: 1_000 },
    { resource: WASTE, capacity: 2_100, amount: 0 },
    { resource: "Oxygen", capacity: 1_000_000, amount: 1_000_000 },
  ],
  resources: [{ partId: PROBE, resource: CHARGE, perSecond: -2 }],
  processes: [
    {
      partId: PROBE,
      inputs: { Oxygen: 0.01 },
      outputs: { [WASTE]: 0.01 },
      dumps: [WASTE],
    },
    {
      partId: PROBE,
      inputs: { [CHARGE]: 0.1, [WASTE]: 0.02 },
      outputs: { CarbonDioxide: 0.02 },
      dumps: ["CarbonDioxide"],
    },
  ],
  conditions: [
    {
      id: "dry",
      resource: CHARGE,
      atOrBelow: 0,
      effects: [],
      mark: "Out of power",
    },
    {
      id: "poisoned",
      resource: WASTE,
      atOrAbove: 42,
      atOrBelow: 2_100,
      effects: [],
      followedBy: { afterSeconds: 1_800, mark: "Crew lost", tone: "no-go" },
    },
  ],
};

const fly = (
  steps: PlanStep[],
  models: PredictionModel[] = [scrubbed],
  system: PredictionInput["system"] = stockSystem(77_560),
) => {
  const i: PredictionInput = {
    ...munCraft(),
    system,
    plan: { steps },
    models,
  };
  return simulate(i, {
    paths: keplerPaths,
    aero: stockAero,
    pilot: planPilot(i.body, i.system),
  });
};

const waits = (seconds: number): PlanStep[] => [
  { id: "w", kind: "wait-time", inputs: { duration: value("s", seconds) } },
];

describe("the models carried on past the end of a flight", () => {
  it("goes from event to event: the charge runs out, the scrubber stops, the waste builds, the crew is lost", async () => {
    const run = await fly(waits(100));
    const at = (text: string) => run.events.find((e) => e.text === text);
    const dry = 1_000 / 2.05;
    expect(at("Out of power")?.t).toBeCloseTo(dry, 3);
    /* The waste stays at nothing while the scrubber runs, then builds at 0.01 a second to 42. */
    expect(at("Crew lost")?.t).toBeCloseTo(dry + 4_200 + 1_800, 2);
    expect(run.events.some((e) => e.projected)).toBe(false);
    expect(run.coast?.end).toBe("failed");
    expect(run.coast?.to).toBeCloseTo(dry + 6_000, 3);
  }, 30_000);

  it("says nothing lasts or fails where nothing is left to change", async () => {
    const lasting: PredictionModel = {
      id: "test.lasting",
      stores: [{ resource: CHARGE, capacity: 1_000, amount: 1_000 }],
      resources: [{ partId: PROBE, resource: CHARGE, perSecond: 0.5 }],
      conditions: [
        {
          id: "dry",
          resource: CHARGE,
          atOrBelow: 0,
          effects: [],
          mark: "Out of power",
        },
      ],
    };
    const run = await fly(waits(100), [lasting]);
    expect(run.events.some((e) => e.text === "Out of power")).toBe(false);
    expect(run.coast?.end).toBe("steady");
  }, 30_000);
});

describe("a wait with only resource processes", () => {
  it("is flown as the coast: eleven hours take well under a second", async () => {
    const started = performance.now();
    const run = await fly(waits(40_000));
    const took = performance.now() - started;
    const reached = new Map(run.steps.map((s) => [s.stepId, s.reachedAt]));
    expect(reached.get("w")).toBeCloseTo(40_000, 0);
    expect(run.events.find((e) => e.text === "Out of power")?.t).toBeCloseTo(
      1_000 / 2.05,
      3,
    );
    expect(took).toBeLessThan(1_000);
    expect(run.samples.length).toBeLessThan(2_000);
  }, 30_000);

  it("is refused with a reason when its duration cannot be read, never waited out as no time", async () => {
    const run = await fly([
      { id: "w", kind: "wait-time", inputs: { duration: 40_000 as never } },
    ]);
    expect(run.error).toBe("A wait step has no duration to wait for.");
    /* A refused flight is not carried on: no coast, so no crew lost from it. */
    expect(run.coast?.end).toBe("none");
    expect(run.events.some((e) => e.text === "Crew lost")).toBe(false);
    expect(
      new Map(run.steps.map((s) => [s.stepId, s.reachedAt])).get("w"),
    ).toBeUndefined();
  }, 30_000);
});

describe("a coast against the provider's tables of the bodies", () => {
  /* The tables reach about 4,000 s past the start. */
  const short = () => {
    const base = stockSystem(77_560);
    return { ...base, ephemeris: conicPlaces(base, [], 4_000) };
  };

  it("goes on past the reach when no rate follows the place or the sun, to the failure 6,500 s out", async () => {
    const run = await fly(waits(100), [scrubbed], short());
    expect(run.events.find((e) => e.text === "Crew lost")?.t).toBeCloseTo(
      1_000 / 2.05 + 6_000,
      2,
    );
    expect(run.coast?.end).toBe("failed");
    expect(run.coast?.to).toBeGreaterThan(5_000);
  }, 30_000);

  it("leaves what follows the sun not known from the reach, and carries on with what does not", async () => {
    const mixed: PredictionModel = {
      id: "test.mixed",
      stores: [
        { resource: CHARGE, capacity: 1e9, amount: 1e9 },
        { resource: WASTE, capacity: 1e9, amount: 0 },
      ],
      resources: [
        {
          partId: PROBE,
          resource: CHARGE,
          perSecond: -0.5,
          when: { kind: "sunlit" },
        },
        { partId: PROBE, resource: WASTE, perSecond: 0.01 },
      ],
      conditions: [
        {
          id: "dry",
          resource: CHARGE,
          atOrBelow: 0,
          effects: [],
          mark: "Out of power",
        },
        {
          id: "high",
          resource: WASTE,
          atOrAbove: 60,
          atOrBelow: 1e9,
          effects: [],
          mark: "Waste high",
        },
      ],
    };
    const run = await fly(waits(100), [mixed], short());
    /* The reach is about 4,000 s; the waste, which needs no light, passes its threshold at 6,000 s. */
    expect(run.events.find((e) => e.text === "Waste high")?.t).toBeCloseTo(
      6_000,
      1,
    );
    const lost = run.unknown?.find((u) => u.resource === CHARGE);
    expect(lost).toBeDefined();
    expect(lost?.from).toBeGreaterThan(100);
    expect(lost?.from).toBeLessThan(5_000);
    expect(run.unknown?.some((u) => u.resource === WASTE)).toBeFalsy();
    expect(run.coast?.end).toBe("steady");
  }, 30_000);

  it("says it could not go on where nothing follows the sun that can be left", async () => {
    const gated: PredictionModel = {
      id: "test.gated",
      stores: [{ resource: CHARGE, capacity: 1e9, amount: 1e9 }],
      resources: [
        {
          partId: PROBE,
          resource: CHARGE,
          perSecond: -0.5,
          when: { kind: "sunlit" },
        },
      ],
    };
    const run = await fly(waits(100), [gated], short());
    expect(run.unknown?.some((u) => u.resource === CHARGE)).toBe(true);
    expect(run.coast?.end).toBe("steady");
  }, 30_000);
});

describe("what a step's result rests on", () => {
  const DATA = "Data";
  /* A sensor whose state is not known, recording into a store of its own that nothing else reads. */
  const sensor = (draws: boolean): PredictionModel => ({
    id: "test.sensor",
    stores: [
      { resource: CHARGE, capacity: 1e9, amount: 1e9 },
      { resource: DATA, capacity: 10, label: "Sensor data" },
    ],
    switches: [{ id: "sensor", partId: PROBE, label: "Sensor" }],
    processes: [
      {
        partId: PROBE,
        inputs: draws ? { [CHARGE]: 0.1 } : {},
        outputs: { [DATA]: 1 },
        switch: "sensor",
      },
    ],
    conditions: [
      {
        id: "dry",
        resource: CHARGE,
        atOrBelow: 0,
        effects: ["no-control"],
        mark: "Out of power",
      },
    ],
  });

  it("leaves a step known where only a store nothing reads is not known, and keeps the store in the run's list", async () => {
    const run = await fly(waits(100), [sensor(false)]);
    expect(run.unknown?.map((u) => u.resource)).toEqual([DATA]);
    expect(run.events.map((e) => e.text)).toContain("Sensor data not known");
    expect(run.steps[0].unknown).toBeUndefined();
    expect(run.steps[0].restsOn).toBeUndefined();
  }, 30_000);

  it("rests a step on the charge a condition watches, and not on the store beside it", async () => {
    const run = await fly(waits(100), [sensor(true)]);
    expect(run.unknown?.map((u) => u.resource).sort()).toEqual([CHARGE, DATA]);
    expect(run.steps[0].unknown).toBe(true);
    expect(run.steps[0].restsOn).toEqual([CHARGE]);
  }, 30_000);
});
