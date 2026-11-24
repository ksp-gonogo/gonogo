import { describe, expect, it } from "vitest";
import { flownDrawnRuns, judgedRuns, refusedBeforeLastStep } from "./runsFlown";

const reached = [
  { covered: true, reachedAt: 10 },
  { covered: true, reachedAt: 20 },
];
const cutShort = [{ covered: true, reachedAt: 10 }, { covered: true }];
const main = { weight: 0, steps: reached };
const flew = { weight: 1, steps: reached };
const refused = { weight: 1, steps: cutShort, refused: "No path" };
const refusedAfterLast = { weight: 1, steps: reached, refused: "No path" };

describe("which runs a count is taken over", () => {
  it("counts a run refused only after its last step as flown", () => {
    expect(refusedBeforeLastStep(refusedAfterLast)).toBe(false);
    expect(refusedBeforeLastStep(refused)).toBe(true);
  });

  it("does not hold a step the model cannot fly against a refused run", () => {
    const steps = [{ covered: true, reachedAt: 10 }, { covered: false }];
    expect(refusedBeforeLastStep({ weight: 1, steps, refused: "No" })).toBe(
      false,
    );
  });

  it("treats a refused run with no step it could fly as refused early", () => {
    expect(
      refusedBeforeLastStep({
        weight: 0,
        steps: [{ covered: false }],
        refused: "No",
      }),
    ).toBe(true);
  });

  it("takes a mix of refused and flown drawn runs over the flown ones", () => {
    const runs = [main, flew, refused, flew, refusedAfterLast];
    expect(judgedRuns(runs)).toEqual([flew, flew, refusedAfterLast]);
    expect(flownDrawnRuns(runs)).toHaveLength(3);
  });

  it("falls back to the main run when every drawn run was refused", () => {
    expect(judgedRuns([main, refused, refused])).toEqual([main]);
    expect(flownDrawnRuns([main, refused])).toEqual([]);
  });

  it("keeps every run when the provider refused them all", () => {
    const refusedMain = { ...refused, weight: 0 };
    expect(judgedRuns([refusedMain, refused])).toEqual([refusedMain, refused]);
  });
});
