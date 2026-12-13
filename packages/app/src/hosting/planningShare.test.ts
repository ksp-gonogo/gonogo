import type { ModeSourceOutput } from "@ksp-gonogo/sitrep-sdk";
import { describe, expect, it } from "vitest";
import { unchangedKept } from "./planningShare";

/* A prediction's result as the planning source publishes it: thousands of samples of a few figures each, and a dozen runs. */
function result(apoapsis = 80_000): ModeSourceOutput {
  const samples = Array.from({ length: 12_000 }, (_, i) => ({
    topic: i % 2 ? "vessel.flight" : "vessel.orbit",
    validAt: 1_000 + i,
    payload: {
      altitude: { unit: "m", value: i * 7.5 },
      speed: { unit: "m/s", value: i * 0.31 },
      apoapsis: { unit: "m", value: apoapsis },
      heading: { unit: "°", value: 90 },
      body: "Kerbin",
    },
  }));
  return {
    startUt: 1_000,
    endUt: 13_000,
    samples,
    runs: Array.from({ length: 12 }, (_, run) => ({
      id: `run-${run}`,
      samples: samples.slice(0, 400),
    })),
  };
}

describe("a result the planning host publishes again", () => {
  it("keeps every field of the result it had when the content is the same", () => {
    const before = result();
    expect(unchangedKept(before, result())).toBe(before);
  });

  it("takes the fields that changed and keeps the rest", () => {
    const before = result();
    const next = result(81_000);
    const kept = unchangedKept(before, next);
    expect(kept?.samples).toBe(next.samples);
    expect(kept?.runs).toBe(next.runs);
    expect(kept?.startUt).toBe(1_000);

    const fewer = { ...result(), runs: before.runs?.slice(0, 3) };
    const partly = unchangedKept(before, fewer);
    expect(partly?.samples).toBe(before.samples);
    expect(partly?.runs).toBe(fewer.runs);
  });

  it("reads a field that came or went, a number that is not one and bytes that differ as changed", () => {
    const with_ = (extra: Record<string, unknown>) =>
      ({ startUt: 0, endUt: 1, samples: [], ...extra }) as ModeSourceOutput;
    const changed = (a: unknown, b: unknown) =>
      unchangedKept(with_({ frames: a }), with_({ frames: b }))?.frames === b;
    expect(changed([{ a: 1 }], [{ a: 1, b: 2 }])).toBe(true);
    expect(changed([{ a: 1, b: 2 }], [{ a: 1 }])).toBe(true);
    expect(changed([1, 2], [1, 2, 3])).toBe(true);
    expect(changed([new Uint8Array([1, 2])], [new Uint8Array([1, 3])])).toBe(
      true,
    );
    expect(changed([new Uint8Array([1, 2])], [new Uint8Array([1, 2])])).toBe(
      false,
    );
    expect(changed([{ a: null }], [{ a: 0 }])).toBe(true);
    expect(changed([{ a: [1] }], [{ a: { 0: 1 } }])).toBe(true);
    expect(changed([{ a: Number.NaN }], [{ a: Number.NaN }])).toBe(false);
    expect(changed([{ a: 1, b: undefined }], [{ a: 1 }])).toBe(false);
  });

  it("finds a result of thousands of samples the same in well under the time it takes to write both out", () => {
    const before = result();
    const again = result();
    const timed = (work: () => unknown) => {
      const start = performance.now();
      work();
      return performance.now() - start;
    };
    /* The two sides are timed in turn, so a slow spell on a loaded machine falls on both and not on whichever was being timed during it. */
    let written = Number.POSITIVE_INFINITY;
    let compared = Number.POSITIVE_INFINITY;
    for (let i = 0; i < 20; i++) {
      written = Math.min(
        written,
        timed(() => JSON.stringify(before) === JSON.stringify(again)),
      );
      compared = Math.min(
        compared,
        timed(() => unchangedKept(before, again)),
      );
    }
    expect(compared).toBeLessThan(written * 0.7);
  });
});
