import { describe, expect, it } from "vitest";
import { SolarSystem } from "./conic";
import { stockSystem } from "./test/system";

describe("where the star is from a craft that circles it", () => {
  const FAR = 20_000_000_000;
  const system = new SolarSystem("Kerbin", stockSystem(0).bodies, 0);

  it("is as far as the craft is from the star's centre, with nothing in the way", () => {
    const star = system.star("Sun", [FAR, 0, 0], 0);
    expect(star?.distance).toBeCloseTo(FAR, 0);
    expect(star?.direction[0]).toBeCloseTo(-1, 9);
    expect(star?.shadowed).toBe(false);
    expect(star?.circled).toBe(true);
  });

  it("is not taken to be a planet when the list of bodies leaves the star out", () => {
    const starless = stockSystem(0)
      .bodies.filter((b) => b.name !== "Sun")
      .map((b) => (b.name === "Kerbin" ? { ...b, parent: undefined } : b));
    const about = new SolarSystem("Kerbin", starless, 0);
    expect(about.star("Kerbin", [700_000, 0, 0], 0)).toBeUndefined();
    expect(about.star("Mun", [300_000, 0, 0], 0)).toBeUndefined();
  });

  it("is not defined at the star's own centre", () => {
    expect(system.star("Sun", [0, 0, 0], 0)).toBeUndefined();
  });
});
