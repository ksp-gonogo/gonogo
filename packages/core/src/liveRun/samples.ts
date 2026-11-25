import type { PredictedSample } from "@ksp-gonogo/prediction";
import type { SampleColumns } from "@ksp-gonogo/sitrep-sdk/spine";

export {
  type SampleColumns,
  stateAtColumns,
} from "@ksp-gonogo/sitrep-sdk/spine";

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
