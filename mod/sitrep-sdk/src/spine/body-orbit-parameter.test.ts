import { describe, expect, it } from "vitest";
import type { BodyEntry } from "../__generated__/contract";
import { value } from "../unit-system/value";
import { stockBodies } from "./__fixtures__/stock-catalogue";
import { listedBodyOf } from "./body-ephemeris";
import { elementsOf, parentOf } from "./catalogue-elements";
import {
  type CelestialFacts,
  deriveCelestialFacts,
  orbitGravParameterOf,
} from "./celestial-facts";
import { bodyOrbitInput } from "./orbit-trajectory";
import { systemInstantAt } from "./reference-frame";

const UT = 315_000;
const BOTH = 3.5316e12 + 6.5138398e10;

function pair(facts: CelestialFacts) {
  const mun = facts.bodies.find((b) => b.name === "Mun");
  const kerbin = mun && parentOf(facts, mun);
  if (!mun || !kerbin) throw new Error("no Mun about a parent");
  return { mun, kerbin };
}

/** The stock catalogue with the Mun's orbit stated about both masses. */
function restated(): BodyEntry[] {
  return stockBodies().map((b) =>
    b.name === "Mun" && b.orbit
      ? {
          ...b,
          orbit: { ...b.orbit, orbitGravParameter: value("m³/s²", BOTH) },
        }
      : b,
  );
}

describe("a body whose orbit states its own gravitational parameter", () => {
  const facts = deriveCelestialFacts(restated());
  const { mun, kerbin } = pair(facts);

  it("is read about that parameter wherever its orbit is read", () => {
    expect(orbitGravParameterOf(mun, kerbin)).toBe(BOTH);
    expect(elementsOf(mun, kerbin)?.mu).toBe(BOTH);
    expect(listedBodyOf(mun, kerbin)?.parentMu).toBe(BOTH);
    expect(bodyOrbitInput(mun, kerbin)?.mu).toBe(BOTH);
    expect(mun.period).toBeCloseTo(
      2 * Math.PI * Math.sqrt((mun.semiMajorAxis as number) ** 3 / BOTH),
      6,
    );
  });

  it("leaves each body's own gravity as the catalogue states it", () => {
    const stock = pair(deriveCelestialFacts(stockBodies()));
    expect(mun.gravParameter).toBe(stock.mun.gravParameter);
    expect(kerbin.gravParameter).toBe(stock.kerbin.gravParameter);
    expect(mun.escapeVelocity).toBe(stock.mun.escapeVelocity);
    const frame = systemInstantAt(facts, UT);
    expect(frame.muByIndex.get(mun.index)).toBe(stock.mun.gravParameter);
    expect(frame.muByIndex.get(kerbin.index)).toBe(stock.kerbin.gravParameter);
  });
});

describe("a body whose orbit states none", () => {
  const facts = deriveCelestialFacts(stockBodies());
  const { mun, kerbin } = pair(facts);

  it("is read about its parent's, as it was", () => {
    expect("orbitGravParameter" in mun).toBe(false);
    expect(orbitGravParameterOf(mun, kerbin)).toBe(kerbin.gravParameter);
    expect(elementsOf(mun, kerbin)?.mu).toBe(kerbin.gravParameter);
    expect(listedBodyOf(mun, kerbin)?.parentMu).toBe(kerbin.gravParameter);
  });

  it("has none to be read where it has no parent", () => {
    expect(orbitGravParameterOf(kerbin, null)).toBeNull();
  });
});
