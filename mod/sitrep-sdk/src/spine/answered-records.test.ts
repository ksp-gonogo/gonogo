import { describe, expect, it } from "vitest";
import type { Transport, TransportStatus } from "../api/transport";
import type { ClientMessage, ServerMessage } from "../envelope";
import { makeMeta } from "../testing/stub-transport";
import { TelemetryClient } from "./client";
import type { Clock } from "./clock";

const FROZEN_CLOCK: Clock = {
  now: () => 100,
  schedule: () => () => {},
};

class AnsweringTransport implements Transport {
  status: TransportStatus = "connected";
  private readonly messages = new Set<(m: ServerMessage) => void>();
  send(_message: ClientMessage) {}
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

/** A reply the size of a simulation's paths: a million characters of states. */
const bigReply = () => ({
  paths: [{ states: Array.from({ length: 20_000 }, () => "x".repeat(48)) }],
});

describe("the client's record of answered commands", () => {
  it("drops the oldest answered records once their replies are large, and never a pending, refused or newest one", () => {
    const transport = new AnsweringTransport();
    const client = new TelemetryClient(transport, FROZEN_CLOCK, {
      idPrefix: "t",
    });
    const answer = (requestId: string, result: unknown) =>
      transport.deliver({
        type: "command-response",
        requestId,
        result,
        meta: makeMeta(),
      });
    const send = () => {
      const sent = client.dispatch("system.trajectory.fromState", {});
      sent.result.catch(() => undefined);
      return sent.requestId;
    };

    const refused = send();
    answer(refused, { success: false, errorCode: "NotFound" });
    const pending = send();
    const answered: string[] = [];
    for (let i = 0; i < 20; i++) {
      const id = send();
      answer(id, bigReply());
      answered.push(id);
    }

    expect(client.getCommand(answered[0]).phase).toBe("idle");
    expect(client.getCommand(answered.at(-1) ?? "").phase).toBe("confirmed");
    expect(client.getCommand(refused).phase).toBe("refused");
    expect(client.getCommand(pending).phase).toBe("in-flight");
    const kept = answered.filter(
      (id) => client.getCommand(id).phase !== "idle",
    );
    expect(kept.length).toBeGreaterThan(0);
    expect(kept.length).toBeLessThan(answered.length);
  });
});
