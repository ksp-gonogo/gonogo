import { useMemo, useSyncExternalStore } from "react";

/** The plan step an alarm fired for: on which craft of which save, under which apply of the plan, in which flight. */
export interface FiredStepOwner {
  /** The game save the craft is in, by its folder name: copied saves share vessel ids. */
  save: string;
  vessel: string;
  plan: string;
  step: string;
  /** Which apply of the plan to the craft, as {@link useApplyCount} counts them. Absent reads as the first. */
  apply?: number;
  /** The craft's launch time in UT seconds, 0 while it is not known. */
  flight: number;
}

interface Fired {
  apply: number;
  flight: number;
  /** The game time the craft fired it, in UT seconds. */
  ut: number;
}

/*
 * Kept in this screen's browser apart from the alarm list, so a step that has
 * fired stays fired however its alarm leaves that list.
 */
const KEY = "gonogo.flightPlans.fired";
const listeners = new Set<() => void>();
let cache: { raw: string; all: Readonly<Record<string, Fired>> } | undefined;

function read(): Readonly<Record<string, Fired>> {
  let raw = "{}";
  try {
    raw = globalThis.localStorage?.getItem(KEY) ?? "{}";
  } catch {
    // Unreadable storage holds nothing.
  }
  if (cache?.raw === raw) return cache.all;
  let all: Record<string, Fired> = {};
  try {
    const parsed: unknown = JSON.parse(raw);
    if (parsed && typeof parsed === "object") {
      all = parsed as Record<string, Fired>;
    }
  } catch {
    // A record that cannot be read holds nothing.
  }
  cache = { raw, all };
  return all;
}

function write(all: Readonly<Record<string, Fired>>): void {
  try {
    globalThis.localStorage?.setItem(KEY, JSON.stringify(all));
  } catch {
    // A refused write keeps nothing; the alarm list still holds the fired alarm.
  }
  for (const l of listeners) l();
}

const keyOf = (o: Pick<FiredStepOwner, "save" | "vessel" | "plan" | "step">) =>
  `${o.save}/${o.vessel}/${o.plan}/${o.step}`;

/**
 * Whether two launch times can be the same flight. One that is not known, 0,
 * tells nothing apart.
 */
export const sameFlight = (a: number, b: number): boolean =>
  a === 0 || b === 0 || a === b;

/** Records that the craft fired a plan step's alarm at game time `ut`. */
export function recordPlanStepFired(owner: FiredStepOwner, ut: number): void {
  write({
    ...read(),
    [keyOf(owner)]: { apply: owner.apply ?? 0, flight: owner.flight, ut },
  });
}

/** Forgets a step's fire, for a game taken back to before it. */
export function forgetPlanStepFired(owner: FiredStepOwner): void {
  const { [keyOf(owner)]: gone, ...rest } = read();
  if (gone) write(rest);
}

const matching = (
  all: Readonly<Record<string, Fired>>,
  owner: FiredStepOwner,
): number | undefined => {
  const fired = all[keyOf(owner)];
  return fired &&
    fired.apply === (owner.apply ?? 0) &&
    sameFlight(fired.flight, owner.flight)
    ? fired.ut
    : undefined;
};

/** The game time this apply of the plan fired the step in this flight, or `undefined` when it has not. */
export function planStepFiredAt(owner: FiredStepOwner): number | undefined {
  return matching(read(), owner);
}

const subscribe = (cb: () => void) => {
  listeners.add(cb);
  return () => listeners.delete(cb);
};

/** The game time each of these steps fired at, by step id, for one apply of a plan in one flight. */
export function usePlanStepsFired(
  flight: Omit<FiredStepOwner, "step">,
  steps: readonly { id: string }[],
): ReadonlyMap<string, number> {
  const all = useSyncExternalStore(subscribe, read, read);
  const { save, vessel, plan, apply, flight: launch } = flight;
  return useMemo(
    () =>
      new Map(
        steps.flatMap((s) => {
          const ut = matching(all, {
            save,
            vessel,
            plan,
            apply,
            flight: launch,
            step: s.id,
          });
          return ut === undefined ? [] : [[s.id, ut] as const];
        }),
      ),
    [all, save, vessel, plan, apply, launch, steps],
  );
}
