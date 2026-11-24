// @vitest-environment node
import {
  encounterOn,
  planMoonTransferOn,
  planTransfer,
  SolarSystem,
  type Vec3,
  velocityAfterBurn,
} from "@ksp-gonogo/prediction";
import {
  coast as coastOnConic,
  conicPlaces,
} from "@ksp-gonogo/prediction/testing";
import { describe, expect, it } from "vitest";

const KERBIN = {
  name: "Kerbin",
  radius: 600_000,
  mu: 3.5316e12,
  soi: 84_159_286,
};
const MUN = { radius: 200_000, mu: 6.5138398e10, soi: 2_429_559 };
const MUN_SMA = 12_000_000;
const PARKING = KERBIN.radius + 100_000;

describe("the Flight Plan's and the Maneuver Planner's transfer to the Mun", () => {
  it("is the same burn from a 100 km orbit of Kerbin", async () => {
    const bodies = [
      KERBIN,
      {
        ...MUN,
        name: "Mun",
        parent: KERBIN.name,
        orbit: {
          sma: MUN_SMA,
          ecc: 0,
          inc: 0,
          lan: 0,
          argPe: 0,
          meanAnomalyAtEpoch: 1.7,
          epoch: 0,
        },
      },
    ];
    const system = new SolarSystem(
      KERBIN.name,
      bodies,
      0,
      conicPlaces({ ut: 0, bodies }),
    );
    const rate = Math.sqrt(KERBIN.mu / PARKING ** 3);
    const speed = Math.sqrt(KERBIN.mu / PARKING);
    const craft = (t: number): { position: Vec3; velocity: Vec3 } => ({
      position: [PARKING * Math.cos(rate * t), PARKING * Math.sin(rate * t), 0],
      velocity: [-speed * Math.sin(rate * t), speed * Math.cos(rate * t), 0],
    });
    const start = craft(0);

    const flightPlan = await planTransfer(
      system,
      KERBIN.name,
      { pos: start.position, vel: start.velocity },
      0,
      "Mun",
      15_000,
      120,
      async (_body, from, t) => (at) => coastOnConic(from, KERBIN.mu, at - t),
    );
    const planner = await planMoonTransferOn(
      {
        mu: KERBIN.mu,
        craftPeriod: (2 * Math.PI) / rate,
        nowUt: 0,
        leadSeconds: 120,
        periapsisAltitude: 15_000,
        moon: {
          ...MUN,
          period: 2 * Math.PI * Math.sqrt(MUN_SMA ** 3 / KERBIN.mu),
          state: (t) => {
            const at = system.stateAbout("Mun", t);
            if (!at) throw new Error("no Mun");
            return { position: at.pos, velocity: at.vel };
          },
        },
      },
      async () => craft,
      async (ask) =>
        encounterOn(
          ask.body,
          (at) => coastOnConic(ask.from, KERBIN.mu, at - ask.t),
          ask.t,
          ask.within,
        ),
    );

    if (!flightPlan || !planner) throw new Error("a caller found no transfer");
    expect(flightPlan.at).toBeCloseTo(planner.burnUt, 0);
    expect(flightPlan.dv).toBeCloseTo(planner.deltaV, 1);
    expect(flightPlan.arrivalAt).toBeCloseTo(planner.arrivalUt, 0);
    expect(flightPlan.arrivalPeriapsis).toBeCloseTo(
      planner.periapsisAltitude,
      0,
    );
    const at = craft(planner.burnUt);
    const burn = velocityAfterBurn(at, planner).map(
      (v, i) => v - at.velocity[i],
    );
    flightPlan.burn.forEach((v, i) => {
      expect(v).toBeCloseTo(burn[i], 1);
    });
  });
});
