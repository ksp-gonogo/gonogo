import { describe, expect, it } from "vitest";
import { SolarSystem } from "./conic";
import { stockSystem } from "./test/system";

describe("where the star is overhead", () => {
  const system = new SolarSystem(
    "Kerbin",
    stockSystem(0).bodies,
    0,
    stockSystem(0).ephemeris,
  );

  it("is on Kerbin's equator, whose axis stands square to its orbit", () => {
    const sun = system.subsolar("Kerbin", 0);
    expect(sun?.latitude).toBeCloseTo(0, 1);
  });

  it("travels west a turn a solar day: Kerbin turns east a little faster than the star moves round it", () => {
    const at = (t: number) =>
      system.subsolar("Kerbin", t)?.longitude ?? Number.NaN;
    const moved = (t: number) =>
      ((((at(t) - at(0) + 540) % 360) + 360) % 360) - 180;
    // 3600 s of a 21600 s solar day is sixty degrees.
    expect(moved(3_600)).toBeCloseTo(-60, 1);
    expect(Math.abs(moved(10_800))).toBeCloseTo(180, 1);
    // A whole solar day brings the star back overhead of the same longitude.
    expect(moved(21_600)).toBeCloseTo(0, 0);
  });

  it("is not defined about the star itself", () => {
    expect(system.subsolar("Sun", 0)).toBeUndefined();
  });

  it("is held to -180 up to 180 degrees", () => {
    for (let t = 0; t < 60_000; t += 7_000) {
      const lon = system.subsolar("Kerbin", t)?.longitude ?? Number.NaN;
      expect(lon).toBeGreaterThanOrEqual(-180);
      expect(lon).toBeLessThan(180);
    }
  });
});
