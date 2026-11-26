import { type Value, value } from "@ksp-gonogo/sitrep-sdk";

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
  /** The craft's height above the datum when it was last seen on the pad. */
  padAltitude: Value<"m"> | undefined;
  groupsAtApply: Map<number, boolean | null> | undefined;
  firedAt: Map<number, Value<"s">>;
}

interface StoredLatch {
  epoch?: number;
  apply?: number;
  doneAt: Record<string, number>;
  failedAt: Record<string, number>;
  firedAt: Record<string, number>;
  padDv?: number;
  fromPad?: true;
  padAlt?: number;
  groupsAtApply?: Record<string, boolean | null>;
}

/*
 * Kept in this screen's browser, by vessel and plan, so a reload does not hand
 * a finished step back or fire an action group step a second time. A craft or
 * plan with no entry has a latch nobody has written yet, which reads as empty
 * only once the craft is known.
 */
const KEY = "gonogo.flightPlans.latch";

function readAll(): Record<string, StoredLatch> {
  try {
    const raw = globalThis.localStorage?.getItem(KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : {};
    return parsed && typeof parsed === "object"
      ? (parsed as Record<string, StoredLatch>)
      : {};
  } catch {
    return {};
  }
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
    padAltitude: undefined,
    groupsAtApply: undefined,
    firedAt: new Map(),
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
  const s = readAll()[key];
  if (!s) return emptyLatch();
  return {
    epoch: s.epoch,
    apply: s.apply ?? 0,
    doneAt: new Map(seconds(s.doneAt)),
    failedAt: new Map(seconds(s.failedAt)),
    vacuumDvAtLaunch: s.padDv === undefined ? undefined : value("m/s", s.padDv),
    fromPad: s.fromPad === true,
    padAltitude: s.padAlt === undefined ? undefined : value("m", s.padAlt),
    groupsAtApply: s.groupsAtApply
      ? new Map(Object.entries(s.groupsAtApply).map(([k, v]) => [Number(k), v]))
      : undefined,
    firedAt: new Map(
      seconds(s.firedAt).map(([k, v]) => [Number(k), v] as const),
    ),
  };
}

const plain = <K extends string | number>(m: ReadonlyMap<K, Value<"s">>) =>
  Object.fromEntries([...m].map(([k, v]) => [String(k), Number(v)]));

/** Keeps the latch for this craft and plan; a latch with nothing in it removes the entry. */
export function writeLatch(key: string, l: Latch): void {
  const next = { ...readAll() };
  if (
    !hasHistory(l) &&
    l.vacuumDvAtLaunch === undefined &&
    !l.fromPad &&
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
      ...(l.padAltitude === undefined ? {} : { padAlt: Number(l.padAltitude) }),
      ...(l.groupsAtApply
        ? { groupsAtApply: Object.fromEntries(l.groupsAtApply) }
        : {}),
    };
  }
  try {
    globalThis.localStorage?.setItem(KEY, JSON.stringify(next));
  } catch {
    // A refused write keeps the latch for this session.
  }
}
