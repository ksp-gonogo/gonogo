import type { PredictionRun } from "@ksp-gonogo/prediction";
import type { StoreColumns } from "@ksp-gonogo/sitrep-sdk/spine";

export {
  type StoreColumns,
  storeAtColumns,
} from "@ksp-gonogo/sitrep-sdk/spine";

type ResourceSample = NonNullable<PredictionRun["resources"]>[number];

/** The amounts of the named stores at each resource sample of a run, or `undefined` where the run kept none of them. */
export function storesOf(
  samples: readonly ResourceSample[] | undefined,
  names: readonly string[],
): StoreColumns | undefined {
  if (!samples || samples.length === 0 || names.length === 0) return undefined;
  const kept = names.filter((n) => samples[0].amounts[n] !== undefined);
  if (kept.length === 0) return undefined;
  return {
    t: samples.map((s) => s.t),
    names: kept,
    amounts: kept.map((n) => samples.map((s) => s.amounts[n]?.current ?? 0)),
  };
}

/** The least and the most of the named stores at each resource sample of a run, across the paths the run was flown along. */
export interface StoreEnds {
  least: StoreColumns;
  most: StoreColumns;
}

/**
 * The least and the most of the named stores at each resource sample of a
 * run, or `undefined` where the run kept none of them or was flown along one
 * path only. A store the paths agree on has its one amount at both ends.
 */
export function storeEndsOf(
  samples: readonly ResourceSample[] | undefined,
  names: readonly string[],
): StoreEnds | undefined {
  const kept = storesOf(samples, names);
  if (!samples || !kept) return undefined;
  const banded = samples.some((s) =>
    kept.names.some((n) => s.amounts[n]?.low !== undefined),
  );
  if (!banded) return undefined;
  const end = (of: "low" | "high"): StoreColumns => ({
    t: kept.t,
    names: kept.names,
    amounts: kept.names.map((n) =>
      samples.map((s) => s.amounts[n]?.[of] ?? s.amounts[n]?.current ?? 0),
    ),
  });
  return { least: end("low"), most: end("high") };
}
