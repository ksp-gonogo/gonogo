import { describe, expect, it } from "vitest";
import { planPhases } from "./phases";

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
