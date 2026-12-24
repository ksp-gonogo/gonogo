import { describe, expect, it } from "vitest";
import type { Transport } from "../api/transport";
import { StubTransport } from "../testing/stub-transport";
import { TelemetryClient } from "./client";

/**
 * A late sample never becomes a topic's latest value. Under routed delivery a
 * span can arrive behind data already shown, and its older `comms.delay`
 * taken as current would pull the view clock back and freeze every delayed
 * readout. The timelines still receive it, in order.
 */
describe("TelemetryClient's latest value never goes backwards", () => {
  function harness() {
    const transport = new StubTransport();
    const client = new TelemetryClient(transport);
    const seen: unknown[] = [];
    client.subscribe("comms.delay", (payload) => seen.push(payload));
    return { transport, client, seen };
  }

  it("keeps the newer value when an older sample arrives after it", () => {
    const { transport, client, seen } = harness();
    transport.emit(
      "comms.delay",
      { marker: "new" },
      { validAt: 20, vantage: "ground:ksc" },
    );
    transport.emit(
      "comms.delay",
      { marker: "old" },
      { validAt: 5, vantage: "ground:ksc" },
    );

    expect(seen).toHaveLength(1);
    expect(client.getValue("comms.delay")).toMatchObject({ marker: "new" });
  });

  it("takes a sample at the same instant", () => {
    const { transport, client } = harness();
    transport.emit(
      "comms.delay",
      { marker: "a" },
      { validAt: 20, vantage: "ground:ksc" },
    );
    transport.emit(
      "comms.delay",
      { marker: "b" },
      { validAt: 20, vantage: "ground:ksc" },
    );

    expect(client.getValue("comms.delay")).toMatchObject({ marker: "b" });
  });

  it("starts afresh on a new timeline epoch, where an earlier instant is the newest", () => {
    const { transport, client } = harness();
    transport.emit(
      "comms.delay",
      { marker: "before" },
      { validAt: 20, timelineEpoch: 0, vantage: "ground:ksc" },
    );
    transport.emit(
      "comms.delay",
      { marker: "after" },
      { validAt: 5, timelineEpoch: 1, vantage: "ground:ksc" },
    );

    expect(client.getValue("comms.delay")).toMatchObject({ marker: "after" });
  });

  it("starts afresh on a new vantage, which may know only an earlier instant", () => {
    const { transport, client } = harness();
    transport.emit(
      "comms.delay",
      { marker: "near" },
      { validAt: 20, vantage: "ground:ksc" },
    );
    transport.emit(
      "comms.delay",
      { marker: "far" },
      { validAt: 5, vantage: "vessel:far-centre" },
    );

    expect(client.getValue("comms.delay")).toMatchObject({ marker: "far" });
  });

  it("an LOS revealed after the AOS that followed it never replaces the AOS", () => {
    const transport = new StubTransport();
    const client = new TelemetryClient(transport);
    client.subscribe("comms.link", () => {});
    transport.emit(
      "comms.link",
      { connected: true },
      { validAt: 105, vantage: "ground:ksc" },
    );
    transport.emit(
      "comms.link",
      { connected: false },
      { validAt: 100, vantage: "ground:ksc" },
    );

    expect(client.getValue("comms.link")).toMatchObject({ connected: true });
  });

  it("a connectivity frame interleaved from an outage never shows over the live one", () => {
    const transport = new StubTransport();
    const client = new TelemetryClient(transport);
    const seen: unknown[] = [];
    client.subscribe("comms.connectivity", (payload) => seen.push(payload));
    const vantage = "ground:Kerbin: KSC";
    for (let i = 0; i < 3; i++) {
      transport.emit(
        "comms.connectivity",
        { connected: true },
        { validAt: 694 + i, vantage },
      );
      transport.emit(
        "comms.connectivity",
        { connected: false },
        { validAt: 683 + i, vantage },
      );
    }

    expect(seen).toEqual([
      { connected: true },
      { connected: true },
      { connected: true },
    ]);
    expect(client.getValue("comms.connectivity")).toMatchObject({
      connected: true,
    });
  });
});

/**
 * After a switch the readings of the new craft arrive under its own signal
 * delay, so its newest can be of an earlier instant than the last one shown
 * for the craft left behind.
 */
describe("TelemetryClient's latest value after a switch of craft", () => {
  const vantage = "ground:ksc";
  const flightOf = (craft: string, altitudeAsl: number) => ({
    altitudeAsl,
    meta: { source: `vessel:${craft}` },
  });

  /** Delivers what it is sent as a relay's replay of the past while `replaying`. */
  class RelayTransport extends StubTransport {
    replaying = false;

    override onMessage(listener: Parameters<Transport["onMessage"]>[0]) {
      return super.onMessage((message) =>
        listener(message, { replayed: this.replaying }),
      );
    }
  }

  function harness(topic: string) {
    const transport = new RelayTransport();
    const client = new TelemetryClient(transport);
    const seen: unknown[] = [];
    client.subscribe(topic, (payload) => seen.push(payload));
    return { transport, client, seen };
  }

  it("takes the new craft's newest reading, though it is of an earlier instant", () => {
    const { transport, client, seen } = harness("vessel.flight");
    transport.emit("vessel.flight", flightOf("a", 1), {
      validAt: 990,
      vantage,
    });
    transport.emit("vessel.flight", flightOf("b", 2), {
      validAt: 760,
      vantage,
    });

    expect(seen).toHaveLength(2);
    expect(client.getValue("vessel.flight")).toMatchObject({
      meta: { source: "vessel:b" },
    });
  });

  it("keeps the new craft's newest while its older readings follow", () => {
    const { transport, seen } = harness("vessel.flight");
    for (const [craft, validAt] of [
      ["a", 990],
      ["b", 760],
      ["b", 600],
      ["b", 607],
    ] as const) {
      transport.emit("vessel.flight", flightOf(craft, validAt), {
        validAt,
        vantage,
      });
    }

    expect(seen).toMatchObject([
      { altitudeAsl: { magnitude: 990 } },
      { altitudeAsl: { magnitude: 760 } },
    ]);
  });

  it("knows a craft by the node that delivered the reading, where the payload names none", () => {
    const { transport, client } = harness("dv.summary");
    transport.emit(
      "dv.summary",
      { marker: "a" },
      { validAt: 990, vantage, source: "system" },
    );
    transport.emit(
      "dv.summary",
      { marker: "b" },
      { validAt: 760, vantage, source: "fleet.b" },
    );

    expect(client.getValue("dv.summary")).toMatchObject({ marker: "b" });
  });

  it("keeps a withdrawn value withdrawn when an older reading of the same craft follows", () => {
    const { transport, client } = harness("vessel.flight");
    transport.emit("vessel.flight", flightOf("a", 1), {
      validAt: 980,
      vantage,
    });
    transport.emit("vessel.flight", null, { validAt: 990, vantage });
    transport.emit("vessel.flight", flightOf("a", 2), {
      validAt: 985,
      vantage,
    });

    expect(client.getValue("vessel.flight")).toBeNull();
  });

  it("does not go back to the craft left behind for a reading replayed from the past", () => {
    const { transport, client } = harness("vessel.flight");
    transport.emit("vessel.flight", flightOf("b", 2), {
      validAt: 1000,
      vantage,
    });
    transport.replaying = true;
    transport.emit("vessel.flight", flightOf("a", 1), {
      validAt: 990,
      vantage,
    });

    expect(client.getValue("vessel.flight")).toMatchObject({
      meta: { source: "vessel:b" },
    });
  });
});
