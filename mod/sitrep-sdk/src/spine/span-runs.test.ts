import { afterEach, describe, expect, it, vi } from "vitest";
import { Quality } from "../__generated__/contract";
import { makeMeta } from "../testing/stub-transport";
import type { TimelinePoint } from "../timeline";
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

/** A reading as a span holds it. */
const reading = (
  payload: unknown,
  validAt: number,
): TimelinePoint<unknown> => ({
  validAt,
  payload,
  meta: makeMeta({
    validAt,
    deliveredAt: validAt,
    source: "vessel:fixture",
    quality: Quality.OnRails,
  }),
  epoch: 0,
});

/** A span ten seconds wide on one orbit on rails, opened with `charge` stored. */
const onRails = (
  fromUt: number,
  charge: number,
  pathOnly: boolean,
): SpanAsk => ({
  fromUt,
  toUt: fromUt + 10,
  readings: {
    "vessel.orbit": reading(
      {
        referenceBodyIndex: 1,
        sma: 850_000,
        ecc: 0,
        inc: 0,
        lan: 0,
        argPe: 0,
        meanAnomalyAtEpoch: 0,
        epoch: 0,
        mu: 3.5316e12,
      },
      fromUt,
    ),
    "vessel.parts": reading(
      { parts: [{ resources: { ElectricCharge: { amount: charge } } }] },
      fromUt,
    ),
  },
  ...(pathOnly ? { pathOnly } : {}),
});

describe("spans on rails opened with other amounts stored", () => {
  afterEach(() => {
    setSpanFlyer(undefined);
  });

  /** Reads thirty spans one after the other, each opened with less charge than the last, until every one is answered, and says how many runs were flown. */
  const flownFor = async (pathOnly: boolean) => {
    let flown = 0;
    setSpanFlyer(async (span) => {
      flown += 1;
      return {
        startUt: span.fromUt,
        endUt: span.toUt,
      } as LiveRun;
    });
    const spans = Array.from({ length: 30 }, (_, i) => ({
      key: `rails-${pathOnly}-${i}`,
      ask: onRails(1_000 + i * 10, 900 - i, pathOnly),
    }));
    await vi.waitFor(
      () => {
        for (const span of spans)
          expect(spanRunFor(span.key, () => span.ask)).not.toBe("asking");
      },
      { timeout: 8000, interval: 20 },
    );
    return flown;
  };

  it("are answered from runs they share where only the craft's path is read", async () => {
    expect(await flownFor(true)).toBeLessThan(10);
  });

  it("are each flown from their own amounts where more than the path is read", async () => {
    expect(await flownFor(false)).toBe(30);
  });
});
