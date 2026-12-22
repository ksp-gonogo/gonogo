import type { GroundRotation } from "@ksp-gonogo/prediction";
import type { OrbitElements } from "@ksp-gonogo/sitrep-sdk/spine";

export interface GroundRotationInputs {
  /** The body's radius, metres. */
  bodyRadius: number | undefined;
  /** The body's sidereal rotation period, seconds. */
  rotationPeriod: number | undefined;
  /** The craft's latitude, degrees. */
  latitude: number | undefined;
  /** The craft's altitude above sea level, metres. */
  altitudeAsl: number | undefined;
  /** The orbit the craft is coming down on. */
  elements: OrbitElements | undefined;
}

const DEG = Math.PI / 180;
const unit = (x: number) => Math.min(1, Math.max(-1, x));

/**
 * How the ground turns under a descending craft and which way the craft
 * crosses it, as the burn solve reads them. The orbit gives the craft's level
 * speed at its height, and the orbit's tilt with the latitude the way that
 * speed points; taking off the speed of the ground there leaves the way the
 * craft moves over the ground. Undefined when any input is missing or the body
 * does not turn.
 */
export function groundRotationOf(
  inp: GroundRotationInputs,
): GroundRotation | undefined {
  const { bodyRadius, rotationPeriod, latitude, altitudeAsl, elements } = inp;
  if (!bodyRadius || !rotationPeriod || elements === undefined)
    return undefined;
  if (latitude === undefined || altitudeAsl === undefined) return undefined;
  const { sma, ecc, inc, argPe, mu } = elements;
  const radius = bodyRadius + altitudeAsl;
  const cosLatitude = Math.cos(latitude * DEG);
  const semiLatusRectum = sma * (1 - ecc * ecc);
  const level = Math.sqrt(mu * semiLatusRectum) / radius;

  // A craft coming down is on the half of its orbit from apoapsis to periapsis.
  const anomaly =
    ecc > 0 ? -Math.acos(unit((semiLatusRectum / radius - 1) / ecc)) : 0;
  const northbound = Math.cos(argPe + anomaly) >= 0;
  const eastShare = unit(Math.cos(inc) / cosLatitude);
  const northShare = Math.sqrt(1 - eastShare * eastShare);
  const groundSpeed = ((2 * Math.PI) / rotationPeriod) * radius * cosLatitude;
  const course =
    Math.atan2(
      level * eastShare - groundSpeed,
      level * (northbound ? northShare : -northShare),
    ) / DEG;
  return Number.isFinite(course)
    ? { period: rotationPeriod, latitude, course }
    : undefined;
}
