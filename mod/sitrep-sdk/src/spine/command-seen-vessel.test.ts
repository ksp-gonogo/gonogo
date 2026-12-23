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

class RecordingTransport implements Transport {
  status: TransportStatus = "connected";
  readonly sent: ClientMessage[] = [];
  private readonly messages = new Set<(m: ServerMessage) => void>();

  send(message: ClientMessage) {
    this.sent.push(message);
  }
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
  get commands() {
    return this.sent.filter((m) => m.type === "command-request");
  }
}

function setup() {
  const transport = new RecordingTransport();
  const client = new TelemetryClient(transport, FROZEN_CLOCK, {
    idPrefix: "p",
  });
  client.setDelaySource(() => 0);
  return { transport, client };
}

function send(client: TelemetryClient) {
  const sent = client.dispatch("vessel.control.stage", {});
  sent.result.catch(() => undefined);
  return sent;
}

describe("a command names the vessel the operator last saw", () => {
  it("carries the vessel id of the newest vessel.identity reading", () => {
    const { transport, client } = setup();
    client.subscribe("vessel.identity", () => {});
    transport.deliver({
      type: "stream-data",
      topic: "vessel.identity",
      payload: { vesselId: "aaaa" },
      meta: makeMeta(),
    });

    send(client);

    expect(transport.commands[0]).toMatchObject({ seenVesselId: "aaaa" });
  });

  it("states no vessel before any vessel.identity reading has arrived", () => {
    const { transport, client } = setup();

    send(client);

    expect(transport.commands[0]).not.toHaveProperty("seenVesselId");
  });

  it("names no real vessel once the craft it saw has been withdrawn and the new one has not been read", () => {
    const { transport, client } = setup();
    client.subscribe("vessel.identity", () => {});
    transport.deliver({
      type: "stream-data",
      topic: "vessel.identity",
      payload: { vesselId: "aaaa" },
      meta: makeMeta(),
    });
    transport.deliver({
      type: "stream-data",
      topic: "vessel.identity",
      payload: null,
      meta: makeMeta(),
    });

    send(client);

    expect(transport.commands[0]).toMatchObject({
      seenVesselId: "unknown",
    });
  });

  it("carries the new vessel once its identity has been read", () => {
    const { transport, client } = setup();
    client.subscribe("vessel.identity", () => {});
    for (const payload of [{ vesselId: "aaaa" }, null, { vesselId: "bbbb" }]) {
      transport.deliver({
        type: "stream-data",
        topic: "vessel.identity",
        payload,
        meta: makeMeta(),
      });
    }

    send(client);

    expect(transport.commands[0]).toMatchObject({ seenVesselId: "bbbb" });
  });
});

describe("a command names the vessel the game says is active", () => {
  function deliver(
    transport: RecordingTransport,
    topic: string,
    payload: unknown,
  ) {
    transport.deliver({
      type: "stream-data",
      topic,
      payload,
      meta: makeMeta(),
    } as ServerMessage);
  }

  it("carries the vessel just switched to while vessel.identity still names the one left", () => {
    const { transport, client } = setup();
    client.subscribe("vessel.identity", () => {});
    client.subscribe("ksp.activeVessel", () => {});
    deliver(transport, "vessel.identity", { vesselId: "aaaa" });
    deliver(transport, "ksp.activeVessel", { vesselId: "aaaa", name: "A" });

    deliver(transport, "ksp.activeVessel", { vesselId: "bbbb", name: "B" });
    send(client);

    expect(transport.commands[0]).toMatchObject({ seenVesselId: "bbbb" });
  });

  it("carries the vessel just switched to while vessel.identity is withdrawn", () => {
    const { transport, client } = setup();
    client.subscribe("vessel.identity", () => {});
    client.subscribe("ksp.activeVessel", () => {});
    deliver(transport, "vessel.identity", { vesselId: "aaaa" });
    deliver(transport, "vessel.identity", null);

    deliver(transport, "ksp.activeVessel", { vesselId: "bbbb", name: "B" });
    send(client);

    expect(transport.commands[0]).toMatchObject({ seenVesselId: "bbbb" });
  });

  it("falls back to vessel.identity outside a flight, where the game names no vessel", () => {
    const { transport, client } = setup();
    client.subscribe("vessel.identity", () => {});
    client.subscribe("ksp.activeVessel", () => {});
    deliver(transport, "vessel.identity", { vesselId: "aaaa" });
    deliver(transport, "ksp.activeVessel", null);

    send(client);

    expect(transport.commands[0]).toMatchObject({ seenVesselId: "aaaa" });
  });
});

describe("a command sent after the game has restarted under an open screen", () => {
  function hello(transport: RecordingTransport, bootId: string, epoch: number) {
    transport.deliver({
      type: "hello",
      bootId,
      timelineEpoch: epoch,
      contractMajor: 1,
      contractMinor: 0,
    });
  }

  function deliver(
    transport: RecordingTransport,
    topic: string,
    payload: unknown,
    timelineEpoch: number,
    validAt: number,
  ) {
    transport.deliver({
      type: "stream-data",
      topic,
      payload,
      meta: makeMeta({ timelineEpoch, validAt }),
    } as ServerMessage);
  }

  /** The old game ends on timeline 5 with its craft withdrawn, and the new one counts from zero. */
  function restarted() {
    const { transport, client } = setup();
    client.subscribe("vessel.identity", () => {});
    hello(transport, "first", 4);
    deliver(transport, "vessel.identity", { vesselId: "aaaa" }, 4, 900);
    deliver(transport, "vessel.identity", null, 5, 800);
    hello(transport, "second", 0);
    return { transport, client };
  }

  it("carries the new game's craft, whose timeline number is lower than the old game's", () => {
    const { transport, client } = restarted();

    deliver(transport, "vessel.identity", { vesselId: "bbbb" }, 4, 100);
    send(client);

    expect(transport.commands[0]).toMatchObject({ seenVesselId: "bbbb" });
  });

  it("names no real vessel while the new game is itself between two craft", () => {
    const { transport, client } = restarted();

    deliver(transport, "vessel.identity", { vesselId: "bbbb" }, 1, 100);
    deliver(transport, "vessel.identity", null, 1, 110);
    send(client);

    expect(transport.commands[0]).toMatchObject({ seenVesselId: "unknown" });
  });

  it("keeps stating the last craft it was told of until the new game names one, so the order is still checked", () => {
    const { transport, client } = setup();
    client.subscribe("vessel.identity", () => {});
    hello(transport, "first", 4);
    deliver(transport, "vessel.identity", { vesselId: "aaaa" }, 4, 900);

    hello(transport, "second", 0);
    send(client);

    expect(transport.commands[0]).toMatchObject({ seenVesselId: "aaaa" });
  });

  it("still hands subscribers the new game's readings", () => {
    const { transport, client } = setup();
    const read: unknown[] = [];
    client.subscribe("alarm.scet.fired", (payload) => read.push(payload));
    hello(transport, "first", 5);
    deliver(transport, "alarm.scet.fired", { id: "old" }, 5, 900);
    hello(transport, "second", 0);

    deliver(transport, "alarm.scet.fired", { id: "new" }, 1, 100);

    expect(read).toEqual([{ id: "old" }, { id: "new" }]);
  });

  it("keeps what it holds when the connection comes back to the same game", () => {
    const { transport, client } = setup();
    client.subscribe("vessel.identity", () => {});
    hello(transport, "first", 4);
    deliver(transport, "vessel.identity", { vesselId: "aaaa" }, 4, 900);

    hello(transport, "first", 4);
    send(client);

    expect(transport.commands[0]).toMatchObject({ seenVesselId: "aaaa" });
  });
});
