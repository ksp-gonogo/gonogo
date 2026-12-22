import { velocityAfterBurn } from "@ksp-gonogo/core";
import type { PathSource } from "@ksp-gonogo/prediction";
import { keplerSource } from "@ksp-gonogo/prediction/testing";
import type { CelestialBody, OrbitElements } from "@ksp-gonogo/sitrep-client";
import { beforeAll, describe, expect, it } from "vitest";
import { add, sub } from "../../../prediction/src/math";
import { PullingBodies } from "../../../prediction/src/test/pullingBodies";
import { MINMUS, stockSystem } from "../../../prediction/src/test/system";
import { planBodyTransferOn, stateOfCraft } from "./transferPlan";

const NOW = 77_560;
const KERBIN = 1;
const KERBIN_RADIUS = 600_000;

const stock = [...stockSystem(NOW).bodies, MINMUS];
const catalogue = stock.map(
  (b, index) =>
    ({
      index,
      name: b.name,
      referenceBody: b.parent ?? null,
      radius: b.radius,
      gravParameter: b.mu,
      soi: b.soi ?? null,
      orbitGravParameter: b.orbit?.mu ?? null,
      semiMajorAxis: b.orbit?.sma ?? null,
      eccentricity: b.orbit?.ecc ?? null,
      inclination: b.orbit?.inc ?? null,
      lan: b.orbit?.lan ?? null,
      argumentOfPeriapsis: b.orbit?.argPe ?? null,
      meanAnomalyAtEpoch: b.orbit?.meanAnomalyAtEpoch ?? null,
      epoch: b.orbit?.epoch ?? null,
    }) as CelestialBody,
);
const parkedAbout = (sma: number, mu: number, inc = 0): OrbitElements => ({
  sma,
  ecc: 0,
  inc,
  lan: 0,
  argPe: 0,
  meanAnomalyAtEpoch: 0.4,
  epoch: NOW,
  mu,
});
const FROM_MUN = {
  index: 2,
  craft: parkedAbout(300_000, 65_138_397_520.78069),
};
const FROM_MINMUS = { index: 3, craft: parkedAbout(120_000, MINMUS.mu) };
/* Six degrees, as Minmus's own orbit is tilted. */
const TILTED = {
  index: 3,
  craft: parkedAbout(120_000, MINMUS.mu, Math.PI / 30),
};
const home = (
  moon: { index: number; craft: OrbitElements },
  asked: number,
  source: PathSource,
) =>
  planBodyTransferOn(
    {
      craft: moon.craft,
      craftBody: catalogue[moon.index],
      target: catalogue[KERBIN],
      bodies: catalogue,
      periapsisAltitude: asked,
      nowUt: NOW,
    },
    source,
  );

describe("a planned return from a moon where the game flies conics", () => {
  it.each([
    ["level", FROM_MINMUS],
    ["tilted", TILTED],
  ] as const)("is found from a %s orbit of Minmus", async (_, moon) => {
    const result = await home(moon, 35_000, keplerSource);
    if (result.kind !== "plan") throw new Error(JSON.stringify(result));
    expect(result.plan.transfer?.periapsisAltitude).toBeCloseTo(35_000, 0);
    expect(result.plan.requiredDeltaV).toBeGreaterThan(155);
    expect(result.plan.requiredDeltaV).toBeLessThan(170);
  });

  it("costs 247.382138 m/s from the Mun", async () => {
    const result = await home(FROM_MUN, 35_000, keplerSource);
    if (result.kind !== "plan") throw new Error(JSON.stringify(result));
    expect(result.plan.requiredDeltaV).toBeCloseTo(247.382138, 6);
  });
});

describe("a planned return from a moon where every body pulls on the craft", () => {
  let bodies: PullingBodies;
  beforeAll(async () => {
    bodies = await PullingBodies.from(NOW, [MINMUS]);
  });

  it.each([
    ["the Mun", 35_000, FROM_MUN],
    ["the Mun", 100_000, FROM_MUN],
    ["Minmus", 35_000, FROM_MINMUS],
    ["Minmus", 100_000, FROM_MINMUS],
  ] as const)("from %s is a burn that passes Kerbin at the %d m asked for, and says when", async (_, asked, moon) => {
    const result = await home(moon, asked, bodies);
    if (result.kind !== "plan") throw new Error(JSON.stringify(result));
    const { plan } = result;
    const burnUt = plan.ut.valueOf();
    const seed = stateOfCraft(moon.craft);
    const before = bodies.place(moon.index, seed.ut);
    const lit = bodies.carry(
      {
        pos: add(seed.position, before.pos),
        vel: add(seed.velocity, before.vel),
      },
      seed.ut,
      burnUt,
    );
    const from = bodies.place(moon.index, burnUt);
    const vel = velocityAfterBurn(
      { position: sub(lit.pos, from.pos), velocity: sub(lit.vel, from.vel) },
      plan,
    );
    /* Well clear of the moon and still falling towards Kerbin. */
    const falling = (plan.transfer?.arrivalUt ?? 0) - 3_000;
    const low = bodies.closest(
      KERBIN,
      bodies.carry({ pos: lit.pos, vel: add(vel, from.vel) }, burnUt, falling),
      falling,
    );
    expect(Math.abs(low.radius - KERBIN_RADIUS - asked)).toBeLessThan(500);
    expect(
      Math.abs((plan.transfer?.periapsisAltitude ?? 0) - asked),
    ).toBeLessThan(500);
    expect(Math.abs((plan.transfer?.arrivalUt ?? 0) - low.ut)).toBeLessThan(10);
  });
});
