import { describe, expect, it } from "vitest";
import { readoutOf } from "./stepDetail";

describe("a step row's figure", () => {
  it("is written in the unit its figure gives", () => {
    expect(readoutOf([0, 12.5], "last", 1, "t")).toMatch(/12\.5\s*t$/);
  });

  it("is written bare for a figure with no unit", () => {
    expect(readoutOf([0, 1.214], "first", 2)).toBe("1.21");
  });
});
