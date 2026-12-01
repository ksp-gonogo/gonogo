import { describe, expect, it } from "vitest";
import { shareOfRuns } from "./runShare";

const pct = (n: number) => `${n}%`;

describe("a share of the simulated runs", () => {
  it("is a whole percentage, the sign written against the number", () => {
    expect(shareOfRuns(94, 96)).toBe(pct(98));
    expect(shareOfRuns(0, 96)).toBe(pct(0));
    expect(shareOfRuns(96, 96)).toBe(pct(100));
  });

  it("never reads as none or all when it is neither, and is nothing with no runs", () => {
    expect(shareOfRuns(1, 400)).toBe(`<${pct(1)}`);
    expect(shareOfRuns(399, 400)).toBe(`>${pct(99)}`);
    expect(shareOfRuns(0, 0)).toBeUndefined();
  });
});
