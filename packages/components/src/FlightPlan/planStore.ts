import { useTelemetry } from "@ksp-gonogo/core";
import { stillTrue } from "@ksp-gonogo/sitrep-sdk";
import { useEffect, useMemo, useSyncExternalStore } from "react";
import { hydrateDv, hydrateInputs } from "./inputs";
import {
  readSharedLatches,
  type StoredLatch,
  setRemoteLatches,
  subscribeLatches,
} from "./latchStore";
import { FLOWN_COST, type FlightPlan } from "./plan";
import {
  type PlanStepFire,
  readPlanFires,
  setRemotePlanFires,
  subscribePlanFires,
} from "./planFired";

/*
 * Interim store: the saved plans live in this screen's browser until the mod
 * keeps them in the game install and copies the applied plan into the save.
 * The widget reads through `useFlightPlan` only, so the source can move without
 * touching it.
 */
const KEY = "gonogo.flightPlans";
const APPLIED_KEY = "gonogo.flightPlans.applied";
const OPEN_AT_KEY = "gonogo.flightPlans.editorOpenAt";
const DECIDED_KEY = "gonogo.flightPlans.decided";
const INTENTS_KEY = "gonogo.flightPlans.launchIntents";
const APPLIES_KEY = "gonogo.flightPlans.applies";
const EDITOR_CRAFT_KEY = "gonogo.flightPlans.openCraft";
const listeners = new Set<() => void>();
let cache: readonly FlightPlan[] | undefined;
/* Stored entries that cannot be read, kept as stored: a save writes them back, so only the operator discards one. */
let unreadable: readonly UnreadablePlan[] = [];

/** A stored plan this screen cannot read, with as much of what it says of itself as can be. */
export interface UnreadablePlan {
  raw: unknown;
  id?: string;
  name?: string;
  /** The game save it says it belongs to. */
  save?: string;
}

function unreadableEntry(raw: unknown): UnreadablePlan {
  const said = (raw ?? {}) as Record<string, unknown>;
  const text = (key: string) =>
    typeof said[key] === "string" ? (said[key] as string) : undefined;
  return { raw, id: text("id"), name: text("name"), save: text("save") };
}

/** A plan read back from JSON, with each quantity in it given its methods again. */
function hydratePlan(plan: FlightPlan): FlightPlan {
  return {
    ...plan,
    steps: plan.steps.map(({ needsDv, ...s }) => ({
      ...s,
      inputs: hydrateInputs(s.inputs),
      ...(needsDv ? { needsDv: hydrateDv(needsDv) } : {}),
    })),
  };
}

/* A step only a run can cost takes no figure from storage unless a run measured it: any other is a fixed table's. */
function withoutUnflownFigures(plan: FlightPlan): FlightPlan {
  return {
    ...plan,
    steps: plan.steps.map((step) => {
      if (step.flown || !FLOWN_COST.has(step.kind)) return step;
      const { needsDv: _, ...without } = step;
      return without;
    }),
  };
}

/* Each plan is read on its own, so one unreadable entry costs only itself. */
function readable(plan: FlightPlan): FlightPlan[] {
  try {
    return [hydratePlan(plan)];
  } catch {
    return [];
  }
}

function readableSent(
  sent: Readonly<Record<string, FlightPlan>>,
): Record<string, FlightPlan> {
  return Object.fromEntries(
    Object.entries(sent).flatMap(([k, p]) =>
      readable(p).map((h) => [k, h] as const),
    ),
  );
}

/**
 * The saved plans and which of them is applied to which craft: what a main
 * screen keeps, and what it tells a station or pilot screen.
 */
export interface FlightPlanSet {
  plans: readonly FlightPlan[];
  /** The plan applied to each craft of each game save, by `appliedKey`. */
  applied: Readonly<Record<string, string>>;
  /** How many times a plan has been applied to each craft, by vessel id, as {@link useApplyCount} reads it. */
  applies: Readonly<Record<string, number>>;
  /** The plan steps whose alarms have fired, by craft, plan and step. */
  fired: Readonly<Record<string, PlanStepFire>>;
  /** What each craft has done flying its plan, by craft and plan: when each step ended, so every screen shows the same Done time. Absent from a host that keeps none. */
  latches?: Readonly<Record<string, StoredLatch>>;
  /** The plan as last sent to each craft, by `appliedKey`: what the craft is flying, which edits since have not changed. Absent from a host that keeps none. */
  sent?: Readonly<Record<string, FlightPlan>>;
  /** The plan applied to each craft without being sent to it, by `appliedKey`. Absent from a host that keeps none. */
  unsent?: Readonly<Record<string, string>>;
  /** The craft last open in each game save's editor, by save, as a craft id. */
  editorCraft?: Readonly<Record<string, string>>;
}

/** A craft of one game save, which is what a plan is applied to: copied saves share vessel ids. */
export interface PlanCraft {
  /** The game save the craft is in, by its folder name. */
  save: string;
  /** The craft's vessel id in flight, or a craft id ({@link craftId}) for a craft built in the VAB or SPH. */
  craft: string;
}

/** The editor a craft is built in. */
export type CraftFacility = "VAB" | "SPH";

const CRAFT_PREFIX = "craft:";

/**
 * The id a plan is applied under for a craft built in the VAB or SPH: its
 * facility and name, so a same-named craft of the other facility is another
 * craft. Together with the save it is the craft's identity.
 */
export function craftId(facility: CraftFacility, name: string): string {
  return `${CRAFT_PREFIX}${facility}/${name}`;
}

/** The name in a craft id, or `undefined` for a vessel id. */
export function craftNameOf(id: string): string | undefined {
  return id.startsWith(CRAFT_PREFIX)
    ? id.slice(CRAFT_PREFIX.length + 4)
    : undefined;
}

/** The key a craft's applied plan is kept under. A folder name holds no `/`. */
const appliedKey = ({ save, craft }: PlanCraft): string => `${save}/${craft}`;

/*
 * The set a joined screen was told by the host, while it is joined. The host
 * stores the plans, so while this is held every read comes from it, and a
 * write goes to the host through the writer or, with none, nowhere.
 */
let remote: FlightPlanSet | undefined;

/**
 * Where a joined screen's changes go: each is a request to the host,
 * which stores it and tells every screen the new set. A joined screen with no
 * writer, the pilot seat, cannot change plans at all.
 */
export interface FlightPlanWriter {
  save(plan: FlightPlan): void;
  remove(id: string): void;
  /** With `unsent`, what the craft was last sent stays as it was, as {@link applyPlanUnsent} leaves it. */
  apply(target: PlanCraft, planId: string | undefined, unsent?: true): void;
  /** Sends the craft the plan applied to it as it stands now. */
  send(target: PlanCraft): void;
  carry(craft: LaunchedCraft): void;
  /** Tells the host a launch is being sent, as {@link planLaunch} does. */
  launch(launch: {
    save: string;
    craft: string;
    planId?: string | "none";
    ut?: number;
  }): void;
  /** Why a change cannot reach the host now, or `undefined` when it can. */
  blocked(): string | undefined;
  /** Calls `cb` when what `blocked` says may have changed; returns the function that stops it. */
  onBlockedChange(cb: () => void): () => void;
}

let writer: FlightPlanWriter | undefined;
let unwatchWriter: (() => void) | undefined;

function notify(): void {
  for (const l of listeners) l();
}

/** Sets where a joined screen's changes go; `undefined` makes it read-only. */
export function setFlightPlanWriter(w: FlightPlanWriter | undefined): void {
  unwatchWriter?.();
  writer = w;
  unwatchWriter = w?.onBlockedChange(notify);
  notify();
}

/** What a station is told when it has a writer but the host has not yet told it the plans. */
export const WAITING_FOR_PLANS = "Waiting for the host's plans";

/** What a screen is told when it only shows the host's plans. */
export const PLANS_READ_ONLY = "This screen only shows plans";

function readBlock(): string | undefined {
  if (writer)
    return writer.blocked() ?? (remote ? undefined : WAITING_FOR_PLANS);
  return remote ? PLANS_READ_ONLY : undefined;
}

/**
 * Why a change to the plans cannot be made from this screen right now, in words
 * for a disabled control's tooltip, or `undefined` when it can: always on the
 * host, and on a station once it is linked to the host, approved and told the
 * plans. Used by the Flight Plan section's plan controls.
 */
export function useFlightPlanChangeBlock(): string | undefined {
  return useSyncExternalStore(subscribe, readBlock, readBlock);
}

/** Whether changes go to the host: the screen holds its plans or has a writer for them. */
function joined(): boolean {
  return remote !== undefined || writer !== undefined;
}

function read(): readonly FlightPlan[] {
  if (remote) return remote.plans;
  if (cache) return cache;
  const plans: FlightPlan[] = [];
  const failed: UnreadablePlan[] = [];
  try {
    const raw = globalThis.localStorage?.getItem(KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : [];
    /* What each entry really holds is settled by reading it, one at a time. */
    const entries: FlightPlan[] = Array.isArray(parsed) ? parsed : [];
    for (const entry of entries) {
      const [plan] = readable(entry);
      if (plan) plans.push(withoutUnflownFigures(plan));
      else failed.push(unreadableEntry(entry));
    }
  } catch {
    // Storage that cannot be read at all holds no plans.
  }
  cache = plans;
  unreadable = failed;
  return cache;
}

function write(plans: readonly FlightPlan[]): void {
  if (remote) return;
  cache = plans;
  try {
    globalThis.localStorage?.setItem(
      KEY,
      JSON.stringify([...plans, ...unreadable.map((u) => u.raw)]),
    );
  } catch {
    // A refused write leaves the plans in memory for this session.
  }
  for (const l of listeners) l();
}

/** The game save that is loaded, by its folder name, or `undefined` while it is not known. */
let loadedSave: string | undefined;

/**
 * Tells the store which game save is loaded, by its folder name, or
 * `undefined` while that is not known. A plan saved from now on belongs to it.
 */
export function setLoadedSave(save: string | undefined): void {
  if (save === loadedSave) return;
  loadedSave = save;
  if (save === undefined || joined()) return;
  /*
   * A plan with no save is adopted by the first save seen: it belongs to that
   * save from then on, and no other save lists it. A joined screen leaves this
   * to the host, which holds the plans.
   */
  const plans = read();
  if (plans.some((p) => p.save === undefined)) {
    write(plans.map((p) => (p.save === undefined ? { ...p, save } : p)));
  }
  adoptAppliedWithNoSave();
}

/**
 * Moves each applied entry that names no save to the save its plan belongs to,
 * and drops one whose plan is gone.
 */
function adoptAppliedWithNoSave(): void {
  const applied = readApplied();
  const unscoped = Object.keys(applied).filter((key) => !key.includes("/"));
  if (unscoped.length === 0) return;
  const next = { ...applied };
  for (const craft of unscoped) {
    const planId = next[craft];
    delete next[craft];
    const save = read().find((p) => p.id === planId)?.save;
    if (save === undefined) continue;
    next[appliedKey({ save, craft })] ??= planId;
  }
  writeApplied(next);
}

/**
 * An id no saved plan has, in any game save, numbered from `from` up. A plan is
 * replaced by id, so a new plan's id has to be unused by every save's plans and
 * not only by the ones listed.
 */
export function unusedPlanId(from: number): string {
  const taken = new Set<string | undefined>(read().map((p) => p.id));
  for (const u of unreadable) taken.add(u.id);
  let n = from;
  while (taken.has(`plan-${n}`)) n += 1;
  return `plan-${n}`;
}

/** Saves a plan, replacing one with the same id. A plan with no save is given the loaded one. */
export function savePlan(plan: FlightPlan): void {
  if (joined()) {
    writer?.save(plan);
    return;
  }
  const save = plan.save ?? loadedSave;
  /* A station's plan reaches the host through the peer link, which keeps a quantity's figures and drops its methods. */
  write([
    ...read().filter((p) => p.id !== plan.id),
    hydratePlan(save === undefined ? plan : { ...plan, save }),
  ]);
}

/**
 * Saves a plan carrying what the prediction worked out for it, such as the Δv
 * each step used, on the screen that holds the plans. A joined screen saves
 * nothing: the main screen keeps its own prediction's figures and tells every
 * screen, and a joined screen showing an older run would otherwise send back
 * different figures each time it is told. Used by the Flight Plan section.
 */
export function savePredictedPlan(plan: FlightPlan): void {
  if (joined()) return;
  savePlan(plan);
}

/** One edit an operator made to a plan, with the plan as it stood before and as it was left. */
export interface PlanEdit {
  id: string;
  before: FlightPlan;
  after: FlightPlan;
}

const editListeners = new Set<(edit: PlanEdit) => void>();

/**
 * Tells `cb` about each edit {@link updatePlan} makes, which is every change an
 * operator makes to a plan's steps or their inputs on this screen. A plan the
 * host stores for a station, and a plan put back by {@link restorePlan}, are not
 * edits. Used by the screen's header history, so Undo and Redo step plan edits
 * with the layout's.
 */
export function subscribePlanEdits(cb: (edit: PlanEdit) => void): () => void {
  editListeners.add(cb);
  return () => editListeners.delete(cb);
}

/** Saves the plan with this id as `change` makes it from the plan as it stands now, or does nothing when there is none. */
export function updatePlan(
  id: string,
  change: (plan: FlightPlan) => FlightPlan,
): void {
  const plan = read().find((p) => p.id === id);
  if (!plan) return;
  const after = change(plan);
  savePlan(after);
  if (JSON.stringify(after) === JSON.stringify(plan)) return;
  for (const l of editListeners) l({ id, before: plan, after });
}

/** Puts a plan back as it was, without counting that as an edit. Used by Undo and Redo. */
export function restorePlan(plan: FlightPlan): void {
  savePlan(plan);
}

export function removePlan(id: string): void {
  if (joined()) {
    writer?.remove(id);
    return;
  }
  write(read().filter((p) => p.id !== id));
}

/**
 * Holds the set the host sent in place of this screen's own storage;
 * `undefined` goes back to the storage. Used by a screen while it is joined to
 * a host.
 */
export function setRemoteFlightPlans(set: FlightPlanSet | undefined): void {
  /* The set arrives as JSON over the peer link, so its quantities need their methods back. */
  remote = set && {
    ...set,
    plans: set.plans.flatMap(readable),
    ...(set.sent ? { sent: readableSent(set.sent) } : {}),
  };
  setRemotePlanFires(set?.fired);
  setRemoteLatches(set && (set.latches ?? {}));
  for (const l of listeners) l();
}

let lastSet: FlightPlanSet | undefined;

/** The plans and applied map this screen holds, the same object while neither changed. For the host to tell the others. */
export function readFlightPlanSet(): FlightPlanSet {
  const plans = read();
  const applied = readApplied();
  const applies = readApplies();
  const fired = readPlanFires();
  const latches = readSharedLatches();
  const sent = readSent();
  const unsent = readUnsent();
  const editorCraft = readEditorCraft();
  if (
    lastSet &&
    lastSet.editorCraft === editorCraft &&
    lastSet.plans === plans &&
    lastSet.applied === applied &&
    lastSet.applies === applies &&
    lastSet.fired === fired &&
    lastSet.latches === latches &&
    lastSet.sent === sent &&
    lastSet.unsent === unsent
  )
    return lastSet;
  lastSet = {
    plans,
    applied,
    applies,
    fired,
    latches,
    sent,
    unsent,
    editorCraft,
  };
  return lastSet;
}

/** Calls `cb` when this screen's plans or applied map change. */
export function subscribeFlightPlanSet(cb: () => void): () => void {
  const offPlans = subscribe(cb);
  const offFires = subscribePlanFires(cb);
  const offLatches = subscribeLatches(cb);
  return () => {
    offPlans();
    offFires();
    offLatches();
  };
}

/** For tests: forget the cached list so the next read comes from storage. */
export function resetPlanStoreCache(): void {
  cache = undefined;
  unreadable = [];
  loadedSave = undefined;
  appliedCache = undefined;
  appliesCache = undefined;
  sentCache = undefined;
  unsentCache = undefined;
  editorCraftCache = undefined;
  editorOpenAtCache.clear();
  intentsCache.value = undefined;
  decidedCache.value = undefined;
}

function subscribe(cb: () => void): () => void {
  listeners.add(cb);
  return () => listeners.delete(cb);
}

/**
 * The loaded game save's folder name, or `undefined` while it is not known,
 * which it is not at the main menu. Reading it tells the store too.
 */
export function useLoadedSave(): string | undefined {
  const save =
    stillTrue(useTelemetry("ksp.saves"), undefined)?.save ?? undefined;
  useEffect(() => setLoadedSave(save), [save]);
  return save;
}

/** Whether a plan is one the loaded save shows: while that save is not known, every plan is. */
const shownIn = (plan: { save?: string }, save: string | undefined): boolean =>
  save === undefined || plan.save === undefined || plan.save === save;

/**
 * The saved plans of the game save that is loaded, in the order saved. While
 * the loaded save is not known, every saved plan.
 */
export function useFlightPlans(): readonly FlightPlan[] {
  const save = useLoadedSave();
  const plans = useSyncExternalStore(subscribe, read, read);
  return useMemo(() => plans.filter((p) => shownIn(p, save)), [plans, save]);
}

/** The plan with this id among those `useFlightPlans` lists, or `undefined`. */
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
 * Applies a plan to a craft: the vessel id in flight, or the craft id of a
 * craft built in the editor, which keeps it for every later launch of that
 * craft. `undefined` takes the plan off.
 */
export function applyPlan(target: PlanCraft, planId: string | undefined): void {
  if (joined()) {
    writer?.apply(target, planId);
    return;
  }
  /* A craft starts with the plan applied to it. */
  writeSent(
    appliedKey(target),
    read().find((p) => p.id === planId),
  );
  writeUnsent(appliedKey(target), undefined);
  recordApplied(target, planId);
}

/**
 * Applies a plan to a craft without sending it: the pane shows the plan and
 * Planning predicts from it, and what the craft was last sent stays as it was.
 * The plan reaches the craft through {@link sendPlan}. Used by the Flight Plan
 * section's New plan.
 */
export function applyPlanUnsent(target: PlanCraft, planId: string): void {
  if (joined()) {
    writer?.apply(target, planId, true);
    return;
  }
  writeUnsent(appliedKey(target), planId);
  recordApplied(target, planId);
}

function recordApplied(target: PlanCraft, planId: string | undefined): void {
  const next = { ...readApplied() };
  if (planId === undefined) delete next[appliedKey(target)];
  else {
    next[appliedKey(target)] = planId;
    countApply(appliedKey(target));
  }
  writeApplied(next);
}

/** What the game says of a vessel in flight that may be the craft just launched from the editor. */
export interface LaunchedCraft {
  /** The game save the vessel is in, by its folder name. */
  save: string;
  vesselId: string;
  /** The vessel's name, empty while the game has not said it. */
  name: string;
  onPad: boolean;
  /** When it left the pad, in UT seconds; `undefined` while it is still on it. */
  launchUt: number | undefined;
}

/** A launch the app sent, which the vessel that arrives from it is matched to. */
interface LaunchIntent {
  /** The craft id launched. */
  craft: string;
  /** The plan the vessel takes, or `undefined` for none. */
  planId?: string;
  /** The game time the launch was sent, when known. */
  at?: number;
}

/**
 * Records a launch at the moment it is sent, with the plan the vessel that
 * arrives from it takes: the plan of the craft launched, unless `planId` says
 * another, which is then recorded against that craft too. `none` launches it
 * with no plan. Every launch records one, so repeated launches of a craft each
 * take its plan.
 */
export function planLaunch(launch: {
  save: string;
  craft: string;
  planId?: string | "none";
  ut?: number;
}): void {
  if (joined()) {
    writer?.launch(launch);
    return;
  }
  const own = readApplied()[appliedKey(launch)];
  const planId =
    launch.planId === undefined
      ? own
      : launch.planId === "none"
        ? undefined
        : launch.planId;
  if (planId !== undefined && planId !== own) applyPlan(launch, planId);
  writeIntent(launch.save, { craft: launch.craft, planId, at: launch.ut });
}

/**
 * Gives a vessel that has just launched the plan of the craft it was launched
 * from: the craft the last launch sent, or else the craft open in the editor
 * (the game's own Launch button sends nothing), when the vessel carries that
 * craft's name and is on the pad or left it since. A vessel that already has a
 * plan keeps it, and a vessel is judged once, so a vessel launched with no plan
 * does not take one later. Returns whether it gave one.
 */
export function carryLaunchPlan(craft: LaunchedCraft): boolean {
  if (joined()) {
    writer?.carry(craft);
    return false;
  }
  const { save } = craft;
  const applied = readApplied();
  const vessel = appliedKey({ save, craft: craft.vesselId });
  if (applied[vessel] !== undefined || readDecided()[vessel]) return false;
  const intent = readIntents()[save];
  const open = readEditorCraft()[save];
  const fromIntent =
    intent !== undefined && craftNameOf(intent.craft) === craft.name;
  if (!fromIntent && (open === undefined || craftNameOf(open) !== craft.name)) {
    return false;
  }
  const at = fromIntent ? intent.at : readEditorOpenAt(save);
  const launchedSince =
    craft.launchUt !== undefined && at !== undefined && craft.launchUt >= at;
  if (!craft.onPad && !launchedSince) return false;
  const planId = fromIntent
    ? intent.planId
    : applied[appliedKey({ save, craft: open as string })];
  writeDecided(vessel);
  if (fromIntent) writeIntent(save, undefined);
  if (planId === undefined) return false;
  /* The craft flies the plan as it stood at launch, and a later edit reaches it only when sent. */
  writeSent(
    vessel,
    read().find((p) => p.id === planId),
  );
  countApply(vessel);
  writeApplied({ ...applied, [vessel]: planId });
  return true;
}

/** What the operator chooses to do with the plan of a craft that was saved under a new name. */
export type RenameChoice = "fresh" | "keep" | "clone";

/**
 * Settles the plan of a craft saved under a new name: `fresh` leaves the new
 * craft with none, `keep` applies the old craft's plan to the new one as well,
 * and `clone` gives the new craft a copy of it. The old craft keeps its plan
 * in every case.
 */
export function renameCraftPlan(
  save: string,
  from: string,
  to: string,
  choice: RenameChoice,
): void {
  if (joined()) return;
  const planId = readApplied()[appliedKey({ save, craft: from })];
  const target = { save, craft: to };
  if (planId === undefined || choice === "fresh") {
    applyPlan(target, undefined);
    return;
  }
  if (choice === "keep") {
    applyPlan(target, planId);
    return;
  }
  const plan = read().find((p) => p.id === planId);
  if (plan === undefined) return;
  const copy = { ...plan, id: unusedPlanId(read().length + 1) };
  savePlan(copy);
  applyPlan(target, copy.id);
}

/** Records the craft open in a save's editor, which a launch from the game's own button takes the plan of. */
export function noteEditorCraft(
  save: string,
  craft: string | undefined,
  ut?: number,
): void {
  if (joined()) return;
  const held = readEditorCraft()[save];
  if (held === craft && ut === undefined) return;
  writeEditorCraft(save, craft);
  writeEditorOpenAt(save, craft === undefined ? undefined : ut);
}

/** The craft open in a save's editor and the plan applied to it, or `undefined` while none is open or it has no plan. */
export function useOpenEditorPlan(
  save: string | undefined,
): { craft: string; planId: string } | undefined {
  const applied = useSyncExternalStore(subscribe, readApplied, readApplied);
  const open = useSyncExternalStore(
    subscribe,
    readEditorCraft,
    readEditorCraft,
  );
  if (save === undefined) return undefined;
  const craft = open[save];
  const planId = craft === undefined ? undefined : applied[`${save}/${craft}`];
  return craft === undefined || planId === undefined
    ? undefined
    : { craft, planId };
}

/** The craft id each launch intent is for lives in the host's store only: stations send theirs to the host. */
const intentsCache: { value?: Record<string, LaunchIntent> } = {};

function readIntents(): Readonly<Record<string, LaunchIntent>> {
  if (intentsCache.value) return intentsCache.value;
  try {
    const raw = globalThis.localStorage?.getItem(INTENTS_KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : {};
    intentsCache.value =
      parsed && typeof parsed === "object"
        ? (parsed as Record<string, LaunchIntent>)
        : {};
  } catch {
    intentsCache.value = {};
  }
  return intentsCache.value;
}

function writeIntent(save: string, intent: LaunchIntent | undefined): void {
  const { [save]: _, ...rest } = readIntents();
  intentsCache.value =
    intent === undefined ? rest : { ...rest, [save]: intent };
  try {
    globalThis.localStorage?.setItem(
      INTENTS_KEY,
      JSON.stringify(intentsCache.value),
    );
  } catch {
    // Kept for this session only.
  }
}

const decidedCache: { value?: Record<string, true> } = {};

function readDecided(): Readonly<Record<string, true>> {
  if (decidedCache.value) return decidedCache.value;
  try {
    const raw = globalThis.localStorage?.getItem(DECIDED_KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : {};
    decidedCache.value =
      parsed && typeof parsed === "object"
        ? (parsed as Record<string, true>)
        : {};
  } catch {
    decidedCache.value = {};
  }
  return decidedCache.value;
}

function writeDecided(vessel: string): void {
  decidedCache.value = { ...readDecided(), [vessel]: true };
  try {
    globalThis.localStorage?.setItem(
      DECIDED_KEY,
      JSON.stringify(decidedCache.value),
    );
  } catch {
    // Kept for this session only.
  }
}

const editorOpenAtCache = new Map<string, number | undefined>();

function readEditorOpenAt(save: string): number | undefined {
  if (editorOpenAtCache.has(save)) return editorOpenAtCache.get(save);
  let ut: number | undefined;
  try {
    const raw = globalThis.localStorage?.getItem(`${OPEN_AT_KEY}/${save}`);
    const parsed = raw == null ? Number.NaN : Number(raw);
    ut = Number.isFinite(parsed) ? parsed : undefined;
  } catch {
    ut = undefined;
  }
  editorOpenAtCache.set(save, ut);
  return ut;
}

function writeEditorOpenAt(save: string, ut: number | undefined): void {
  const stamp = ut !== undefined && Number.isFinite(ut) ? ut : undefined;
  editorOpenAtCache.set(save, stamp);
  try {
    const key = `${OPEN_AT_KEY}/${save}`;
    if (stamp === undefined) globalThis.localStorage?.removeItem(key);
    else globalThis.localStorage?.setItem(key, String(stamp));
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

let appliesCache: Readonly<Record<string, number>> | undefined;

function readApplies(): Readonly<Record<string, number>> {
  if (remote) return remote.applies;
  if (appliesCache) return appliesCache;
  try {
    const raw = globalThis.localStorage?.getItem(APPLIES_KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : {};
    appliesCache =
      parsed && typeof parsed === "object"
        ? (parsed as Record<string, number>)
        : {};
  } catch {
    appliesCache = {};
  }
  return appliesCache;
}

/* Counted under the craft's applied key. */
function countApply(key: string): void {
  appliesCache = { ...readApplies(), [key]: (readApplies()[key] ?? 0) + 1 };
  try {
    globalThis.localStorage?.setItem(APPLIES_KEY, JSON.stringify(appliesCache));
  } catch {
    // Counted for this session only.
  }
}

/** How many times a plan has been applied to a craft on this screen, which tells one apply of a plan from the next. */
export function useApplyCount(target: PlanCraft | undefined): number {
  const applies = useSyncExternalStore(subscribe, readApplies, readApplies);
  return target === undefined ? 0 : (applies[appliedKey(target)] ?? 0);
}

const SENT_KEY = "gonogo.flightPlans.sent";
let sentCache: Readonly<Record<string, FlightPlan>> | undefined;

function readSent(): Readonly<Record<string, FlightPlan>> {
  if (remote) return remote.sent ?? NO_SENT;
  if (sentCache) return sentCache;
  try {
    const raw = globalThis.localStorage?.getItem(SENT_KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : {};
    sentCache =
      parsed && typeof parsed === "object"
        ? readableSent(parsed as Record<string, FlightPlan>)
        : {};
  } catch {
    sentCache = {};
  }
  return sentCache;
}

const NO_SENT: Readonly<Record<string, FlightPlan>> = {};

function writeSent(key: string, plan: FlightPlan | undefined): void {
  const { [key]: _, ...rest } = readSent();
  sentCache = plan === undefined ? rest : { ...rest, [key]: plan };
  try {
    globalThis.localStorage?.setItem(SENT_KEY, JSON.stringify(sentCache));
  } catch {
    // Sent for this session only.
  }
  for (const l of listeners) l();
}

/** Sends the craft the plan applied to it as it stands now, which then reaches the craft one signal delay later. */
export function sendPlan(target: PlanCraft): void {
  if (joined()) {
    writer?.send(target);
    return;
  }
  const id = readApplied()[appliedKey(target)];
  writeUnsent(appliedKey(target), undefined);
  writeSent(
    appliedKey(target),
    id === undefined ? undefined : read().find((p) => p.id === id),
  );
}

/** The plan as last sent to a craft, which is what the craft is flying, or `undefined` when none was. */
export function useSentPlan(
  target: PlanCraft | undefined,
): FlightPlan | undefined {
  const sent = useSyncExternalStore(subscribe, readSent, readSent);
  return target === undefined ? undefined : sent[appliedKey(target)];
}

const UNSENT_KEY = "gonogo.flightPlans.unsent";
let unsentCache: Readonly<Record<string, string>> | undefined;

const NONE_UNSENT: Readonly<Record<string, string>> = {};

function readUnsent(): Readonly<Record<string, string>> {
  if (remote) return remote.unsent ?? NONE_UNSENT;
  if (unsentCache) return unsentCache;
  try {
    const raw = globalThis.localStorage?.getItem(UNSENT_KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : {};
    unsentCache =
      parsed && typeof parsed === "object"
        ? (parsed as Record<string, string>)
        : {};
  } catch {
    unsentCache = {};
  }
  return unsentCache;
}

function writeUnsent(key: string, planId: string | undefined): void {
  const now = readUnsent();
  if (now[key] === planId) return;
  const { [key]: _, ...rest } = now;
  unsentCache = planId === undefined ? rest : { ...rest, [key]: planId };
  try {
    globalThis.localStorage?.setItem(UNSENT_KEY, JSON.stringify(unsentCache));
  } catch {
    // Unsent for this session only.
  }
  for (const l of listeners) l();
}

/**
 * The id of the plan applied to a craft without being sent to it, as
 * {@link applyPlanUnsent} leaves it, or `undefined` once that plan is sent or
 * another is applied. Used by the Plan button, which marks only a plan the
 * craft was sent.
 */
export function useUnsentPlanId(
  target: PlanCraft | undefined,
): string | undefined {
  const unsent = useSyncExternalStore(subscribe, readUnsent, readUnsent);
  return target === undefined ? undefined : unsent[appliedKey(target)];
}

/* A joined screen shows the host's plans, so what its own storage cannot read is no part of what it lists. */
function readUnreadable(): readonly UnreadablePlan[] {
  if (remote) return NONE_UNREADABLE;
  read();
  return unreadable;
}

const NONE_UNREADABLE: readonly UnreadablePlan[] = [];

/** The stored plans of the loaded save that cannot be read, and so are not among those `useFlightPlans` lists. */
export function useUnreadablePlans(): readonly UnreadablePlan[] {
  const save = useLoadedSave();
  const all = useSyncExternalStore(subscribe, readUnreadable, readUnreadable);
  return useMemo(() => all.filter((p) => shownIn(p, save)), [all, save]);
}

/** Deletes the stored plans that cannot be read, of those the loaded save shows. */
export function discardUnreadablePlans(): void {
  if (joined()) return;
  const plans = read();
  unreadable = unreadable.filter((p) => !shownIn(p, loadedSave));
  write(plans);
}

/** The id of the plan applied to a craft, or `undefined`. */
export function useAppliedPlanId(
  target: PlanCraft | undefined,
): string | undefined {
  const applied = useSyncExternalStore(subscribe, readApplied, readApplied);
  return target === undefined ? undefined : applied[appliedKey(target)];
}

let editorCraftCache: Readonly<Record<string, string>> | undefined;

function readEditorCraft(): Readonly<Record<string, string>> {
  if (remote) return remote.editorCraft ?? NO_EDITOR_CRAFT;
  if (editorCraftCache) return editorCraftCache;
  try {
    const raw = globalThis.localStorage?.getItem(EDITOR_CRAFT_KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : {};
    editorCraftCache =
      parsed && typeof parsed === "object"
        ? (parsed as Record<string, string>)
        : {};
  } catch {
    editorCraftCache = {};
  }
  return editorCraftCache;
}

const NO_EDITOR_CRAFT: Readonly<Record<string, string>> = {};

function writeEditorCraft(save: string, name: string | undefined): void {
  const { [save]: _, ...rest } = readEditorCraft();
  editorCraftCache = name === undefined ? rest : { ...rest, [save]: name };
  try {
    globalThis.localStorage?.setItem(
      EDITOR_CRAFT_KEY,
      JSON.stringify(editorCraftCache),
    );
  } catch {
    // Kept for this session only.
  }
  for (const l of listeners) l();
}
