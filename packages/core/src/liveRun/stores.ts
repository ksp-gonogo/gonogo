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
