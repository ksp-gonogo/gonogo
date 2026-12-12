import { describe, expect, it } from "vitest";
import { writtenSize } from "./written-size";

/* What an unscaled timeline weighs a point against: 1500 points of 4096 characters. */
const TIMELINE_MOST = 1500 * 4096;

describe("writtenSize of a byte array", () => {
  it("counts what its JSON writes, an entry for each element under its index", () => {
    for (const length of [0, 1, 9, 10, 11, 99, 100, 101, 1234]) {
      const bytes = new Uint8Array(length).fill(7);
      const written = JSON.parse(JSON.stringify(bytes)) as object;
      expect(writtenSize(bytes, 1e9)).toBe(writtenSize(written, 1e9));
      expect(writtenSize([bytes], 1e9)).toBe(writtenSize([written], 1e9));
    }
    const wide = new Float64Array(321).fill(0.5);
    expect(writtenSize(wide, 1e9)).toBe(
      writtenSize(JSON.parse(JSON.stringify(wide)), 1e9),
    );
  });

  it("is just past the most allowed once it is past it", () => {
    const bytes = new Uint8Array(1000);
    expect(writtenSize(bytes, 500)).toBe(501);
    expect(writtenSize({ a: bytes, b: "x" }, 500)).toBe(501);
  });

  it("weighs a body's biome map of two million cells without holding the screen", () => {
    const segments = [new Uint8Array(2_000_000).fill(3)];
    let quickest = Number.POSITIVE_INFINITY;
    for (let i = 0; i < 3; i++) {
      const before = performance.now();
      expect(writtenSize(segments, TIMELINE_MOST)).toBe(TIMELINE_MOST + 1);
      quickest = Math.min(quickest, performance.now() - before);
    }
    expect(quickest).toBeLessThan(10);
  });
});
