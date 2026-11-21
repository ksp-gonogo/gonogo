import { describe, expect, it } from "vitest";
import { tickDecimals, titleInTickUnit, unitTick } from "./ticks";

describe("an axis tick in a unit", () => {
  it("writes every tick exactly, with the fewest decimals its unit's ticks need", () => {
    const ticks = [0, 500, 1000, 1500];
    expect(ticks.map((t) => unitTick("m", t, ticks))).toEqual([
      "0\u00a0m",
      "500\u00a0m",
      "1.0\u00a0km",
      "1.5\u00a0km",
    ]);
  });

  it("never writes two ticks the same", () => {
    const ticks = [1000, 1050, 1100, 1150];
    const labels = ticks.map((t) => unitTick("m", t, ticks));
    expect(new Set(labels).size).toBe(labels.length);
    expect(labels).toContain("1.05\u00a0km");
  });

  it("writes a figure alone at no decimals, as before", () => {
    expect(unitTick("m", 1500)).toBe("2\u00a0km");
  });

  it("writes a tick at zero as 0, never -0, and one below zero as its real value", () => {
    const ticks = [-500, -1e-13, 500];
    expect(ticks.map((t) => unitTick("m", t, ticks))).toEqual([
      "-500\u00a0m",
      "0\u00a0m",
      "500\u00a0m",
    ]);
  });

  it("writes each tick of a log axis with the digits it needs, not the finest tick's", () => {
    const ticks = [100, 1, 0.01, 0.0001];
    expect(ticks.map((t) => unitTick("Pa", t, ticks, "log"))).toEqual([
      "100\u00a0Pa",
      "1\u00a0Pa",
      "10\u00a0mPa",
      "0.1\u00a0mPa",
    ]);
  });
});

describe("the decimals of a plain axis tick", () => {
  it("rises until adjacent ticks write differently on a narrow range", () => {
    const ticks = [99_900, 99_950, 100_000, 100_050, 100_100];
    expect(tickDecimals(ticks, 1_000, 1)).toBe(2);
  });

  it("stays at the floor when the step is wide enough", () => {
    expect(tickDecimals([0, 25_000, 50_000, 75_000, 100_000], 1_000, 1)).toBe(
      1,
    );
  });

  it("separates ticks a thousandth apart below a thousand", () => {
    expect(tickDecimals([1.001, 1.002, 1.003], 1, 2)).toBe(3);
  });
});

describe("a narrow range in a unit that scales to km", () => {
  it("never repeats a label across ticks 0.25 m apart", () => {
    const ticks = [4152, 4152.25, 4152.5, 4152.75, 4153];
    const labels = ticks.map((t) => unitTick("m", t, ticks));
    expect(new Set(labels).size).toBe(labels.length);
  });
});

describe("a narrow range", () => {
  it("is written in the axis's own unit, not the unit the kit climbed to", () => {
    const ticks = [4152, 4152.25, 4152.5, 4152.75, 4153];
    expect(ticks.map((t) => unitTick("m", t, ticks))).toEqual([
      "4152.00\u00a0m",
      "4152.25\u00a0m",
      "4152.50\u00a0m",
      "4152.75\u00a0m",
      "4153.00\u00a0m",
    ]);
  });

  it("gives the axis title the unit its ticks are written in", () => {
    const narrow = [4152, 4152.5, 4153];
    expect(titleInTickUnit("Altitude (m)", "m", narrow)).toBe("Altitude (m)");
    const wide = [2000, 4000, 6000];
    expect(titleInTickUnit("Altitude (m)", "m", wide)).toBe("Altitude (km)");
    const mixed = [0, 500, 1000, 1500];
    expect(titleInTickUnit("Altitude (m)", "m", mixed)).toBe("Altitude (m)");
  });
});
