import type { PredictedSample, Vec3 } from "@ksp-gonogo/prediction";
import {
  LIVE_RUN_FIGURES,
  type RunInstant,
  type SampleColumns,
} from "@ksp-gonogo/sitrep-sdk/spine";
import { instantOfSample, lanTurn } from "./instant";

export {
  figuresAtColumns,
  type SampleColumns,
  stateAtColumns,
} from "@ksp-gonogo/sitrep-sdk/spine";

/** `column` as one entry where every sample holds the same, which most figures of a coasting craft do. */
function thinned<T>(column: T[]): T[] {
  return column.length > 1 && column.every((held) => held === column[0])
    ? [column[0]]
    : column;
}

/** Each resource's amount and capacity at each sample, with no amount from the time the run stops knowing it. */
function resourceColumns(
  samples: readonly PredictedSample[],
  unknownFrom: ReadonlyMap<string, number>,
): NonNullable<SampleColumns["resources"]> {
  const names = [...new Set(samples.flatMap((s) => Object.keys(s.resources)))];
  const column = (name: string, of: "current" | "max") =>
    thinned(
      samples.map((s) =>
        (unknownFrom.get(name) ?? Number.POSITIVE_INFINITY) <= s.t
          ? null
          : (s.resources[name]?.[of] ?? null),
      ),
    );
  return {
    names,
    current: names.map((name) => column(name, "current")),
    max: names.map((name) => column(name, "max")),
  };
}

/** The Δv entries of the stages still to burn, kept once for each run of samples they are the same over. */
function dvStageColumns(
  instants: readonly RunInstant[],
): NonNullable<SampleColumns["dvStages"]> {
  const from: number[] = [];
  const stages: Record<string, unknown>[][] = [];
  let last: string | undefined;
  instants.forEach((instant, k) => {
    const entries = (instant.dvStages ?? []).map((stage) => ({ ...stage }));
    const said = JSON.stringify(entries);
    if (said === last) return;
    last = said;
    from.push(k);
    stages.push(entries);
  });
  return { from, stages };
}

/** The columns of `samples`, with each body named by `indexOfBody`. */
export function columnsOf(
  samples: readonly PredictedSample[],
  indexOfBody: (name: string) => number | undefined,
  toGame?: (s: { pos: Vec3; vel: Vec3 }) => { pos: Vec3; vel: Vec3 },
  unknownFrom: ReadonlyMap<string, number> = new Map(),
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
    ...(samples.length > 0
      ? {
          figures: Object.fromEntries(
            LIVE_RUN_FIGURES.map((figure) => [
              figure,
              thinned(instants.map((instant) => instant[figure] ?? null)),
            ]),
          ),
          resources: resourceColumns(samples, unknownFrom),
          dvStages: dvStageColumns(instants),
        }
      : {}),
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
