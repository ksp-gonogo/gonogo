import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  noteCommandSent,
  startWarpDropLog,
  WARP_ALARM_SETTLE_MS,
  WARP_COMMAND_WINDOW_MS,
} from "./warpDrop";

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

function setup() {
  let listener:
    | ((m: { type: string; topic?: string; payload?: unknown }) => void)
    | undefined;
  const log = { info: vi.fn() };
  let t = 100_000;
  startWarpDropLog(
    {
      onRawMessage: (l) => {
        listener = l;
        return () => undefined;
      },
    },
    { utNowEstimate: () => 3_939.8 },
    log,
    () => t,
  );
  const warp = (
    warpRate: number,
    extra: { warpRateIndex?: number; maxWarpRateIndex?: number } = {},
  ) =>
    listener?.({
      type: "stream-data",
      topic: "time.warp",
      payload: { warpRate, ...extra },
    });
  const alarmFired = () =>
    listener?.({
      type: "stream-data",
      topic: "alarm.scet.fired",
      payload: { id: "a1" },
    });
  const settle = () => vi.advanceTimersByTime(WARP_ALARM_SETTLE_MS);
  return { log, warp, alarmFired, settle, advance: (ms: number) => (t += ms) };
}

describe("startWarpDropLog", () => {
  it("logs a drop to 1x that no time command asked for, with the game time and the rate it fell from", () => {
    const { log, warp, settle } = setup();
    warp(1);
    warp(50);
    warp(1);
    settle();
    expect(log.info).toHaveBeenCalledTimes(1);
    expect(log.info).toHaveBeenCalledWith(expect.any(String), {
      ut: 3_939.8,
      fromRate: 50,
    });
  });

  it("stays quiet when a time command left just before", () => {
    const { log, warp, advance } = setup();
    warp(50);
    noteCommandSent("time.setWarpIndex");
    advance(WARP_COMMAND_WINDOW_MS - 1);
    warp(1);
    expect(log.info).not.toHaveBeenCalled();
  });

  it("logs a drop long after the last time command, and ignores other commands", () => {
    const { log, warp, advance, settle } = setup();
    warp(10);
    noteCommandSent("time.setWarpIndex");
    noteCommandSent("vessel.control.setSas");
    advance(WARP_COMMAND_WINDOW_MS + 1);
    warp(1);
    settle();
    expect(log.info).toHaveBeenCalledTimes(1);
  });

  it("does not log a rise, or a sample that already read 1x", () => {
    const { log, warp } = setup();
    warp(1);
    warp(1);
    warp(5);
    expect(log.info).not.toHaveBeenCalled();
  });

  it("stays quiet when an alarm's fire notice arrives after the drop", () => {
    const { log, warp, alarmFired, settle } = setup();
    warp(50);
    warp(1);
    alarmFired();
    settle();
    expect(log.info).not.toHaveBeenCalled();
  });

  it("stays quiet when an alarm's fire notice arrived just before the drop", () => {
    const { log, warp, alarmFired, settle } = setup();
    warp(50);
    alarmFired();
    warp(1);
    settle();
    expect(log.info).not.toHaveBeenCalled();
  });

  it("names the game's warp limit when the limit fell below the rung the warp was on", () => {
    const { log, warp, settle } = setup();
    warp(50, { warpRateIndex: 5, maxWarpRateIndex: 7 });
    warp(1, { warpRateIndex: 0, maxWarpRateIndex: 3 });
    settle();
    expect(log.info).toHaveBeenCalledTimes(1);
    expect(log.info).toHaveBeenCalledWith(
      "warp dropped to 1x: the game's warp limit fell below it",
      { ut: 3_939.8, fromRate: 50, fromIndex: 5, maxWarpRateIndex: 3 },
    );
  });

  it("does not blame the warp limit when it stayed at or above the rung", () => {
    const { log, warp, settle } = setup();
    warp(50, { warpRateIndex: 5, maxWarpRateIndex: 7 });
    warp(1, { warpRateIndex: 0, maxWarpRateIndex: 7 });
    settle();
    expect(log.info).toHaveBeenCalledWith(
      "warp dropped to 1x with no command asking for it",
      expect.anything(),
    );
  });
});
