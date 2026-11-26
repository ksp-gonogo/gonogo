import type { RelayedRun } from "@ksp-gonogo/core";

/**
 * The parts of a relayed run that differ from the run a station already holds,
 * which `base` names by its generation. `set` holds each part that is new or
 * changed, whole, and `drop` names each part the run no longer has.
 */
export interface RunPatch {
  base: number;
  set: Partial<RelayedRun>;
  drop?: (keyof RelayedRun)[];
}

/** What turns `held` into `next`, or `undefined` where the two say the same. */
export function runPatch(
  held: RelayedRun,
  next: RelayedRun,
): RunPatch | undefined {
  const set: Record<string, unknown> = {};
  for (const [part, value] of Object.entries(next)) {
    const before = held[part as keyof RelayedRun];
    if (value === before) continue;
    if (JSON.stringify(value) !== JSON.stringify(before)) set[part] = value;
  }
  const drop = (Object.keys(held) as (keyof RelayedRun)[]).filter(
    (part) => held[part] !== undefined && next[part] === undefined,
  );
  if (Object.keys(set).length === 0 && drop.length === 0) return undefined;
  return {
    base: held.generation,
    set: set as Partial<RelayedRun>,
    ...(drop.length > 0 ? { drop } : {}),
  };
}

/** The run `patch` makes of `held`, or `undefined` where `held` is not the run it was made from. */
export function applyRunPatch(
  held: RelayedRun | null,
  patch: RunPatch,
): RelayedRun | undefined {
  if (!held || held.generation !== patch.base) return undefined;
  const next: RelayedRun = { ...held, ...patch.set };
  for (const part of patch.drop ?? []) Reflect.deleteProperty(next, part);
  return next;
}

export function isRunPatch(value: unknown): value is RunPatch {
  return (
    typeof value === "object" &&
    value !== null &&
    "base" in value &&
    typeof value.base === "number" &&
    "set" in value &&
    typeof value.set === "object" &&
    value.set !== null
  );
}
