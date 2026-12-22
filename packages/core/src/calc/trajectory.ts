import {
  solveEccentricAnomaly,
  trueAnomalyFromEccentric,
} from "@ksp-gonogo/sitrep-client";

/**
 * Solve Kepler's equation `E - e·sin E = M` for the eccentric anomaly E.
 *
 * A re-export, not a local implementation, so that exactly one Newton iteration
 * on this equation exists in the repo. A naive one starting at `M + e·sin(M)`
 * with no high-eccentricity branch fails to converge from about `e = 0.994`
 * upward on a minority of mean anomalies just after periapsis, and returns its
 * last iterate: wrong by up to pi radians, silently, on a live path through
 * `maneuver.ts`. "Returns the best value even if the tolerance isn't met" is a
 * true thing to write about such an implementation and is not a warning anybody
 * can act on.
 *
 * <b>It refuses `ecc >= 1`</b> rather than answering with a confident number.
 * Both patch-based callers already filter unbound trajectories.
 *
 * All angles in radians.
 */
export const solveKepler = solveEccentricAnomaly;

/** Wrap a degree value to (-180, 180]. A re-export so the wrap exists once, beside the patch walk that needs it. */
export { wrap180 } from "@ksp-gonogo/sitrep-client";

/** Eccentric to true anomaly, radians. A re-export so the half-angle form exists once, in the SDK's Kepler module. */
export const eccentricToTrueAnomaly = trueAnomalyFromEccentric;
