import type { FramedRun, PilotEvent, RunOutcome } from "@ksp-gonogo/prediction";
import { describe, expect, it } from "vitest";
import { neverEnds, runCut } from "./planningRun";

const run = (
  outcome: RunOutcome,
  events: PilotEvent[] = [],
  steps: FramedRun["steps"] = [
    { stepId: "up", covered: true, reachedAt: 40 },
    { stepId: "orbit", covered: true },
  ],
): FramedRun => ({
  run: 0,
  weight: 1,
  draws: {},
  track: [],
  samples: [],
  stages: [],
  apex: { t: 40, altitude: 10_000 },
  maxAngleOfAttack: 0,
  outcome,
  events,
  steps,
});

const flying: RunOutcome = { kind: "flying", t: 200 };
const capped: RunOutcome = { kind: "flying", t: 200, timeCapped: true };

describe("a run cut at the time limit", () => {
  it("is told from a plan that can never end", () => {
    expect(runCut(run(capped))).toBe(true);
    expect(neverEnds(run(capped))).toBe(false);
    expect(runCut(run(flying))).toBe(false);
    expect(neverEnds(run(flying))).toBe(true);
  });

  it("is not blamed for a step the run gave its own reason for leaving", () => {
    const refused = run(capped, [
      { t: 90, kind: "note", text: "The wait does not end", step: "orbit" },
    ]);
    expect(runCut(refused)).toBe(false);
    expect(neverEnds(refused)).toBe(true);
  });

  it("is nothing to a plan whose steps were all reached", () => {
    const done = run(
      capped,
      [],
      [{ stepId: "up", covered: true, reachedAt: 40 }],
    );
    expect(runCut(done)).toBe(false);
  });
});
