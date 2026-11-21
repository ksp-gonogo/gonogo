// @vitest-environment node
import { SolarSystem, type Vec3 } from "@ksp-gonogo/prediction";
import { describe, expect, it } from "vitest";
import {
  askCoasts,
  type CoastAnswer,
  type CoastAsk,
  merged,
  unsettledBurns,
} from "./coastPaths";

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

describe("asking a provider to fly a run's burns", () => {
  const burn = {
    ...seed,
    until: 16,
    windows: [
      { t: 10, force: [0, 60, 0] as Vec3, mass: 4, massFlow: 0.017 },
      { t: 12, force: [0, 58, 0] as Vec3, mass: 3.966, massFlow: 0.017 },
      { t: 14, force: [0, 56, 0] as Vec3, mass: 3.932, massFlow: 0.017 },
    ],
  };

  it("asks each burn with its windows on the game's axes and time, its mass flow in kg/s, and a point a second", async () => {
    const asked = { ...burn, run: 0, index: 0 };
    const asks: CoastAsk[] = [];
    const found = await askCoasts(
      {
        paths: async (all) => {
          asks.push(...all);
          return all.map(still);
        },
      },
      system,
      [],
      () => false,
      undefined,
      [asked],
    );
    expect(asks).toHaveLength(1);
    const [ask] = asks;
    expect(ask.burn?.map((w) => w.ut)).toEqual([10, 12, 14]);
    expect(ask.burn?.[0].massFlow).toBeCloseTo(17, 9);
    expect(Math.hypot(...(ask.burn?.[0].force ?? [0, 0, 0]))).toBeCloseTo(
      60,
      9,
    );
    expect(ask.burn?.[0].force[1]).not.toBeCloseTo(60, 3);
    expect(ask.maxPoints).toBe(7);
    expect(found.burns).toHaveLength(1);
    expect(found.burnBySeed.get(asked)).toBe(found.burns[0]);
  });

  it("reports why the provider would not fly a burn, apart from the coasts' gaps", async () => {
    const found = await askCoasts(
      {
        paths: async (all) =>
          all.map(
            (): CoastAnswer => ({
              kind: "refused",
              refusal: "The elected propagation provider cannot fly a burn.",
              stillWorking: false,
            }),
          ),
      },
      system,
      [],
      () => false,
      undefined,
      [{ ...burn, run: 0, index: 0 }],
    );
    expect(found.burns).toEqual([]);
    expect(found.burnRefusal).toBe(
      "The elected propagation provider cannot fly a burn.",
    );
  });
});

describe("whether a run's burns settled under the provider's gravity", () => {
  const burn = {
    ...seed,
    until: 16,
    windows: [{ t: 10, force: [0, 60, 0] as Vec3, mass: 4, massFlow: 0.017 }],
  };
  /* The paths the runs rode: the seed's own state at both ends, for runs 0 and 1. */
  const rode = (run: number) => ({
    run,
    index: 0,
    t: burn.t,
    body: "Kerbin",
    states: [
      { t: 10, pos: seed.pos, vel: seed.vel },
      { t: 16, pos: seed.pos, vel: seed.vel },
    ],
  });
  const ridden = [rode(0), rode(1)];
  /* A provider that flies the final windows to an end `off` metres and m/s from where the run rode. */
  const flying = (off: number) => ({
    paths: async (all: readonly CoastAsk[]) =>
      all.map((ask): CoastAnswer => {
        const end: Vec3 = [ask.pos[0] + off, ask.pos[1], ask.pos[2]];
        const endVel: Vec3 = [ask.vel[0] + off / 1_000, ask.vel[1], ask.vel[2]];
        return {
          kind: "integrated",
          centreBodyIndex: ask.bodyIndex,
          states: [
            { ut: ask.ut, pos: ask.pos, vel: ask.vel },
            { ut: ask.toUt, pos: end, vel: endVel },
          ],
        };
      }),
  });

  it("counts no run when the provider flies the final windows to where the run rode", async () => {
    const checked = await unsettledBurns(
      flying(0),
      system,
      [
        { run: 0, burns: [burn] },
        { run: 1, burns: [burn] },
      ],
      ridden,
      () => false,
    );
    expect(checked.runs).toBe(0);
    expect(checked.of).toBe(2);
    expect(checked.residuals[0].position).toBeCloseTo(0, 6);
  });

  it("counts a run whose burn the provider's gravity carries elsewhere, and one with no path to ride", async () => {
    const elsewhere = await unsettledBurns(
      flying(500),
      system,
      [{ run: 0, burns: [burn] }],
      ridden,
      () => false,
    );
    expect(elsewhere.runs).toBe(1);
    expect(elsewhere.residuals[0].position).toBeCloseTo(500, 3);
    const unridden = await unsettledBurns(
      flying(0),
      system,
      [{ run: 0, burns: [{ ...burn, t: 11 }] }],
      ridden,
      () => false,
    );
    expect(unridden.runs).toBe(1);
  });
});

describe("a burn's windows as they are asked", () => {
  it("joins windows that push the same way while the mass falls as the first one's flow says, so a constant-thrust burn is one window", () => {
    const steady = [0, 2, 4].map((t) => ({
      t,
      force: [0, 60, 0] as Vec3,
      mass: 4 - 0.017 * t,
      massFlow: 0.017,
    }));
    expect(merged(steady)).toEqual([steady[0]]);
    const turning = steady.map((w, i) => ({
      ...w,
      force: [i * 5, 60, 0] as Vec3,
    }));
    expect(merged(turning)).toHaveLength(3);
    const throttled = [steady[0], { ...steady[1], mass: 3.99 }];
    expect(merged(throttled)).toHaveLength(2);
  });
});
