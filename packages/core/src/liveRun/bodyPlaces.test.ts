import type {
  BodyAsk,
  PathSource,
  PredictionInput,
} from "@ksp-gonogo/prediction";
import { describe, expect, it } from "vitest";
import { heldBodyPlaces } from "./bodyPlaces";

type System = NonNullable<PredictionInput["system"]>;

const ORBIT = {
  ecc: 0,
  inc: 0,
  lan: 0,
  argPe: 0,
  meanAnomalyAtEpoch: 0,
  epoch: 0,
};

/** A planet and a moon close enough in to go round it hundreds of times in a day. */
const system: System = {
  ut: 1_000,
  bodies: [
    { name: "Sun", index: 0, radius: 261_600_000, mu: 1.17e18 },
    {
      name: "Kerbin",
      index: 1,
      parent: "Sun",
      radius: 600_000,
      mu: 3.5316e12,
      orbit: { ...ORBIT, sma: 13_599_840_256 },
    },
    {
      name: "Close",
      index: 2,
      parent: "Kerbin",
      radius: 10_000,
      mu: 1e9,
      orbit: { ...ORBIT, sma: 800_000 },
    },
  ],
};

/** A provider that places a body at the origin at every instant asked, and keeps the asks. */
function countingSource() {
  const asks: BodyAsk[] = [];
  const source: PathSource = {
    bodies: async (ask) => {
      asks.push(ask);
      return {
        kind: "states",
        states: ask.uts.map((ut) => ({
          ut,
          pos: [0, 0, 0] as const,
          vel: [0, 0, 0] as const,
        })),
      };
    },
    paths: async () => undefined,
  };
  return { asks, source };
}

describe("heldBodyPlaces", () => {
  it("answers a longer flight inside the asked span from what was kept, for a body whose grid is at its most points", async () => {
    const { asks, source } = countingSource();
    const held = heldBodyPlaces();
    const day = 86_400;
    await held("k", system, source, day);
    const asked = asks.length;
    const close = asks.find((a) => a.bodyIndex === 2);
    expect(close?.uts.length).toBeGreaterThanOrEqual(4_096);
    await held("k", system, source, day * 1.5);
    expect(asks.length).toBe(asked);
  });

  it("asks once for short flights that each open later than the last, when told the least to ask over", async () => {
    const { asks, source } = countingSource();
    const held = heldBodyPlaces(14_400);
    await held("k", system, source, 100);
    const asked = asks.length;

    for (let ut = 1_100; ut < 28_000; ut += 1_000) {
      await held("k", { ...system, ut }, source, 100);
    }

    expect(asks.length).toBe(asked);
  });
});
