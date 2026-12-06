import type { ClientMessage, ServerMessage } from "@ksp-gonogo/sitrep-sdk";
import { describe, expect, it, vi } from "vitest";
import { TelemetryClient } from "./client";
import { makeMeta } from "./stub-transport";
import type { Transport, TransportStatus } from "./transport";

/** A transport that records what the client sends and lets the test deliver what the mod would. */
class RecordingTransport implements Transport {
  status: TransportStatus = "connected";
  readonly sent: ClientMessage[] = [];
  private readonly listeners = new Set<(message: ServerMessage) => void>();
  private readonly statusListeners = new Set<
    (status: TransportStatus) => void
  >();

  send(message: ClientMessage): void {
    this.sent.push(message);
  }

  onMessage(listener: (message: ServerMessage) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  onStatusChange(listener: (status: TransportStatus) => void): () => void {
    this.statusListeners.add(listener);
    return () => this.statusListeners.delete(listener);
  }

  deliver(message: ServerMessage): void {
    for (const listener of this.listeners) listener(message);
  }

  /** The subscribes and unsubscribes sent for `topic`, in order. */
  wire(topic: string): string[] {
    return this.sent
      .filter(
        (m): m is Extract<ClientMessage, { topic: string }> =>
          (m.type === "subscribe" || m.type === "unsubscribe") &&
          m.topic === topic,
      )
      .map((m) => m.type);
  }
}

function map(topic: string, png: Uint8Array): ServerMessage {
  return {
    type: "stream-binary",
    topic,
    meta: makeMeta({ validAt: 10 }),
    segments: [png],
  };
}

/** A JSON reading of `topic` on the timeline numbered `timelineEpoch`. */
function reading(topic: string, timelineEpoch: number): ServerMessage {
  return {
    type: "stream-data",
    topic,
    payload: { name: topic },
    meta: makeMeta({ validAt: 10, timelineEpoch }),
  };
}

const KERBIN = "bodies.texture.Kerbin";
const BIOMES = "bodies.biomes.Kerbin";

describe("a body's map, which the mod sends once and which never changes while the game runs", () => {
  it("is let go on the wire as soon as it arrives, and its reader keeps it", () => {
    const transport = new RecordingTransport();
    const client = new TelemetryClient(transport);
    const png = new Uint8Array([1, 2, 3]);
    const heard = vi.fn();

    client.subscribe(KERBIN, heard);
    expect(transport.wire(KERBIN)).toEqual(["subscribe"]);
    transport.deliver(map(KERBIN, png));

    expect(transport.wire(KERBIN)).toEqual(["subscribe", "unsubscribe"]);
    expect(heard).toHaveBeenCalledExactlyOnceWith([png]);
    expect(client.getValue(KERBIN)).toEqual([png]);
    client.dispose();
  });

  it("answers a reader that comes after the first one left without asking the mod again", () => {
    const transport = new RecordingTransport();
    const client = new TelemetryClient(transport);
    const png = new Uint8Array([1, 2, 3]);

    const leave = client.subscribe(KERBIN, () => {});
    transport.deliver(map(KERBIN, png));
    leave();
    const heard = vi.fn();
    const leaveAgain = client.subscribe(KERBIN, heard);
    leaveAgain();
    client.subscribe(KERBIN, () => {});

    expect(heard).toHaveBeenCalledExactlyOnceWith([png]);
    expect(transport.wire(KERBIN)).toEqual(["subscribe", "unsubscribe"]);
    client.dispose();
    expect(transport.wire(KERBIN)).toEqual(["subscribe", "unsubscribe"]);
  });

  it("holds a biome map the same way", () => {
    const transport = new RecordingTransport();
    const client = new TelemetryClient(transport);
    const header = new Uint8Array([9]);

    const leave = client.subscribe(BIOMES, () => {});
    transport.deliver(map(BIOMES, header));
    leave();
    const heard = vi.fn();
    client.subscribe(BIOMES, heard);

    expect(heard).toHaveBeenCalledExactlyOnceWith([header]);
    expect(transport.wire(BIOMES)).toEqual(["subscribe", "unsubscribe"]);
    client.dispose();
  });

  it("is not asked for again when the command centre read from changes", () => {
    const transport = new RecordingTransport();
    const client = new TelemetryClient(transport);

    client.subscribe(KERBIN, () => {});
    client.subscribe("vessel.flight", () => {});
    transport.deliver(map(KERBIN, new Uint8Array([1])));
    client.setVantage("ksc");

    expect(transport.wire(KERBIN)).toEqual(["subscribe", "unsubscribe"]);
    expect(transport.wire("vessel.flight")).toEqual([
      "subscribe",
      "unsubscribe",
      "subscribe",
    ]);
    client.dispose();
  });

  it("is asked for again by a reader that left before it arrived", () => {
    const transport = new RecordingTransport();
    const client = new TelemetryClient(transport);

    client.subscribe(KERBIN, () => {})();
    client.subscribe(KERBIN, () => {});

    expect(transport.wire(KERBIN)).toEqual([
      "subscribe",
      "unsubscribe",
      "subscribe",
    ]);
    client.dispose();
  });

  it("stays held across a quickload, with nothing asked of the mod", () => {
    const transport = new RecordingTransport();
    const client = new TelemetryClient(transport);
    const png = new Uint8Array([1]);

    client.subscribe(KERBIN, () => {});
    client.subscribe("vessel.flight", () => {});
    transport.deliver(map(KERBIN, png));
    transport.deliver(reading("vessel.flight", 2));

    expect(transport.wire(KERBIN)).toEqual(["subscribe", "unsubscribe"]);
    expect(client.getValue(KERBIN)).toEqual([png]);
    client.dispose();
  });

  it("leaves every other Topic subscribed after its first frame", () => {
    const transport = new RecordingTransport();
    const client = new TelemetryClient(transport);

    client.subscribe("commcast.radio", () => {});
    transport.deliver(map("commcast.radio", new Uint8Array([1])));

    expect(transport.wire("commcast.radio")).toEqual(["subscribe"]);
    client.dispose();
  });
});

describe("the shape of a kind of part, which the mod sends once and which a store reads", () => {
  const SHAPE = "parts.shape.fuelTank";

  it("is let go on the wire as soon as it arrives and answers a later reader from the copy held", () => {
    const transport = new RecordingTransport();
    const client = new TelemetryClient(transport);

    const leave = client.subscribe(SHAPE, () => {});
    transport.deliver(reading(SHAPE, 1));
    leave();
    const heard = vi.fn();
    client.subscribe(SHAPE, heard);

    expect(heard).toHaveBeenCalledOnce();
    expect(transport.wire(SHAPE)).toEqual(["subscribe", "unsubscribe"]);
    client.dispose();
  });

  it("is asked for again by its reader when a quickload starts a new timeline, once", () => {
    const transport = new RecordingTransport();
    const client = new TelemetryClient(transport);

    client.subscribe(SHAPE, () => {});
    client.subscribe("vessel.flight", () => {});
    transport.deliver(reading(SHAPE, 1));
    transport.deliver(reading("vessel.flight", 2));
    transport.deliver(reading("vessel.flight", 2));
    expect(transport.wire(SHAPE)).toEqual([
      "subscribe",
      "unsubscribe",
      "subscribe",
    ]);

    transport.deliver(reading(SHAPE, 2));
    expect(transport.wire(SHAPE)).toEqual([
      "subscribe",
      "unsubscribe",
      "subscribe",
      "unsubscribe",
    ]);
    client.dispose();
  });

  it("is forgotten on a new timeline when nothing reads it, so its next reader asks the mod", () => {
    const transport = new RecordingTransport();
    const client = new TelemetryClient(transport);

    client.subscribe(SHAPE, () => {})();
    const leave = client.subscribe(SHAPE, () => {});
    transport.deliver(reading(SHAPE, 1));
    leave();
    client.subscribe("vessel.flight", () => {});
    transport.deliver(reading("vessel.flight", 2));
    expect(client.getValue(SHAPE)).toBeUndefined();

    client.subscribe(SHAPE, () => {});
    expect(transport.wire(SHAPE).slice(-1)).toEqual(["subscribe"]);
    expect(transport.wire(SHAPE).filter((m) => m === "subscribe")).toHaveLength(
      3,
    );
    client.dispose();
  });
});
