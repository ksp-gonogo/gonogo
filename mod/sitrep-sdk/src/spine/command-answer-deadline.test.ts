import { describe, expect, it } from "vitest";
import type { Transport, TransportStatus } from "../api/transport";
import type { ClientMessage, ServerMessage } from "../envelope";
import { makeMeta } from "../testing/stub-transport";
import { TelemetryClient } from "./client";
import type { Clock } from "./clock";
import { META_VANTAGE } from "./vantage";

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
  private readonly listeners = new Set<(m: ServerMessage) => void>();
  send(_message: ClientMessage) {}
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

const ASK = "system.trajectory.fromState";

function setup(delaySeconds: number) {
  const transport = new SilentTransport();
  const clock = new ManualClock();
  const client = new TelemetryClient(transport, clock, { idPrefix: "t" });
  client.setDelaySource(() => delaySeconds);
  const frame = (ut: number) =>
    transport.deliver({
      type: "stream-data",
      topic: "comms.delay",
      payload: { oneWaySeconds: delaySeconds },
      meta: makeMeta({ validAt: ut, deliveredAt: ut }),
    } as ServerMessage);
  client.subscribe("comms.delay", () => {});
  const send = (command: string, vantage?: string) => {
    const sent = client.dispatch(command, {}, "", "", vantage);
    sent.result.catch(() => undefined);
    return sent.requestId;
  };
  const answer = (requestId: string) =>
    transport.deliver({
      type: "command-response",
      requestId,
      result: { paths: [] },
      meta: makeMeta(),
    });
  const phase = (requestId: string) => client.getCommand(requestId).phase;
  return { clock, frame, send, answer, phase };
}

describe("when an ask the game answers without signal delay is called lost", () => {
  it("waits for an answer that takes longer than the craft's round trip", () => {
    const { clock, frame, send, answer, phase } = setup(0);
    frame(1000);
    const id = send(ASK);

    clock.advance(4);
    expect(phase(id)).toBe("in-flight");
    answer(id);
    expect(phase(id)).toBe("confirmed");
  });

  it("calls one that is never answered lost once the answer allowance has passed", () => {
    const { clock, frame, send, phase } = setup(0);
    frame(1000);
    const id = send(ASK);

    clock.advance(34);
    expect(phase(id)).toBe("in-flight");
    clock.advance(2);
    expect(phase(id)).toBe("lost");
  });

  it("does not add the craft's signal delay to the wait", () => {
    const { clock, frame, send, phase } = setup(600);
    frame(1000);
    const id = send(ASK);

    clock.advance(36);
    expect(phase(id)).toBe("lost");
  });

  it("does not spend the wait faster under time warp", () => {
    const { clock, frame, send, phase } = setup(0);
    frame(1000);
    const id = send(ASK);

    frame(100_000);
    clock.advance(10);
    expect(phase(id)).toBe("in-flight");
  });

  it("waits the same way for a command sent from the meta vantage", () => {
    const { clock, frame, send, phase } = setup(0);
    frame(1000);
    const id = send("career.tech.unlock", META_VANTAGE);

    clock.advance(10);
    expect(phase(id)).toBe("in-flight");
  });

  it("still calls a delayed command lost just after its round trip", () => {
    const { clock, frame, send, phase } = setup(10);
    frame(1000);
    const id = send("eva.kerbal.setLamp");

    clock.advance(22);
    expect(phase(id)).toBe("in-flight");
    clock.advance(2);
    expect(phase(id)).toBe("lost");
  });
});
