import { describe, expect, it } from "vitest";
import type { Transport, TransportStatus } from "../api/transport";
import type { ServerMessage } from "../envelope";
import { makeMeta } from "../testing/stub-transport";
import { TelemetryClient } from "./client";
import { TimelineStore } from "./timeline-store";
import { ViewClock } from "./view-clock";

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

const DELAY = 10;
const SAVED_AT = 1000;

/** A flight with a signal delay, reverted to a save written before there was a craft. */
function revertedToLaunch() {
  let wall = 0;
  const store = new TimelineStore(
    new ViewClock({
      nowWall: () => wall,
      warpRate: () => 1,
      delaySeconds: () => DELAY,
    }),
  );
  const wire = new Wire();
  const client = new TelemetryClient(wire);
  client.attachStore(store);
  const TOPICS = ["ksp.activeVessel", "vessel.flight", "vessel.thermal"];
  for (const topic of TOPICS) client.subscribe(topic, () => {});
  const send = (topic: string, ut: number, payload: object | null) =>
    wire.deliver({
      type: "stream-data",
      topic,
      payload,
      meta: makeMeta({ validAt: ut, deliveredAt: ut, timelineEpoch: 1 }),
    });
  send("ksp.activeVessel", SAVED_AT, null);
  for (let ut = SAVED_AT + 10; ut <= SAVED_AT + 100; ut += 1) {
    wall += 1000;
    send("ksp.activeVessel", ut, { vesselId: "a" });
    send("vessel.flight", ut, { altitudeAsl: ut });
  }
  /* Sent just before the revert, so it is still on its way to the screen. */
  send("vessel.thermal", SAVED_AT + 99, { hottest: 1 });
  store.beginFrame();
  const shown = {
    flight: store.sample("vessel.flight")?.payload,
    thermal: store.sample("vessel.thermal")?.payload,
  };
  wire.deliver({
    type: "game-state",
    state: "loading",
    scene: "FLIGHT",
    bootId: "b",
    timelineEpoch: 1,
  });
  for (const topic of TOPICS) store.noteTimelineReset(topic, SAVED_AT);
  store.beginFrame();
  return { store, shown };
}

describe("a revert with a signal delay to a save from before the craft", () => {
  it("holds the reading that was on screen", () => {
    const { store, shown } = revertedToLaunch();
    expect(shown.flight).toBeDefined();
    expect(store.sample("vessel.flight")?.payload).toEqual(shown.flight);
  });

  it("shows nothing for a Topic whose only reading had not reached the screen", () => {
    const { store, shown } = revertedToLaunch();
    expect(shown.thermal).toBeUndefined();
    expect(store.sample("vessel.thermal")).toBeUndefined();
  });
});
