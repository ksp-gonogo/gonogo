import { hydrate } from "@ksp-gonogo/sitrep-sdk";
import { useSyncExternalStore } from "react";
import { hydrateInputs } from "./inputs";
import type { FlightPlan } from "./plan";

/*
 * Interim store: the saved plans live in this screen's browser until the mod
 * keeps them in the game install and copies the applied plan into the save.
 * The widget reads through `useFlightPlan` only, so the source can move without
 * touching it.
 */
const KEY = "gonogo.flightPlans";
const APPLIED_KEY = "gonogo.flightPlans.applied";
const APPLIED_AT_KEY = "gonogo.flightPlans.editorAppliedAt";
const CARRIED_KEY = "gonogo.flightPlans.editorCarried";
const listeners = new Set<() => void>();
let cache: readonly FlightPlan[] | undefined;

/** A plan read back from JSON, with each quantity in it given its methods again. */
function hydratePlan(plan: FlightPlan): FlightPlan {
  return {
    ...plan,
    steps: plan.steps.map((s) => ({
      ...s,
      inputs: hydrateInputs(s.inputs),
      ...(s.needsDv ? { needsDv: hydrate(s.needsDv) } : {}),
    })),
  };
}

/**
 * The saved plans and which of them is applied to which craft: what a main
 * screen keeps, and what it tells a station or pilot screen.
 */
export interface FlightPlanSet {
  plans: readonly FlightPlan[];
  /** The plan applied to each craft, by the craft's vessel id, or `"editor"`. */
  applied: Readonly<Record<string, string>>;
}

/*
 * The set a joined screen was told by the main screen, while it is joined.
 * Plans are made and applied on the main screen, in Planning; a joined screen
 * only shows them, so while this is held every read comes from it and every
 * write is refused.
 */
let remote: FlightPlanSet | undefined;

/**
 * Where a joined screen's changes go: each is a request to the main screen,
 * which stores it and tells every screen the new set. A joined screen with no
 * writer, the pilot seat, cannot change plans at all.
 */
export interface FlightPlanWriter {
  save(plan: FlightPlan): void;
  remove(id: string): void;
  apply(craft: string, planId: string | undefined, atUt?: number): void;
  carry(craft: LaunchedCraft): void;
}

let writer: FlightPlanWriter | undefined;

/** Sets where a joined screen's changes go; `undefined` makes it read-only. */
export function setFlightPlanWriter(w: FlightPlanWriter | undefined): void {
  writer = w;
}

function read(): readonly FlightPlan[] {
  if (remote) return remote.plans;
  if (cache) return cache;
  try {
    const raw = globalThis.localStorage?.getItem(KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : [];
    cache = Array.isArray(parsed)
      ? (parsed as FlightPlan[]).map(hydratePlan)
      : [];
  } catch {
    cache = [];
  }
  return cache;
}

function write(plans: readonly FlightPlan[]): void {
  if (remote) return;
  cache = plans;
  try {
    globalThis.localStorage?.setItem(KEY, JSON.stringify(plans));
  } catch {
    // A refused write leaves the plans in memory for this session.
  }
  for (const l of listeners) l();
}

/** Saves a plan, replacing one with the same id. */
export function savePlan(plan: FlightPlan): void {
  if (remote) {
    writer?.save(plan);
    return;
  }
  /* A station's plan reaches the main screen through the peer link, which keeps a quantity's figures and drops its methods. */
  write([...read().filter((p) => p.id !== plan.id), hydratePlan(plan)]);
}

/** Saves the plan with this id as `change` makes it from the plan as it stands now, or does nothing when there is none. */
export function updatePlan(
  id: string,
  change: (plan: FlightPlan) => FlightPlan,
): void {
  const plan = read().find((p) => p.id === id);
  if (plan) savePlan(change(plan));
}

export function removePlan(id: string): void {
  if (remote) {
    writer?.remove(id);
    return;
  }
  write(read().filter((p) => p.id !== id));
}

/**
 * Holds the set the main screen sent, read-only, in place of this screen's own
 * storage; `undefined` goes back to the storage. Used by a station or pilot
 * screen while it is joined to a host.
 */
export function setRemoteFlightPlans(set: FlightPlanSet | undefined): void {
  /* The set arrives as JSON over the peer link, so its quantities need their methods back. */
  remote = set && { ...set, plans: set.plans.map(hydratePlan) };
  for (const l of listeners) l();
}

let lastSet: FlightPlanSet | undefined;

/** The plans and applied map this screen holds, the same object while neither changed. For the main screen to tell the others. */
export function readFlightPlanSet(): FlightPlanSet {
  const plans = read();
  const applied = readApplied();
  if (lastSet && lastSet.plans === plans && lastSet.applied === applied)
    return lastSet;
  lastSet = { plans, applied };
  return lastSet;
}

/** Calls `cb` when this screen's plans or applied map change. */
export function subscribeFlightPlanSet(cb: () => void): () => void {
  return subscribe(cb);
}

/** For tests: forget the cached list so the next read comes from storage. */
export function resetPlanStoreCache(): void {
  cache = undefined;
  appliedCache = undefined;
  editorAppliedAtCache = undefined;
  editorCarriedCache = undefined;
}

function subscribe(cb: () => void): () => void {
  listeners.add(cb);
  return () => listeners.delete(cb);
}

/** Every saved plan, in the order saved. */
export function useFlightPlans(): readonly FlightPlan[] {
  return useSyncExternalStore(subscribe, read, read);
}

/** The saved plan with this id, or `undefined`. */
export function useFlightPlan(id: string | undefined): FlightPlan | undefined {
  const plans = useFlightPlans();
  return id === undefined ? undefined : plans.find((p) => p.id === id);
}

let appliedCache: Readonly<Record<string, string>> | undefined;

function readApplied(): Readonly<Record<string, string>> {
  if (remote) return remote.applied;
  if (appliedCache) return appliedCache;
  try {
    const raw = globalThis.localStorage?.getItem(APPLIED_KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : {};
    appliedCache =
      parsed && typeof parsed === "object"
        ? (parsed as Record<string, string>)
        : {};
  } catch {
    appliedCache = {};
  }
  return appliedCache;
}

/**
 * Applies a plan to a craft: the vessel id in flight, or `"editor"` for the
 * craft in the editor. `undefined` takes the plan off. `atUt` is the game time
 * of a plan applied in the editor, which lets it pass to a craft launched
 * after it.
 */
export function applyPlan(
  craft: string,
  planId: string | undefined,
  atUt?: number,
): void {
  if (remote) {
    writer?.apply(craft, planId, atUt);
    return;
  }
  const next = { ...readApplied() };
  if (planId === undefined) delete next[craft];
  else next[craft] = planId;
  if (craft === EDITOR) {
    writeEditorCarried(false);
    writeEditorAppliedAt(
      planId !== undefined && atUt !== undefined && Number.isFinite(atUt)
        ? atUt
        : undefined,
    );
  }
  writeApplied(next);
}

/** What the game says of a vessel in flight that may be the craft just launched from the editor. */
export interface LaunchedCraft {
  vesselId: string;
  onPad: boolean;
  /** When it left the pad, in UT seconds; `undefined` while it is still on it. */
  launchUt: number | undefined;
}

/**
 * Gives the craft launched from the editor the plan applied there: a vessel
 * on the pad, or one that left the pad at or after the plan was applied. A
 * vessel that already has a plan keeps it. The editor keeps its own plan, so
 * a craft reverted to the editor still has it, and it is given once until the
 * editor is reopened (`reopenEditorPlan`): a later vessel does not take it. Returns whether it gave one.
 */
export function carryEditorPlan(craft: LaunchedCraft): boolean {
  if (remote) {
    writer?.carry(craft);
    return false;
  }
  const applied = readApplied();
  const planId = applied[EDITOR];
  if (
    planId === undefined ||
    applied[craft.vesselId] !== undefined ||
    readEditorCarried()
  ) {
    return false;
  }
  const appliedAt = readEditorAppliedAt();
  const launchedSince =
    craft.launchUt !== undefined &&
    appliedAt !== undefined &&
    craft.launchUt >= appliedAt;
  if (!craft.onPad && !launchedSince) return false;
  writeEditorCarried(true);
  writeApplied({ ...applied, [craft.vesselId]: planId });
  return true;
}

/** Makes the plan applied in the editor available to the next craft launched from it, as when the craft is back in the editor after a flight. */
export function reopenEditorPlan(): void {
  if (readEditorCarried()) writeEditorCarried(false);
}

/** The key a plan applied in the editor is kept under. */
export const EDITOR = "editor";

let editorAppliedAtCache: { ut: number | undefined } | undefined;

function readEditorAppliedAt(): number | undefined {
  if (editorAppliedAtCache) return editorAppliedAtCache.ut;
  let ut: number | undefined;
  try {
    const raw = globalThis.localStorage?.getItem(APPLIED_AT_KEY);
    const parsed = raw == null ? Number.NaN : Number(raw);
    ut = Number.isFinite(parsed) ? parsed : undefined;
  } catch {
    ut = undefined;
  }
  editorAppliedAtCache = { ut };
  return ut;
}

let editorCarriedCache: boolean | undefined;

function readEditorCarried(): boolean {
  if (editorCarriedCache !== undefined) return editorCarriedCache;
  try {
    editorCarriedCache = globalThis.localStorage?.getItem(CARRIED_KEY) === "1";
  } catch {
    editorCarriedCache = false;
  }
  return editorCarriedCache;
}

function writeEditorCarried(carried: boolean): void {
  editorCarriedCache = carried;
  try {
    if (carried) globalThis.localStorage?.setItem(CARRIED_KEY, "1");
    else globalThis.localStorage?.removeItem(CARRIED_KEY);
  } catch {
    // Kept for this session only.
  }
}

function writeEditorAppliedAt(ut: number | undefined): void {
  editorAppliedAtCache = { ut };
  try {
    if (ut === undefined) globalThis.localStorage?.removeItem(APPLIED_AT_KEY);
    else globalThis.localStorage?.setItem(APPLIED_AT_KEY, String(ut));
  } catch {
    // Kept for this session only.
  }
}

function writeApplied(next: Readonly<Record<string, string>>): void {
  if (remote) return;
  appliedCache = next;
  try {
    globalThis.localStorage?.setItem(APPLIED_KEY, JSON.stringify(next));
  } catch {
    // Applied for this session only.
  }
  for (const l of listeners) l();
}

/** The id of the plan applied to `craft`, or `undefined`. */
export function useAppliedPlanId(
  craft: string | undefined,
): string | undefined {
  const applied = useSyncExternalStore(subscribe, readApplied, readApplied);
  return craft === undefined ? undefined : applied[craft];
}
