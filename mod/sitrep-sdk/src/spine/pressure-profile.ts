/**
 * A body's pressure-versus-altitude profile as the stream reports it: the
 * game's own `GetPressure` sampled at altitudes the producer chose, in
 * ascending order. Both arrays are the same length.
 *
 * Pressure is in pascals here, which is the unit the atmosphere functions
 * beside it take; the wire carries kPa and the caller converts through the
 * unit registry on the way in.
 *
 * @category Orbit and vector maths
 */
export interface PressureProfile {
  /** Metres above sea level, ascending from 0. */
  altitudes: readonly number[];
  /** Pressure in pascals at each of those altitudes. */
  pressures: readonly number[];
}

/**
 * Atmospheric pressure at the given altitude, read off a reported profile.
 *
 * Interpolates linearly in the log of the pressure, not in the pressure.
 * That is not a smoothing preference: an atmosphere is exponential to first
 * order, so a log-linear join reproduces the ideal case exactly at any
 * spacing, and it is also the space the profile is read in, since the curve
 * is drawn on a log axis. Measured against the ten real pressure curves the
 * RSS install ships, joining the host's samples this way is within 1.51% of
 * `CelestialBody.GetPressure` everywhere and within 1.12% on nine of the ten;
 * joining the same samples linearly is out by up to 299%, on Mars.
 *
 * Returns `undefined` above the last sample rather than 0. The profile
 * stops where the air stops carrying anything worth stating, which is below
 * the body's formal ceiling, so "past the end of the table" is not the same
 * claim as "vacuum" and must not be dressed as one.
 *
 * @category Orbit and vector maths
 */
export function pressureFromProfile(
  profile: PressureProfile,
  altitude: number,
): number | undefined {
  const { altitudes, pressures } = profile;
  const n = Math.min(altitudes.length, pressures.length);
  if (n === 0) return undefined;
  if (altitude <= altitudes[0]) return pressures[0];
  if (altitude > altitudes[n - 1]) return undefined;

  let i = 0;
  while (i < n - 2 && altitudes[i + 1] < altitude) i++;
  const span = altitudes[i + 1] - altitudes[i];
  if (!(span > 0)) return pressures[i];
  const f = (altitude - altitudes[i]) / span;
  const a = pressures[i];
  const b = pressures[i + 1];
  // A zero endpoint has no log; nothing but a straight line can cross it.
  if (!(a > 0) || !(b > 0)) return a * (1 - f) + b * f;
  return Math.exp(Math.log(a) * (1 - f) + Math.log(b) * f);
}
