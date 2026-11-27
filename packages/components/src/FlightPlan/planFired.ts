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
  /** The craft's launch time in UT seconds. Absent while it is not known, as before lift-off. */
  flight?: number;
}

/** One step's fire as it is kept. */
export interface PlanStepFire extends FiredStepOwner {
  apply: number;
  /** The game time the craft fired it, in UT seconds. */
  ut: number;
  /** The timeline the mod stated at the fire, absent when none was known. */
  timeline?: number;
  /** The run of the game the mod stated at the fire, absent when none was known. */
  boot?: string;
}

/*
 * Kept in this screen's browser apart from the alarm list, so a step that has
 * fired stays fired however its alarm leaves that list.
 */
const KEY = "gonogo.flightPlans.fired";
const listeners = new Set<() => void>();
let cache:
  | { raw: string; all: Readonly<Record<string, PlanStepFire>> }
  | undefined;

/** The fires the host sent, while this screen is joined to it. */
let remote: Readonly<Record<string, PlanStepFire>> | undefined;

/** Holds the fires the host sent in place of this screen's own record; `undefined` goes back to it. */
export function setRemotePlanFires(
  fires: Readonly<Record<string, PlanStepFire>> | undefined,
): void {
  remote = fires;
  for (const l of listeners) l();
}

/** Every fire this screen holds, by craft, plan and step: the same object while nothing changed. */
export function readPlanFires(): Readonly<Record<string, PlanStepFire>> {
  return read();
}

function read(): Readonly<Record<string, PlanStepFire>> {
  if (remote) return remote;
  let raw = "{}";
  try {
    raw = globalThis.localStorage?.getItem(KEY) ?? "{}";
  } catch {
    // Unreadable storage holds nothing.
  }
  if (cache?.raw === raw) return cache.all;
  let all: Record<string, PlanStepFire> = {};
  try {
    const parsed: unknown = JSON.parse(raw);
    if (parsed && typeof parsed === "object") {
      all = Object.fromEntries(
        Object.entries(parsed as Record<string, PlanStepFire>).map(
          ([key, fire]) => [key, readFlight(fire)],
        ),
      );
    }
  } catch {
    // A record that cannot be read holds nothing.
  }
  cache = { raw, all };
  return all;
}

/** A stored record's launch time of 0 stands for one that was not known, so it is read as absent. */
function readFlight(fire: PlanStepFire): PlanStepFire {
  if (fire?.flight !== 0) return fire;
  const { flight: _, ...rest } = fire;
  return rest;
}

function write(all: Readonly<Record<string, PlanStepFire>>): void {
  /* A joined screen holds the host's record and keeps none of its own. */
  if (remote) return;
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
 * Whether two launch times are known to be of different flights. One that is
 * not known is not known to be another's.
 */
export const anotherFlight = (a?: number, b?: number): boolean =>
  a !== undefined && b !== undefined && a !== b;

/** Records that the craft fired a plan step's alarm at game time `ut`, on the timeline and in the run of the game the mod stated. */
export function recordPlanStepFired(
  owner: FiredStepOwner,
  ut: number,
  timeline?: number,
  boot?: string,
): void {
  const { save, vessel, plan, step, flight, apply = 0 } = owner;
  write({
    ...read(),
    [keyOf(owner)]: {
      save,
      vessel,
      plan,
      step,
      ...(flight === undefined ? {} : { flight }),
      apply,
      ut,
      ...(timeline === undefined ? {} : { timeline }),
      ...(boot === undefined ? {} : { boot }),
    },
  });
}

/** Every fire kept for this craft of this save. */
export function planStepsFiredOn(
  save: string,
  vessel: string,
): readonly PlanStepFire[] {
  return Object.values(read()).filter(
    (f) => f.save === save && f.vessel === vessel,
  );
}

/**
 * Hands the fires this apply of the plan made before lift-off, which name no
 * flight, to the flight that followed.
 */
export function handOverPlanFires(
  launched: Omit<FiredStepOwner, "step" | "flight"> & { flight: number },
): void {
  const all = read();
  const handed = Object.entries(all).filter(
    ([, f]) =>
      f.flight === undefined &&
      f.save === launched.save &&
      f.vessel === launched.vessel &&
      f.plan === launched.plan &&
      f.apply === (launched.apply ?? 0),
  );
  if (handed.length === 0) return;
  write({
    ...all,
    ...Object.fromEntries(
      handed.map(([key, f]) => [key, { ...f, flight: launched.flight }]),
    ),
  });
}

/** Forgets a step's fire, for a game taken back to before it. */
export function forgetPlanStepFired(owner: FiredStepOwner): void {
  const { [keyOf(owner)]: gone, ...rest } = read();
  if (gone) write(rest);
}

const matching = (
  all: Readonly<Record<string, PlanStepFire>>,
  owner: FiredStepOwner,
): number | undefined => {
  const fired = all[keyOf(owner)];
  if (!fired || fired.apply !== (owner.apply ?? 0)) return undefined;
  /* A craft with no flight of its own yet, on the pad, rules no fire out. */
  if (owner.flight === undefined) return fired.ut;
  /* A fire from before lift-off counts for a flight only once it has been handed to it. */
  return fired.flight === owner.flight ? fired.ut : undefined;
};

/** The game time this apply of the plan fired the step in this flight, or `undefined` when it has not. */
export function planStepFiredAt(owner: FiredStepOwner): number | undefined {
  return matching(read(), owner);
}

/** Calls `cb` when the fires this screen holds change. */
export function subscribePlanFires(cb: () => void): () => void {
  listeners.add(cb);
  return () => listeners.delete(cb);
}

/** The game time each of these steps fired at, by step id, for one apply of a plan in one flight. */
export function usePlanStepsFired(
  flight: Omit<FiredStepOwner, "step">,
  steps: readonly { id: string }[],
): ReadonlyMap<string, number> {
  const all = useSyncExternalStore(subscribePlanFires, read, read);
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
