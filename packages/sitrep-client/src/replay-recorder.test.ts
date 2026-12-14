import type { ServerMessage, Value } from "@ksp-gonogo/sitrep-sdk";
import {
  getAllKnownTopicIds,
  registerUplinkTopic,
} from "@ksp-gonogo/sitrep-sdk";
import { describe, expect, it } from "vitest";
import { TelemetryClient } from "./client";
import type { Clock } from "./clock";
import { StreamRecorder } from "./replay-recorder";
import { ReplayTransport } from "./replay-transport";
import { makeMeta, StubTransport } from "./stub-transport";
import { TimelineStore } from "./timeline-store";
import { ViewClock } from "./view-clock";

/** Deterministic `Clock` double for driving `ReplayTransport`: mirrors `replay-transport.test.ts`'s own `FakeClock`. */
class FakeClock implements Clock {
  private currentUt: number;
  private pending: { atUt: number; fn: () => void; cancelled: boolean }[] = [];

  constructor(startUt = 0) {
    this.currentUt = startUt;
  }

  now(): number {
    return this.currentUt;
  }

  schedule(atUt: number, fn: () => void): () => void {
    const callback = { atUt, fn, cancelled: false };
    this.pending.push(callback);
    return () => {
      callback.cancelled = true;
    };
  }

  advanceTo(ut: number): void {
    this.currentUt = ut;
    const due = this.pending
      .filter((cb) => !cb.cancelled && cb.atUt <= ut)
      .sort((a, b) => a.atUt - b.atUt);
    this.pending = this.pending.filter((cb) => cb.cancelled || cb.atUt > ut);
    for (const cb of due) cb.fn();
  }
}

function parsed<T extends object>(raw: string): T {
  const value: unknown = JSON.parse(raw);
  if (typeof value !== "object" || value === null) {
    throw new Error(`not a JSON object: ${raw.slice(0, 64)}`);
  }
  return value as T;
}

describe("StreamRecorder", () => {
  it("begins with the newest frame held of each subscribed Topic, marked as carried, ahead of what arrives", () => {
    const transport = new StubTransport();
    const client = new TelemetryClient(transport);
    client.subscribe("trackingStation.bodies", () => {});
    client.subscribe("vessel.orbit", () => {});
    client.subscribe("flight.ended", () => {});
    // An earlier flight's ending: something that happened, and no part of the state this recording begins from.
    transport.emit("flight.ended", { flightId: "earlier" }, { validAt: 5 });
    // Sent once, long before the recording, and not again while it runs.
    transport.emit("trackingStation.bodies", { bodies: [] }, { validAt: 10 });
    transport.emit("vessel.orbit", { sma: 700_000 }, { validAt: 90 });
    transport.emit("vessel.orbit", { sma: 700_100 }, { validAt: 100 });

    const recorder = new StreamRecorder(client);
    recorder.start();
    transport.emit("vessel.orbit", { sma: 700_200 }, { validAt: 110 });
    const fixture = recorder.stop();

    const frames = fixture.frames.map((raw) =>
      parsed<{
        topic: string;
        carried?: boolean;
        meta: { validAt: number };
      }>(raw),
    );
    expect(
      frames.map((f) => [f.topic, f.meta.validAt, f.carried === true]),
    ).toEqual([
      ["trackingStation.bodies", 10, true],
      ["vessel.orbit", 100, true],
      ["vessel.orbit", 110, false],
    ]);
    expect(frames.some((f) => f.topic === "flight.ended")).toBe(false);
    expect([...(fixture.subscribedTopics ?? [])].sort()).toEqual([
      "trackingStation.bodies",
      "vessel.orbit",
    ]);
  });

  it("default is subscription-scoped: adds no subscriptions beyond whatever's already carried", () => {
    const transport = new StubTransport();
    const client = new TelemetryClient(transport);
    // Simulate a mounted widget already subscribed to one topic.
    client.subscribe("vessel.orbit", () => {});

    const recorder = new StreamRecorder(client);
    recorder.start();

    expect(transport.isSubscribed("vessel.orbit")).toBe(true);
    expect(transport.isSubscribed("vessel.flight")).toBe(false);

    transport.emit("vessel.orbit", { sma: 700_000 }, { validAt: 1 });
    // Unsubscribed topic: StubTransport.emit gates on subscription, so this is a no-op, proving the recorder itself never subscribed vessel.flight.
    transport.emit("vessel.flight", { altitudeAsl: 100 }, { validAt: 1 });

    const fixture = recorder.stop();
    expect(fixture.subscribedTopics).toEqual(["vessel.orbit"]);
    expect(fixture.frames).toHaveLength(1);

    // stop() must not disturb the pre-existing widget subscription.
    expect(transport.isSubscribed("vessel.orbit")).toBe(true);
  });

  it("recordAllTopics subscribes to every getAllKnownTopicIds entry (incl. registered bare Topics) while recording, and releases them on stop", () => {
    // A registered bare-primitive Uplink Topic must be part of the full-archive
    // sweep even though it is not a static `TOPIC_IDS` member, this synthetic
    // registration stands in for a real Uplink's bare presence-gate Topic without
    // pulling the Uplink clients into this mod-agnostic package's tests.
    const syntheticBare = "test.replay.bare";
    registerUplinkTopic(syntheticBare);
    expect(getAllKnownTopicIds()).toContain(syntheticBare);

    const transport = new StubTransport();
    const client = new TelemetryClient(transport);
    const recorder = new StreamRecorder(client, { recordAllTopics: true });

    recorder.start();
    for (const topic of getAllKnownTopicIds()) {
      expect(transport.isSubscribed(topic)).toBe(true);
    }

    recorder.stop();
    for (const topic of getAllKnownTopicIds()) {
      expect(transport.isSubscribed(topic)).toBe(false);
    }
  });

  it("captures stream-data AND event frames verbatim, in arrival order", () => {
    const transport = new StubTransport();
    const client = new TelemetryClient(transport);
    client.subscribe("vessel.orbit", () => {});

    const recorder = new StreamRecorder(client);
    recorder.start();

    transport.emit("vessel.orbit", { sma: 1 }, { validAt: 0, deliveredAt: 0 });
    const eventMessage: ServerMessage = {
      type: "event",
      topic: "vessel.orbit",
      name: "timeline-reset",
      meta: makeMeta({ validAt: 1, deliveredAt: 1 }),
    };
    transport.emitRaw(eventMessage);
    transport.emit("vessel.orbit", { sma: 2 }, { validAt: 2, deliveredAt: 2 });

    const fixture = recorder.stop();
    expect(fixture.frames).toHaveLength(3);
    const parsed = fixture.frames.map((raw) => {
      const frame: unknown = JSON.parse(raw);
      if (typeof frame !== "object" || frame === null) {
        throw new Error(`a recorded frame is not an object: ${raw}`);
      }
      return frame as ServerMessage;
    });
    expect(parsed[0].type).toBe("stream-data");
    expect(parsed[1]).toEqual(eventMessage);
    expect(parsed[2].type).toBe("stream-data");
  });

  it("frameCount/latestUt track the in-progress session", () => {
    const transport = new StubTransport();
    const client = new TelemetryClient(transport);
    client.subscribe("vessel.orbit", () => {});
    const recorder = new StreamRecorder(client);

    expect(recorder.recording).toBe(false);
    recorder.start();
    expect(recorder.recording).toBe(true);
    expect(recorder.frameCount).toBe(0);
    expect(recorder.latestUt).toBe(0);

    transport.emit("vessel.orbit", { sma: 1 }, { validAt: 10 });
    expect(recorder.frameCount).toBe(1);
    expect(recorder.latestUt).toBe(10);

    transport.emit("vessel.orbit", { sma: 2 }, { validAt: 5 }); // out of order, latestUt never regresses
    expect(recorder.frameCount).toBe(2);
    expect(recorder.latestUt).toBe(10);

    recorder.stop();
    expect(recorder.recording).toBe(false);
  });

  it("a captured fixture round-trips through ReplayTransport to the same TimelineStore state", () => {
    const transport = new StubTransport();
    const recordingClient = new TelemetryClient(transport);
    recordingClient.subscribe("vessel.orbit", () => {});

    const recorder = new StreamRecorder(recordingClient);
    recorder.start();
    transport.emit(
      "vessel.orbit",
      { sma: 700_000 },
      { validAt: 0, deliveredAt: 0 },
    );
    transport.emit(
      "vessel.orbit",
      { sma: 750_000 },
      { validAt: 5, deliveredAt: 5 },
    );
    const fixture = recorder.stop();

    const clock = new FakeClock();
    const replayTransport = new ReplayTransport(fixture, { clock });
    const replayClient = new TelemetryClient(replayTransport);
    const store = new TimelineStore(
      new ViewClock({ delaySeconds: () => 0, warpRate: () => 1 }),
    );
    replayClient.attachStore(store);
    replayClient.subscribe("vessel.orbit", () => {});

    clock.advanceTo(0);
    store.beginFrame();
    expect(
      store.sample<{ sma: Value<"m"> }>("vessel.orbit")?.payload?.sma.magnitude,
    ).toBe(700_000);

    clock.advanceTo(5);
    store.beginFrame();
    expect(
      store.sample<{ sma: Value<"m"> }>("vessel.orbit")?.payload?.sma.magnitude,
    ).toBe(750_000);
  });

  it("hands back a part and carries on recording, with no frame lost or repeated at the seam", () => {
    const transport = new StubTransport();
    const client = new TelemetryClient(transport);
    client.subscribe("vessel.orbit", () => {});
    const recorder = new StreamRecorder(client);
    recorder.start();

    transport.emit("vessel.orbit", { sma: 1 }, { validAt: 1 });
    transport.emit("vessel.orbit", { sma: 2 }, { validAt: 2 });
    expect(recorder.bufferedSize).toBeGreaterThan(0);
    const first = recorder.takePart();

    expect(recorder.recording).toBe(true);
    expect(recorder.bufferedSize).toBe(0);
    transport.emit("vessel.orbit", { sma: 3 }, { validAt: 3 });
    const second = recorder.stop();

    const smaOf = (frame: string) => {
      const parsed: { payload: { sma: { magnitude: number } } } =
        JSON.parse(frame);
      return parsed.payload.sma.magnitude;
    };
    expect(first.frames.map(smaOf)).toEqual([1, 2]);
    expect(second.frames.map(smaOf)).toEqual([3]);
    expect(first.subscribedTopics).toEqual(["vessel.orbit"]);
    expect(second.subscribedTopics).toEqual(["vessel.orbit"]);
    // The recording's own clock runs on across the seam.
    expect(recorder.latestUt).toBe(3);
  });

  it("measures what it holds by the text of its frames", () => {
    const transport = new StubTransport();
    const client = new TelemetryClient(transport);
    client.subscribe("vessel.orbit", () => {});
    const recorder = new StreamRecorder(client);
    recorder.start();

    transport.emit("vessel.orbit", { sma: 1 }, { validAt: 1 });
    transport.emit("vessel.orbit", { sma: 2 }, { validAt: 2 });

    const held = recorder.bufferedSize;
    const { frames } = recorder.stop();
    expect(held).toBe(frames.reduce((sum, frame) => sum + frame.length, 0));
  });

  it("leaves a Topic that arrives as bytes out of the state it begins with", () => {
    const transport = new StubTransport();
    const client = new TelemetryClient(transport);
    client.subscribe("bodies.texture.Kerbin", () => {});
    client.subscribe("vessel.orbit", () => {});
    transport.emitRaw({
      type: "stream-binary",
      topic: "bodies.texture.Kerbin",
      meta: makeMeta({ validAt: 10 }),
      segments: [new Uint8Array(4_000_000)],
    });
    transport.emit("vessel.orbit", { sma: 700_000 }, { validAt: 90 });

    const recorder = new StreamRecorder(client);
    recorder.start();
    // A megabyte of bytes written out as JSON is many times its own size.
    expect(recorder.bufferedSize).toBeLessThan(2_000);
    const fixture = recorder.stop();

    expect(
      fixture.frames.map((raw) => parsed<{ topic: string }>(raw).topic),
    ).toEqual(["vessel.orbit"]);
    expect(fixture.subscribedTopics).toEqual(["vessel.orbit"]);
  });

  it("states the span of each part it hands back, counting only what arrived while recording", () => {
    const transport = new StubTransport();
    const client = new TelemetryClient(transport);
    client.subscribe("vessel.orbit", () => {});
    transport.emit("vessel.orbit", { sma: 0 }, { validAt: 1, deliveredAt: 2 });
    const recorder = new StreamRecorder(client);
    recorder.start();
    expect(recorder.takePart().span).toEqual({ arrived: 0 });

    // Recorded across a four second delay: what arrives at 100 was true at 96.
    transport.emit(
      "vessel.orbit",
      { sma: 1 },
      { validAt: 96, deliveredAt: 100 },
    );
    transport.emit(
      "vessel.orbit",
      { sma: 2 },
      { validAt: 126, deliveredAt: 130 },
    );
    expect(recorder.takePart().span).toEqual({
      arrived: 2,
      firstDeliveredAt: 100,
      lastDeliveredAt: 130,
      firstValidAt: 96,
      lastValidAt: 126,
    });

    transport.emit(
      "vessel.orbit",
      { sma: 3 },
      { validAt: 156, deliveredAt: 160 },
    );
    expect(recorder.stop().span).toEqual({
      arrived: 1,
      firstDeliveredAt: 160,
      lastDeliveredAt: 160,
      firstValidAt: 156,
      lastValidAt: 156,
    });
  });
});
