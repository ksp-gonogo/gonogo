import type { Logger, TaggedLogger } from "@ksp-gonogo/logger";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  COUNT_EVERY_MS,
  type HeldObserver,
  installLongTaskLog,
  MOST_A_MINUTE,
} from "./longTaskLog";
import { noteMessage } from "./recentMessages";

function setup(supported: string[]) {
  const said: { tag: string; message: string; context: unknown }[] = [];
  const counted: { tag: string; message: string; context: unknown }[] = [];
  const tagged = (tag: string): TaggedLogger => ({
    debug: (message, context) => said.push({ tag, message, context }),
    info: (message, context) => counted.push({ tag, message, context }),
    warn: () => {},
    error: () => {},
  });
  const log: Logger = { ...tagged(""), tag: tagged };
  const seen = {
    observed: [] as { type: string; buffered?: boolean }[],
    disconnected: 0,
    report: (_entries: unknown[]) => {},
  };
  class Observer {
    static supportedEntryTypes = supported;
    constructor(callback: (list: { getEntries(): unknown[] }) => void) {
      seen.report = (entries) => callback({ getEntries: () => entries });
    }
    observe(options: { type: string; buffered?: boolean }) {
      seen.observed.push(options);
    }
    disconnect() {
      seen.disconnected += 1;
    }
  }
  let clock = 0;
  const stop = installLongTaskLog(log, Observer as HeldObserver, () => clock);
  return { said, counted, seen, stop, tick: (ms: number) => (clock += ms) };
}

describe("the log of the page's thread being held", () => {
  afterEach(() => vi.useRealTimers());

  it("logs a long animation frame with its longest scripts and where each is from", () => {
    const { said, seen } = setup(["longtask", "long-animation-frame"]);
    expect(seen.observed).toEqual([
      { type: "long-animation-frame", buffered: true },
    ]);
    seen.report([
      {
        entryType: "long-animation-frame",
        startTime: 5_000.4,
        duration: 312.6,
        blockingDuration: 262,
        renderStart: 5_290,
        scripts: [
          {
            duration: 20,
            invoker: "TimerHandler:setTimeout",
            sourceURL: "https://example.test/app/assets/index-abc.js?v=1",
            sourceFunctionName: "",
            sourceCharPosition: 12,
          },
          {
            duration: 250.2,
            invoker: "Worker.onmessage",
            sourceURL: "https://example.test/app/assets/ext-components-x.js",
            sourceFunctionName: "publish",
            sourceCharPosition: 9_001,
            forcedStyleAndLayoutDuration: 40.3,
          },
        ],
      },
    ]);
    expect(said).toEqual([
      {
        tag: "stall",
        message: "page thread held for 313 ms",
        context: {
          ms: 313,
          atMs: 5_000,
          kind: "long-animation-frame",
          blockingMs: 262,
          renderMs: 23,
          scripts: [
            {
              ms: 250,
              from: "publish",
              file: "ext-components-x.js",
              at: 9_001,
              layoutMs: 40,
            },
            {
              ms: 20,
              from: "TimerHandler:setTimeout",
              file: "index-abc.js",
              at: 12,
            },
          ],
        },
      },
    ]);
  });

  it("names the messages from the game a script was handling, three at most, and counts the rest", () => {
    const { said, seen } = setup(["long-animation-frame"]);
    noteMessage({ type: "stream-data", topic: "vessel.orbit" }, 899_999);
    noteMessage(
      { type: "event", name: "timeline-reset", topic: "vessel.parts" },
      900_001,
    );
    noteMessage({ type: "game-state" }, 900_100);
    noteMessage({ type: "stream-data", topic: "vessel.parts" }, 900_200);
    noteMessage({ type: "command-response" }, 900_388);
    noteMessage({ type: "stream-data", topic: "vessel.flight" }, 900_500);
    seen.report([
      {
        entryType: "long-animation-frame",
        startTime: 900_000,
        duration: 600,
        blockingDuration: 550,
        scripts: [
          {
            startTime: 900_000,
            duration: 388,
            invoker: "DOMWebSocket.onmessage",
            sourceURL: "https://example.test/assets/websocket-transport-x.js",
            sourceCharPosition: 21_002,
          },
          {
            startTime: 900_400,
            duration: 40,
            invoker: "TimerHandler:setTimeout",
            sourceURL: "https://example.test/assets/index-abc.js",
            sourceCharPosition: 12,
          },
        ],
      },
    ]);
    expect(said[0]?.context).toMatchObject({
      scripts: [
        {
          ms: 388,
          from: "DOMWebSocket.onmessage",
          messages: [
            "event timeline-reset vessel.parts",
            "game-state",
            "stream-data vessel.parts",
          ],
          moreMessages: 1,
        },
        { ms: 40, from: "TimerHandler:setTimeout" },
      ],
    });
    expect(said[0]?.context).not.toHaveProperty("scripts.1.messages");
  });

  it("logs long tasks where the browser reports no long animation frames, and nothing shorter than a tenth of a second", () => {
    const { said, seen } = setup(["longtask"]);
    expect(seen.observed).toEqual([{ type: "longtask", buffered: true }]);
    seen.report([
      { entryType: "longtask", startTime: 10, duration: 99 },
      { entryType: "longtask", startTime: 200, duration: 100 },
    ]);
    expect(said.map((s) => s.context)).toEqual([
      { ms: 100, atMs: 200, kind: "longtask" },
    ]);
  });

  it("logs no more than its most in a minute, and says how many it left out on the next", () => {
    const { said, seen, tick } = setup(["longtask"]);
    const held = { entryType: "longtask", startTime: 0, duration: 150 };
    seen.report(Array.from({ length: MOST_A_MINUTE + 7 }, () => held));
    expect(said).toHaveLength(MOST_A_MINUTE);
    tick(60_000);
    seen.report([held]);
    expect(said).toHaveLength(MOST_A_MINUTE + 1);
    expect(said.at(-1)?.context).toMatchObject({ leftOut: 7 });
  });

  it("counts every hold of a minute by length, the ones it left out too, and says nothing of a minute with none", () => {
    vi.useFakeTimers();
    const { said, counted, seen, stop } = setup(["long-animation-frame"]);
    const frame = (duration: number) => ({
      entryType: "long-animation-frame",
      startTime: 0,
      duration,
    });
    seen.report([
      frame(60),
      frame(99.6),
      ...Array.from({ length: MOST_A_MINUTE + 5 }, () => frame(150)),
      frame(240.4),
    ]);
    expect(said).toHaveLength(MOST_A_MINUTE);
    expect(counted).toEqual([]);
    vi.advanceTimersByTime(COUNT_EVERY_MS);
    expect(counted).toEqual([
      {
        tag: "stall",
        message: `page thread held ${MOST_A_MINUTE + 8} times in a minute: ${MOST_A_MINUTE + 6} for 100 ms or more, 1 for 200 ms or more, longest 240 ms`,
        context: {
          held50: MOST_A_MINUTE + 8,
          held100: MOST_A_MINUTE + 6,
          held200: 1,
          longestMs: 240,
        },
      },
    ]);
    vi.advanceTimersByTime(COUNT_EVERY_MS);
    expect(counted).toHaveLength(1);
    seen.report([frame(70)]);
    vi.advanceTimersByTime(COUNT_EVERY_MS);
    expect(counted.at(-1)?.context).toEqual({
      held50: 1,
      held100: 0,
      held200: 0,
      longestMs: 70,
    });
    seen.report([frame(70)]);
    stop();
    vi.advanceTimersByTime(COUNT_EVERY_MS);
    expect(counted).toHaveLength(2);
  });

  it("says a long frame waited when the browser reports the thread free for most of it, and counts it apart from the holds", () => {
    vi.useFakeTimers();
    const { said, counted, seen, stop } = setup(["long-animation-frame"]);
    seen.report([
      {
        entryType: "long-animation-frame",
        startTime: 100,
        duration: 1_312,
        blockingDuration: 6,
      },
      {
        entryType: "long-animation-frame",
        startTime: 2_000,
        duration: 243,
        blockingDuration: 187,
      },
    ]);
    expect(said.map((entry) => entry.message)).toEqual([
      "frame waited 1312 ms to be drawn with the page thread free",
      "page thread held for 243 ms",
    ]);
    expect(said[0].context).toMatchObject({ waited: true, blockingMs: 6 });
    expect(said[1].context).not.toHaveProperty("waited");
    vi.advanceTimersByTime(COUNT_EVERY_MS);
    expect(counted.at(-1)?.context).toEqual({
      held50: 1,
      held100: 1,
      held200: 1,
      longestMs: 243,
      waited50: 1,
    });
    stop();
  });

  it("counts a frame the thread was busy for as a hold when the browser reports little or no blocking time", () => {
    vi.useFakeTimers();
    const { said, counted, seen, stop } = setup(["long-animation-frame"]);
    const frame = (
      duration: number,
      blockingDuration: number,
      scripts: number[],
    ) => ({
      entryType: "long-animation-frame",
      startTime: 0,
      duration,
      blockingDuration,
      scripts: scripts.map((ms) => ({ duration: ms })),
    });
    seen.report([
      frame(60, 10, [58]),
      frame(108, 0, [48, 48]),
      frame(120, 0, [12]),
    ]);
    expect(said.map((entry) => entry.message)).toEqual([
      "page thread held for 108 ms",
      "frame waited 120 ms to be drawn with the page thread free",
    ]);
    vi.advanceTimersByTime(COUNT_EVERY_MS);
    expect(counted.at(-1)?.context).toEqual({
      held50: 2,
      held100: 1,
      held200: 0,
      longestMs: 108,
      waited50: 1,
    });
    stop();
  });

  it("does nothing where the browser reports neither, and stops when asked", () => {
    const none = setup(["paint"]);
    expect(none.seen.observed).toEqual([]);
    const some = setup(["longtask"]);
    some.stop();
    expect(some.seen.disconnected).toBe(1);
  });
});
