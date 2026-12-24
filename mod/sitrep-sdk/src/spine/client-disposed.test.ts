import { describe, expect, it } from "vitest";
import { StubTransport } from "../testing";
import { TelemetryClient } from "./client";

/** Everything put on the wire, in order. */
function recording() {
  const transport = new StubTransport();
  const sent: string[] = [];
  const send = transport.send.bind(transport);
  transport.send = (message) => {
    sent.push(message.type);
    send(message);
  };
  return { transport, sent };
}

describe("a disposed client whose transport the next client is using", () => {
  it("never releases a topic the next client holds", () => {
    const transport = new StubTransport();
    const old = new TelemetryClient(transport);
    old.dispose();
    const releaseLate = old.subscribe("comms.delay", () => {});
    const next = new TelemetryClient(transport);
    next.subscribe("comms.delay", () => {});

    releaseLate();

    expect(transport.isSubscribed("comms.delay")).toBe(true);
  });

  it("asks for nothing, so nothing is left subscribed with nobody to read it", () => {
    const transport = new StubTransport();
    const old = new TelemetryClient(transport);
    old.dispose();
    old.subscribe("comms.delay", () => {});
    old.requestRate("vessel.flight", "fast");
    expect(transport.isSubscribed("comms.delay")).toBe(false);
    expect(transport.isSubscribed("system.dataRates")).toBe(false);
  });

  it("puts nothing on the wire, whatever it is asked for", async () => {
    const { transport, sent } = recording();
    const old = new TelemetryClient(transport);
    old.dispose();
    sent.length = 0;

    old.subscribe("vessel.flight", () => {})();
    old.requestRate("vessel.flight", "fast")();
    old.capRate("fast", 5);
    old.setVantage("ground:ksc");
    const { result } = old.dispatch("vessel.control.setThrottle", {});
    const group = old.dispatchGroup([{ command: "vessel.staging.next" }]);

    await expect(result).rejects.toThrow("disposed");
    await expect(group.members[0].result).rejects.toThrow("disposed");
    expect(sent).toEqual([]);
  });

  it("withdraws the rate cap it asked for as it goes", () => {
    const { transport, sent } = recording();
    const old = new TelemetryClient(transport);
    old.capRate("fast", 5);
    sent.length = 0;
    old.dispose();
    expect(sent).toEqual(["cap-rate"]);
  });
});
