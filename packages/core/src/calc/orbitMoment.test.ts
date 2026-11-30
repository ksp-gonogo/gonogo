import { value } from "@ksp-gonogo/sitrep-sdk";
import { describe, expect, it } from "vitest";
import { nextOrbitMoment, type OrbitNow } from "./maneuver";

const MU = 3.5316e12;
const SMA = 800_000;
const PERIOD = 2 * Math.PI * Math.sqrt(SMA ** 3 / MU);
const NOW = value("ut", 10_000);

/* 100 s short of apoapsis, so periapsis is half an orbit after it. */
const ORBIT: OrbitNow = {
  elements: {
    sma: SMA,
    ecc: 0.1,
    inc: Math.PI / 6,
    argPe: -Math.PI / 2,
    mu: MU,
  },
  solve: {
    apoapsisRadius: SMA * 1.1,
    periapsisRadius: SMA * 0.9,
    timeToAp: 100,
    timeToPe: 100 + PERIOD / 2,
    trueAnomaly: 0,
  },
};

const at = (
  moment: Parameters<typeof nextOrbitMoment>[0],
  after: number,
  elements: Partial<OrbitNow["elements"]> = {},
) =>
  nextOrbitMoment(
    moment,
    { ...ORBIT, elements: { ...ORBIT.elements, ...elements } },
    NOW,
    value("ut", after),
  )?.valueOf();

describe("nextOrbitMoment", () => {
  it("is the next apoapsis or periapsis after the instant asked for", () => {
    expect(at("apoapsis", 10_000)).toBeCloseTo(10_100, 6);
    expect(at("periapsis", 10_000)).toBeCloseTo(10_100 + PERIOD / 2, 6);
  });

  it("passes over a moment the command cannot reach, by whole orbits", () => {
    expect(at("apoapsis", 10_100)).toBeCloseTo(10_100 + PERIOD, 6);
    expect(at("apoapsis", 10_100 + 2 * PERIOD)).toBeCloseTo(
      10_100 + 3 * PERIOD,
      6,
    );
  });

  it("finds each node by where it lies on a circular orbit", () => {
    const circle = { ecc: 0 };
    /* An ascending node a quarter turn past periapsis, from a craft at periapsis. */
    expect(at("ascending node", 10_000, circle)).toBeCloseTo(
      10_000 + PERIOD / 4,
      6,
    );
    expect(at("descending node", 10_000, circle)).toBeCloseTo(
      10_000 + (3 * PERIOD) / 4,
      6,
    );
  });

  it("has no node on an equatorial orbit", () => {
    expect(at("ascending node", 10_000, { inc: 0 })).toBeUndefined();
    expect(at("descending node", 10_000, { inc: Math.PI })).toBeUndefined();
  });

  it("has an escape path's periapsis once, while it is still ahead", () => {
    const unbound = { ecc: 1.4 };
    expect(at("periapsis", 10_000, unbound)).toBeCloseTo(
      10_100 + PERIOD / 2,
      6,
    );
    expect(at("periapsis", 10_100 + PERIOD, unbound)).toBeUndefined();
    expect(at("apoapsis", 10_000, unbound)).toBeUndefined();
  });
});
