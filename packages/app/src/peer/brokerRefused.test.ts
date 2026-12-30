import { logger } from "@ksp-gonogo/logger";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { FakePeer } = vi.hoisted(() => {
  /** A Peer as the library leaves it when the broker refuses it before it ever opened: disconnected, then destroyed. */
  class FakePeer {
    static made: FakePeer[] = [];
    destroyed = false;
    disconnected = false;
    private listeners = new Map<string, Array<(...args: unknown[]) => void>>();

    constructor(public id: string) {
      FakePeer.made.push(this);
    }

    on(event: string, cb: (...args: unknown[]) => void) {
      this.listeners.set(event, [...(this.listeners.get(event) ?? []), cb]);
    }

    emit(event: string, ...args: unknown[]) {
      for (const cb of this.listeners.get(event) ?? []) cb(...args);
    }

    refuse() {
      this.emit(
        "error",
        Object.assign(new Error("refused"), { type: "invalid-key" }),
      );
      this.destroy();
    }

    reconnect() {
      if (this.destroyed) throw new Error("already destroyed");
    }

    disconnect() {
      if (this.disconnected) return;
      this.disconnected = true;
      this.emit("disconnected");
    }

    destroy() {
      if (this.destroyed) return;
      this.disconnect();
      this.destroyed = true;
      this.emit("close");
    }
  }
  return { FakePeer };
});

vi.mock("peerjs", () => ({ default: FakePeer }));

import { PeerClientService } from "./PeerClientService";
import { PeerHostService } from "./PeerHostService";

const latest = () => FakePeer.made[FakePeer.made.length - 1];

/** Refuses each new Peer as it appears and returns the gaps, in ms, before the next one. */
async function gapsBetweenAttempts(count: number): Promise<number[]> {
  const gaps: number[] = [];
  for (let i = 0; i < count; i++) {
    const before = FakePeer.made.length;
    latest().refuse();
    let waited = 0;
    while (FakePeer.made.length === before && waited < 60_000) {
      await vi.advanceTimersByTimeAsync(500);
      waited += 500;
    }
    expect(FakePeer.made.length).toBe(before + 1);
    gaps.push(waited);
  }
  return gaps;
}

describe("a broker that refuses a screen", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    FakePeer.made = [];
    vi.spyOn(logger, "error").mockImplementation(() => {});
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("is tried again by the host with a new Peer, waiting longer each time", async () => {
    const host = new PeerHostService();
    await host.start();

    expect(await gapsBetweenAttempts(5)).toEqual([500, 1000, 2000, 4000, 8000]);

    host.stop();
    const made = FakePeer.made.length;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(FakePeer.made.length).toBe(made);
  });

  it("is tried again by a station with a new Peer, waiting longer each time", async () => {
    const station = new PeerClientService({ peerId: "station-test" });
    station.connect("ABCD");

    const gaps = await gapsBetweenAttempts(4);
    expect(gaps).toEqual([2000, 4000, 8000, 15_000]);

    station.disconnect();
  });
});
