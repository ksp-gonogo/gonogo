import { velocityAfterBurn } from "@ksp-gonogo/core";
import type { CelestialBody, OrbitElements } from "@ksp-gonogo/sitrep-client";
import { beforeAll, describe, expect, it } from "vitest";
import { sub } from "../../../prediction/src/math";
import { PullingBodies } from "../../../prediction/src/test/pullingBodies";
import { stockSystem } from "../../../prediction/src/test/system";
import { planBodyTransferOn, stateOfCraft } from "./transferPlan";

const NOW = 77_560;
const MUN = 2;
const MUN_RADIUS = 200_000;
const KERBIN_MU = 3.5316e12;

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
const PARKED: OrbitElements = {
  sma: 700_000,
  ecc: 0,
  inc: 0,
  lan: 0,
  argPe: 0,
  meanAnomalyAtEpoch: 0.4,
  epoch: NOW,
  mu: KERBIN_MU,
};

describe("a planned transfer to the Mun where every body pulls on the craft", () => {
  let bodies: PullingBodies;
  beforeAll(async () => {
    bodies = await PullingBodies.from(NOW);
  });

  it.each([
    15_000, 100_000,
  ])("is a burn that passes the Mun at the %d m asked for, and says when", async (asked) => {
    const result = await planBodyTransferOn(
      {
        craft: PARKED,
        craftBody: catalogue[1],
        target: catalogue[MUN],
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
    const lit = bodies.carry(
      { pos: seed.position, vel: seed.velocity },
      seed.ut,
      burnUt,
    );
    const vel = velocityAfterBurn(
      { position: lit.pos, velocity: lit.vel },
      plan,
    );
    /* Halfway there the craft is climbing from Kerbin and falling towards the Mun. */
    const middle = burnUt + 12_000;
    const there = bodies.carry({ pos: lit.pos, vel }, burnUt, middle);
    const mun = bodies.place(MUN, middle);
    const low = bodies.closest(
      MUN,
      { pos: sub(there.pos, mun.pos), vel: sub(there.vel, mun.vel) },
      middle,
    );
    expect(Math.abs(low.radius - MUN_RADIUS - asked)).toBeLessThan(500);
    expect(
      Math.abs((plan.transfer?.periapsisAltitude ?? 0) - asked),
    ).toBeLessThan(500);
    expect(Math.abs((plan.transfer?.arrivalUt ?? 0) - low.ut)).toBeLessThan(10);
  });
});
