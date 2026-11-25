import type { PredictedSample, Vec3 } from "@ksp-gonogo/prediction";
import type { SampleColumns } from "@ksp-gonogo/sitrep-sdk/spine";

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
  const turned = toGame
    ? samples.map((s) =>
        toGame({ pos: s.state.position, vel: s.state.velocity }),
      )
    : undefined;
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
    ...(turned
      ? {
          place: {
            px: turned.map((s) => s.pos[0]),
            py: turned.map((s) => s.pos[1]),
            pz: turned.map((s) => s.pos[2]),
            vx: turned.map((s) => s.vel[0]),
            vy: turned.map((s) => s.vel[1]),
            vz: turned.map((s) => s.vel[2]),
          },
        }
      : {}),
  };
}
