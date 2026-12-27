import { describe, expect, it } from "vitest";
import { type Meta, Quality, Staleness } from "../__generated__/contract";
import type { Transport } from "../api/transport";
import { StubTransport } from "../testing/stub-transport";
import { TelemetryClient } from "./client";
import { TimelineStore } from "./timeline-store";
import { ViewClock } from "./view-clock";

/**
 * A craft lost while the recording of an earlier blackout is still being
 * handed over: the withdrawal arrives, and readings made before it keep
 * arriving afterwards, marked recorded. They are history. Whatever reads the
 * current value reads the withdrawal.
 */
const craft = "2e88f8dc-113d-407a-8479-155c73f476e9";
const lostAt = 1000;
const heardAt = 1240;

function meta(
  validAt: number,
  deliveredAt: number,
  staleness: Staleness,
): Meta {
  return {
    source: `vessel:${craft}`,
    validAt,
    seq: 0,
    deliveredAt,
    vantage: "ground:ksc",
    quality: Quality.OnRails,
    active: true,
    staleness,
    timelineEpoch: 0,
  };
}

const flight = (validAt: number) => ({
  altitudeAsl: validAt,
  meta: { source: `vessel:${craft}` },
});

describe("a recorded reading that arrives after its craft's withdrawal", () => {
  function store() {
    let wall = 0;
    const clock = new ViewClock({
      nowWall: () => wall,
      warpRate: () => 1,
      delaySeconds: () => 0,
    });
    const timeline = new TimelineStore(clock);
    const ingest = (
      payload: unknown,
      validAt: number,
      deliveredAt: number,
      staleness = Staleness.Fresh,
    ) => {
      wall = deliveredAt * 1000;
      timeline.ingest("vessel.flight", {
        validAt,
        payload,
        meta: meta(validAt, deliveredAt, staleness),
        epoch: 0,
      });
    };
    const reading = () =>
      timeline.sampleReading("vessel.flight", timeline.beginFrame());
    return { ingest, reading };
  }

  it("leaves a screen that was open all along reading no craft", () => {
    const { ingest, reading } = store();
    ingest(flight(lostAt - 1), lostAt - 1, heardAt - 1);
    ingest(null, lostAt, heardAt);
    ingest(flight(lostAt - 300), lostAt - 300, heardAt, Staleness.Recorded);
    ingest(
      flight(lostAt - 250),
      lostAt - 250,
      heardAt + 30,
      Staleness.Recorded,
    );

    expect(reading().state).toBe("absent");
  });

  it("leaves a screen opened after the loss was heard reading no craft", () => {
    const { ingest, reading } = store();
    ingest(null, lostAt, heardAt + 5);
    ingest(flight(lostAt - 300), lostAt - 300, heardAt + 5, Staleness.Recorded);
    ingest(
      flight(lostAt - 250),
      lostAt - 250,
      heardAt + 30,
      Staleness.Recorded,
    );

    expect(reading().state).toBe("absent");
  });

  it("never becomes the latest value of a client that had the craft's readings", () => {
    const transport = new StubTransport();
    const client = new TelemetryClient(transport);
    const seen: unknown[] = [];
    client.subscribe("vessel.flight", (payload) => seen.push(payload));
    const vantage = "ground:ksc";
    transport.emit("vessel.flight", flight(lostAt - 1), {
      validAt: lostAt - 1,
      vantage,
    });
    transport.emit("vessel.flight", null, { validAt: lostAt, vantage });
    transport.emit("vessel.flight", flight(lostAt - 300), {
      validAt: lostAt - 300,
      vantage,
      staleness: Staleness.Recorded,
    });

    expect(seen).toHaveLength(2);
    expect(client.getValue("vessel.flight")).toBeNull();
  });

  it("never becomes the latest value of a client that connected after the loss was heard", () => {
    const transport = new StubTransport();
    const client = new TelemetryClient(transport);
    client.subscribe("vessel.flight", () => {});
    const vantage = "ground:ksc";
    transport.emit("vessel.flight", null, { validAt: lostAt, vantage });
    transport.emit("vessel.flight", flight(lostAt - 300), {
      validAt: lostAt - 300,
      vantage,
      staleness: Staleness.Recorded,
    });

    expect(client.getValue("vessel.flight")).toBeNull();
  });

  it("never becomes the latest value of a joined station fed the main screen's history", () => {
    /** Delivers what it is sent as a relay's replay of the past. */
    class RelayTransport extends StubTransport {
      override onMessage(listener: Parameters<Transport["onMessage"]>[0]) {
        return super.onMessage((message) =>
          listener(message, { replayed: true }),
        );
      }
    }
    const transport = new RelayTransport();
    const client = new TelemetryClient(transport);
    client.subscribe("vessel.flight", () => {});
    const vantage = "ground:ksc";
    transport.emit("vessel.flight", null, { validAt: lostAt, vantage });
    transport.emit("vessel.flight", flight(lostAt - 300), {
      validAt: lostAt - 300,
      vantage,
      staleness: Staleness.Recorded,
    });

    expect(client.getValue("vessel.flight")).toBeNull();
  });

  it("lets through the recording of the next craft, made before the withdrawal of the one before it", () => {
    const transport = new StubTransport();
    const client = new TelemetryClient(transport);
    client.subscribe("vessel.flight", () => {});
    const vantage = "ground:ksc";
    const next = "7d1c5a0e-0000-4000-8000-000000000001";
    const ofNext = {
      altitudeAsl: 5,
      meta: { source: `vessel:${next}` },
    };
    transport.emit("vessel.flight", flight(lostAt - 1), {
      validAt: lostAt - 1,
      vantage,
    });
    transport.emit("vessel.flight", null, { validAt: lostAt, vantage });
    transport.emit("vessel.flight", ofNext, {
      validAt: lostAt - 300,
      vantage,
      source: `vessel:${next}`,
      staleness: Staleness.Recorded,
    });

    expect(client.getValue("vessel.flight")).toMatchObject({
      meta: { source: `vessel:${next}` },
    });
  });
});
