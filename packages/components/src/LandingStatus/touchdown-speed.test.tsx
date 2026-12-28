import { Situation } from "@ksp-gonogo/sitrep-sdk";
import { act, renderHook } from "@ksp-gonogo/sitrep-sdk/testing";
import { describe, expect, it } from "vitest";
import { setupStreamFixture } from "../test/setupStreamFixture";
import { useLandingModel } from "./useLandingModel";

const KERBIN = {
  index: 1,
  name: "Kerbin",
  radius: 600_000,
  mu: 3.5316e12,
  gravParameter: 3.5316e12,
};
const MUN = {
  index: 2,
  name: "Mun",
  radius: 200_000,
  mu: 6.5138398e10,
  gravParameter: 6.5138398e10,
};

interface Reading {
  t: number;
  height: number;
  vertical: number;
  speed?: number;
}

/** A capsule with no engine: propulsion is reported, and gives nothing. */
const ENGINE_OFF = { currentThrust: 0, totalMass: 1.5, dryMass: 1.2 };
const ENGINE_BRAKING = { currentThrust: 25, totalMass: 1.5, dryMass: 1.2 };

async function descent({
  propulsion = ENGINE_OFF as object | null,
  landing = null as object | null,
  body = KERBIN,
} = {}) {
  const fixture = setupStreamFixture({ suspendFrames: true, pinnedUt: 100 });
  const { result } = renderHook(() => useLandingModel(), {
    wrapper: fixture.Provider,
  });
  const identity = (situation: number, t: number) =>
    fixture.emit(
      "vessel.identity",
      {
        vesselId: "capsule",
        name: "Capsule",
        vesselType: 0,
        situation,
        parentBodyIndex: body.index,
      },
      { validAt: t },
    );
  await act(async () => {
    fixture.emit(
      "trackingStation.bodies",
      { bodies: [{ ...body, parentIndex: 0, orbit: null }] },
      { validAt: 0 },
    );
    fixture.emit(
      "vessel.orbit",
      {
        referenceBodyIndex: body.index,
        sma: 300_000,
        ecc: 0.99,
        inc: 0,
        lan: 0,
        argPe: 0,
        meanAnomalyAtEpoch: 0,
        epoch: 0,
        mu: body.mu,
      },
      { validAt: 0 },
    );
  });
  return {
    async fly(...readings: Reading[]) {
      for (const { t, height, vertical, speed } of readings) {
        await act(async () => {
          identity(Situation.Flying, t);
          if (propulsion !== null)
            fixture.emit("vessel.propulsion", propulsion, { validAt: t });
          if (landing !== null)
            fixture.emit("vessel.landing", landing, { validAt: t });
          fixture.emit(
            "vessel.flight",
            {
              altitudeAsl: 100 + height,
              altitudeTerrain: height,
              verticalSpeed: vertical,
              surfaceSpeed: speed ?? Math.abs(vertical),
            },
            { validAt: t },
          );
        });
      }
    },
    async comeToRest(t: number) {
      await act(async () => identity(Situation.Landed, t));
    },
    touchdownSpeed: () => result.current.touchdownSpeed,
  };
}

/* The readings of a one-parachute capsule dropped under FAR, off the wire: the third was taken inside the impact. */
const UNDER_CHUTE: Reading[] = [
  { t: 74.96, height: 16.19, vertical: -9.604 },
  { t: 76, height: 6.204, vertical: -9.599 },
];
const MID_IMPACT: Reading = {
  t: 77.04,
  height: 2.485,
  vertical: -2.055,
  speed: 2.064,
};
const SETTLING: Reading = {
  t: 78.08,
  height: 2.147,
  vertical: 0.062,
  speed: 0.489,
};

describe("the touchdown speed Landing Status keeps", () => {
  it("is the speed of the fall on a recorded drop, not the one read inside the impact", async () => {
    const craft = await descent();
    await craft.fly(...UNDER_CHUTE, MID_IMPACT, SETTLING);
    await craft.comeToRest(78.08);
    expect(craft.touchdownSpeed()).toBeCloseTo(9.599, 3);
  });

  it("is the slow speed an engine really braked to, read once before the ground", async () => {
    const craft = await descent({ propulsion: ENGINE_BRAKING });
    await craft.fly(...UNDER_CHUTE, MID_IMPACT);
    await craft.comeToRest(78.08);
    expect(craft.touchdownSpeed()).toBeCloseTo(2.064, 3);
  });

  it("is the speed of the fall on a recorded Mun landing, whose engine at hover could not have slowed it", async () => {
    const craft = await descent({
      body: MUN,
      propulsion: { currentThrust: 10.35, totalMass: 6.56, dryMass: 4 },
    });
    await craft.fly(
      { t: 74.96, height: 9.3, vertical: -2.99 },
      { t: 76, height: 6.39, vertical: -1.61, speed: 1.64 },
    );
    await craft.comeToRest(77.04);
    expect(craft.touchdownSpeed()).toBeCloseTo(2.99, 3);
  });

  it("follows a late braking burn that a strong engine can make, down to the speed it reached", async () => {
    const craft = await descent({
      propulsion: { currentThrust: 60, totalMass: 1.5, dryMass: 1.2 },
    });
    await craft.fly(
      { t: 74.96, height: 40, vertical: -30 },
      { t: 76, height: 6, vertical: -5 },
    );
    await craft.comeToRest(77.04);
    expect(craft.touchdownSpeed()).toBeCloseTo(5, 3);
  });

  it("is kept through a bounce, which lasts less than the time that counts as flying again", async () => {
    const craft = await descent();
    await craft.fly(
      ...UNDER_CHUTE,
      { t: 77.04, height: 2.5, vertical: 3 },
      { t: 78.08, height: 4, vertical: -1 },
      { t: 79.12, height: 2.2, vertical: -4 },
    );
    await craft.comeToRest(80.16);
    expect(craft.touchdownSpeed()).toBeCloseTo(9.599, 3);
  });

  it("is taken afresh once the craft has been off the ground long enough to be flying again", async () => {
    const craft = await descent();
    await craft.fly(...UNDER_CHUTE);
    await craft.comeToRest(77);
    await craft.fly(
      { t: 80, height: 8, vertical: 5 },
      { t: 92, height: 6, vertical: -3 },
    );
    await craft.comeToRest(93);
    expect(craft.touchdownSpeed()).toBeCloseTo(3, 3);
  });

  it("follows a fall that slows above the contact height, where nothing can have struck it", async () => {
    const craft = await descent();
    await craft.fly(
      { t: 74, height: 400, vertical: -60 },
      { t: 75, height: 370, vertical: -9 },
    );
    await craft.comeToRest(90);
    expect(craft.touchdownSpeed()).toBeCloseTo(9, 3);
  });

  it("keeps the last airborne reading when the landed flag arrives after it", async () => {
    const craft = await descent();
    await craft.fly(...UNDER_CHUTE);
    await craft.comeToRest(77.04);
    expect(craft.touchdownSpeed()).toBeCloseTo(9.599, 3);
  });

  it("takes the last reading before the flag where no thrust is reported to judge a blow by", async () => {
    const craft = await descent({ propulsion: null });
    await craft.fly(...UNDER_CHUTE, MID_IMPACT);
    await craft.comeToRest(78.08);
    expect(craft.touchdownSpeed()).toBeCloseTo(2.064, 3);
  });

  it("takes the last reading before the flag while a parachute has still to open and slow the craft", async () => {
    const craft = await descent({
      landing: { fullDeployTouchdownSpeed: 2 },
    });
    await craft.fly(...UNDER_CHUTE, MID_IMPACT);
    await craft.comeToRest(78.08);
    expect(craft.touchdownSpeed()).toBeCloseTo(2.064, 3);
  });
});
