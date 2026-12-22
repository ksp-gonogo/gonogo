import type { OrbitElements } from "../spine/kepler";
import {
  buildElements,
  isHyperbolic,
  magnitude,
  trySolve,
  trySolveAnomalies,
  type WireOrbitElements,
} from "../spine/kepler-reckoning";
import { figuresOf, type OrbitalSolve } from "../spine/orbital-solve";
import type { Value } from "../value";

/** The number of a plain figure or a value carrying its unit. */
const mag = (v: { valueOf(): number } | number | null | undefined): number =>
  v == null ? Number.NaN : Number(v);
const finiteOrNull = (x: number): number | null =>
  Number.isFinite(x) ? x : null;

/**
 * Solves `orbit` for `viewUt`, giving its period, the anomaly, and the apsides
 * with the times to them. Useful for showing the operator the vessel's or a
 * target's position on its orbit at the instant on screen. Used by the orbit
 * hook, the maneuver planner and the maneuver trigger services.
 *
 * `referenceBodyRadius` is the mean radius of the body the orbit is about,
 * already resolved by the caller: `undefined` where it cannot be resolved yet,
 * `null` where its channel is a confirmed tombstone. Only the two altitude fields
 * read it, and they answer with whichever of those they were given.
 *
 * @category Testing
 */
export function solveOrbit(
  orbit: WireOrbitElements,
  viewUt: Value<"ut">,
  referenceBodyRadius: number | null | undefined,
): OrbitalSolve {
  return solveOrbitAt(orbit, mag(viewUt), referenceBodyRadius);
}

/** {@link solveOrbit} at an instant already in the plain seconds the reckoning's elements and trigonometry work in. */
function solveOrbitAt(
  orbit: WireOrbitElements,
  ut: number,
  referenceBodyRadius: number | null | undefined,
): OrbitalSolve {
  const elements: OrbitElements = buildElements(orbit);
  const solved = trySolve(elements, ut);
  const anomalies = trySolveAnomalies(elements, ut);
  return figuresOf(
    orbit,
    isHyperbolic(elements.ecc),
    anomalies,
    solved?.position == null ? null : finiteOrNull(magnitude(solved.position)),
    referenceBodyRadius,
  );
}
