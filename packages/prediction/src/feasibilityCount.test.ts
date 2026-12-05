import { value } from "@ksp-gonogo/sitrep-sdk";
import { predict, RUNS_PER_BATCH } from "./predict";
import { recordedCraft } from "./test/fixtures";
import type { PredictionInput } from "./types";

const input: PredictionInput = {
  ...recordedCraft(),
  plan: {
    steps: [
      {
        id: "up",
        kind: "launch",
        inputs: { heading: value("°", 90), clearAltitude: value("m", 2_000) },
      },
    ],
  },
};

describe("how many runs a step's count is taken over", () => {
  it("is the main run alone, and says so, until a drawn run has flown", async () => {
    const prediction = await predict(input, { batches: 0 });
    expect(prediction?.feasibility[0]?.of).toBe(1);
    expect(prediction?.feasibility[0]).not.toHaveProperty("drawn");
  });

  it("is the drawn runs, without the main run, once they have flown", async () => {
    const prediction = await predict(input, { batches: 1 });
    expect(prediction?.planned).toBe(1 + RUNS_PER_BATCH);
    expect(prediction?.feasibility[0]?.of).toBe(RUNS_PER_BATCH);
    expect(prediction?.feasibility[0]?.drawn).toBe(true);
  });
});

describe("a run cut at the time limit", () => {
  it("says it was cut, and counts the step it never got to as cut", async () => {
    const prediction = await predict(input, { batches: 0, maxTime: 5 });
    expect(prediction?.runs[0]?.outcome).toMatchObject({
      kind: "flying",
      timeCapped: true,
    });
    expect(prediction?.feasibility[0]).toMatchObject({
      met: 0,
      of: 1,
      cut: 1,
    });
  });

  it("does not count a step it reached before it was cut", async () => {
    const prediction = await predict(input, { batches: 0, maxTime: 60 });
    expect(prediction?.feasibility[0]).toMatchObject({ met: 1, of: 1 });
    expect(prediction?.feasibility[0]).not.toHaveProperty("cut");
  });
});
