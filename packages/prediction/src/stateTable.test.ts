import type { OrbitElements } from "@ksp-gonogo/sitrep-sdk/maths";
import { describe, expect, it } from "vitest";
import { stateOn } from "./conic";
import { type AnsweredState, gridUts, readBetween } from "./stateTable";

const KERBIN_MU = 3.5316e12;
const MUN: OrbitElements = {
  sma: 12_000_000,
  ecc: 0,
  inc: 0,
  lan: 0,
  argPe: 0,
  meanAnomalyAtEpoch: 1.7,
  epoch: 0,
  mu: KERBIN_MU,
};
const KERBIN_ORBIT_DUNA: OrbitElements = {
  sma: 20_726_155_264,
  ecc: 0.051,
  inc: 0.0012,
  lan: 2.4,
  argPe: 0.0,
  meanAnomalyAtEpoch: 3.14,
  epoch: 0,
  mu: 1.1723328e18,
};
const period = (e: OrbitElements) => 2 * Math.PI * Math.sqrt(e.sma ** 3 / e.mu);

const answered = (e: OrbitElements, uts: number[]): AnsweredState[] =>
  uts.map((ut) => {
    const s = stateOn(e, ut);
    return { ut, position: s.pos, velocity: s.vel };
  });

/** The largest position error, metres, of a table of `perPeriod` answers per period against the dense stand-in answer. */
function worstPositionError(e: OrbitElements, perPeriod: number): number {
  const p = period(e);
  const read = readBetween(
    answered(e, gridUts(0, 3 * p, Math.round(3 * perPeriod) + 1)),
  );
  let worst = 0;
  for (let i = 0; i < 20_000; i++) {
    const ut = Math.min(3 * p, (3 * p * i) / 19_999);
    const got = read(ut);
    if (!got) throw new Error("inside the span but unknown");
    const truth = stateOn(e, ut).pos;
    worst = Math.max(
      worst,
      Math.hypot(
        got.position[0] - truth[0],
        got.position[1] - truth[1],
        got.position[2] - truth[2],
      ),
    );
  }
  return worst;
}

describe("readBetween", () => {
  it("returns an answer exactly at the instant it was asked for", () => {
    const table = answered(MUN, gridUts(0, 1000, 11));
    const read = readBetween(table);
    expect(read(300)?.position).toEqual(table[3].position);
    expect(read(300)?.velocity[1]).toBeCloseTo(table[3].velocity[1], 9);
  });

  it("does not know an instant outside the answered span", () => {
    const read = readBetween(answered(MUN, gridUts(100, 200, 5)));
    expect(read(99.9)).toBeUndefined();
    expect(read(200.1)).toBeUndefined();
  });

  it("knows nothing from fewer than two answers or from answers out of order", () => {
    expect(readBetween(answered(MUN, [5]))(5)).toBeUndefined();
    expect(readBetween(answered(MUN, [10, 5]))(7)).toBeUndefined();
  });

  it("keeps a moon within a metre of the dense answer at 128 answers a period", () => {
    const worst = worstPositionError(MUN, 128);
    console.info(`Mun, 128 answers/period: worst position error ${worst} m`);
    expect(worst).toBeLessThan(1);
  });

  it("keeps a planet within two metres of the dense answer at 512 answers a period", () => {
    const worst = worstPositionError(KERBIN_ORBIT_DUNA, 512);
    console.info(
      `Duna-like, 512 answers/period: worst position error ${worst} m`,
    );
    expect(worst).toBeLessThan(2);
  });
});

describe("gridUts", () => {
  it("includes both ends and is evenly spaced", () => {
    expect(gridUts(10, 20, 6)).toEqual([10, 12, 14, 16, 18, 20]);
  });
});

describe("readBetween on a craft's path", () => {
  const KERBIN_RADIUS = 600_000;
  const craft = (ecc: number): OrbitElements => ({
    sma: (KERBIN_RADIUS + 100_000) / (1 - ecc),
    ecc,
    inc: 0,
    lan: 0,
    argPe: 0,
    meanAnomalyAtEpoch: 0,
    epoch: 0,
    mu: KERBIN_MU,
  });

  /** The largest position error in metres and true anomaly error in degrees, over two periods read from 128 answers a period. */
  function worst(e: OrbitElements): { metres: number; degrees: number } {
    const p = period(e);
    const read = readBetween(answered(e, gridUts(0, 2 * p, 2 * 128 + 1)));
    let metres = 0;
    let degrees = 0;
    for (let i = 0; i < 40_000; i++) {
      const ut = Math.min(2 * p, (2 * p * i) / 39_999);
      const got = read(ut)?.position;
      if (!got) throw new Error("inside the span but unknown");
      const truth = stateOn(e, ut).pos;
      metres = Math.max(
        metres,
        Math.hypot(got[0] - truth[0], got[1] - truth[1]),
      );
      const d = Math.abs(
        Math.atan2(got[1], got[0]) - Math.atan2(truth[1], truth[0]),
      );
      degrees = Math.max(
        degrees,
        (Math.min(d, 2 * Math.PI - d) * 180) / Math.PI,
      );
    }
    return { metres, degrees };
  }

  it.each([
    0, 0.3, 0.7,
  ])("e=%s: reads within a kilometre and a tenth of a degree", (ecc) => {
    const w = worst(craft(ecc));
    console.info(
      `craft e=${ecc}, 128 answers/period: worst ${w.metres} m, ${w.degrees} deg of true anomaly`,
    );
    expect(w.metres).toBeLessThan(1000);
    expect(w.degrees).toBeLessThan(0.1);
  });
});
