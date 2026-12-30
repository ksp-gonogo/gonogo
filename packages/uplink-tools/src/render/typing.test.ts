import { describe, expect, it } from "vitest";
import { typedBy } from "./typing";

const TEXT = "wait until eta:apoapsis < 10.\nstage.";

describe("typedBy", () => {
  it("starts with nothing typed and ends with all of it", () => {
    expect(typedBy(TEXT, 0)).toBe(0);
    expect(typedBy(TEXT, 1)).toBe(TEXT.length);
  });

  it("only ever moves forward, and is the same on every run", () => {
    const film = () =>
      Array.from({ length: 41 }, (_, i) => typedBy(TEXT, i / 40));
    expect(film()).toEqual([...film()].sort((a, b) => a - b));
    expect(film()).toEqual(film());
  });

  it("does not type at a flat rate", () => {
    const frames = TEXT.length;
    const each = Array.from(
      { length: frames },
      (_, i) => typedBy(TEXT, (i + 1) / frames) - typedBy(TEXT, i / frames),
    );
    expect(new Set(each).size).toBeGreaterThan(1);
  });
});
