import { describe, expect, it, vi } from "vitest";
import type { Transport, TransportStatus } from "../api/transport";
import type { ClientMessage, ServerMessage } from "../envelope";
import { makeMeta } from "../testing/stub-transport";
import { TelemetryClient } from "./client";
import type { Clock } from "./clock";
import { TimelineStore } from "./timeline-store";
import { ViewClock } from "./view-clock";

const CLOCK: Clock = { now: () => 100, schedule: () => () => {} };

class Wire implements Transport {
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

const BOOT = "4624aff8e7564b2d86d65087612e0ac5";

const gameState = (state: string): ServerMessage => ({
  type: "game-state",
  state,
  scene: "FLIGHT",
  bootId: BOOT,
  timelineEpoch: 2,
});

const frame = (
  topic: string,
  deliveredAt: number,
  seq: number,
  source = "system",
): ServerMessage => ({
  type: "stream-data",
  topic,
  payload: { name: topic },
  meta: makeMeta({
    timelineEpoch: 2,
    validAt: deliveredAt,
    deliveredAt,
    seq,
    source,
    vantage: "ground:Kerbal Space Center",
  }),
});

/**
 * The craft switch a main screen took for a rewind, with the stamps the mod
 * sent: the command centre roster heard once on epoch 2, the last frame before
 * the switch, the load, and a frame after it stamped behind that one.
 */
function switchReadAsARewind() {
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  const wire = new Wire();
  const client = new TelemetryClient(wire, CLOCK, { idPrefix: "p" });
  for (const topic of [
    "commandCentre.roster",
    "vessel.identity",
    "vessel.attitude",
  ]) {
    client.subscribe(topic, () => {});
  }
  const viewClock = new ViewClock();
  const store = new TimelineStore(viewClock);
  client.attachStore(store);
  wire.deliver({
    type: "hello",
    bootId: BOOT,
    timelineEpoch: 2,
    contractMajor: 52,
    contractMinor: 13,
  });
  wire.deliver(frame("commandCentre.roster", 350003914.93678045, 649));
  wire.deliver(frame("vessel.identity", 350003914.93678045, 650));
  wire.deliver(
    frame(
      "vessel.attitude",
      350004107.5165968,
      8569,
      "fleet.5012d2e4-83d8-41b0-be84-36a500f71869",
    ),
  );
  wire.deliver(gameState("loading"));
  wire.deliver(gameState("ready"));
  const sentBefore = wire.sent.length;
  wire.deliver(frame("vessel.identity", 350004107.2, 8640));
  warn.mockRestore();
  return { wire, store, viewClock, asked: wire.sent.slice(sentBefore) };
}

describe("a load the client reads as a rewind", () => {
  it("moves the screen to a timeline of its own", () => {
    const { viewClock } = switchReadAsARewind();
    expect(viewClock.getEpoch()).toBeGreaterThan(2);
    expect(viewClock.getEpoch()).toBeLessThan(3);
  });

  it("asks the mod again for every Topic it reads, since one sent only on change is otherwise never heard on the new timeline", () => {
    const { asked } = switchReadAsARewind();
    const subscribed = asked
      .filter((m) => m.type === "subscribe")
      .map((m) => (m as { topic: string }).topic);
    expect(subscribed).toEqual(
      expect.arrayContaining([
        "commandCentre.roster",
        "vessel.identity",
        "vessel.attitude",
      ]),
    );
  });

  it("reads the roster as never heard until the mod answers again, then reads it", () => {
    const { wire, store } = switchReadAsARewind();
    expect(store.sample("commandCentre.roster")).toBeUndefined();
    wire.deliver(frame("commandCentre.roster", 350004108.23659605, 8829));
    store.beginFrame();
    expect(store.sample("commandCentre.roster")).toBeDefined();
  });
});
