import { value } from "@ksp-gonogo/sitrep-sdk";
import { createElement } from "react";
import { describe, expect, it } from "vitest";
import { sameContent } from "./sameContent";

describe("sameContent", () => {
  it("reads through arrays, objects and quantities", () => {
    const make = () => ({
      marks: [{ at: value("m", 12), label: "burn" }],
      gap: Number.NaN,
    });
    expect(sameContent(make(), make())).toBe(true);
  });

  it.each([
    ["a moved quantity", value("m", 12), value("m", 13)],
    ["another unit", value("m", 12), value("s", 12)],
    ["a shorter list", [1, 2], [1]],
    ["a list against an object", [], {}],
    ["a key of another name", { a: undefined }, { b: undefined }],
    ["nothing against zero", null, 0],
  ])("tells apart %s", (_what, a, b) => {
    expect(sameContent(a, b)).toBe(false);
  });

  it.each([
    ["functions", () => () => 1],
    ["maps", () => new Map([["a", 1]])],
    ["React elements", () => createElement("div")],
  ])("counts %s as the same only by identity", (_what, make) => {
    const one = make();
    expect(sameContent(one, one)).toBe(true);
    expect(sameContent(one, make())).toBe(false);
  });
});
