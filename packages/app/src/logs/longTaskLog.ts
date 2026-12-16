import type { Logger } from "@ksp-gonogo/logger";
import { messagesBetween } from "./recentMessages";

/** The shortest hold of the page's own thread that is logged, in milliseconds. */
export const HELD_AT_LEAST_MS = 100;
/** The most holds logged in one minute. The next entry after that says how many were left out. */
export const MOST_A_MINUTE = 30;
const MOST_SCRIPTS = 4;
/** The most messages named for one script. */
const MOST_MESSAGES = 3;
/** How often the count of every hold is logged, in milliseconds. */
export const COUNT_EVERY_MS = 60_000;
/** The lengths of hold the count is broken down by, in milliseconds, shortest first. */
const COUNTED_AT_MS = [50, 100, 200] as const;
/** The part of a task the browser leaves out of its blocking time, in milliseconds. */
const UNCOUNTED_TASK_MS = 50;
/** A long frame with known work for under this share of its length had the thread free for most of it. */
const BUSY_SHARE = 0.5;

/**
 * Whether `entry` is a frame that waited to be drawn with the page thread free.
 * Blocking time alone cannot say: it leaves out the first 50 ms of every task,
 * so a thread busy for all of a 60 ms frame reports 10 ms, and one busy with
 * many shorter tasks reports none. The time in the frame's scripts counts too.
 */
function waitedFree(entry: HeldEntry): boolean {
  const { blockingDuration, duration, scripts = [] } = entry;
  if (blockingDuration === undefined) return false;
  const inTasks =
    blockingDuration > 0 ? blockingDuration + UNCOUNTED_TASK_MS : 0;
  const inScripts = scripts.reduce((ms, script) => ms + script.duration, 0);
  return Math.max(inTasks, inScripts) < duration * BUSY_SHARE;
}

/** One script of a frame, as the browser reports it for a long animation frame. */
interface FrameScript {
  startTime?: number;
  duration: number;
  invoker?: string;
  sourceURL?: string;
  sourceFunctionName?: string;
  sourceCharPosition?: number;
  forcedStyleAndLayoutDuration?: number;
}

interface HeldEntry {
  entryType: string;
  startTime: number;
  duration: number;
  blockingDuration?: number;
  renderStart?: number;
  scripts?: readonly FrameScript[];
}

/** The part of `PerformanceObserver` the log reads, so a test can stand in for the browser. */
export interface HeldObserver {
  supportedEntryTypes?: readonly string[];
  new (
    callback: (list: { getEntries(): readonly unknown[] }) => void,
  ): {
    observe(options: { type: string; buffered?: boolean }): void;
    disconnect(): void;
  };
}

function fileOf(url: string | undefined): string | undefined {
  if (!url) return undefined;
  return url.split(/[?#]/, 1)[0]?.split("/").pop() || undefined;
}

/**
 * Logs each time the page's own thread was held for {@link HELD_AT_LEAST_MS}
 * or longer, as a `debug` entry tagged `stall` with how long it was held in
 * `context.ms` and when in `context.atMs`, in milliseconds since the page
 * loaded. Where the browser reports long animation frames, the entry also
 * carries the frame's longest scripts in `context.scripts`, each with its
 * milliseconds, the function or callback it ran from and the file it is in,
 * and the milliseconds the frame spent drawing in `context.renderMs`. A script
 * that handled messages from the game names up to three of them in its
 * `messages`, each by kind, event name and Topic, and counts the rest in
 * `moreMessages`. A long
 * frame whose tasks and scripts account for under half of its length had the
 * thread free and waited to be drawn: its entry says so and carries
 * `context.waited`, and it is counted in `context.waited50` and not as a hold.
 * Otherwise it logs long tasks, which carry the time alone. Those entries stop
 * at {@link MOST_A_MINUTE} a minute, so every {@link COUNT_EVERY_MS} in which
 * the thread was held at all it also logs one `info` entry counting every
 * hold, logged or not: `context.held50`, `context.held100` and
 * `context.held200` are the holds of at least that many milliseconds, and
 * `context.longestMs` the longest of them. Does nothing in a browser that
 * reports neither. Returns a function that stops it.
 */
export function installLongTaskLog(
  log: Logger,
  Observer: HeldObserver | undefined = (
    globalThis as { PerformanceObserver?: HeldObserver }
  ).PerformanceObserver,
  now: () => number = Date.now,
  messagesIn: (fromMs: number, toMs: number) => string[] = messagesBetween,
): () => void {
  /*
   * A profiler changes what it measures: starting one holds the thread by
   * itself for hundreds of milliseconds. The browser's own report of a held
   * thread costs nothing while nothing is held, so it stays on in every build.
   */
  const types = Observer?.supportedEntryTypes ?? [];
  const type = ["long-animation-frame", "longtask"].find((t) =>
    types.includes(t),
  );
  if (!Observer || !type) return () => {};
  const stall = log.tag("stall");
  let minute = Number.NEGATIVE_INFINITY;
  let logged = 0;
  let leftOut = 0;
  let held = COUNTED_AT_MS.map(() => 0);
  let longest = 0;
  let waited50 = 0;
  const count = setInterval(() => {
    const [held50, held100, held200] = held;
    if (!held50 && !waited50) return;
    const longestMs = Math.round(longest);
    stall.info(
      `page thread held ${held50} times in a minute: ${held100} for 100 ms or more, ${held200} for 200 ms or more, longest ${longestMs} ms`,
      {
        held50,
        held100,
        held200,
        longestMs,
        ...(waited50 ? { waited50 } : {}),
      },
    );
    held = COUNTED_AT_MS.map(() => 0);
    longest = 0;
    waited50 = 0;
  }, COUNT_EVERY_MS);
  const observer = new Observer((list) => {
    for (const entry of list.getEntries() as readonly HeldEntry[]) {
      const waited = waitedFree(entry);
      if (waited) {
        if (entry.duration >= COUNTED_AT_MS[0]) waited50 += 1;
      } else {
        held = held.map((n, i) =>
          entry.duration >= COUNTED_AT_MS[i] ? n + 1 : n,
        );
        longest = Math.max(longest, entry.duration);
      }
      if (entry.duration < HELD_AT_LEAST_MS) continue;
      const at = now();
      if (at - minute >= 60_000) {
        minute = at;
        logged = 0;
      }
      if (logged >= MOST_A_MINUTE) {
        leftOut += 1;
        continue;
      }
      logged += 1;
      const scripts = [...(entry.scripts ?? [])]
        .sort((a, b) => b.duration - a.duration)
        .slice(0, MOST_SCRIPTS)
        .map((script) => {
          const messages =
            script.startTime === undefined
              ? []
              : messagesIn(
                  script.startTime,
                  script.startTime + script.duration,
                );
          return {
            ms: Math.round(script.duration),
            from: script.sourceFunctionName || script.invoker || "unknown",
            file: fileOf(script.sourceURL),
            at: script.sourceCharPosition,
            ...(script.forcedStyleAndLayoutDuration
              ? { layoutMs: Math.round(script.forcedStyleAndLayoutDuration) }
              : {}),
            ...(messages.length > 0
              ? { messages: messages.slice(0, MOST_MESSAGES) }
              : {}),
            ...(messages.length > MOST_MESSAGES
              ? { moreMessages: messages.length - MOST_MESSAGES }
              : {}),
          };
        });
      const ms = Math.round(entry.duration);
      const said = waited
        ? `frame waited ${ms} ms to be drawn with the page thread free`
        : `page thread held for ${ms} ms`;
      stall.debug(said, {
        ms,
        ...(waited ? { waited: true } : {}),
        atMs: Math.round(entry.startTime),
        kind: entry.entryType,
        ...(entry.blockingDuration === undefined
          ? {}
          : { blockingMs: Math.round(entry.blockingDuration) }),
        ...(entry.renderStart
          ? {
              renderMs: Math.round(
                entry.startTime + entry.duration - entry.renderStart,
              ),
            }
          : {}),
        ...(scripts.length > 0 ? { scripts } : {}),
        ...(leftOut > 0 ? { leftOut } : {}),
      });
      leftOut = 0;
    }
  });
  observer.observe({ type, buffered: true });
  return () => {
    clearInterval(count);
    observer.disconnect();
  };
}
