import { value } from "@ksp-gonogo/sitrep-sdk";
import { LiveCraft } from "./liveCraft";
import { predict } from "./predict";
import { recordedCraft } from "./test/fixtures";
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

  it("is absent for a step no run reached, rather than zero", async () => {
    const prediction = await predict(flying(900_000), { batches: 0 });
    const step = prediction?.runs[0]?.steps.find((s) => s.stepId === "up");
    expect(step?.reachedAt).toBeUndefined();
    expect(step).not.toHaveProperty("dvLeft");
    expect(step).not.toHaveProperty("dvUsed");
    expect(prediction?.feasibility[0]).not.toHaveProperty("dvLeft");
  });
});
