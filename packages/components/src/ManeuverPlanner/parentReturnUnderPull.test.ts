import { velocityAfterBurn } from "@ksp-gonogo/core";
import type { CelestialBody, OrbitElements } from "@ksp-gonogo/sitrep-client";
import { beforeAll, describe, expect, it } from "vitest";
import { add, sub } from "../../../prediction/src/math";
import { PullingBodies } from "../../../prediction/src/test/pullingBodies";
import { stockSystem } from "../../../prediction/src/test/system";
import { planBodyTransferOn, stateOfCraft } from "./transferPlan";

const NOW = 77_560;
const KERBIN = 1;
const KERBIN_RADIUS = 600_000;

const { bodies: stock } = stockSystem(NOW);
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
const MUN = 2;
const PARKED: OrbitElements = {
  sma: 300_000,
  ecc: 0,
  inc: 0,
  lan: 0,
  argPe: 0,
  meanAnomalyAtEpoch: 0.4,
  epoch: NOW,
  mu: 65_138_397_520.78069,
};

describe("a planned return from the Mun where every body pulls on the craft", () => {
  let bodies: PullingBodies;
  beforeAll(async () => {
    bodies = await PullingBodies.from(NOW);
  });

  it.each([
    35_000, 100_000,
  ])("is a burn that passes Kerbin at the %d m asked for, and says when", async (asked) => {
    const result = await planBodyTransferOn(
      {
        craft: PARKED,
        craftBody: catalogue[MUN],
        target: catalogue[KERBIN],
        bodies: catalogue,
        periapsisAltitude: asked,
        nowUt: NOW,
      },
      bodies,
    );
    if (result.kind !== "plan") throw new Error(JSON.stringify(result));
    const { plan } = result;
    const burnUt = plan.ut.valueOf();
    const seed = stateOfCraft(PARKED);
    const before = bodies.place(MUN, seed.ut);
    const lit = bodies.carry(
      {
        pos: add(seed.position, before.pos),
        vel: add(seed.velocity, before.vel),
      },
      seed.ut,
      burnUt,
    );
    const from = bodies.place(MUN, burnUt);
    const vel = velocityAfterBurn(
      { position: sub(lit.pos, from.pos), velocity: sub(lit.vel, from.vel) },
      plan,
    );
    /* Well clear of the Mun and still falling towards Kerbin. */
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
