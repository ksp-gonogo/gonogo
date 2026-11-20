import type { PredictionBody } from "./types";

const GAS_CONSTANT = 8.31446261815324;

/** The air at one altitude. Pressure in kPa, density in kg/m³, temperature in kelvin and the speed of sound in m/s. */
export interface Air {
  pressure: number;
  density: number;
  temperature: number;
  soundSpeed: number;
}

const VACUUM: Air = { pressure: 0, density: 0, temperature: 0, soundSpeed: 0 };

/** The body's air at an altitude in metres, from its table: pressure along its exponential fall between rows, temperature in a straight line. */
export function airAt(body: PredictionBody, altitude: number): Air {
  const atm = body.atmosphere;
  if (!atm || altitude >= atm.depth) return VACUUM;
  const { altitude: alts, pressure, temperature } = atm.table;
  const last = alts.length - 1;
  const h = Math.min(Math.max(altitude, alts[0]), alts[last]);
  let i = 1;
  while (i < last && alts[i] < h) i++;
  const f = (h - alts[i - 1]) / (alts[i] - alts[i - 1]);
  const p0 = pressure[i - 1];
  const p1 = pressure[i];
  const p = p0 > 0 && p1 > 0 ? p0 * (p1 / p0) ** f : p0 + (p1 - p0) * f;
  const t = temperature[i - 1] + (temperature[i] - temperature[i - 1]) * f;
  if (p <= 0 || t <= 0) return VACUUM;
  return {
    pressure: p,
    density: (p * 1000 * atm.molarMass) / (GAS_CONSTANT * t),
    temperature: t,
    soundSpeed: Math.sqrt(
      (atm.adiabaticIndex * GAS_CONSTANT * t) / atm.molarMass,
    ),
  };
}

/** The same air at `scale` times its temperature and the same pressure: thinner and faster to carry sound when warmer. */
export function warmed(air: Air, scale: number): Air {
  if (scale === 1 || air.temperature <= 0) return air;
  return {
    pressure: air.pressure,
    density: air.density / scale,
    temperature: air.temperature * scale,
    soundSpeed: air.soundSpeed * Math.sqrt(scale),
  };
}

/** kPa in one atmosphere, the unit engine curves and parachutes are given in. */
export const KPA_PER_ATM = 101.325;
