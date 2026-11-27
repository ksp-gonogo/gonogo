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
      {
        id: "c",
        kind: "survey.scan-altimetry-low",
        fromUt: 400,
        toUt: 900,
        unmet: true,
      },
    ]);
  });

  it("says a step was not met only where the run ended still in it, not where it met one as it ended", () => {
    const ends = (reachedAt: number | undefined) =>
      stepSpans(
        steps.slice(0, 2),
        run([
          { stepId: "a", reachedAt: 100 },
          { stepId: "b", reachedAt },
        ]),
        0,
        900,
      ).map((s) => [s.id, s.toUt, s.unmet]);
    expect(ends(900)).toEqual([
      ["a", 100, undefined],
      ["b", 900, undefined],
    ]);
    expect(ends(undefined)).toEqual([
      ["a", 100, undefined],
      ["b", 900, true],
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

describe("a plan with an Action group step among its others", () => {
  const plan = [
    { id: "up", kind: "launch" },
    { id: "orbit", kind: "reach-orbit" },
    { id: "settle", kind: "wait-time" },
    { id: "group", kind: "action-group" },
    { id: "scan", kind: "survey.scan-altimetry-low" },
    { id: "hold", kind: "wait-time" },
  ];
  const times = [79.7, 760.9, 810, 1_500, 840, 19_740];
  const spans = (met: (number | undefined)[]) =>
    stepSpans(
      plan,
      run(plan.map((s, i) => ({ stepId: s.id, reachedAt: met[i] }))),
      0,
      20_000,
    ).map((s) => [s.id, s.fromUt, s.toUt]);

  it("starts the step after it when the step before it was met", () => {
    expect(spans(times)).toEqual([
      ["up", 0, 79.7],
      ["orbit", 79.7, 760.9],
      ["settle", 760.9, 810],
      ["group", 810, 1_500],
      ["scan", 810, 840],
      ["hold", 840, 19_740],
    ]);
  });

  it("goes on past one the run never met", () => {
    expect(spans(times.map((t, i) => (i === 3 ? undefined : t)))).toEqual([
      ["up", 0, 79.7],
      ["orbit", 79.7, 760.9],
      ["settle", 760.9, 810],
      ["group", 810, 20_000],
      ["scan", 810, 840],
      ["hold", 840, 19_740],
    ]);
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
