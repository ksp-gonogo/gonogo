/**
 * The speed of a circular orbit at `radius` metres from the centre of a body
 * whose gravitational parameter is `mu`, in m/s: `sqrt(mu / radius)`. Returns
 * `undefined` when either is not a positive finite number. Useful for showing
 * the operator the speed an ascent has to reach at its altitude.
 *
 * @category Orbit and vector maths
 */
export function circularSpeed(mu: number, radius: number): number | undefined {
  return orbitSpeedAt(mu, radius, radius);
}

/**
 * The speed at `radius` metres from the centre of a body, on an orbit whose
 * semi-major axis is `sma`, in m/s: `sqrt(mu · (2 / radius - 1 / sma))`.
 * Returns `undefined` when `mu` or `radius` is not a positive finite number,
 * or when the orbit does not reach that radius. Useful for working out the
 * burn that circularises an orbit at its apoapsis.
 *
 * @category Orbit and vector maths
 */
export function orbitSpeedAt(
  mu: number,
  radius: number,
  sma: number,
): number | undefined {
  if (!Number.isFinite(mu) || !(mu > 0)) return undefined;
  if (!Number.isFinite(radius) || !(radius > 0)) return undefined;
  const squared = mu * (2 / radius - 1 / sma);
  return squared >= 0 ? Math.sqrt(squared) : undefined;
}
