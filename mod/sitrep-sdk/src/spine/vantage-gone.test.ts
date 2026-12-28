import { describe, expect, it } from "vitest";
import type { Transport, TransportStatus } from "../api/transport";
import type { ServerMessage } from "../envelope";
import { makeMeta } from "../testing/stub-transport";
import { TelemetryClient } from "./client";
import type { Clock } from "./clock";

const CLOCK: Clock = { now: () => 100, schedule: () => () => {} };
const CRAFT = "vessel:abc";
const HOME = "ground:Kerbin: KSC";

class Wire implements Transport {
  status: TransportStatus = "connected";
  private readonly listeners = new Set<(m: ServerMessage) => void>();
  private readonly statusListeners = new Set<(s: TransportStatus) => void>();
  send() {}
  onMessage(listener: (m: ServerMessage) => void) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
  onStatusChange(listener: (s: TransportStatus) => void) {
    this.statusListeners.add(listener);
    return () => this.statusListeners.delete(listener);
  }
  deliver(message: ServerMessage) {
    for (const listener of this.listeners) listener(message);
  }
  reconnect() {
    for (const status of ["reconnecting", "connected"] as const) {
      this.status = status;
      for (const listener of this.statusListeners) listener(status);
    }
  }
}

const from = (vantage: string, deliveredAt: number): ServerMessage => ({
  type: "stream-data",
  topic: "vessel.flight",
  payload: {},
  meta: makeMeta({ vantage, deliveredAt }),
});

const refusal: ServerMessage = {
  type: "error",
  code: "unknownVantage",
  message: "'vessel:abc' is not an active command centre",
};

function chosen() {
  const wire = new Wire();
  const client = new TelemetryClient(wire, CLOCK, { idPrefix: "p" });
  const selections: (string | undefined)[] = [];
  client.onSelectedVantageChange(() => selections.push(client.selectedVantage));
  client.setVantage(CRAFT);
  return { wire, client, selections };
}

describe("a chosen command centre that stops existing", () => {
  it("is dropped, so the screen reads as one at home", () => {
    const { wire, client, selections } = chosen();
    wire.deliver(from(CRAFT, 1));

    wire.deliver(refusal);
    wire.deliver(from(HOME, 2));

    expect(client.selectedVantage).toBeUndefined();
    expect(client.observedVantage).toBe(HOME);
    expect(selections).toEqual([CRAFT, undefined]);
  });

  it("is kept when the mod has not yet had the connection there, as while a game loads", () => {
    const { wire, client } = chosen();
    wire.deliver(from(HOME, 1));

    wire.deliver(refusal);

    expect(client.selectedVantage).toBe(CRAFT);
  });

  it("is kept when a new connection refuses it", () => {
    const { wire, client } = chosen();
    wire.deliver(from(CRAFT, 1));
    wire.reconnect();

    wire.deliver(refusal);

    expect(client.selectedVantage).toBe(CRAFT);
  });

  it("is kept when it is a command that was refused", () => {
    const { wire, client } = chosen();
    wire.deliver(from(CRAFT, 1));

    wire.deliver({ ...refusal, requestId: "p-0" });

    expect(client.selectedVantage).toBe(CRAFT);
  });
});
