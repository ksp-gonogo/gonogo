import { describe, expect, it } from "vitest";
import { type Elements, isClosed, orbitalPeriod } from "./kepler";

const MU = 3.5316e12;
const circular = (sma: number): Elements => ({
  sma,
  ecc: 0,
  inc: 0,
  lan: 0,
  argPe: 0,
  meanAnomalyAtEpoch: 0,
  epoch: 0,
  mu: MU,
});

describe("orbitalPeriod", () => {
  it("is Kepler's period for a closed orbit", () => {
    expect(orbitalPeriod(circular(700_000))).toBeCloseTo(
      2 * Math.PI * Math.sqrt(700_000 ** 3 / MU),
      6,
    );
  });

  it("is null for an open conic", () => {
    expect(orbitalPeriod({ ...circular(700_000), ecc: 1.2 })).toBeNull();
    expect(isClosed(circular(-700_000))).toBe(false);
  });
});
