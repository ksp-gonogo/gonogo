import { describe, expect, it, vi } from "vitest";
import type { Transport, TransportStatus } from "../api/transport";
import type { ServerMessage } from "../envelope";
import { makeMeta } from "../testing/stub-transport";
import { TelemetryClient } from "./client";
import type { Clock } from "./clock";
import { TimelineStore } from "./timeline-store";
import { ViewClock } from "./view-clock";

const CLOCK: Clock = { now: () => 100, schedule: () => () => {} };

class Wire implements Transport {
  status: TransportStatus = "connected";
  private readonly listeners = new Set<(m: ServerMessage) => void>();
  send() {}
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

const frame = (
  topic: string,
  timelineEpoch: number,
  deliveredAt: number,
): ServerMessage => ({
  type: "stream-data",
  topic,
  payload: {},
  meta: makeMeta({ timelineEpoch, deliveredAt }),
});

/** The load ends with no epoch from the mod, the one case in which a rewind is inferred. */
const readyWithNoNewEpoch: ServerMessage = {
  type: "game-state",
  state: "ready",
  scene: "FLIGHT",
  bootId: "b",
  timelineEpoch: 1,
};

/** An inferred timeline is after the mod's own epoch 1 and before its next, which must still replace it. */
function expectInferredAfterEpochOne(viewClock: ViewClock): void {
  expect(viewClock.getEpoch()).toBeGreaterThan(1);
  expect(viewClock.getEpoch()).toBeLessThan(2);
}

describe("a quickload the mod announces", () => {
  it("keeps the epoch the mod stamped on the frames that follow it", () => {
    const wire = new Wire();
    const client = new TelemetryClient(wire, CLOCK, { idPrefix: "p" });
    const seen: number[] = [];
    client.onRawMessage((m) => {
      if (m.type === "stream-data" && m.topic === "spaceCenter.scene") {
        seen.push(m.meta.timelineEpoch);
      }
    });
    wire.deliver({
      type: "hello",
      bootId: "b",
      timelineEpoch: 9,
      contractMajor: 1,
      contractMinor: 0,
    });
    wire.deliver(frame("vessel.flight", 9, 500));
    wire.deliver({
      type: "game-state",
      state: "loading",
      scene: "FLIGHT",
      bootId: "b",
      timelineEpoch: 9,
    });
    wire.deliver({
      type: "event",
      topic: "vessel.flight",
      name: "timeline-reset",
      meta: makeMeta({ timelineEpoch: 10 }),
    });
    wire.deliver(frame("vessel.flight", 10, 100));
    wire.deliver(frame("spaceCenter.scene", 10, 99));
    expect(seen).toEqual([10]);
  });

  it("reads the scene the mod re-sends right after the reset, whatever UT it carries", () => {
    const wire = new Wire();
    const client = new TelemetryClient(wire, CLOCK, { idPrefix: "p" });
    client.subscribe("spaceCenter.scene", () => {});
    wire.deliver({
      type: "hello",
      bootId: "b",
      timelineEpoch: 9,
      contractMajor: 1,
      contractMinor: 0,
    });
    wire.deliver({
      type: "stream-data",
      topic: "spaceCenter.scene",
      payload: { scene: "Flight" },
      meta: makeMeta({ timelineEpoch: 9, deliveredAt: 500 }),
    });
    wire.deliver(frame("vessel.flight", 9, 500));
    wire.deliver({
      type: "game-state",
      state: "loading",
      scene: "FLIGHT",
      bootId: "b",
      timelineEpoch: 9,
    });
    wire.deliver({
      type: "event",
      topic: "vessel.flight",
      name: "timeline-reset",
      meta: makeMeta({ timelineEpoch: 10 }),
    });
    wire.deliver({
      type: "stream-data",
      topic: "spaceCenter.scene",
      payload: { scene: "Flight" },
      meta: makeMeta({ timelineEpoch: 10, deliveredAt: 100 }),
    });
    expect(client.getValue("spaceCenter.scene")).toEqual({ scene: "Flight" });
  });

  it("reads the scene on a station, which hears the load as a game state and a frame but no reset event", () => {
    const wire = new Wire();
    const client = new TelemetryClient(wire, CLOCK, { idPrefix: "p" });
    client.subscribe("spaceCenter.scene", () => {});
    wire.deliver({
      type: "hello",
      bootId: "b",
      timelineEpoch: 9,
      contractMajor: 1,
      contractMinor: 0,
    });
    wire.deliver({
      type: "stream-data",
      topic: "spaceCenter.scene",
      payload: { scene: "Flight" },
      meta: makeMeta({ timelineEpoch: 9, deliveredAt: 500 }),
    });
    wire.deliver({
      type: "game-state",
      state: "loading",
      scene: "FLIGHT",
      bootId: "b",
      timelineEpoch: 9,
    });
    wire.deliver({
      type: "stream-data",
      topic: "spaceCenter.scene",
      payload: { scene: "Flight" },
      meta: makeMeta({ timelineEpoch: 10, deliveredAt: 100 }),
    });
    expect(client.getValue("spaceCenter.scene")).toEqual({ scene: "Flight" });
  });
});

describe("a load that does not rewind the game, as a switch of craft is", () => {
  it("keeps the epoch when a craft's own reading trails the frames the load sent before it", () => {
    const wire = new Wire();
    const client = new TelemetryClient(wire, CLOCK, { idPrefix: "p" });
    client.subscribe("life-support.profile", () => {});
    const viewClock = new ViewClock();
    client.attachStore(new TimelineStore(viewClock));
    wire.deliver({
      type: "hello",
      bootId: "b",
      timelineEpoch: 1,
      contractMajor: 1,
      contractMinor: 0,
    });
    // Recorded on the Deck at a switch: an Uplink's reading of the old craft taken a tick before the load, delivered on its own clock after the load's first frames.
    wire.deliver(frame("vessel.flight", 1, 115.6));
    wire.deliver({
      type: "game-state",
      state: "loading",
      scene: "FLIGHT",
      bootId: "b",
      timelineEpoch: 1,
    });
    wire.deliver(frame("ksp.activeVessel", 1, 116.6));
    wire.deliver({
      type: "stream-data",
      topic: "life-support.transmission",
      payload: {},
      meta: makeMeta({
        timelineEpoch: 1,
        deliveredAt: 116.0047,
        source: "fleet.fe9bd1e1",
      }),
    });
    expect(viewClock.getEpoch()).toBe(1);
  });

  it("keeps the epoch when the game sat in the switch dialog while the clock's estimate ran on", () => {
    let now = 100;
    const wire = new Wire();
    const client = new TelemetryClient(
      wire,
      { now: () => now, schedule: () => () => {} },
      { idPrefix: "p" },
    );
    client.subscribe("spaceCenter.scene", () => {});
    const viewClock = new ViewClock();
    client.attachStore(new TimelineStore(viewClock));
    wire.deliver({
      type: "hello",
      bootId: "b",
      timelineEpoch: 1,
      contractMajor: 1,
      contractMinor: 0,
    });
    // Recorded from a switch on the Deck: the last frame before the dialog, then wall seconds with the game held.
    wire.deliver(frame("spaceCenter.scene", 1, 379.08));
    now = 104;
    wire.deliver({
      type: "game-state",
      state: "loading",
      scene: "FLIGHT",
      bootId: "b",
      timelineEpoch: 1,
    });
    now = 108;
    wire.deliver(frame("vessel.flight", 1, 379.92));
    expect(viewClock.getEpoch()).toBe(1);
  });

  it("keeps the epoch when a frame is stamped a float step behind another of the same instant", () => {
    const wire = new Wire();
    const client = new TelemetryClient(wire, CLOCK, { idPrefix: "p" });
    for (const topic of [
      "spaceCenter.scene",
      "comms.nextLoss",
      "vessel.target",
    ]) {
      client.subscribe(topic, () => {});
    }
    const viewClock = new ViewClock();
    client.attachStore(new TimelineStore(viewClock));
    wire.deliver({
      type: "hello",
      bootId: "b",
      timelineEpoch: 1,
      contractMajor: 1,
      contractMinor: 0,
    });
    wire.deliver(frame("spaceCenter.scene", 1, 7121.640000000472));
    wire.deliver({
      type: "game-state",
      state: "loading",
      scene: "FLIGHT",
      bootId: "b",
      timelineEpoch: 1,
    });
    wire.deliver(frame("comms.nextLoss", 1, 7135.100000000766));
    wire.deliver(frame("vessel.target", 1, 7135.100000000765));
    expect(viewClock.getEpoch()).toBe(1);
  });

  it("names the frame it read a rewind from", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const wire = new Wire();
    const client = new TelemetryClient(wire, CLOCK, { idPrefix: "p" });
    client.subscribe("vessel.target", () => {});
    client.attachStore(new TimelineStore(new ViewClock()));
    wire.deliver({
      type: "hello",
      bootId: "b",
      timelineEpoch: 1,
      contractMajor: 1,
      contractMinor: 0,
    });
    wire.deliver(frame("vessel.target", 1, 7135));
    wire.deliver({
      type: "game-state",
      state: "loading",
      scene: "FLIGHT",
      bootId: "b",
      timelineEpoch: 1,
    });
    wire.deliver(readyWithNoNewEpoch);
    wire.deliver(frame("vessel.target", 1, 7134));

    const said = warn.mock.calls.map((call) => String(call[0])).join("\n");
    warn.mockRestore();
    expect(said).toContain("rewind from vessel.target");
    expect(said).toContain("delivered at 7134");
  });

  it("does not read a frame the mod built before the newest delivered one as a rewind", () => {
    const wire = new Wire();
    const client = new TelemetryClient(wire, CLOCK, { idPrefix: "p" });
    client.subscribe("vessel.target", () => {});
    const viewClock = new ViewClock();
    client.attachStore(new TimelineStore(viewClock));
    const numbered = (deliveredAt: number, seq: number): ServerMessage => ({
      type: "stream-data",
      topic: "vessel.target",
      payload: {},
      meta: makeMeta({ timelineEpoch: 1, deliveredAt, seq }),
    });
    wire.deliver({
      type: "hello",
      bootId: "b",
      timelineEpoch: 1,
      contractMajor: 1,
      contractMinor: 0,
    });
    wire.deliver({
      type: "game-state",
      state: "loading",
      scene: "FLIGHT",
      bootId: "b",
      timelineEpoch: 1,
    });
    wire.deliver(numbered(7135.0011, 20));
    wire.deliver(numbered(7135, 10));
    expect(viewClock.getEpoch()).toBe(1);

    wire.deliver(readyWithNoNewEpoch);
    wire.deliver(numbered(7134, 30));
    expectInferredAfterEpochOne(viewClock);
  });

  /**
   * A switch of craft recorded off a real game: a frame stamped after the load
   * arrives before the client is told the load is over, and one stamped at the
   * UT the game was held at arrives just after. `lastBefore` is the UT of the
   * last frame before the load.
   */
  function loadEndingWithFramesOutOfOrder(lastBefore: number) {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const wire = new Wire();
    const client = new TelemetryClient(wire, CLOCK, { idPrefix: "p" });
    for (const topic of ["comms.delay", "vessel.target", "vessel.control"]) {
      client.subscribe(topic, () => {});
    }
    const viewClock = new ViewClock();
    const store = new TimelineStore(viewClock);
    client.attachStore(store);
    const numbered = (
      topic: string,
      deliveredAt: number,
      seq: number,
    ): ServerMessage => ({
      type: "stream-data",
      topic,
      payload: { oneWaySeconds: 26 },
      meta: makeMeta({
        timelineEpoch: 1,
        validAt: deliveredAt,
        deliveredAt,
        seq,
      }),
    });
    wire.deliver({
      type: "hello",
      bootId: "b",
      timelineEpoch: 1,
      contractMajor: 1,
      contractMinor: 0,
    });
    wire.deliver(numbered("vessel.target", lastBefore, 7000));
    wire.deliver({
      type: "game-state",
      state: "loading",
      scene: "FLIGHT",
      bootId: "b",
      timelineEpoch: 1,
    });
    wire.deliver(numbered("comms.delay", 587242.44, 7501));
    wire.deliver(numbered("vessel.target", 587242.64, 7544));
    wire.deliver(readyWithNoNewEpoch);
    wire.deliver(numbered("vessel.control", 587242.44, 7545));
    store.beginFrame();
    warn.mockRestore();
    return { store, viewClock };
  }

  it("keeps the delay when a frame stamped during the load follows a later one that arrived before the load was over", () => {
    const { store, viewClock } = loadEndingWithFramesOutOfOrder(587240);
    expect(viewClock.getEpoch()).toBe(1);
    expect(store.sample("comms.delay")).toBeDefined();
  });

  it("reads the same frames as a rewind when the game was further on before the load", () => {
    const { store, viewClock } = loadEndingWithFramesOutOfOrder(587300);
    expectInferredAfterEpochOne(viewClock);
    expect(store.sample("comms.delay")).toBeUndefined();
  });

  it("still reads a load that goes back by a second as a rewind", () => {
    const wire = new Wire();
    const client = new TelemetryClient(wire, CLOCK, { idPrefix: "p" });
    for (const topic of [
      "spaceCenter.scene",
      "comms.nextLoss",
      "vessel.target",
    ]) {
      client.subscribe(topic, () => {});
    }
    const viewClock = new ViewClock();
    client.attachStore(new TimelineStore(viewClock));
    wire.deliver({
      type: "hello",
      bootId: "b",
      timelineEpoch: 1,
      contractMajor: 1,
      contractMinor: 0,
    });
    wire.deliver(frame("spaceCenter.scene", 1, 7135));
    wire.deliver({
      type: "game-state",
      state: "loading",
      scene: "FLIGHT",
      bootId: "b",
      timelineEpoch: 1,
    });
    wire.deliver(readyWithNoNewEpoch);
    wire.deliver(frame("vessel.target", 1, 7134));
    expectInferredAfterEpochOne(viewClock);
  });
});
