import { describe, expect, it } from "vitest";
import { TelemetryClient } from "./client";
import { StubTransport } from "./stub-transport";
import type { TransportStatus } from "./transport";

/** A stub whose link state the test sets, announcing each change the way a socket does. */
class LinkTransport extends StubTransport {
  private current: TransportStatus;
  private readonly listeners = new Set<(status: TransportStatus) => void>();

  constructor(start: TransportStatus) {
    super();
    this.current = start;
    /* The base class holds `status` as an own field, which a getter on this class would never be asked for. */
    Object.defineProperty(this, "status", { get: () => this.current });
  }

  override onStatusChange(
    listener: (status: TransportStatus) => void,
  ): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  setLink(status: TransportStatus): void {
    this.current = status;
    for (const listener of this.listeners) listener(status);
  }
}

describe("TelemetryClient.onConnectionChange", () => {
  it("answers with the present state on subscribe", () => {
    const seen: boolean[] = [];
    new TelemetryClient(new LinkTransport("connected")).onConnectionChange(
      (c) => seen.push(c),
    );
    new TelemetryClient(new LinkTransport("reconnecting")).onConnectionChange(
      (c) => seen.push(c),
    );

    expect(seen).toEqual([true, false]);
  });

  it("says false on a drop and true on the reconnect, once each however the link passes through its states", () => {
    const transport = new LinkTransport("connected");
    const seen: boolean[] = [];
    new TelemetryClient(transport).onConnectionChange((c) => seen.push(c));

    transport.setLink("reconnecting");
    transport.setLink("error");
    transport.setLink("connected");

    expect(seen).toEqual([true, false, true]);
  });

  it("stops calling once unsubscribed or once the client is disposed", () => {
    const transport = new LinkTransport("connected");
    const client = new TelemetryClient(transport);
    const stopped: boolean[] = [];
    const disposed: boolean[] = [];
    client.onConnectionChange((c) => stopped.push(c))();
    client.onConnectionChange((c) => disposed.push(c));

    client.dispose();
    transport.setLink("reconnecting");

    expect(stopped).toEqual([true]);
    expect(disposed).toEqual([true]);
  });
});
