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

  it("leave out a span no chart read again after a run landed, and send for it once one does", async () => {
    vi.spyOn(Date, "now").mockReturnValue(1_700_000_000_000);
    const run = {} as LiveRun;
    const flown: number[] = [];
    setSpanFlyer(async (span) => {
      flown.push(span.fromUt);
      return run;
    });
    const read = (from: number) => spanRunFor(`span-${from}`, () => ask(from));
    for (const from of [0, 100, 200]) read(from);
    await vi.waitFor(() => expect(read(200)).toBe(run), { timeout: 2000 });
    read(300);
    await vi.waitFor(() => expect(read(300)).toBe(run), { timeout: 2000 });
    await new Promise((done) => setTimeout(done, 300));
    expect(flown).toEqual([200, 300]);
    expect(read(0)).toBe("asking");
    await vi.waitFor(() => expect(read(0)).toBe(run), { timeout: 2000 });
    expect(flown).toEqual([200, 300, 0]);
  });
});
