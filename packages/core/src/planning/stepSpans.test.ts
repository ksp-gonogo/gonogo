import { describe, expect, it } from "vitest";
import { runStepSpans, stepSpans } from "./planningRun";

const steps = [
  { id: "a", kind: "launch" },
  { id: "b", kind: "wait-time" },
  { id: "c", kind: "survey.scan-altimetry-low" },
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
        kind: "survey.scan-altimetry-low",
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
      { id: "c", kind: "survey.scan-altimetry-low", fromUt: 400, toUt: 900 },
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

describe("the stretch each step covers in one run of several", () => {
  const plan = steps.slice(0, 3);
  const flown = (reached: number | undefined, ends: number) =>
    ({
      outcome: { t: ends },
      steps: [
        { stepId: "a", covered: true, reachedAt: 100 },
        { stepId: "b", covered: true, reachedAt: 200 },
        { stepId: "c", covered: true, reachedAt: reached },
      ],
    }) as never;

  it("ends the step a run fell short in at the run's own end", () => {
    const spans = runStepSpans(plan, flown(undefined, 464), 0);
    expect(spans?.[2]).toMatchObject({ id: "c", fromUt: 200, toUt: 464 });
  });

  it("gives each run its own stretch for the same step", () => {
    const main = runStepSpans(plan, flown(347, 900), 0);
    const short = runStepSpans(plan, flown(undefined, 464), 0);
    expect(main?.[2]?.toUt).toBe(347);
    expect(short?.[2]?.toUt).toBe(464);
  });
});

describe("a run's steps that the flight could not state", () => {
  const plan = steps.slice(0, 3);

  it("marks the stretch of a step the flight was unsure of", () => {
    const run = {
      outcome: { t: 900 },
      steps: [
        { stepId: "a", covered: true, reachedAt: 100 },
        { stepId: "b", covered: true, reachedAt: 200 },
        { stepId: "c", covered: true, reachedAt: 700, unknown: true },
      ],
    } as never;
    const spans = runStepSpans(plan, run, 0);
    expect(spans?.[2]).toMatchObject({ id: "c", unknown: true });
    expect(spans?.[1]?.unknown).toBeUndefined();
  });

  it("states no steps for a run that carries none of the plan's, and none known for a plan with no steps", () => {
    const bare = { outcome: { t: 900 }, steps: [] } as never;
    expect(runStepSpans(plan, bare, 0)).toBeUndefined();
    expect(runStepSpans([], bare, 0)).toEqual([]);
  });
});
