import { describe, expect, it } from "vitest";
import { SolarSystem } from "../conic";
import { stockSystem } from "../test/system";
import { litAt } from "./wait";

const FAR = 20_000_000_000;

describe("whether a craft is in the star's light, as a wait for sunlight or shadow reads it", () => {
  it("is always lit about the star itself, where no body casts a shadow", () => {
    const system = new SolarSystem("Kerbin", stockSystem(0).bodies, 0);
    expect(litAt(system, "Sun", [FAR, 0, 0], 0)).toBe(true);
  });

  it("is not known where no star is listed, rather than read as in shadow", () => {
    const starless = stockSystem(0).bodies.filter((b) => b.parent);
    const system = new SolarSystem("Kerbin", starless, 0);
    expect(litAt(system, "Kerbin", [700_000, 0, 0], 0)).toBeUndefined();
  });

  it("follows the shadow of the body the craft is about", () => {
    const system = new SolarSystem(
      "Kerbin",
      stockSystem(0).bodies,
      0,
      stockSystem(0).ephemeris,
    );
    const star = system.star("Kerbin", [700_000, 0, 0], 0);
    expect(star).toBeDefined();
    const [x, y, z] = star?.direction ?? [1, 0, 0];
    expect(litAt(system, "Kerbin", [x * 7e5, y * 7e5, z * 7e5], 0)).toBe(true);
    expect(litAt(system, "Kerbin", [-x * 7e5, -y * 7e5, -z * 7e5], 0)).toBe(
      false,
    );
  });
});
