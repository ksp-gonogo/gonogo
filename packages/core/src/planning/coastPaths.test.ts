// @vitest-environment node
import { SolarSystem, type Vec3 } from "@ksp-gonogo/prediction";
import { describe, expect, it } from "vitest";
import { askCoasts, type CoastAnswer, type CoastAsk } from "./coastPaths";

/* Kerbin turned a quarter at UT 0, so the run's axes and the game's differ. */
const system = new SolarSystem(
  "Kerbin",
  [
    {
      name: "Kerbin",
      index: 1,
      radius: 600_000,
      mu: 3.5316e12,
      rotationPeriod: 21_549.425,
      initialRotation: 90,
    },
  ],
  0,
);

const seed = {
  t: 10,
  body: "Kerbin",
  pos: [700_000, 0, 0] as Vec3,
  vel: [0, 2_246, 0] as Vec3,
  until: 1_000,
};

/* Answers the ask's own state at both ends, as a path that goes nowhere. */
const still = (ask: CoastAsk): CoastAnswer => ({
  kind: "integrated",
  centreBodyIndex: ask.bodyIndex,
  states: [
    { ut: ask.ut, pos: ask.pos, vel: ask.vel },
    { ut: ask.toUt, pos: ask.pos, vel: ask.vel },
  ],
});

describe("asking a provider for a run's coasts", () => {
  it("asks on the game's axes and game time, and reads the path back onto the run's", async () => {
    const asks: CoastAsk[] = [];
    const found = await askCoasts(
      {
        paths: async (all) => {
          asks.push(...all);
          return all.map(still);
        },
      },
      system,
      [seed],
      () => false,
    );
    expect(asks).toHaveLength(1);
    expect(asks[0].pos[0]).not.toBeCloseTo(700_000, 0);
    expect(Math.hypot(...asks[0].pos)).toBeCloseTo(700_000, 3);
    expect(asks[0].ut).toBe(10);
    expect(found.coasts).toHaveLength(1);
    const [first] = found.coasts[0].states;
    expect(first.t).toBe(10);
    for (const [i, x] of first.pos.entries())
      expect(x).toBeCloseTo(seed.pos[i], 3);
    expect(found.gaps).toEqual([]);
  });

  it("asks every coast in one request, asks again only for those still being worked on, and keeps a refusal in its own words", async () => {
    const requests: number[] = [];
    let waited = 0;
    const found = await askCoasts(
      {
        paths: async (all) => {
          requests.push(all.length);
          return all.map((ask): CoastAnswer => {
            if (ask.ut === 2_000)
              return {
                kind: "refused",
                refusal: "Not here",
                stillWorking: false,
              };
            return requests.length < 3
              ? { kind: "refused", refusal: "Working", stillWorking: true }
              : still(ask);
          });
        },
      },
      system,
      [seed, { ...seed, t: 2_000, until: 3_000 }],
      () => false,
      async () => {
        waited += 1;
      },
    );
    expect(requests).toEqual([2, 1, 1]);
    expect(waited).toBe(2);
    expect(found.coasts).toHaveLength(1);
    expect(found.gaps.map((g) => g.label)).toEqual(["Not here"]);
  });

  it("asks a coast that entered another body's sphere about that body too, as far as the coast after it", async () => {
    const withMun = new SolarSystem(
      "Kerbin",
      [
        {
          name: "Kerbin",
          index: 1,
          radius: 600_000,
          mu: 3.5316e12,
          rotationPeriod: 21_549.425,
          initialRotation: 90,
        },
        {
          name: "Mun",
          index: 2,
          parent: "Kerbin",
          radius: 200_000,
          mu: 6.5138e10,
          soi: 2_429_559,
        },
      ],
      0,
    );
    const asks: CoastAsk[] = [];
    const found = await askCoasts(
      {
        paths: async (all) => {
          asks.push(...all);
          return all.map((ask) => ({
            ...still(ask),
            centreBodyIndex: ask.centreBodyIndex ?? ask.bodyIndex,
          }));
        },
      },
      withMun,
      [
        { ...seed, until: 20_000, entered: "Mun" },
        { ...seed, t: 20_000, body: "Mun", until: 26_000 },
      ],
      () => false,
    );
    expect(asks.map((a) => a.centreBodyIndex)).toEqual([
      undefined,
      2,
      undefined,
    ]);
    expect(asks[1].toUt).toBe(26_000 + 60);
    expect(found.coasts[0].about?.body).toBe("Mun");
    expect(found.coasts[0].about?.states).toHaveLength(2);
  });

  it("leaves a short coast, and one about a body with no index, on the conic", async () => {
    let asked = 0;
    await askCoasts(
      {
        paths: async (all) => {
          asked += all.length;
          return all.map(still);
        },
      },
      system,
      [
        { ...seed, until: seed.t + 30 },
        { ...seed, body: "Mun" },
      ],
      () => false,
    );
    expect(asked).toBe(0);
  });
});
