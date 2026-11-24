import type { OrbitElements } from "./kepler";

/**
 * The first instant at or after `from` the orbit reaches `soi` from its body's
 * centre, worked out from the elements' shape and timing, or null when it
 * never does: a closed orbit whose apoapsis is inside it.
 */
export function soiExitAfter(
  elements: OrbitElements,
  soi: number,
  from: number,
): number | null {
  const { ecc, mu, epoch, meanAnomalyAtEpoch } = elements;
  const size = Math.abs(elements.sma);
  const meanMotion = Math.sqrt(mu / (size * size * size));
  if (!(soi > 0) || !(meanMotion > 0)) return null;
  if (ecc > 1) {
    const cosh = (soi / size + 1) / ecc;
    if (!(cosh >= 1)) return null;
    const anomaly = Math.log(cosh + Math.sqrt(cosh * cosh - 1));
    const mean = ecc * Math.sinh(anomaly) - anomaly;
    const exit = epoch + (mean - meanAnomalyAtEpoch) / meanMotion;
    return exit >= from ? exit : null;
  }
  if (!(ecc < 1) || size * (1 + ecc) < soi) return null;
  const cos = (1 - soi / size) / ecc;
  if (!(cos >= -1 && cos <= 1)) return null;
  const anomaly = Math.acos(cos);
  const mean = anomaly - ecc * Math.sin(anomaly);
  const turn = 2 * Math.PI;
  const turnsToFrom =
    (meanMotion * (from - epoch) + meanAnomalyAtEpoch - mean) / turn;
  return (
    epoch +
    (mean - meanAnomalyAtEpoch + Math.ceil(turnsToFrom) * turn) / meanMotion
  );
}
