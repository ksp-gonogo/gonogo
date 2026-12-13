import type { Value } from "@ksp-gonogo/sitrep-sdk";

/** The smallest eccentricity that reads as other than zero at the four places it is shown to. */
const SMALLEST_SHOWN_ECCENTRICITY = 0.00005;

/**
 * Whether an orbit of this eccentricity has an apoapsis and a periapsis to count
 * down to. On a circular one, which way periapsis points is rounding noise that
 * moves from one sample to the next, and so does the time to reach it.
 */
export function apsidesHavePlaces(
  eccentricity: Value<"1"> | null | undefined,
): boolean {
  return !(
    eccentricity && eccentricity.valueOf() < SMALLEST_SHOWN_ECCENTRICITY
  );
}
