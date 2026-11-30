import { describe, expect, it, vi } from "vitest";
import type { CoastAsk, PathSource } from "./flightPaths";
import {
  askBodyTable,
  CraftPath,
  ProviderRefused,
  Unanswered,
} from "./providerReads";
import { coast, keplerSource } from "./testing/keplerPaths";

const KERBIN_MU = 3_531_600_000_000;
const R = 700_000;
const SPEED = Math.sqrt(KERBIN_MU / R);
const PERIOD = (2 * Math.PI * R) / SPEED;
const seed = {
  ut: 0,
  position: [R, 0, 0] as [number, number, number],
  velocity: [0, SPEED, 0] as [number, number, number],
};
const KERBIN = { index: 1, mu: KERBIN_MU };
const MUN = {
  orbit: {
    sma: 12_000_000,
    ecc: 0,
    inc: 0,
    lan: 0,
    argPe: 0,
    meanAnomalyAtEpoch: 1.7,
    epoch: 0,
  },
  parentMu: KERBIN_MU,
};
const MUN_PERIOD = 2 * Math.PI * Math.sqrt(12_000_000 ** 3 / KERBIN_MU);

describe("CraftPath", () => {
  it("is asked for the state exactly where a stretch starts, from the answer before it", async () => {
    const asked: CoastAsk[] = [];
    const source: PathSource = {
      ...keplerSource,
      paths: async (asks) => {
        asked.push(...asks);
        return keplerSource.paths(asks);
      },
    };
    const path = new CraftPath(source, KERBIN, seed);
    const from = 12 * PERIOD + 37;
    const read = await path.over({
      from,
      to: from + 2 * PERIOD,
      spacing: PERIOD / 128,
    });
    expect(asked).toHaveLength(2);
    expect(asked[0]).toMatchObject({ ut: 0, toUt: from, maxPoints: 2 });
    expect(asked[1]).toMatchObject({ ut: from, analytic: true });
    const at = from + 0.37 * PERIOD;
    const truth = coast(
      { pos: seed.position, vel: seed.velocity },
      KERBIN_MU,
      at,
    );
    const got = read(at).position;
    expect(
      Math.hypot(got[0] - truth.pos[0], got[1] - truth.pos[1]),
    ).toBeLessThan(1);
  });

  it("starts the next stretch from an answer it already holds rather than the first state", async () => {
    const asked: CoastAsk[] = [];
    const source: PathSource = {
      ...keplerSource,
      paths: async (asks) => {
        asked.push(...asks);
        return keplerSource.paths(asks);
      },
    };
    const path = new CraftPath(source, KERBIN, seed);
    await path.over({ from: 100, to: 100 + PERIOD, spacing: PERIOD / 64 });
    asked.length = 0;
    await path.over({
      from: 100 + PERIOD / 2,
      to: 100 + 2 * PERIOD,
      spacing: PERIOD / 64,
    });
    expect(asked.every((a) => a.ut >= 100)).toBe(true);
  });

  it("does not know the craft outside the stretch it was answered", async () => {
    const path = new CraftPath(keplerSource, KERBIN, seed);
    const read = await path.over({
      from: 100,
      to: 100 + PERIOD,
      spacing: PERIOD / 64,
    });
    expect(() => read(99)).toThrow(Unanswered);
    expect(() => read(100 + PERIOD + 1)).toThrow(Unanswered);
  });

  it("carries the provider's refusal in its own words", async () => {
    const path = new CraftPath(
      {
        ...keplerSource,
        paths: async () => [
          {
            kind: "refused",
            refusal: "Orbit Lab's build is not available to integrate this.",
            stillWorking: true,
          },
        ],
      },
      KERBIN,
      seed,
    );
    await expect(
      path.over({ from: 100, to: 200, spacing: 10 }),
    ).rejects.toMatchObject({
      refusal: "Orbit Lab's build is not available to integrate this.",
      stillWorking: true,
    });
  });

  it("does not know the craft where the provider gave no answer at all", async () => {
    const path = new CraftPath(
      { ...keplerSource, paths: async () => undefined },
      KERBIN,
      seed,
    );
    await expect(
      path.over({ from: 100, to: 200, spacing: 10 }),
    ).rejects.toBeInstanceOf(Unanswered);
  });

  it("records every ask it makes", async () => {
    const onAsk = vi.fn();
    const path = new CraftPath(keplerSource, KERBIN, seed, onAsk);
    await path.over({ from: 100, to: 100 + PERIOD, spacing: PERIOD / 64 });
    expect(onAsk).toHaveBeenCalledTimes(2);
  });
});

describe("askBodyTable", () => {
  const ask = {
    bodyIndex: 2,
    centreBodyIndex: 1,
    from: 0,
    to: 2 * MUN_PERIOD,
    period: MUN_PERIOD,
  };

  it("reads a body between the provider's answers, within a metre", async () => {
    const read = await askBodyTable(keplerSource, ask, MUN);
    const reference = await keplerSource.bodies(
      { ...ask, uts: [0.37 * MUN_PERIOD], answer: "analytic" },
      MUN,
    );
    if (reference.kind !== "states") throw new Error("no reference");
    const got = read(0.37 * MUN_PERIOD).position;
    const truth = reference.states[0].pos;
    expect(Math.hypot(got[0] - truth[0], got[1] - truth[1])).toBeLessThan(1);
    expect(() => read(2 * MUN_PERIOD + 1)).toThrow(Unanswered);
  });

  it("carries the provider's refusal in its own words", async () => {
    await expect(
      askBodyTable(
        {
          ...keplerSource,
          bodies: async () => ({
            kind: "refused",
            refusal: "No provider is elected.",
            stillWorking: true,
          }),
        },
        ask,
        MUN,
      ),
    ).rejects.toEqual(
      expect.objectContaining({
        refusal: "No provider is elected.",
        stillWorking: true,
      }),
    );
    await expect(
      askBodyTable(
        {
          ...keplerSource,
          bodies: async () => ({ kind: "refused", refusal: "x" }),
        },
        ask,
        MUN,
      ),
    ).rejects.toBeInstanceOf(ProviderRefused);
  });

  it("refuses a reply that does not line up with the instants asked", async () => {
    await expect(
      askBodyTable(
        {
          ...keplerSource,
          bodies: async () => ({
            kind: "states",
            states: [{ ut: 0, pos: [0, 0, 0], vel: [0, 0, 0] }],
          }),
        },
        ask,
        MUN,
      ),
    ).rejects.toBeInstanceOf(Unanswered);
  });
});
