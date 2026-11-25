import { describe, expect, it } from "vitest";
import { COAST_ENDS, coastEndGap } from "./planningRun";

describe("the notice for where the models stop being stated", () => {
  it("says nothing without a coast, and nothing where the coast reached a failure or had nothing left to change", () => {
    expect(coastEndGap(undefined)).toBeUndefined();
    expect(coastEndGap({ to: 26_884, end: "failed" })).toBeUndefined();
    expect(coastEndGap({ to: 500, end: "steady" })).toBeUndefined();
  });

  it("names the end of the plan where the flight ended with no place to carry the craft on from", () => {
    expect(coastEndGap({ to: 120, end: "none" })).toEqual({
      id: COAST_ENDS,
      label: "Not known past the end of the plan",
    });
  });

  it("names the moment a coast that could not go on was stated to, from the flight's start, in the game's days", () => {
    for (const end of ["horizon", "events"] as const) {
      const gap = coastEndGap({ to: 21_600, end });
      expect(gap?.id).toBe(COAST_ENDS);
      expect(gap?.label).toBe("Not known past 1d");
    }
  });
});
