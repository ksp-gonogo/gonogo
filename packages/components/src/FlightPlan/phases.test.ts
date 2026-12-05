import { describe, expect, it } from "vitest";
import { planPhases, predictionSpan, stepWindow } from "./phases";

const steps = [
  { id: "up", kind: "launch", inputs: {} },
  { id: "orbit", kind: "reach-orbit", inputs: {} },
];

describe("the stretches a prediction spends on a plan's steps", () => {
  it("leaves out a step the run did not reach", () => {
    const phases = planPhases(steps, new Map([["up", undefined]]), 1_000);
    expect(phases).toEqual([]);
  });

  it("gives the step the run was flying when it ended a stretch to the run's end, marked unmet", () => {
    const phases = planPhases(
      steps,
      new Map([["up", undefined]]),
      1_000,
      1_090,
    );
    expect(phases).toEqual([
      expect.objectContaining({
        stepId: "up",
        kind: "launch",
        from: 1_000,
        to: 1_090,
        unmet: true,
      }),
    ]);
  });

  it("starts the unmet step where the step before it was met, and gives no stretch to those after it", () => {
    const three = [...steps, { id: "xfer", kind: "transfer", inputs: {} }];
    const phases = planPhases(three, new Map([["up", 40]]), 1_000, 1_090);
    expect(phases.map((p) => [p.stepId, p.from, p.to, p.unmet])).toEqual([
      ["up", 1_000, 1_040, undefined],
      ["orbit", 1_040, 1_090, true],
    ]);
  });

  it("gives no stretch to an unmet step the run ended before it began", () => {
    const phases = planPhases(steps, new Map([["up", 40]]), 1_000, 1_040);
    expect(phases.map((p) => p.stepId)).toEqual(["up"]);
  });
});

describe("the stretch of game time a step's charts are drawn over", () => {
  const prediction = { from: 1_000, to: 5_000 };

  it("is the step's own stretch with a tenth of its length either side", () => {
    expect(stepWindow({ from: 2_000, to: 3_000 }, prediction)).toEqual({
      from: 1_900,
      to: 3_100,
    });
  });

  it("gives a short step five seconds either side", () => {
    expect(stepWindow({ from: 2_000, to: 2_010 }, prediction)).toEqual({
      from: 1_995,
      to: 2_015,
    });
  });

  it("stops at the start and the end of the prediction", () => {
    expect(stepWindow({ from: 1_000, to: 5_000 }, prediction)).toEqual(
      prediction,
    );
  });

  it("is not held in where the prediction's stretch is not known", () => {
    expect(stepWindow({ from: 1_000, to: 1_100 }, undefined)).toEqual({
      from: 990,
      to: 1_110,
    });
  });
});

describe("the stretch of game time a chart of the prediction is drawn over", () => {
  it("runs from where the prediction began to where its run ends, past the last step met", () => {
    expect(predictionSpan(1_000, 1_600, 1_090)).toEqual({
      from: 1_000,
      to: 1_600,
    });
  });

  it("reaches the last step met where the run is not known to go on past it", () => {
    expect(predictionSpan(1_000, undefined, 1_090)?.to).toBe(1_090);
    expect(predictionSpan(1_000, 1_050, 1_090)?.to).toBe(1_090);
  });

  it("is not known with no run and no step met", () => {
    expect(predictionSpan(1_000, undefined, undefined)).toBeUndefined();
  });
});
