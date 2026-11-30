import { describe, expect, it } from "vitest";
import { stepOrbitIn } from "./planningRun";

const ORBIT = {
  sma: 700_000,
  ecc: 0.01,
  inc: 0,
  lan: 0,
  argPe: 0,
  meanAnomalyAtEpoch: 0,
  apoapsis: 107_000,
  periapsis: 93_000,
  mu: 3.5316e12,
};

describe("the orbit a plan step begins on", () => {
  const steps = [
    { stepId: "up", covered: true, reachedAt: 300 },
    {
      stepId: "round",
      covered: true,
      orbitBefore: { t: 900, body: "Kerbin", orbit: ORBIT },
    },
  ];

  it("is the run's, with its time on the game's clock", () => {
    expect(stepOrbitIn({ steps }, 1_000_000, "round")).toEqual({
      ut: 1_000_900,
      body: "Kerbin",
      orbit: ORBIT,
    });
  });

  it("is unknown for a step the run never came to, or does not hold", () => {
    expect(stepOrbitIn({ steps }, 1_000_000, "up")).toBeUndefined();
    expect(stepOrbitIn({ steps }, 1_000_000, "gone")).toBeUndefined();
  });
});
