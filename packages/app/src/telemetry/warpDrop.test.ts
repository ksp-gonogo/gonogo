import { describe, expect, it, vi } from "vitest";
import {
  noteCommandSent,
  startWarpDropLog,
  WARP_COMMAND_WINDOW_MS,
} from "./warpDrop";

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
  const warp = (warpRate: number) =>
    listener?.({
      type: "stream-data",
      topic: "time.warp",
      payload: { warpRate },
    });
  return { log, warp, advance: (ms: number) => (t += ms) };
}

describe("startWarpDropLog", () => {
  it("logs a drop to 1x that no time command asked for, with the game time and the rate it fell from", () => {
    const { log, warp } = setup();
    warp(1);
    warp(50);
    warp(1);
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
    const { log, warp, advance } = setup();
    warp(10);
    noteCommandSent("time.setWarpIndex");
    noteCommandSent("vessel.control.setSas");
    advance(WARP_COMMAND_WINDOW_MS + 1);
    warp(1);
    expect(log.info).toHaveBeenCalledTimes(1);
  });

  it("does not log a rise, or a sample that already read 1x", () => {
    const { log, warp } = setup();
    warp(1);
    warp(1);
    warp(5);
    expect(log.info).not.toHaveBeenCalled();
  });
});
