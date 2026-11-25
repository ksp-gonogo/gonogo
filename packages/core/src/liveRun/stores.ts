import type { PredictionRun } from "@ksp-gonogo/prediction";

type ResourceSample = NonNullable<PredictionRun["resources"]>[number];

/** The amounts of the stores the models keep, at each sample of a run: one column of amounts for each store, by name. */
export interface StoreColumns {
  /** Seconds since the run began. */
  t: number[];
  names: string[];
  /** One list per name, in the order of `names`, each as long as `t`. */
  amounts: number[][];
}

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

/** The amount of a store `t` seconds into the run, drawn straight between the samples either side, or `undefined` outside them or for a store not kept. */
export function storeAtColumns(
  c: StoreColumns,
  t: number,
  name: string,
): number | undefined {
  const index = c.names.indexOf(name);
  if (index < 0 || c.t.length === 0 || t < c.t[0] || t > c.t[c.t.length - 1])
    return undefined;
  let lo = 0;
  let hi = c.t.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (c.t[mid] <= t) lo = mid;
    else hi = mid - 1;
  }
  const j = Math.min(lo + 1, c.t.length - 1);
  const along = j > lo ? (t - c.t[lo]) / (c.t[j] - c.t[lo]) : 0;
  const a = c.amounts[index][lo];
  return a + along * (c.amounts[index][j] - a);
}
