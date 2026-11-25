import type { LiveRun } from "../spine/live-run";

/**
 * A live run that states a craft's orbit at any instant, for a test of what is
 * drawn or planned from the orbit the live run states. Its elements are the
 * ones given, with the mean anomaly the craft has reached by the instant asked
 * about. Useful for a test whose craft is read late, as under signal delay,
 * where the orbit is stated at an instant other than the one its model was
 * asked at. Install it with `setLiveRun` and clear it after the test.
 *
 * @category Test doubles
 */
export function orbitLiveRun(orbit: {
  referenceBodyIndex: number;
  sma: number;
  ecc: number;
  inc: number;
  lan: number;
  argPe: number;
  meanAnomalyAtEpoch: number;
  epoch: number;
  mu: number;
}): LiveRun {
  const meanMotion = Math.sqrt(orbit.mu / Math.abs(orbit.sma) ** 3);
  return {
    startUt: orbit.epoch,
    endUt: orbit.epoch + 1e9,
    endReason: "a test run",
    gaps: [],
    stateAt: (ut) => ({
      altitudeAsl: 0,
      orbitalSpeed: 0,
      referenceBodyIndex: orbit.referenceBodyIndex,
      sma: orbit.sma,
      ecc: orbit.ecc,
      inc: orbit.inc,
      lan: orbit.lan,
      argPe: orbit.argPe,
      meanAnomalyAtEpoch:
        orbit.meanAnomalyAtEpoch + meanMotion * (ut - orbit.epoch),
      mu: orbit.mu,
    }),
    spreadAt: () => undefined,
  };
}
