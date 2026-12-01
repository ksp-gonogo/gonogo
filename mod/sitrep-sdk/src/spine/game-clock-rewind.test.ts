import { describe, expect, it } from "vitest";
import type { Transport, TransportStatus } from "../api/transport";
import type { ServerMessage } from "../envelope";
import { makeMeta } from "../testing/stub-transport";
import { TelemetryClient } from "./client";
import type { Clock } from "./clock";

class QuietTransport implements Transport {
  status: TransportStatus = "connected";
  private readonly messages = new Set<(m: ServerMessage) => void>();
  send() {}
  onMessage(listener: (m: ServerMessage) => void) {
    this.messages.add(listener);
    return () => this.messages.delete(listener);
  }
  onStatusChange() {
    return () => {};
  }
  deliver(message: ServerMessage) {
    for (const listener of this.messages) listener(message);
  }
}

function rig() {
  let now = 0;
  const timers: { at: number; fn: () => void }[] = [];
  const clock: Clock = {
    now: () => now,
    schedule: (at, fn) => {
      const timer = { at, fn };
      timers.push(timer);
      return () => {
        timers.splice(timers.indexOf(timer), 1);
      };
    },
  };
  const transport = new QuietTransport();
  const client = new TelemetryClient(transport, clock, { idPrefix: "p" });
  let seq = 0;
  const frame = (deliveredAt: number): ServerMessage => ({
    type: "stream-data",
    topic: "vessel.flight",
    payload: {},
    meta: makeMeta({ deliveredAt, seq: seq++, timelineEpoch: 1 }),
  });
  const advance = (seconds: number) => {
    const to = now + seconds;
    for (;;) {
      timers.sort((a, b) => a.at - b.at);
      const next = timers[0];
      if (!next || next.at > to) break;
      timers.shift();
      now = Math.max(now, next.at);
      next.fn();
    }
    now = to;
  };
  return { client, transport, frame, advance };
}

describe("the game's UT after a drop within one timeline", () => {
  it("follows frames built later whose UT is earlier, so a command's deadline is not already past", async () => {
    const { client, transport, frame, advance } = rig();
    transport.deliver(frame(105));
    advance(1);
    transport.deliver(frame(62));
    const { requestId, result } = client.dispatch("time.setWarpIndex", {
      index: 4,
    });
    transport.deliver({
      type: "command-accepted",
      requestId,
      expiresAtUt: 70,
    } as ServerMessage);
    let outcome = "pending";
    result.then(
      () => {
        outcome = "answered";
      },
      () => {
        outcome = "rejected";
      },
    );
    advance(3);
    transport.deliver(frame(65));
    advance(1);
    await Promise.resolve();
    await Promise.resolve();
    expect(outcome).toBe("pending");
  });
});
