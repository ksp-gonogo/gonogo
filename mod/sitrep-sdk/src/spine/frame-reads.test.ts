import { describe, expect, it } from "vitest";
import { StubTransport } from "../testing/stub-transport";
import { TelemetryClient } from "./client";
import { TimelineStore } from "./timeline-store";
import { ViewClock } from "./view-clock";

function setup() {
  const store = new TimelineStore(
    new ViewClock({
      nowWall: () => 0,
      warpRate: () => 1,
      delaySeconds: () => 0,
    }),
  );
  const transport = new StubTransport();
  const client = new TelemetryClient(transport);
  client.attachStore(store);
  client.subscribe("v.alt", () => {});
  return { store, transport, client };
}

describe("TimelineStore reads repeated within one frame", () => {
  it("answers a repeated reading with the same object", () => {
    const { store, transport, client } = setup();
    transport.emit("v.alt", 1);
    const frame = store.beginFrame();
    const first = store.sampleReading("v.alt", frame);
    expect(store.sampleReading("v.alt", frame)).toBe(first);
    client.dispose();
  });

  it("keeps a frame's reading when a sample lands after it was read", () => {
    const { store, transport, client } = setup();
    transport.emit("v.alt", 1);
    const frame = store.beginFrame();
    const first = store.sampleReading("v.alt", frame);
    expect(first.state).not.toBe("pending");
    transport.emit("v.alt", 2);
    expect(store.sampleReading("v.alt", frame)).toBe(first);
    expect(store.sampleReading("v.alt", store.beginFrame())).not.toBe(first);
    client.dispose();
  });

  it("reads a lane other than the Topic's own apart from the Topic's own reading", () => {
    const { store, transport, client } = setup();
    transport.emit("v.alt", 1);
    const frame = store.beginFrame();
    const own = store.sampleReading("v.alt", frame);
    store.sampleReading("v.alt", frame, "true-now");
    expect(store.sampleReading("v.alt", frame)).toBe(own);
    client.dispose();
  });
});
