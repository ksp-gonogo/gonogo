// Great-circle distance and initial bearing between two points on a sphere, for the reticle's drift vector.

export interface GreatCircle {
  /** Surface distance, metres. */
  distanceMeters: number;
  /** Initial bearing, degrees clockwise from north (0-360). */
  bearingDeg: number;
}

const DEG = Math.PI / 180;

export function greatCircle(
  lat1: number,
  lon1: number,
  lat2: number,
  lon2: number,
  radiusMeters: number,
): GreatCircle {
  const phi1 = lat1 * DEG;
  const phi2 = lat2 * DEG;
  const dPhi = (lat2 - lat1) * DEG;
  const dLambda = (lon2 - lon1) * DEG;

  // Haversine, which stays precise when the site is nearly directly below the vessel, where acos does not.
  const a =
    Math.sin(dPhi / 2) ** 2 +
    Math.cos(phi1) * Math.cos(phi2) * Math.sin(dLambda / 2) ** 2;
  const distanceMeters =
    radiusMeters * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));

  const y = Math.sin(dLambda) * Math.cos(phi2);
  const x =
    Math.cos(phi1) * Math.sin(phi2) -
    Math.sin(phi1) * Math.cos(phi2) * Math.cos(dLambda);
  let bearingDeg = Math.atan2(y, x) / DEG;
  bearingDeg = ((bearingDeg % 360) + 360) % 360;

  return { distanceMeters, bearingDeg };
}

/**
 * How far east and north of one place another lies, along the great circle
 * between them: how the mod lays out its squares of heights about the site
 * (`LandingTerrain.Offset`), which this is the way back from.
 */
export function offsetTo(
  from: { latitude: number; longitude: number },
  to: { latitude: number; longitude: number },
  radiusMeters: number,
): { east: number; north: number } {
  const { distanceMeters, bearingDeg } = greatCircle(
    from.latitude,
    from.longitude,
    to.latitude,
    to.longitude,
    radiusMeters,
  );
  const bearing = bearingDeg * DEG;
  return {
    east: distanceMeters * Math.sin(bearing),
    north: distanceMeters * Math.cos(bearing),
  };
}

/**
 * The way a craft heading for a site is going as it arrives there, degrees
 * clockwise from the site's own north: the site's bearing to the craft, turned
 * round. Away from the equator it differs from the bearing at the craft, whose
 * north points another way.
 */
export function courseAtSite(
  from: { latitude: number; longitude: number },
  site: { latitude: number; longitude: number },
): number {
  const back = greatCircle(
    site.latitude,
    site.longitude,
    from.latitude,
    from.longitude,
    1,
  ).bearingDeg;
  return (back + 180) % 360;
}
