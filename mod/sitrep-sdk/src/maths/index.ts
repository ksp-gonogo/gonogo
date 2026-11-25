/**
 * `@ksp-gonogo/sitrep-sdk/maths`: orbit, gravity and vector arithmetic with
 * nothing of the page in it, so code that runs in a web worker can import it.
 *
 * Every export is a re-export of the one implementation the rest of the sdk
 * uses. Nothing here imports React, the registry or the stream.
 */

export { localGravity } from "../spine/atmospheric-reckoning";
export { elementsFromState } from "../spine/elements-from-state";
export {
  meanAnomalyAt,
  type OrbitElements,
  type StateVector,
  solveAnomalies,
  type Vec3Tuple,
} from "../spine/kepler";
export { circularSpeed, orbitSpeedAt } from "../spine/orbit-speed";
export { conicApsides } from "../spine/orbital-solve";
export {
  type PressureProfile,
  pressureFromProfile,
} from "../spine/pressure-profile";
export {
  vecAdd,
  vecCross,
  vecDot,
  vecNorm,
  vecScale,
  vecSub,
} from "../spine/vector";
export { STANDARD_GRAVITY } from "../unit-system/definitions";
