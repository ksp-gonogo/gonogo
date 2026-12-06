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

  /*
   * The game reads a launch site off its scene each time the scene loads, so
   * the same site arrives a few centimetres away in another game session, and
   * the air's temperatures, the game time and what the models were told follow
   * the game's clock.
   */
  it("is the same when only what the game reads afresh each session has moved", () => {
    const base: PredictionInput = {
      ...twoStageCraft(),
      plan: { steps: [] },
      system: { ut: 1_000, bodies: [] },
      models: [{ id: "comms", settles: ["one"] }],
    };
    const air = base.body.atmosphere;
    if (!air) throw new Error("the fixture's body has no air");
    const later: PredictionInput = {
      ...base,
      launch: {
        ...base.launch,
        latitude: base.launch.latitude + 1e-7,
        altitude: base.launch.altitude + 0.03,
      },
      body: {
        ...base.body,
        atmosphere: {
          ...air,
          table: {
            ...air.table,
            temperature: air.table.temperature.map((t) => t + 0.05),
          },
        },
      },
      system: { ut: 1_180, bodies: [] },
      models: [{ id: "comms", settles: ["another"] }],
    };
    /* Compared as a yes or no, since a failure would print the craft twice over. */
    expect(seedText(later) === seedText(base)).toBe(true);
  });

  it("differs for another craft, another body and another plan", () => {
    const base: PredictionInput = { ...twoStageCraft(), plan: { steps: [] } };
    const text = seedText(base);
    expect(seedText({ ...base, craft: { ...base.craft, parts: [] } })).not.toBe(
      text,
    );
    expect(
      seedText({ ...base, body: { ...base.body, name: "Elsewhere" } }),
    ).not.toBe(text);
    expect(
      seedText({
        ...base,
        plan: { steps: [{ id: "up", kind: "launch", inputs: {} }] },
      }),
    ).not.toBe(text);
  });
});
