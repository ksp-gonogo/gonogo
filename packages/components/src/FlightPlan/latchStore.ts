import { type Value, value } from "@ksp-gonogo/sitrep-sdk";
import { hydrateDv, hydrateInputs } from "./inputs";
import type { PlanStep } from "./plan";

/**
 * What a flown plan has already done, for one craft and one plan: when each
 * step finished or failed, when each action group first changed, the craft's
 * Δv on the pad, and the action group states the plan started from.
 */
export interface Latch {
  /** The timeline epoch the latch was last read under, `undefined` until one is known. */
  epoch: number | undefined;
  /** Which apply of the plan the latch records, as {@link useApplyCount} counts them. */
  apply: number;
  doneAt: Map<string, Value<"s">>;
  failedAt: Map<string, Value<"s">>;
  vacuumDvAtLaunch: Value<"m/s"> | undefined;
  /** True once the craft has been seen on the pad with the plan, so its first step is known to start at lift-off. */
  fromPad: boolean;
  /** The mission time the plan became active on a craft first seen already flying. */
  activeFrom: Value<"s"> | undefined;
  /** True once the craft has been seen off the ground since the latch was last emptied. */
  airborne: boolean;
  /** The craft's height above the datum when it was last seen on the pad. */
  padAltitude: Value<"m"> | undefined;
  groupsAtApply: Map<number, boolean | null> | undefined;
  firedAt: Map<number, Value<"s">>;
  /** Each ended step as it stood when it was judged, by step id: an edit made since does not change what it ended against. */
  judged: Map<string, PlanStep>;
  /** The sides of its altitude the craft has been on since each altitude Wait began, by step id, as `waitSides` records them. */
  sides: Map<string, number>;
  /** The craft's stage number as each Stage step began, by step id. */
  stages: Map<string, number>;
}

/** A latch as it is kept, and as the main screen tells it to a joined screen. */
export interface StoredLatch {
  epoch?: number;
  apply?: number;
  doneAt: Record<string, number>;
  failedAt: Record<string, number>;
  firedAt: Record<string, number>;
  padDv?: number;
  fromPad?: true;
  activeFrom?: number;
  airborne?: true;
  padAlt?: number;
  groupsAtApply?: Record<string, boolean | null>;
  judged?: Record<string, PlanStep>;
  sides?: Record<string, number>;
  stages?: Record<string, number>;
}

/*
 * Kept in this screen's browser, by vessel and plan, so a reload does not hand
 * a finished step back or fire an action group step a second time. A craft or
 * plan with no entry has a latch nobody has written yet, which reads as empty
 * only once the craft is known.
 */
const KEY = "gonogo.flightPlans.latch";
const listeners = new Set<() => void>();
let cache:
  | { raw: string; all: Readonly<Record<string, StoredLatch>> }
  | undefined;

/** The latches the main screen sent, while this screen is joined to it. */
let remote: Readonly<Record<string, StoredLatch>> | undefined;

function readAll(): Readonly<Record<string, StoredLatch>> {
  if (remote) return remote;
  let raw = "{}";
  try {
    raw = globalThis.localStorage?.getItem(KEY) ?? "{}";
  } catch {
    // Unreadable storage holds nothing.
  }
  if (cache?.raw === raw) return cache.all;
  let all: Record<string, StoredLatch> = {};
  try {
    const parsed: unknown = JSON.parse(raw);
    if (parsed && typeof parsed === "object") {
      all = parsed as Record<string, StoredLatch>;
    }
  } catch {
    // A latch record that cannot be read holds nothing.
  }
  cache = { raw, all };
  return all;
}

/** Every latch this screen holds, by craft and plan: the same object while nothing changed. */
export function readLatches(): Readonly<Record<string, StoredLatch>> {
  return readAll();
}

let shared:
  | {
      from: Readonly<Record<string, StoredLatch>>;
      latches: Readonly<Record<string, StoredLatch>>;
    }
  | undefined;

/**
 * The latches as the main screen tells them to a joined screen: the same object
 * while nothing it carries changed. The height on the pad is left out, since
 * it moves with every frame the craft sits there and a joined screen reads the
 * pad for itself.
 */
export function readSharedLatches(): Readonly<Record<string, StoredLatch>> {
  const all = readAll();
  if (shared?.from === all) return shared.latches;
  const latches = Object.fromEntries(
    Object.entries(all).map(([k, { padAlt: _, ...rest }]) => [k, rest]),
  );
  if (shared && JSON.stringify(shared.latches) === JSON.stringify(latches)) {
    shared = { from: all, latches: shared.latches };
  } else {
    shared = { from: all, latches };
  }
  return shared.latches;
}

/** Whether the latches this screen holds are the main screen's, which a joined screen shows and does not write. */
export function latchesFromHost(): boolean {
  return remote !== undefined;
}

/** Holds the latches the main screen sent in place of this screen's own; `undefined` goes back to them. */
export function setRemoteLatches(
  latches: Readonly<Record<string, StoredLatch>> | undefined,
): void {
  remote = latches;
  for (const l of listeners) l();
}

/** Calls `cb` when the latches this screen holds change. */
export function subscribeLatches(cb: () => void): () => void {
  listeners.add(cb);
  return () => listeners.delete(cb);
}

/** The key a craft's latch for a plan is kept under. */
export const latchKey = (vesselId: string, planId: string) =>
  `${vesselId}/${planId}`;

/** A latch with nothing recorded. */
export function emptyLatch(epoch?: number, apply = 0): Latch {
  return {
    epoch,
    apply,
    doneAt: new Map(),
    failedAt: new Map(),
    vacuumDvAtLaunch: undefined,
    fromPad: false,
    activeFrom: undefined,
    airborne: false,
    padAltitude: undefined,
    groupsAtApply: undefined,
    firedAt: new Map(),
    judged: new Map(),
    sides: new Map(),
    stages: new Map(),
  };
}

/** Whether the flight has recorded anything the latch holds besides the pad Δv. */
export function hasHistory(l: Latch): boolean {
  return l.doneAt.size > 0 || l.failedAt.size > 0 || l.firedAt.size > 0;
}

const seconds = (r: Record<string, number> | undefined) =>
  Object.entries(r ?? {}).map(([k, v]) => [k, value("s", v)] as const);

/** The latch kept for this craft and plan, or an empty one when none was written. */
export function readLatch(key: string): Latch {
  return toLatch(readAll()[key]);
}

/** A step read back from JSON, with each quantity in it given its methods again. */
function hydrateStep(step: PlanStep): PlanStep {
  /* A judged step has ended, so its Δv need is never scored again: one that cannot be read is left off rather than costing the latch. */
  const { needsDv, ...rest } = step;
  let dv: Value<"m/s"> | undefined;
  try {
    dv = needsDv ? hydrateDv(needsDv) : undefined;
  } catch {
    dv = undefined;
  }
  return {
    ...rest,
    inputs: hydrateInputs(step.inputs),
    ...(dv ? { needsDv: dv } : {}),
  };
}

/** A kept latch as the plan reads it, or an empty one for none. */
export function toLatch(s: StoredLatch | undefined): Latch {
  if (!s) return emptyLatch();
  return {
    epoch: s.epoch,
    apply: s.apply ?? 0,
    doneAt: new Map(seconds(s.doneAt)),
    failedAt: new Map(seconds(s.failedAt)),
    vacuumDvAtLaunch: s.padDv === undefined ? undefined : value("m/s", s.padDv),
    fromPad: s.fromPad === true,
    activeFrom:
      s.activeFrom === undefined ? undefined : value("s", s.activeFrom),
    airborne: s.airborne === true,
    padAltitude: s.padAlt === undefined ? undefined : value("m", s.padAlt),
    groupsAtApply: s.groupsAtApply
      ? new Map(Object.entries(s.groupsAtApply).map(([k, v]) => [Number(k), v]))
      : undefined,
    firedAt: new Map(
      seconds(s.firedAt).map(([k, v]) => [Number(k), v] as const),
    ),
    judged: new Map(
      Object.entries(s.judged ?? {}).map(([k, step]) => [k, hydrateStep(step)]),
    ),
    sides: new Map(Object.entries(s.sides ?? {})),
    stages: new Map(Object.entries(s.stages ?? {})),
  };
}

const plain = <K extends string | number>(m: ReadonlyMap<K, Value<"s">>) =>
  Object.fromEntries([...m].map(([k, v]) => [String(k), Number(v)]));

/**
 * Keeps the latch for this craft and plan; a latch with nothing in it removes
 * the entry. Returns the entry as now kept. A joined screen keeps nothing of
 * its own, and is returned what it holds.
 */
export function writeLatch(key: string, l: Latch): StoredLatch | undefined {
  if (remote) return remote[key];
  const next: Record<string, StoredLatch> = { ...readAll() };
  if (
    !hasHistory(l) &&
    l.vacuumDvAtLaunch === undefined &&
    !l.fromPad &&
    !l.airborne &&
    l.activeFrom === undefined &&
    l.groupsAtApply === undefined
  ) {
    delete next[key];
  } else {
    next[key] = {
      ...(l.epoch === undefined ? {} : { epoch: l.epoch }),
      apply: l.apply,
      doneAt: plain(l.doneAt),
      failedAt: plain(l.failedAt),
      firedAt: plain(l.firedAt),
      ...(l.vacuumDvAtLaunch === undefined
        ? {}
        : { padDv: Number(l.vacuumDvAtLaunch) }),
      ...(l.fromPad ? { fromPad: true } : {}),
      ...(l.activeFrom === undefined
        ? {}
        : { activeFrom: Number(l.activeFrom) }),
      ...(l.airborne ? { airborne: true } : {}),
      ...(l.padAltitude === undefined ? {} : { padAlt: Number(l.padAltitude) }),
      ...(l.groupsAtApply
        ? { groupsAtApply: Object.fromEntries(l.groupsAtApply) }
        : {}),
      ...(l.judged.size > 0 ? { judged: Object.fromEntries(l.judged) } : {}),
      ...(l.sides.size > 0 ? { sides: Object.fromEntries(l.sides) } : {}),
      ...(l.stages.size > 0 ? { stages: Object.fromEntries(l.stages) } : {}),
    };
  }
  const raw = JSON.stringify(next);
  cache = { raw, all: next };
  try {
    globalThis.localStorage?.setItem(KEY, raw);
  } catch {
    // A refused write keeps the latch for this session.
  }
  for (const cb of listeners) cb();
  return next[key];
}
