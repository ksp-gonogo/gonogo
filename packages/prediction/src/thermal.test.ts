import { describe, expect, it } from "vitest";
import type { Vec3 } from "./math";
import {
  type BodyThermalFigures,
  bodyThermalStats,
  type CurveKey,
  evaluateCurve,
  type ThermalMoment,
  vesselTemperature,
} from "./thermal";

/* The inputs and values of mod/Gonogo.KSP.Tests/Thermal/ThermalGoldenTests.cs, whose C# transcription of the game's functions computed them. */
const SIGMA = 5.670373e-8;
const STAR_DISTANCE = 13_599_840_256;
const LUMINOSITY = 1360 * 4 * Math.PI * STAR_DISTANCE * STAR_DISTANCE;

const unit = (x: number, y: number, z: number): Vec3 => {
  const n = Math.hypot(x, y, z);
  return [x / n, y / n, z / n];
};

const keys = (...k: number[]): CurveKey[] => {
  const out: CurveKey[] = [];
  for (let i = 0; i < k.length; i += 4)
    out.push({
      at: Math.fround(k[i]),
      value: Math.fround(k[i + 1]),
      inSlope: Math.fround(k[i + 2]),
      outSlope: Math.fround(k[i + 3]),
    });
  return out;
};

const mun: BodyThermalFigures = {
  radius: 200_000,
  emissivity: 0.95,
  albedo: 0.1,
  solarDayLength: 141_115.4,
  coreTemperatureOffset: 0,
  rotationPeriod: 138_984.4,
  inclination: 0,
};

const kerbin: BodyThermalFigures = {
  radius: 600_000,
  emissivity: 0.9,
  albedo: 0.35,
  solarDayLength: 21_600,
  coreTemperatureOffset: 0,
  rotationPeriod: 21_549.425,
  inclination: 0,
  air: {
    seaLevelTemperature: 288.15,
    latitudeTemperatureBias: keys(
      0,
      17,
      0,
      -0.03,
      40,
      0,
      -0.6,
      -0.6,
      90,
      -26,
      -0.1,
      0,
    ),
    latitudeTemperatureSunMult: keys(
      0,
      9,
      0,
      0,
      40,
      14.2,
      0.1,
      0.1,
      90,
      9,
      -0.03,
      0,
    ),
    axialTemperatureSunBias: keys(
      0,
      -2,
      0,
      0,
      90,
      0,
      0.05,
      0.05,
      180,
      2,
      0,
      0,
      270,
      0,
      -0.05,
      -0.05,
      360,
      -2,
      0,
      0,
    ),
    axialTemperatureSunMult: keys(0, 0, 0, 0, 90, 1, 0, 0),
    eccentricityTemperatureBias: keys(0, 0, 0, 3, 1, 3, 3, 0),
  },
};

const moment = (
  up: Vec3,
  altitude: number,
  starOrbit?: ThermalMoment["starOrbit"],
): ThermalMoment => ({
  sunDirection: unit(1, 0, 0),
  up,
  spinAxis: unit(0, 0, 1),
  altitude,
  starDistance: STAR_DISTANCE,
  solarLuminosity: LUMINOSITY,
  spaceTemperature: 4,
  stefanBoltzmann: SIGMA,
  ...(starOrbit ? { starOrbit } : {}),
});

describe("the game's heating of a craft near a body", () => {
  const close = (got: number | undefined, want: number) =>
    expect(Math.abs((got ?? Number.NaN) - want)).toBeLessThan(1e-9);

  it("matches the C# transcription of GetAtmoThermalStats on an airless body, by day and by night", () => {
    const day = bodyThermalStats(mun, moment(unit(0.8, 0.6, 0.1), 50_000));
    close(day?.emissive, 201.21458055209803);
    close(day?.albedo, 78.163214814351);
    const night = bodyThermalStats(mun, moment(unit(-0.9, 0.3, -0.2), 50_000));
    close(night?.emissive, 191.9461622923038);
    close(night?.albedo, 3.121292626535581);
  });

  it("matches it on a body with air, on a circular orbit and an eccentric one", () => {
    const night = bodyThermalStats(
      kerbin,
      moment(unit(-0.5, 0.7, 0.4), 1_000_000, {
        trueAnomalyDeg: 30,
        eccentricity: 0,
        share: 0.4,
      }),
    );
    close(night?.emissive, 60.687477064069526);
    close(night?.albedo, 15.829169926873256);
    const eccentric = bodyThermalStats(
      kerbin,
      moment(unit(0.6, -0.2, 0.7), 80_000, {
        trueAnomalyDeg: 200,
        eccentricity: 0.1,
        share: 0.7,
      }),
    );
    close(eccentric?.emissive, 325.9399256849134);
    close(eccentric?.albedo, 303.14094077717766);
  });

  it("matches the golden temperature port in shadow and in sun", () => {
    const craft = {
      solarCrossSection: 4,
      bodyCrossSection: 3.5,
      surfaceArea: 26,
      emissivity: 0.9,
    };
    const night = bodyThermalStats(
      kerbin,
      moment(unit(-0.5, 0.7, 0.4), 1_000_000, {
        trueAnomalyDeg: 30,
        eccentricity: 0,
        share: 0.4,
      }),
    );
    const day = bodyThermalStats(mun, moment(unit(0.8, 0.6, 0.1), 50_000));
    if (!night || !day) throw new Error("no fluxes");
    close(
      vesselTemperature(craft, { solar: 0, ...night }, 4, SIGMA),
      119.19259088929623,
    );
    close(
      vesselTemperature(craft, { solar: 1360, ...day }, 4, SIGMA),
      263.7181716443855,
    );
  });

  it("does not know a body with air's heat without its orbit about the star", () => {
    expect(bodyThermalStats(kerbin, moment(unit(1, 0, 0), 80_000))).toBe(
      undefined,
    );
  });
});

describe("a game curve", () => {
  const curve = keys(0, 0, 0, 2, 10, 10, 0, 0);

  it("holds the end keys' values outside them", () => {
    expect(evaluateCurve(curve, -5)).toBe(0);
    expect(evaluateCurve(curve, 50)).toBe(10);
  });

  it("follows the cubic Hermite between keys, with each slope per unit of the curve's time", () => {
    /* s = 0.5, m0 = 2 × 10 = 20, m1 = 0: 0.5 × 10 + 0.125 × 20 = 7.5. */
    expect(evaluateCurve(curve, 5)).toBe(7.5);
  });

  it("holds the left key's value across a segment whose slope is infinite", () => {
    expect(
      evaluateCurve(keys(0, 3, 0, Number.POSITIVE_INFINITY, 1, 9, 0, 0), 0.5),
    ).toBe(3);
  });

  it("has no value with no keys", () => {
    expect(evaluateCurve([], 1)).toBe(undefined);
  });
});
