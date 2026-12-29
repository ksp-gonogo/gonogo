import { describe, expect, it } from "vitest";
import { mapImageryFault } from "./homepageMap";

describe("mapImageryFault", () => {
  it("accepts a map that shows the surface in colour", () => {
    expect(
      mapImageryFault("track", [{ base: "textured", coloured: 0.98 }]),
    ).toBeNull();
  });

  it("names a picture whose map was never sent", () => {
    expect(
      mapImageryFault("track", [{ base: "plain", coloured: 1 }]),
    ).toContain("track has a map that draws no imagery");
  });

  it("names a picture whose map is covered by a grey stand-in", () => {
    expect(
      mapImageryFault("track", [{ base: "textured", coloured: 0.02 }]),
    ).toContain("track has a map that draws no imagery");
  });

  it("names a picture with no map at all", () => {
    expect(mapImageryFault("track", [])).toBe(
      "track has no map to draw imagery on",
    );
  });
});
