import type { OrbitElements, StateVector, Vec3Tuple } from "./kepler";
import {
  vecCross as cross,
  vecDot as dot,
  vecNorm as norm,
  vecScale as scale,
  vecSub as sub,
} from "./vector";

/**
 * The orbital elements for a position and velocity relative to the body, the
 * reverse of `solve`: `solve(elementsFromState(s, mu, t), t)` gives `s`
 * back. Useful for turning a vessel's state back into an orbit after a burn.
 * Angles are in radians. Works for escape orbits as well as elliptical ones. On
 * an equatorial or circular orbit, where the ascending node or periapsis does not
 * exist, that angle is 0.
 *
 * @category Reckoners
 */
export function elementsFromState(
  state: StateVector,
  mu: number,
  epoch: number,
): OrbitElements {
  return orbitFromState(state, mu, epoch).elements;
}

/**
 * The elements {@link elementsFromState} gives and the true anomaly of the
 * state on them, in radians from periapsis (from the ascending node, or the
 * inertial x axis, where there is no periapsis).
 */
export function orbitFromState(
  state: StateVector,
  mu: number,
  epoch: number,
): { elements: OrbitElements; trueAnomaly: number } {
  const r = state.position;
  const v = state.velocity;
  const rMag = norm(r);
  const vMag = norm(v);
  const h = cross(r, v);
  const hMag = norm(h);
  const node: Vec3Tuple = [-h[1], h[0], 0];
  const nodeMag = norm(node);
  const rv = dot(r, v);
  const eVec = scale(
    sub(scale(r, vMag * vMag - mu / rMag), scale(v, rv)),
    1 / mu,
  );
  const ecc = norm(eVec);
  const energy = (vMag * vMag) / 2 - mu / rMag;
  const sma = -mu / (2 * energy);
  const inc = Math.acos(clamp(h[2] / hMag));

  const equatorial = nodeMag < ANGLE_EPSILON * hMag;
  const circular = ecc < ANGLE_EPSILON;
  const lan = equatorial ? 0 : wrap(Math.atan2(node[1], node[0]));
  /*
   * The reference the periapsis is measured from: the ascending node, or the
   * inertial x axis where there is no node. Retrograde equatorial orbits turn
   * the in-plane angle round, which is what the sign of `h[2]` carries.
   */
  const inPlaneAngle = (u: Vec3Tuple): number => {
    if (!equatorial) {
      const cosAngle = dot(node, u) / (nodeMag * norm(u));
      const angle = Math.acos(clamp(cosAngle));
      return u[2] < 0 ? 2 * Math.PI - angle : angle;
    }
    const angle = Math.atan2(u[1], u[0]);
    return wrap(h[2] >= 0 ? angle : -angle);
  };
  const argPe = circular ? 0 : inPlaneAngle(eVec);
  /*
   * True anomaly from periapsis, or from the reference where there is none, so
   * that `argPe + trueAnomaly` is the argument of latitude either way.
   */
  const trueAnomaly = circular
    ? inPlaneAngle(r)
    : (() => {
        const angle = Math.acos(clamp(dot(eVec, r) / (ecc * rMag)));
        return rv < 0 ? 2 * Math.PI - angle : angle;
      })();

  return {
    elements: {
      sma,
      ecc,
      inc,
      lan,
      argPe,
      meanAnomalyAtEpoch: meanFromTrue(trueAnomaly, ecc),
      epoch,
      mu,
    },
    trueAnomaly,
  };
}

function meanFromTrue(trueAnomaly: number, ecc: number): number {
  if (ecc < 1) {
    const eccentric =
      2 *
      Math.atan2(
        Math.sqrt(1 - ecc) * Math.sin(trueAnomaly / 2),
        Math.sqrt(1 + ecc) * Math.cos(trueAnomaly / 2),
      );
    return wrap(eccentric - ecc * Math.sin(eccentric));
  }
  const hyperbolic =
    2 *
    Math.atanh(Math.sqrt((ecc - 1) / (ecc + 1)) * Math.tan(trueAnomaly / 2));
  return ecc * Math.sinh(hyperbolic) - hyperbolic;
}

/** Below this, a node or an apsis is too ill-defined to measure from. */
export const ANGLE_EPSILON = 1e-9;

function wrap(angle: number): number {
  const twoPi = 2 * Math.PI;
  const wrapped = angle % twoPi;
  return wrapped < 0 ? wrapped + twoPi : wrapped;
}

function clamp(x: number): number {
  return Math.max(-1, Math.min(1, x));
}
