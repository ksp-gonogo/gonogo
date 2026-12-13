import { keplerSource } from "@ksp-gonogo/prediction/testing";
import { value } from "@ksp-gonogo/sitrep-sdk";
import { describe, expect, it } from "vitest";
import { askBurnPath } from "./burnPath";
import {
  buildCurrentOrbit,
  captureFault,
  computeBurnTrueAnomaly,
  computeMu,
  computePlan,
  computeRelInc,
  isSequence,
  meetsSurfaceBeforeBurn,
  type PlanInputs,
} from "./planning";

describe("computePlan with a custom burn", () => {
  const orbit = {
    sma: 700_000,
    eccentricity: 0.01,
    ApR: 707_000,
    PeR: 693_000,
    timeToAp: value("s", 900),
    timeToPe: value("s", 1800),
  };
  const inputs = (patch: Partial<PlanInputs>): PlanInputs => ({
    preset: "custom-apo",
    currentOrbit: orbit,
    currentUT: value("ut", 1000),
    mu: 3.5e12,
    prograde: 0,
    normal: 0,
    radial: 0,
    burnInSeconds: 60,
    utMode: "relative",
    burnAtUT: 0,
    trueAnomaly: 0,
    argPe: 0,
    inclination: 0,
    targetInclination: 0,
    targetInclinationLive: undefined,
    targetLanLive: undefined,
    lan: 0,
    bodyRadius: 600_000,
    targetAltitudeKm: 100,
    targetSma: undefined,
    targetPeA: undefined,
    targetArgPe: undefined,
    targetTrueAnomaly: undefined,
    targetPeriod: undefined,
    standoffMeters: 500,
    ...patch,
  });

  it.each([
    "custom-apo",
    "custom-peri",
    "custom-ut",
  ] as const)("plans no node for %s until a component is entered", async (preset) => {
    const { at } = await askBurnPath(
      keplerSource,
      {
        ut: 1000,
        mu: 3.5e12,
        orbitedIndex: 1,
        sma: 700_000,
        ecc: 0.01,
        inclination: 0,
        lan: 0,
        argPe: 0,
        trueAnomaly: 0,
      },
      1000 + 3 * 5_800,
    );
    expect(computePlan(inputs({ preset, burnState: at }))).toBeNull();
    expect(
      computePlan(inputs({ preset, prograde: 10, burnState: at })),
    ).not.toBeNull();
  });

  it("plans no custom burn at an instant until the provider has answered the craft's path", () => {
    expect(
      computePlan(inputs({ preset: "custom-ut", prograde: 10 })),
    ).toBeNull();
  });
});

describe("computeMu", () => {
  it("uses vis-viva when orbitalSpeed/radius/sma are all finite", () => {
    // μ = v²·a·r / (2a - r), on LKO-ish numbers so μ ≈ Kerbin's.
    const sma = 700_000;
    const r = 700_000;
    const v = 2300;
    const result = computeMu(v, r, sma, undefined);
    expect(result).toBeCloseTo((v * v * sma * r) / (2 * sma - r), 0);
  });

  it("falls back to Kepler's 3rd when vis-viva inputs are missing", () => {
    // 4π²a³/T².
    const sma = 700_000;
    const T = 3600;
    const result = computeMu(undefined, undefined, sma, T);
    expect(result).toBeCloseTo((4 * Math.PI ** 2 * sma ** 3) / (T * T), 0);
  });

  it("returns 0 when no formula has usable inputs", () => {
    expect(computeMu(undefined, undefined, undefined, undefined)).toBe(0);
    expect(computeMu(0, 0, 700_000, undefined)).toBe(0);
  });
});

describe("buildCurrentOrbit", () => {
  it("builds a CurrentOrbit when all fields are finite", () => {
    const orbit = buildCurrentOrbit({
      sma: 700_000,
      ecc: 0.01,
      ApR: 707_000,
      PeR: 693_000,
      timeToAp: 900,
      timeToPe: 1800,
    });
    expect(orbit).toEqual({
      sma: 700_000,
      eccentricity: 0.01,
      ApR: 707_000,
      PeR: 693_000,
      timeToAp: value("s", 900),
      timeToPe: value("s", 1800),
    });
  });

  it("returns null when any field is missing or non-finite", () => {
    expect(
      buildCurrentOrbit({
        sma: undefined,
        ecc: 0.01,
        ApR: 707_000,
        PeR: 693_000,
        timeToAp: 900,
        timeToPe: 1800,
      }),
    ).toBeNull();
    expect(
      buildCurrentOrbit({
        sma: Number.NaN,
        ecc: 0.01,
        ApR: 707_000,
        PeR: 693_000,
        timeToAp: 900,
        timeToPe: 1800,
      }),
    ).toBeNull();
  });
});

describe("computeRelInc", () => {
  it("returns 0 for coplanar same-LAN orbits", () => {
    expect(computeRelInc(30, 0, 30, 0)).toBeCloseTo(0, 5);
  });

  it("returns the inclination delta when LANs match", () => {
    const result = computeRelInc(0, 0, 45, 0);
    expect(result).toBeCloseTo(45, 5);
  });

  it("returns null when any input is missing", () => {
    expect(computeRelInc(undefined, 0, 0, 0)).toBeNull();
    expect(computeRelInc(0, undefined, 0, 0)).toBeNull();
  });
});

describe("computeBurnTrueAnomaly", () => {
  const orbit = {
    sma: 700_000,
    eccentricity: 0.01,
    ApR: 707_000,
    PeR: 693_000,
    timeToAp: value("s", 900),
    timeToPe: value("s", 1800),
  };

  it("returns 180° for custom-apo and 0° for custom-peri", () => {
    expect(
      computeBurnTrueAnomaly({
        preset: "custom-apo",
        currentOrbit: orbit,
        currentUT: value("ut", 1000),
        mu: 3.5e12,
        trueAnomaly: 0,
        utMode: "relative",
        burnAtUT: 0,
        burnInSeconds: 60,
      }),
    ).toBe(180);
    expect(
      computeBurnTrueAnomaly({
        preset: "custom-peri",
        currentOrbit: orbit,
        currentUT: value("ut", 1000),
        mu: 3.5e12,
        trueAnomaly: 0,
        utMode: "relative",
        burnAtUT: 0,
        burnInSeconds: 60,
      }),
    ).toBe(0);
  });

  it("returns null outside custom-* presets", () => {
    expect(
      computeBurnTrueAnomaly({
        preset: "circularize-apo",
        currentOrbit: orbit,
        currentUT: value("ut", 1000),
        mu: 3.5e12,
        trueAnomaly: 0,
        utMode: "relative",
        burnAtUT: 0,
        burnInSeconds: 60,
      }),
    ).toBeNull();
  });

  it("returns null when telemetry isn't ready", () => {
    expect(
      computeBurnTrueAnomaly({
        preset: "custom-apo",
        currentOrbit: null,
        currentUT: value("ut", 1000),
        mu: 3.5e12,
        trueAnomaly: 0,
        utMode: "relative",
        burnAtUT: 0,
        burnInSeconds: 60,
      }),
    ).toBeNull();
    expect(
      computeBurnTrueAnomaly({
        preset: "custom-apo",
        currentOrbit: orbit,
        currentUT: undefined,
        mu: 3.5e12,
        trueAnomaly: 0,
        utMode: "relative",
        burnAtUT: 0,
        burnInSeconds: 60,
      }),
    ).toBeNull();
  });

  it("returns null on custom-ut when burnUT is in the past", () => {
    expect(
      computeBurnTrueAnomaly({
        preset: "custom-ut",
        currentOrbit: orbit,
        currentUT: value("ut", 1000),
        mu: 3.5e12,
        trueAnomaly: 0,
        utMode: "absolute",
        burnAtUT: 500,
        burnInSeconds: 0,
      }),
    ).toBeNull();
  });
});

describe("meetsSurfaceBeforeBurn", () => {
  const MUN_MU = 6.5138398e10;
  const sma = 189_150;
  const half = Math.PI * Math.sqrt(sma ** 3 / MUN_MU);
  const base = {
    preset: "circularize-apo" as const,
    mu: MUN_MU,
    sma,
    ecc: 0.21597,
    PeR: 148_300,
    bodyRadius: 200_000,
  };

  it("is true when a descent below the surface comes before the apoapsis", () => {
    expect(
      meetsSurfaceBeforeBurn({
        ...base,
        timeToPe: 300,
        timeToAp: 300 + half,
      }),
    ).toBe(true);
  });

  it("is true for a burn at the periapsis that is under the surface", () => {
    expect(
      meetsSurfaceBeforeBurn({
        ...base,
        preset: "circularize-peri",
        timeToPe: 300,
        timeToAp: 300 + half,
      }),
    ).toBe(true);
  });

  it("is false on the way up, where the apoapsis comes before the descent", () => {
    expect(
      meetsSurfaceBeforeBurn({
        ...base,
        timeToAp: 100,
        timeToPe: 100 + half,
      }),
    ).toBe(false);
  });

  it("is false when the periapsis is above the surface", () => {
    expect(
      meetsSurfaceBeforeBurn({
        ...base,
        PeR: 230_000 - 2 * 20_000,
        ecc: 0.05,
        sma: 210_000,
        bodyRadius: 150_000,
        timeToPe: 300,
        timeToAp: 300 + half,
      }),
    ).toBe(false);
  });

  it("is true for a Hohmann transfer started at an apoapsis the path meets the surface before", () => {
    expect(
      meetsSurfaceBeforeBurn({
        ...base,
        preset: "hohmann-to-altitude",
        timeToPe: 300,
        timeToAp: 300 + half,
      }),
    ).toBe(true);
  });

  it("is false for a burn at a chosen instant", () => {
    expect(
      meetsSurfaceBeforeBurn({
        ...base,
        preset: "custom-ut",
        timeToPe: 300,
        timeToAp: 300 + half,
      }),
    ).toBe(false);
  });
});

describe("captureFault", () => {
  const BODY_R = 600_000;
  const ATMOSPHERE = 70_000;
  const SOI = 84_000_000;

  it("accepts a target between the atmosphere and the sphere of influence", () => {
    expect(captureFault(BODY_R + 100_000, BODY_R, ATMOSPHERE, SOI)).toBeNull();
  });

  it("refuses a target inside the atmosphere, naming where it ends", () => {
    expect(captureFault(BODY_R + 30_000, BODY_R, ATMOSPHERE, SOI)).toEqual({
      kind: "inside-atmosphere",
      limitAltitude: ATMOSPHERE,
    });
  });

  it("refuses a target under the surface of a body with no atmosphere", () => {
    expect(captureFault(BODY_R - 1, BODY_R, undefined, SOI)).toEqual({
      kind: "below-surface",
    });
    expect(captureFault(BODY_R, BODY_R, undefined, SOI)).toBeNull();
  });

  it("refuses a target at or beyond the sphere of influence", () => {
    expect(captureFault(SOI, BODY_R, ATMOSPHERE, SOI)).toEqual({
      kind: "outside-influence",
      limitAltitude: SOI - BODY_R,
    });
  });

  it("bounds nothing above when the sphere of influence is unknown", () => {
    expect(captureFault(1e12, BODY_R, ATMOSPHERE, undefined)).toBeNull();
  });
});

describe("computePlan for a Hohmann from a path that does not stay above the air", () => {
  const RADIUS = 600_000;
  const MU = 3.5316e12;
  const inputs = (periapsis: number, apoapsis: number): PlanInputs => ({
    preset: "hohmann-to-altitude",
    currentOrbit: {
      sma: RADIUS + (apoapsis + periapsis) / 2,
      eccentricity:
        (apoapsis - periapsis) / (2 * RADIUS + apoapsis + periapsis),
      ApR: RADIUS + apoapsis,
      PeR: RADIUS + periapsis,
      timeToAp: value("s", 100),
      timeToPe: value("s", 700),
    },
    currentUT: value("ut", 1000),
    mu: MU,
    prograde: 0,
    normal: 0,
    radial: 0,
    burnInSeconds: 0,
    utMode: "relative",
    burnAtUT: 0,
    trueAnomaly: 0,
    argPe: 0,
    inclination: 0,
    targetInclination: 0,
    targetInclinationLive: undefined,
    targetLanLive: undefined,
    lan: 0,
    bodyRadius: RADIUS,
    atmosphereDepth: 70_000,
    targetAltitudeKm: 200,
    targetSma: undefined,
    targetPeA: undefined,
    targetArgPe: undefined,
    targetTrueAnomaly: undefined,
    targetPeriod: undefined,
    standoffMeters: 0,
  });
  const first = (periapsis: number, apoapsis: number) => {
    const plan = computePlan(inputs(periapsis, apoapsis));
    if (!plan || !isSequence(plan)) throw new Error("no sequence");
    return plan.burns;
  };

  it("starts at apoapsis where the periapsis is under the surface", () => {
    const [raise, round] = first(-500_000, 80_000);
    expect(raise?.ut.magnitude).toBe(1100);
    expect(raise?.prograde).toBeCloseTo(1216, 0);
    expect(round?.prograde).toBeCloseTo(87, 0);
  });

  it("starts at apoapsis where the periapsis is inside the atmosphere", () => {
    expect(first(40_000, 80_000)[0]?.ut.magnitude).toBe(1100);
  });

  it("starts at periapsis to raise an orbit that is clear of the air", () => {
    expect(first(75_000, 80_000)[0]?.ut.magnitude).toBe(1700);
  });
});
