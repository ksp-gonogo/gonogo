import {
  ANALYTIC_BODY_HORIZON,
  type OrbitElements,
} from "@ksp-gonogo/sitrep-client";
import { describe, expect, it } from "vitest";
import type { CelestialBody } from "../TrackingStation/useCelestialBodies";
import {
  celestialToOrbitElements,
  porkchopAxes,
} from "../TransferWindow/transferData";
import { bodyElements, planBodyTransferOn } from "./transferPlan";

const SUN = 1.1723328e18;
const PLANET = 3.5316e12;
const BOTH = SUN + PLANET;

function body(over: Partial<CelestialBody> & { index: number }): CelestialBody {
  return {
    name: null,
    referenceBody: "Sun",
    radius: 600_000,
    soi: 84_000_000,
    gravParameter: PLANET,
    semiMajorAxis: 13_599_840_256,
    eccentricity: 0,
    inclination: 0,
    lan: 0,
    argumentOfPeriapsis: 0,
    meanAnomalyAtEpoch: 0,
    epoch: 0,
    orbitGravParameter: BOTH,
    horizon: ANALYTIC_BODY_HORIZON,
    deterministic: false,
    period: 9_000_000,
    ...over,
  } as CelestialBody;
}

const sun = body({
  index: 0,
  name: "Sun",
  referenceBody: null,
  gravParameter: SUN,
});
const origin = body({ index: 1, name: "Kerbin" });
const dest = body({ index: 6, name: "Duna", semiMajorAxis: 20_726_155_264 });

describe("a planner given bodies whose orbits state their own parameter", () => {
  const bodies = [sun, origin, dest];

  it("moves each body about that parameter", () => {
    expect(bodyElements(dest, bodies)?.mu).toBe(BOTH);
    expect(celestialToOrbitElements(dest, bodies)?.mu).toBe(BOTH);
  });

  it("flies the transfer itself about the central body's own gravity", () => {
    expect(porkchopAxes({ origin, dest, bodies, nowUt: 0 })?.muParent).toBe(
      SUN,
    );
  });

  it("plans no transfer between planets while the central body's gravity has not arrived", async () => {
    const craft: OrbitElements = {
      sma: 700_000,
      ecc: 0,
      inc: 0,
      lan: 0,
      argPe: 0,
      meanAnomalyAtEpoch: 0,
      epoch: 0,
      mu: PLANET,
    };
    const unlit = [{ ...sun, gravParameter: null }, origin, dest];
    const never = () => Promise.reject(new Error("nothing should be asked"));

    const result = await planBodyTransferOn(
      {
        craft,
        craftBody: origin,
        target: dest,
        bodies: unlit,
        nowUt: 0,
        periapsisAltitude: 100_000,
      },
      { paths: never, bodies: never } as never,
    );

    expect(result).toEqual({ kind: "none" });
  });
});
