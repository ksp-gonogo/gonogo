import { describe, expect, it } from "vitest";
import { stepSpans } from "./planningRun";

const steps = [
  { id: "a", kind: "launch" },
  { id: "b", kind: "wait-time" },
  { id: "c", kind: "scansat.scan-altimetry-low" },
  { id: "d", kind: "wait-time" },
];
const run = (
  flown: { stepId: string; covered?: boolean; reachedAt?: number }[],
) => ({
  steps: flown.map((s) => ({ covered: true, ...s })),
});

describe("the stretch each step covers", () => {
  it("runs each step from the moment the one before it was met to the moment it was met", () => {
    expect(
      stepSpans(
        steps,
        run([
          { stepId: "a", reachedAt: 100 },
          { stepId: "b", reachedAt: 4_000 },
          { stepId: "c", reachedAt: 5_000 },
          { stepId: "d", reachedAt: 6_000 },
        ]),
        1_000,
        7_000,
      ),
    ).toEqual([
      { id: "a", kind: "launch", fromUt: 1_000, toUt: 1_100 },
      { id: "b", kind: "wait-time", fromUt: 1_100, toUt: 5_000 },
      {
        id: "c",
        kind: "scansat.scan-altimetry-low",
        fromUt: 5_000,
        toUt: 6_000,
      },
      { id: "d", kind: "wait-time", fromUt: 6_000, toUt: 7_000 },
    ]);
  });

  it("ends the step the run was still in at the end of the run, and leaves out the steps after it", () => {
    expect(
      stepSpans(
        steps,
        run([
          { stepId: "a", reachedAt: 100 },
          { stepId: "b", reachedAt: 400 },
          { stepId: "c" },
          { stepId: "d" },
        ]),
        0,
        900,
      ),
    ).toEqual([
      { id: "a", kind: "launch", fromUt: 0, toUt: 100 },
      { id: "b", kind: "wait-time", fromUt: 100, toUt: 400 },
      { id: "c", kind: "scansat.scan-altimetry-low", fromUt: 400, toUt: 900 },
    ]);
  });

  it("skips a step the model cannot fly without moving the start of the next", () => {
    expect(
      stepSpans(
        steps.slice(0, 2),
        run([
          { stepId: "a", covered: false },
          { stepId: "b", reachedAt: 50 },
        ]),
        0,
        100,
      ),
    ).toEqual([{ id: "b", kind: "wait-time", fromUt: 0, toUt: 50 }]);
  });
});
