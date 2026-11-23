import { useSyncExternalStore } from "react";
import type { ModeMark, ModeStateModel } from "../__generated__/contract";
import { value } from "../unit-system/value";

/*
 * A mode this screen is in by itself, while every other screen stays where
 * the mod says. It has the shape of the mod's own `mode.state`, so the rest of
 * the screen reads it through `useModeState` exactly as it reads a mode the
 * mod holds. Its entries count down from -1, so one is never taken for an
 * entry the mod numbered.
 */
let own: ModeStateModel | undefined;
let entries = 0;
const listeners = new Set<() => void>();

function changed(next: ModeStateModel | undefined): void {
  own = next;
  for (const l of listeners) l();
}

const subscribe = (cb: () => void) => {
  listeners.add(cb);
  return () => listeners.delete(cb);
};

/** What a mode this screen enters by itself is, as the mod would state it. */
export interface ScreenModeEntry {
  /** The mode's id, such as `"planning"`. */
  mode: string;
  /** The mode's name as the operator reads it. */
  name: string;
  /** `"craft"` when the mode answers for the whole craft, `"nothing"` otherwise. */
  answers: "craft" | "nothing";
  /** True when the mode's values are worked out by a model. */
  modelled: boolean;
}

/**
 * Puts this screen alone into `entry`'s mode, leaving every other screen and
 * the mod as they are. The mode's source runs on this screen, and its
 * timeline is moved on this screen only. Entering again starts a fresh entry.
 */
export function enterScreenMode(entry: ScreenModeEntry): void {
  entries += 1;
  changed({
    mode: entry.mode,
    name: entry.name,
    answers: entry.answers,
    modelled: entry.modelled,
    inputs: [],
    timeline: null,
    noTimeline: "",
    entry: value("count", -entries),
  });
}

/** Takes this screen out of the mode it entered by itself. Does nothing while it is in none. */
export function exitScreenMode(): void {
  if (own) changed(undefined);
}

/**
 * Sets the stretch of time the screen's own mode covers, as a mode source says
 * it does, keeping the moment shown where it was when that is inside it. An
 * empty stretch leaves the mode with no timeline and says why.
 */
export function setScreenModeRange(range: {
  startUt: number;
  endUt: number;
  launchUt: number | null;
  marks: readonly {
    ut: number;
    label: string;
    priority?: number;
    tone?: "caution" | "no-go";
  }[];
  noTimeline: string;
}): void {
  if (!own) return;
  if (!(range.endUt > range.startUt)) {
    changed({ ...own, timeline: null, noTimeline: range.noTimeline });
    return;
  }
  const was = own.timeline ? Number(own.timeline.atUt) : range.startUt;
  const at = was < range.startUt || was > range.endUt ? range.startUt : was;
  changed({
    ...own,
    noTimeline: "",
    timeline: {
      startUt: value("ut", range.startUt),
      endUt: value("ut", range.endUt),
      atUt: value("ut", at),
      playing: false,
      rate: value("ratio", 1),
      rates: [],
      marks: range.marks.map(
        (m): ModeMark => ({
          ut: value("ut", m.ut),
          label: m.label,
          ...(m.priority !== undefined
            ? { priority: value("count", m.priority) }
            : {}),
          ...(m.tone !== undefined ? { tone: m.tone } : {}),
        }),
      ),
      launchUt: range.launchUt === null ? null : value("ut", range.launchUt),
    },
  });
}

/** Moves the screen's own mode to `ut`, held inside its timeline. */
export function seekScreenMode(ut: number): void {
  const timeline = own?.timeline;
  if (!own || !timeline) return;
  const at = Math.min(
    Number(timeline.endUt),
    Math.max(Number(timeline.startUt), ut),
  );
  changed({ ...own, timeline: { ...timeline, atUt: value("ut", at) } });
}

/** The mode this screen is in by itself, or `undefined` while it follows the mod. */
export function getScreenMode(): ModeStateModel | undefined {
  return own;
}

/** The mode this screen is in by itself, or `undefined` while it follows the mod. */
export function useScreenMode(): ModeStateModel | undefined {
  return useSyncExternalStore(subscribe, getScreenMode, getScreenMode);
}

/** Test-only: takes this screen out of its own mode and forgets the entries. */
export function resetScreenModeForTests(): void {
  entries = 0;
  changed(undefined);
}
