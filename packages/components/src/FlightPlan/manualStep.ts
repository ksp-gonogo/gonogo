import { timedHold } from "@ksp-gonogo/core";
import { useSyncExternalStore } from "react";
import type { PlanStep } from "./plan";

/** The kind of a step the operator completes by pressing Done. */
export const MANUAL_KIND = "manual";

/** The words a manual step goes by on the Timeline: its label, or the step's own name when it has none. */
export function manualLabel(step: PlanStep): string | undefined {
  const label = step.inputs.label;
  return typeof label === "string" && label.trim() !== ""
    ? label.trim()
    : undefined;
}

/**
 * The mission time, in seconds, a manual step is due by: its duration after
 * the step started, or its game time less the lift-off's. `undefined` for a
 * step with no target time, one with a duration and no known start, or one with
 * a game time before the lift-off is known.
 */
export function manualDueAt(
  step: PlanStep,
  startedAt: number | undefined,
  launchUt: number | undefined,
): number | undefined {
  const hold = timedHold(step);
  if (hold === undefined) return undefined;
  if ("duration" in hold) {
    return startedAt === undefined ? undefined : startedAt + hold.duration;
  }
  return launchUt === undefined ? undefined : hold.ut - launchUt;
}

/*
 * The manual steps the operator has marked done, by save and craft, plan, apply
 * of the plan and step, with the mission time of the press, so applying a plan again
 * starts every mark clean. Kept in this screen's browser so a
 * reload does not hand a finished step back, since nothing else in the flight
 * says it was.
 */
const KEY = "gonogo.flightPlans.manualDone";
const listeners = new Set<() => void>();
let cache: Readonly<Record<string, number>> | undefined;

function read(): Readonly<Record<string, number>> {
  if (cache) return cache;
  try {
    const raw = globalThis.localStorage?.getItem(KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : {};
    cache =
      parsed && typeof parsed === "object"
        ? (parsed as Record<string, number>)
        : {};
  } catch {
    cache = {};
  }
  return cache;
}

const keyOf = (
  craftKey: string,
  planId: string,
  apply: number,
  stepId: string,
) => `${craftKey}/${planId}/${apply}/${stepId}`;

/** Marks a manual step done at this mission time, in seconds. */
export function markManualDone(
  craftKey: string,
  planId: string,
  stepId: string,
  at: number,
  apply: number,
): void {
  cache = { ...read(), [keyOf(craftKey, planId, apply, stepId)]: at };
  try {
    globalThis.localStorage?.setItem(KEY, JSON.stringify(cache));
  } catch {
    // A refused write keeps the mark for this session.
  }
  for (const l of listeners) l();
}

/** Forgets every mark of this apply of a craft's plan, as when a revert or a load takes the flight back to before the presses. */
export function forgetManualDone(
  craftKey: string,
  planId: string,
  apply: number,
): void {
  const prefix = keyOf(craftKey, planId, apply, "");
  const kept = Object.entries(read()).filter(([k]) => !k.startsWith(prefix));
  if (kept.length === Object.keys(read()).length) return;
  cache = Object.fromEntries(kept);
  try {
    globalThis.localStorage?.setItem(KEY, JSON.stringify(cache));
  } catch {
    // A refused write forgets the marks for this session.
  }
  for (const l of listeners) l();
}

/** For tests: forget the cached marks so the next read comes from storage. */
export function resetManualDoneCache(): void {
  cache = undefined;
}

/** The mission times, in seconds, the manual steps of this apply of a craft's plan were marked done at, by step id. */
export function useManualDone(
  craftKey: string,
  planId: string,
  apply: number,
): ReadonlyMap<string, number> {
  const all = useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    read,
    read,
  );
  const prefix = keyOf(craftKey, planId, apply, "");
  return new Map(
    Object.entries(all)
      .filter(([k]) => k.startsWith(prefix))
      .map(([k, at]) => [k.slice(prefix.length), at]),
  );
}
