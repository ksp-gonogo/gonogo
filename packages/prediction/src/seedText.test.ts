import { describe, expect, it } from "vitest";
import { seedText } from "./predict";
import { twoStageCraft } from "./test/fixtures";
import type { PredictionInput } from "./types";

const withMap = (fill: number): PredictionInput => {
  const base = { ...twoStageCraft(), plan: { steps: [] } };
  return {
    ...base,
    biomeMaps: {
      [base.body.name]: {
        width: 2048,
        height: 2048,
        bytesPerPixel: 2,
        exactSearch: false,
        nonExactThreshold: -1,
        neighborColorThresh: 0,
        attributes: [],
        palette: new Uint8Array(4),
        pixels: new Uint8Array(2048 * 2048 * 2).fill(fill),
      },
    },
  };
};

describe("the text a prediction's runs are seeded from", () => {
  it("holds a biome map's pixels as a digest, so an 8 MB map adds a line and not a copy many times its size", () => {
    const plain = seedText({ ...twoStageCraft(), plan: { steps: [] } });
    expect(seedText(withMap(1)).length - plain.length).toBeLessThan(1_000);
  });

  it("is the same for the same pixels and differs for others", () => {
    expect(seedText(withMap(1))).toBe(seedText(withMap(1)));
    expect(seedText(withMap(1))).not.toBe(seedText(withMap(2)));
  });
});
