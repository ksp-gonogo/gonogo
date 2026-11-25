import type { PredictedSample } from "@ksp-gonogo/prediction";
import type { LiveRunState } from "@ksp-gonogo/sitrep-sdk/spine";

/**
 * The few figures of a run's samples that its reckoning reads, one array per
 * figure, with each sample's body as the game's number for it (-1 where the
 * game lists none). Plain numbers throughout, so a screen with no simulation
 * of its own can be sent it whole.
 */
export interface SampleColumns {
  /** Seconds from the run's start. */
  t: number[];
  body: number[];
  altitudeAsl: number[];
  orbitalSpeed: number[];
  sma: number[];
  ecc: number[];
  inc: number[];
  lan: number[];
  argPe: number[];
  meanAnomalyAtEpoch: number[];
  mu: number[];
}

const TAU = 2 * Math.PI;

/** The columns of `samples`, with each body named by `indexOfBody`. */
export function columnsOf(
  samples: readonly PredictedSample[],
  indexOfBody: (name: string) => number | undefined,
): SampleColumns {
  return {
    t: samples.map((s) => s.t),
    body: samples.map((s) => indexOfBody(s.body) ?? -1),
    altitudeAsl: samples.map((s) => s.flight.altitudeAsl),
    orbitalSpeed: samples.map((s) => s.flight.orbitalSpeed),
    sma: samples.map((s) => s.orbit.sma),
    ecc: samples.map((s) => s.orbit.ecc),
    inc: samples.map((s) => s.orbit.inc),
    lan: samples.map((s) => s.orbit.lan),
    argPe: samples.map((s) => s.orbit.argPe),
    meanAnomalyAtEpoch: samples.map((s) => s.orbit.meanAnomalyAtEpoch),
    mu: samples.map((s) => s.orbit.mu),
  };
}

/** Index of the last sample at or before `t`. */
function lastAtOrBefore(times: readonly number[], t: number): number {
  let lo = 0;
  let hi = times.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (times[mid] <= t) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

/**
 * The craft's state `t` seconds into the run: the figures between the two
 * samples either side of it, drawn straight between them. `undefined` where
 * the run has no sample, or the body there is not one the game lists.
 */
export function stateAtColumns(
  c: SampleColumns,
  t: number,
): LiveRunState | undefined {
  if (c.t.length === 0 || t < 0) return undefined;
  const i = lastAtOrBefore(c.t, t);
  const index = c.body[i];
  if (index < 0) return undefined;
  const j = i + 1;
  const next = j < c.t.length && c.t[j] > c.t[i] && c.body[j] === index;
  const along = next ? (t - c.t[i]) / (c.t[j] - c.t[i]) : 0;
  const between = (column: readonly number[]) =>
    next ? column[i] + along * (column[j] - column[i]) : column[i];
  const closed = c.ecc[i] < 1 && c.sma[i] > 0;
  /* The mean anomaly only ever grows, so a step that wraps is carried on past a full turn. */
  const turned = next ? c.meanAnomalyAtEpoch[j] - c.meanAnomalyAtEpoch[i] : 0;
  const advance = closed && turned < 0 ? turned + TAU : turned;
  const raw = c.meanAnomalyAtEpoch[i] + along * advance;
  return {
    altitudeAsl: between(c.altitudeAsl),
    orbitalSpeed: between(c.orbitalSpeed),
    referenceBodyIndex: index,
    sma: c.sma[i],
    ecc: c.ecc[i],
    inc: c.inc[i],
    lan: c.lan[i],
    argPe: c.argPe[i],
    meanAnomalyAtEpoch: closed ? ((raw % TAU) + TAU) % TAU : raw,
    mu: c.mu[i],
  };
}
