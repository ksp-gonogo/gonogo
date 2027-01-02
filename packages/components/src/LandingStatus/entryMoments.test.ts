import { describe, expect, it } from "vitest";
import { BEGAN, type FlownEntry } from "./__fixtures__/entry/entryScene";
import { seenAt } from "./__fixtures__/entry/entrySeen";
import { FLIGHTS } from "./__fixtures__/entry/flights";
import { chutesLeft, momentsOf } from "./entryMoments";

const { kerbin: KERBIN, noChutes: NO_CHUTES, skip: SKIP } = FLIGHTS;

const openedAt = (flown: FlownEntry, opening: string) => {
  const event = flown.run.events?.find((e) => e.opening === opening);
  if (!event) throw new Error(`the flight has no ${opening} parachute`);
  return event.ut;
};
const PART = openedAt(KERBIN, "semi-deployed");
const FULL = openedAt(KERBIN, "deployed");
const HOTTEST = KERBIN.run.peakHeat?.ut ?? 0;

describe("what happens on the way down", () => {
  it("predicts every row before the air is met", () => {
    const { moments } = seenAt(KERBIN, { at: 5 });
    expect(Object.keys(moments).sort()).toEqual([
      "chutesFull",
      "chutesPart",
      "load",
      "peakHeat",
    ]);
    for (const m of Object.values(moments)) expect(m.measured).toBe(false);
    expect(moments.peakHeat?.heat?.title).toContain("Heat Shield");
    /* Two samples in a row round to the same temperature. */
    expect(
      Math.abs((moments.peakHeat?.ut ?? 0) - BEGAN - HOTTEST),
    ).toBeLessThan(3);
    expect(moments.chutesPart?.ut).toBeCloseTo(BEGAN + PART, 3);
    expect(moments.chutesFull?.ut).toBeCloseTo(BEGAN + FULL, 3);
  });

  it("takes the entry load from before the parachutes, not from their opening", () => {
    const { moments } = seenAt(KERBIN, { at: 5 });
    expect(moments.load?.ut).toBeLessThan(BEGAN + PART);
    expect(moments.chutesFull?.load).toBeGreaterThan(0);
  });

  it("gives the load of the parachutes opening as the prediction states it, the same from one reading to the next", () => {
    const stated: FlownEntry = {
      ...KERBIN,
      run: {
        ...KERBIN.run,
        events: KERBIN.run.events?.map((e) =>
          e.opening === "deployed" ? { ...e, peakLoad: 11.5 } : e,
        ),
      },
    };
    const loads = [30, 20.3, 10.6].map(
      (left) => seenAt(stated, { at: FULL - left }).moments.chutesFull?.load,
    );
    expect(loads).toEqual([11.5, 11.5, 11.5]);
  });

  it("gives a row the received figures once its moment has come, and leaves the rest predicted", () => {
    const before = seenAt(KERBIN, { at: HOTTEST - 30 });
    const after = seenAt(
      KERBIN,
      { at: HOTTEST + 20 },
      { before: before.moments },
    );
    expect(before.moments.peakHeat?.measured).toBe(false);
    expect(after.moments.peakHeat?.measured).toBe(true);
    expect(after.moments.peakHeat?.heat?.share).toBeCloseTo(
      before.moments.peakHeat?.heat?.share ?? 0,
      2,
    );
    expect(after.moments.chutesPart?.measured).toBe(false);
  });

  it("gives the parachutes as received once they are out", () => {
    const { moments } = seenAt(KERBIN, { at: FULL + 15 });
    expect(moments.chutesPart?.measured).toBe(true);
    expect(moments.chutesFull?.measured).toBe(true);
    expect(moments.load?.measured).toBe(true);
    expect(Math.abs((moments.chutesPart?.ut ?? 0) - BEGAN - PART)).toBeLessThan(
      2,
    );
  });

  it("keeps the figures a moment was predicted with where it went by out of contact", () => {
    const silent = [HOTTEST - 60, HOTTEST + 60] as const;
    const before = seenAt(KERBIN, { at: silent[0] });
    const after = seenAt(
      KERBIN,
      { at: silent[1] + 2, silent },
      { before: before.moments },
    );
    expect(after.moments.peakHeat).toEqual(before.moments.peakHeat);
    expect(after.moments.peakHeat?.measured).toBe(false);
  });

  it("leaves a peak out with no prediction to say it has gone by", () => {
    const { moments } = seenAt(
      KERBIN,
      { at: HOTTEST - 30 },
      { withRun: false },
    );
    expect(moments).toEqual({});
  });

  it("has no parachutes for a craft that carries none", () => {
    const { moments } = seenAt(NO_CHUTES, { at: 5 });
    expect(moments.chutesPart).toBeUndefined();
    expect(moments.chutesFull).toBeUndefined();
    expect(moments.peakHeat).toBeDefined();
    expect(moments.load?.load).toBeGreaterThan(1);
  });

  it("follows a craft that skips out of the air only as far as it leaves it", () => {
    const { path, run } = seenAt(SKIP, { at: 5 });
    expect(run.outcome?.kind).not.toBe("impact");
    const last = path.ahead.at(-1);
    expect(last?.altitude).toBeLessThan(SKIP.body.depth * 1.3);
    expect(last?.altitude).toBeGreaterThan(SKIP.body.depth);
  });

  it("opens no parachute on a pass that leaves the air, where the craft lands on a later one", () => {
    const { path, run, moments } = seenAt(FLIGHTS.skipThenLands, { at: 20 });
    expect(path.ahead.at(-1)?.altitude).toBeGreaterThan(SKIP.body.depth);
    expect(run.outcome).toBeUndefined();
    expect(moments.chutesPart).toBeUndefined();
    expect(moments.chutesFull).toBeUndefined();
  });

  it("gives no place on this pass to a hottest moment that comes on a later one", () => {
    const { path, run } = seenAt(FLIGHTS.skipThenLands, { at: 20 });
    const hottest = {
      ut: (path.ahead.at(-1)?.ut ?? 0) + 900,
      partId: "1",
      title: "Heat Shield",
      temperature: 1_900,
      share: 0.6,
    };
    const { peakHeat } = momentsOf(
      path,
      { parts: [], landing: [] },
      { ...run, peakHeat: hottest },
    );
    expect(peakHeat?.heat?.share).toBe(0.6);
    expect(peakHeat?.altitude).toBeUndefined();
  });

  it("predicts the parachutes and the landing once the craft is on the pass it lands on", () => {
    const { run, moments } = seenAt(FLIGHTS.skipThenLands, { at: 1_520 });
    expect(run.outcome?.kind).toBe("impact");
    expect(moments.chutesPart?.altitude).toBeLessThan(30_000);
    expect(moments.chutesFull?.altitude).toBeLessThan(5_000);
  });

  it("does not call the first temperature it receives the peak, for a page opened after it", () => {
    const silent = [-1, HOTTEST + 20] as const;
    const late = seenAt(KERBIN, { at: HOTTEST + 30, silent });
    expect(late.moments.peakHeat).toBeUndefined();
    expect(late.moments.load?.measured).toBe(false);
  });

  it("leaves the push of the engines out of the entry load of a craft that burns on its way down", () => {
    const { path, run } = seenAt(KERBIN, { at: PART - 2 });
    const coasting = momentsOf(path, { parts: [], landing: [] }, run);
    const burned = path.flown.map((p, i) =>
      i === 20 ? { ...p, load: 9, burning: true } : p,
    );
    const moments = momentsOf(
      { ...path, flown: burned },
      { parts: [], landing: [] },
      run,
    );
    expect(moments.load).toEqual(coasting.load);
    expect(moments.load?.load).toBeLessThan(4);
  });

  it("has a parachute left to open until the last one is out, received or predicted", () => {
    const craft = (...states: string[]) => ({
      parts: states.map((state) => ({
        moduleStates: [{ type: "parachute", state }],
      })),
    });
    const { run } = seenAt(KERBIN, { at: 5 });
    const opens = BEGAN + PART;
    expect(chutesLeft(craft("stowed", "extended"), undefined, opens)).toBe(
      true,
    );
    expect(chutesLeft(craft("extended"), undefined, opens)).toBe(false);
    expect(chutesLeft(craft("armed"), run, opens - 1)).toBe(true);
    expect(chutesLeft(craft("armed"), run, opens + 1)).toBe(false);
    expect(chutesLeft(craft("armed", "stowed"), run, opens + 1)).toBe(true);
  });
});
