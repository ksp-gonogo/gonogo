import { describe, expect, it } from "vitest";
import { weightOf } from "./weightOf";

const PLAIN: unknown[] = [
  null,
  true,
  false,
  0,
  -0,
  7,
  -42,
  1234567890123,
  0.1,
  -3.5e-7,
  1e21,
  1.5e300,
  Number.NaN,
  Number.POSITIVE_INFINITY,
  "",
  "plain",
  'quote " and \\ slash',
  "line\nfeed\ttab\u0001\u001f",
  "caf\u00e9 \u2028 \ud83d\ude80",
  "lone \ud800 surrogate \udc00",
  [],
  {},
  [1, "two", null, undefined, [3, [4]]],
  { a: 1, b: undefined, c: "x", d: { e: [true, false] }, "k\ney": 2 },
  { when: new Date(86_400_000) },
  {
    type: "sitrep-frame",
    message: {
      type: "stream-data",
      topic: "vessel.landing",
      payload: {
        points: [{ ut: 518.3199999998186, lat: -0.0972, alt: 71_034 }],
      },
      meta: { validAt: 518.32, seq: 1104, vantage: "ground:KSC", active: true },
    },
  },
];

describe("weightOf", () => {
  it("gives the length of the JSON text for a value with no bytes in it", () => {
    for (const value of PLAIN) {
      const written = JSON.stringify(value);
      expect(weightOf(value), written).toBe(written.length);
    }
  });

  it("counts a block of bytes as its bytes, wherever in the value it sits", () => {
    const png = new Uint8Array(8_883_519);
    const frame = {
      type: "stream-binary",
      topic: "bodies.texture.Mun",
      segments: [png, new Uint8Array(100)],
      meta: { validAt: 1 },
    };
    const around = JSON.stringify({ ...frame, segments: [] }).length;

    expect(weightOf(png)).toBe(8_883_519);
    expect(weightOf(png.buffer)).toBe(8_883_519);
    expect(weightOf(new Float64Array(4))).toBe(32);
    // One comma between the two segments.
    expect(weightOf(frame)).toBe(around + 8_883_519 + 100 + 1);
  });

  it("writes no text out to weigh a map of a body", () => {
    const frame = { segments: [new Uint8Array(8_883_519).fill(137)] };
    const before = performance.now();
    for (let i = 0; i < 50; i++) weightOf(frame);
    // Written out as JSON this frame is 35 MB of text, and fifty of them take seconds.
    expect(performance.now() - before).toBeLessThan(50);
  });

  it("counts a value that cannot be written as nothing", () => {
    const loop: Record<string, unknown> = {};
    loop.self = loop;
    expect(weightOf(loop)).toBe(0);
    expect(weightOf({ n: 1n })).toBe(0);
    expect(weightOf(undefined)).toBe(0);
  });
});
