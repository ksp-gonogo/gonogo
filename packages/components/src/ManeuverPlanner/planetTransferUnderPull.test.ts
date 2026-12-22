import { velocityAfterBurn } from "@ksp-gonogo/core";
import type { CelestialBody, OrbitElements } from "@ksp-gonogo/sitrep-client";
import { beforeAll, describe, expect, it } from "vitest";
import { sub } from "../../../prediction/src/math";
import { PullingBodies } from "../../../prediction/src/test/pullingBodies";
import { DUNA, stockSystem } from "../../../prediction/src/test/system";
import { planBodyTransferOn, stateOfCraft } from "./transferPlan";

const NOW = 77_560;
const KERBIN = 1;
const DUNA_INDEX = 3;
/* Paths of months between the planets, where a step of an hour's sixth is still short. */
const CRUISING = 600;

const stock = [...stockSystem(NOW).bodies, DUNA];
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
  mu: 3.5316e12,
};

describe("a planned transfer to Duna where every body pulls on the craft", () => {
  let bodies: PullingBodies;
  beforeAll(async () => {
    bodies = await PullingBodies.from(NOW, [DUNA], CRUISING);
  });

  it.each([
    100_000, 1_000_000,
  ])("is a burn that passes Duna at the %d m asked for, and says when", async (asked) => {
    const result = await planBodyTransferOn(
      {
        craft: PARKED,
        craftBody: catalogue[KERBIN],
        target: catalogue[DUNA_INDEX],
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
    /* Outside the sphere of influence and closing on Duna. */
    const closing = (plan.transfer?.arrivalUt ?? 0) - 80_000;
    const there = bodies.carry({ pos: lit.pos, vel }, burnUt, closing);
    const duna = bodies.place(DUNA_INDEX, closing);
    const low = bodies.closest(
      DUNA_INDEX,
      { pos: sub(there.pos, duna.pos), vel: sub(there.vel, duna.vel) },
      closing,
    );
    expect(Math.abs(low.radius - DUNA.radius - asked)).toBeLessThan(500);
    expect(
      Math.abs((plan.transfer?.periapsisAltitude ?? 0) - asked),
    ).toBeLessThan(500);
    expect(Math.abs((plan.transfer?.arrivalUt ?? 0) - low.ut)).toBeLessThan(60);
  }, 300_000);
});
