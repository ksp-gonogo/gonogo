import type { PredictionModel } from "@ksp-gonogo/sitrep-sdk";
import { value } from "@ksp-gonogo/sitrep-sdk";
import { describe, expect, it } from "vitest";
import { stockAero } from "./aero/stock";
import { planPilot } from "./pilot/planPilot";
import { simulate } from "./simulate";
import { munCraft } from "./test/fixtures";
import { stockSystem } from "./test/system";
import { keplerPaths } from "./testing/keplerPaths";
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

const fly = (steps: PlanStep[], models: PredictionModel[] = [scrubbed]) => {
  const i: PredictionInput = {
    ...munCraft(),
    system: stockSystem(77_560),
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
