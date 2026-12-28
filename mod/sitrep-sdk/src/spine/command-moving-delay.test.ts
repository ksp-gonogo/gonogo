import { describe, expect, it } from "vitest";
import type { Transport, TransportStatus } from "../api/transport";
import type { ClientMessage, ServerMessage } from "../envelope";
import { makeMeta } from "../testing/stub-transport";
import { TelemetryClient } from "./client";
import type { Clock } from "./clock";

class ManualClock implements Clock {
  private time = 0;
  private readonly timers = new Set<{ at: number; fn: () => void }>();
  now() {
    return this.time;
  }
  schedule(at: number, fn: () => void) {
    const timer = { at, fn };
    this.timers.add(timer);
    return () => this.timers.delete(timer);
  }
  advance(seconds: number) {
    const end = this.time + seconds;
    for (;;) {
      const next = [...this.timers]
        .filter((t) => t.at <= end)
        .sort((a, b) => a.at - b.at)[0];
      if (!next) break;
      this.timers.delete(next);
      this.time = Math.max(this.time, next.at);
      next.fn();
    }
    this.time = end;
  }
}

class SilentTransport implements Transport {
  status: TransportStatus = "connected";
  readonly sent: ClientMessage[] = [];
  private readonly listeners = new Set<(m: ServerMessage) => void>();
  send(message: ClientMessage) {
    this.sent.push(message);
  }
  onMessage(listener: (m: ServerMessage) => void) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
  onStatusChange() {
    return () => {};
  }
  deliver(message: ServerMessage) {
    for (const listener of this.listeners) listener(message);
  }
}

const meta = makeMeta();

/** A command sent while the one-way delay changes by `rate` seconds every second. */
function changing(start: number, rate: number) {
  const transport = new SilentTransport();
  const clock = new ManualClock();
  const client = new TelemetryClient(transport, clock, { idPrefix: "t" });
  client.setDelaySource(() => start + rate * clock.now());
  return { transport, clock, client };
}

async function advance(clock: ManualClock, to: number) {
  while (clock.now() < to) clock.advance(Math.min(1, to - clock.now()));
  await Promise.resolve();
}

function track(promise: Promise<unknown>) {
  const state = { outcome: "waiting" };
  promise.then(
    () => {
      state.outcome = "answered";
    },
    () => {
      state.outcome = "lost";
    },
  );
  return state;
}

describe.each([
  ["timed from the delay at the send", false],
  ["timed from the mod's acceptance", true],
])("a loss deadline %s", (_name, accepted) => {
  function send(start: number, rate: number) {
    const rig = changing(start, rate);
    const { result, requestId } = rig.client.dispatch("x.do");
    if (accepted) {
      rig.transport.deliver({
        type: "command-accepted",
        requestId,
        oneWaySeconds: start,
      } as ServerMessage);
    }
    const reply = () =>
      rig.transport.deliver({
        type: "command-response",
        requestId,
        result: { success: true },
        meta,
      } as ServerMessage);
    return { ...rig, state: track(result), reply };
  }

  it("waits for a reply that a growing delay makes later", async () => {
    // The craft is reached at 16 / 0.75 and the reply is back after as long again.
    const { clock, state, reply } = send(16, 0.25);
    await advance(clock, 42);
    expect(state.outcome).toBe("waiting");
    reply();
    await Promise.resolve();
    expect(state.outcome).toBe("answered");
  });

  it("still calls a command lost when no reply comes under a growing delay", async () => {
    const { clock, state } = send(16, 0.25);
    await advance(clock, 200);
    expect(state.outcome).toBe("lost");
  });

  it("is not brought forward by a shrinking delay", async () => {
    const { clock, state } = send(30, -0.25);
    await advance(clock, 62);
    expect(state.outcome).toBe("waiting");
    await advance(clock, 64);
    expect(state.outcome).toBe("lost");
  });
});
