import { value } from "@ksp-gonogo/sitrep-sdk";
import { stockAero } from "./aero/stock";
import { LiveCraft } from "./liveCraft";
import { planPilot } from "./pilot/planPilot";
import { predict } from "./predict";
import { simulate } from "./simulate";
import { munCraft, recordedCraft } from "./test/fixtures";
import type { PredictionInput } from "./types";

const flying = (clearAltitude: number): PredictionInput => ({
  ...recordedCraft(),
  plan: {
    steps: [
      {
        id: "up",
        kind: "launch",
        inputs: {
          heading: value("°", 90),
          clearAltitude: value("m", clearAltitude),
        },
      },
    ],
  },
});

const padDv = (input: PredictionInput) =>
  new LiveCraft(input.craft)
    .remainingDv(0)
    .reduce((sum, row) => sum + row.dvVac, 0);

describe("the Δv a run has left when it reaches a step", () => {
  it("is read in vacuum at the moment the step is reached, below what the pad held", async () => {
    const input = flying(2_000);
    const prediction = await predict(input, { batches: 0 });
    const step = prediction?.runs[0]?.steps.find((s) => s.stepId === "up");
    expect(step?.reachedAt).toBeDefined();
    expect(step?.dvLeft).toBeGreaterThan(0);
    expect(step?.dvLeft).toBeLessThan(padDv(input));
    expect(prediction?.feasibility[0]?.dvLeft).toEqual({
      median: step?.dvLeft,
      min: step?.dvLeft,
      max: step?.dvLeft,
    });
    expect(step?.dvUsed).toBeCloseTo(padDv(input) - (step?.dvLeft ?? 0), 6);
    expect(prediction?.feasibility[0]?.dvUsed?.median).toBe(step?.dvUsed);
  });

  it("is the same however far apart the run's samples are, for a step reached mid-burn", async () => {
    const input = flying(2_000);
    const leftAt = async (sampleInterval: number) => {
      const run = await simulate(input, {
        aero: stockAero,
        pilot: planPilot(input.body, input.system),
        sampleInterval,
      });
      return run.steps.find((s) => s.stepId === "up")?.dvLeft ?? Number.NaN;
    };
    const everyTick = await leftAt(0.02);
    expect(everyTick).toBeGreaterThan(0);
    for (const apart of [0.5, 3.7]) {
      expect(await leftAt(apart)).toBeCloseTo(everyTick, 6);
    }
  });

  it("is absent for a step no run reached, rather than zero", async () => {
    const prediction = await predict(flying(900_000), { batches: 0 });
    const step = prediction?.runs[0]?.steps.find((s) => s.stepId === "up");
    expect(step?.reachedAt).toBeUndefined();
    expect(step).not.toHaveProperty("dvLeft");
    expect(step).not.toHaveProperty("dvUsed");
    expect(prediction?.feasibility[0]).not.toHaveProperty("dvLeft");
  });
});

describe("the Δv a run has left when a step begins", () => {
  it("is the pad's Δv less the steps before, and the step's own Δv left plus what it used", async () => {
    const input: PredictionInput = {
      ...munCraft(),
      plan: {
        steps: [
          {
            id: "first",
            kind: "launch",
            inputs: {
              heading: value("°", 90),
              clearAltitude: value("m", 10_000),
            },
          },
          {
            id: "second",
            kind: "reach-orbit",
            inputs: { body: "Kerbin", periapsis: value("km", 80) },
          },
        ],
      },
    };
    const prediction = await predict(input, { batches: 0 });
    const [first, second] = prediction?.runs[0]?.steps ?? [];
    expect(second?.reachedAt).toBeDefined();
    expect(prediction?.feasibility[0]?.dvLeftAtStart?.median).toBeCloseTo(
      padDv(input),
      6,
    );
    expect(prediction?.feasibility[1]?.dvLeftAtStart?.median).toBeCloseTo(
      padDv(input) - (first?.dvUsed ?? 0),
      6,
    );
  });

  it("steps down by each step's own cost, and the last step's start less its cost is the figure the heading reads", async () => {
    const input: PredictionInput = {
      ...munCraft(),
      plan: {
        steps: [
          {
            id: "first",
            kind: "launch",
            inputs: {
              heading: value("°", 90),
              clearAltitude: value("m", 10_000),
            },
          },
          {
            id: "second",
            kind: "reach-orbit",
            inputs: { body: "Kerbin", periapsis: value("km", 80) },
          },
        ],
      },
    };
    const prediction = await predict(input, { batches: 0 });
    const [first, second] = prediction?.feasibility ?? [];
    const startFirst = first?.dvLeftAtStart?.median ?? Number.NaN;
    const startSecond = second?.dvLeftAtStart?.median ?? Number.NaN;
    const costFirst = first?.dvUsed?.median ?? Number.NaN;
    const costSecond = second?.dvUsed?.median ?? Number.NaN;
    expect(startFirst).toBeCloseTo(padDv(input), 6);
    expect(startSecond).toBeCloseTo(startFirst - costFirst, 6);
    /* The heading reads the Δv left after the last step, which is what that step began with less what it cost. */
    expect(startSecond - costSecond).toBeCloseTo(
      second?.dvLeft?.median ?? Number.NaN,
      6,
    );
  });

  it("is absent for a step no run reached, rather than zero", async () => {
    const prediction = await predict(flying(900_000), { batches: 0 });
    expect(prediction?.feasibility[0]).not.toHaveProperty("dvLeftAtStart");
  });
});
