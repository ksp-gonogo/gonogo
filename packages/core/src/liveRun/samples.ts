import type { PredictedSample, Vec3 } from "@ksp-gonogo/prediction";
import type { RunInstant, SampleColumns } from "@ksp-gonogo/sitrep-sdk/spine";
import { instantOfSample, lanTurn } from "./instant";

export {
  type SampleColumns,
  stateAtColumns,
} from "@ksp-gonogo/sitrep-sdk/spine";

/** The columns of `samples`, with each body named by `indexOfBody`. */
export function columnsOf(
  samples: readonly PredictedSample[],
  indexOfBody: (name: string) => number | undefined,
  toGame?: (s: { pos: Vec3; vel: Vec3 }) => { pos: Vec3; vel: Vec3 },
): SampleColumns {
  const turn = lanTurn(toGame);
  const instants = samples.map((s) =>
    instantOfSample(s, { ut: s.t, ...(toGame ? { toGame } : {}) }, turn),
  );
  const column = (of: (instant: RunInstant) => number | undefined) =>
    instants.map((instant) => of(instant) ?? Number.NaN);
  return {
    t: samples.map((s) => s.t),
    body: samples.map((s) => indexOfBody(s.body) ?? -1),
    altitudeAsl: column((i) => i.altitudeAsl),
    orbitalSpeed: column((i) => i.orbitalSpeed),
    sma: column((i) => i.sma),
    ecc: column((i) => i.ecc),
    inc: column((i) => i.inc),
    lan: column((i) => i.lan),
    argPe: column((i) => i.argPe),
    meanAnomalyAtEpoch: column((i) => i.meanAnomalyAtEpoch),
    mu: column((i) => i.mu),
    ...(toGame
      ? {
          place: {
            px: column((i) => i.position?.[0]),
            py: column((i) => i.position?.[1]),
            pz: column((i) => i.position?.[2]),
            vx: column((i) => i.velocity?.[0]),
            vy: column((i) => i.velocity?.[1]),
            vz: column((i) => i.velocity?.[2]),
          },
        }
      : {}),
  };
}
