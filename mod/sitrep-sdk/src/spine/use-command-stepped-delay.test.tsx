// @vitest-environment jsdom

import { describe, expect, it } from "vitest";
import type { Transport, TransportStatus } from "../api/transport";
import type { ClientMessage, ServerMessage } from "../envelope";
import { act, render } from "../testing";
import { makeMeta } from "../testing/stub-transport";
import { value } from "../unit-system/value";
import { TelemetryClient } from "./client";
import { TelemetryProvider } from "./context";
import { type UseCommandResult, useCommand } from "./use-command";

const COMMAND = "vessel.control.setThrottle";

class PushTransport implements Transport {
  status: TransportStatus = "connected";
  private readonly listeners = new Set<(m: ServerMessage) => void>();
  send(_message: ClientMessage) {}
  onMessage(listener: (m: ServerMessage) => void) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
  onStatusChange() {
    return () => {};
  }
  deliver(topic: string, payload: unknown) {
    const message = { type: "stream-data", topic, payload, meta: makeMeta() };
    for (const listener of this.listeners) listener(message as ServerMessage);
  }
}

const delayOf = (seconds: number) => ({
  oneWaySeconds: value("s", seconds),
  source: 1,
});

function mount() {
  const transport = new PushTransport();
  const client = new TelemetryClient(transport);
  const seen = {
    renders: 0,
    handle: undefined as UseCommandResult | undefined,
  };
  function Control() {
    seen.renders++;
    seen.handle = useCommand(COMMAND, { rail: false }) as UseCommandResult;
    return null;
  }
  render(
    <TelemetryProvider client={client}>
      <Control />
    </TelemetryProvider>,
  );
  const deliver = (topic: string, payload: unknown) =>
    act(() => transport.deliver(topic, payload));
  deliver("system.uplink.delays", { activeVessel: [COMMAND], elsewhere: [] });
  /** Lets the frame the provider schedules after a sample be drawn while the test still holds the tree. */
  const drawFrame = () =>
    act(
      () =>
        new Promise<void>((resolve) => requestAnimationFrame(() => resolve())),
    );
  return { seen, deliver, drawFrame };
}

describe("a command handle while the delay to the craft moves", () => {
  it("is handed back again only when the delay has moved by a millisecond", async () => {
    const { seen, deliver, drawFrame } = mount();
    deliver("comms.delay", delayOf(4.0001));
    expect(seen.handle?.effectiveDelaySeconds).toBe(4.0001);
    const settled = seen.renders;

    deliver("comms.delay", delayOf(4.00012));
    deliver("comms.delay", delayOf(4.00018));
    expect(seen.renders).toBe(settled);
    expect(seen.handle?.effectiveDelaySeconds).toBe(4.0001);

    deliver("comms.delay", delayOf(4.0021));
    expect(seen.renders).toBeGreaterThan(settled);
    expect(seen.handle?.effectiveDelaySeconds).toBe(4.0021);
    await drawFrame();
  });

  it("is not handed back again for a route whose times only follow the clock", async () => {
    const { seen, deliver, drawFrame } = mount();
    const route = (sentUt: number) => ({
      routes: [
        {
          from: "ground:Kerbal Space Center",
          to: "vessel:abc",
          sentUt,
          arrivalUt: sentUt + 4.0001,
          live: true,
          holds: [],
        },
      ],
    });
    deliver("comms.route", route(1_000_000));
    expect(seen.handle?.sendStatus?.sends).toBe("now");
    const settled = seen.renders;

    deliver("comms.route", route(1_000_001));
    deliver("comms.route", route(1_000_002));
    expect(seen.renders).toBe(settled);

    deliver("comms.route", {
      routes: [{ ...route(1_000_003).routes[0], arrivalUt: undefined }],
    });
    expect(seen.handle?.sendStatus?.arrival).toBe("likely-lost");
    await drawFrame();
  });
});
