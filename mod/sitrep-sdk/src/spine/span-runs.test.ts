import { afterEach, describe, expect, it, vi } from "vitest";
import type { LiveRun } from "./live-run";
import { type SpanAsk, setSpanFlyer, spanRunFor } from "./span-runs";

const ask = (fromUt: number): SpanAsk => ({
  fromUt,
  toUt: fromUt + 100,
  readings: {},
});

describe("spans sent to the engine", () => {
  afterEach(() => {
    setSpanFlyer(undefined);
    vi.restoreAllMocks();
  });

  it("are all flown while the wall date stands still", async () => {
    vi.spyOn(Date, "now").mockReturnValue(1_700_000_000_000);
    const run = {} as LiveRun;
    const flown: number[] = [];
    setSpanFlyer(async (span) => {
      flown.push(span.fromUt);
      return run;
    });
    for (const from of [0, 100, 200])
      spanRunFor(`span-${from}`, () => ask(from));
    await vi.waitFor(
      () => {
        for (const from of [0, 100, 200])
          expect(spanRunFor(`span-${from}`, () => ask(from))).toBe(run);
      },
      { timeout: 2000 },
    );
    expect(flown.sort((a, b) => a - b)).toEqual([0, 100, 200]);
  });
});
