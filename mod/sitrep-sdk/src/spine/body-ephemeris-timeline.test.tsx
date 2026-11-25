// @vitest-environment jsdom

import { afterEach, describe, expect, it } from "vitest";
import type { Transport, TransportStatus } from "../api/transport";
import type { ClientMessage, ServerMessage } from "../envelope";
import { act, render } from "../testing";
import { makeMeta } from "../testing/stub-transport";
import { stockBodies } from "./__fixtures__/stock-catalogue";
import {
  BODY_EPHEMERIS,
  type BodyEphemerisDemand,
  ephemerisGrid,
} from "./body-ephemeris";
import { parentOf } from "./catalogue-elements";
import { deriveCelestialFacts } from "./celestial-facts";
import { TelemetryClient } from "./client";
import { TelemetryProvider } from "./context";

class DeliveringTransport implements Transport {
  status: TransportStatus = "connected";
  private readonly messages = new Set<(m: ServerMessage) => void>();

  send(_message: ClientMessage) {}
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
}

const hello = (timelineEpoch: number): ServerMessage => ({
  type: "hello",
  bootId: "boot-a",
  timelineEpoch,
  contractMajor: 1,
  contractMinor: 0,
});

const flush = () => new Promise<void>((resolve) => queueMicrotask(resolve));

const UT = 315_000;

describe("the ephemeris on a new timeline", () => {
  let release: (() => void) | undefined;
  afterEach(() => {
    release?.();
    BODY_EPHEMERIS.clear();
  });

  it("asks again for a body the provider refused before the load", async () => {
    const facts = deriveCelestialFacts(stockBodies());
    const body = facts.bodies.find((b) => b.name === "Mun");
    if (!body) throw new Error("no Mun");
    const parent = parentOf(facts, body);
    if (!parent) throw new Error("the Mun has no parent");

    const asked: BodyEphemerisDemand[] = [];
    release = BODY_EPHEMERIS.setSource({
      ask: (demands) => asked.push(...demands),
    });
    const transport = new DeliveringTransport();
    render(
      <TelemetryProvider client={new TelemetryClient(transport)}>
        <span />
      </TelemetryProvider>,
    );
    act(() => transport.deliver(hello(0)));

    BODY_EPHEMERIS.read(body, parent, UT);
    await flush();
    BODY_EPHEMERIS.refuse(
      asked[0],
      ephemerisGrid(body, parent, UT),
      "No.",
      null,
    );
    BODY_EPHEMERIS.read(body, parent, UT);
    await flush();
    expect(asked).toHaveLength(1);

    act(() =>
      transport.deliver({
        type: "event",
        topic: "vessel.flight",
        name: "timeline-reset",
        meta: makeMeta({ timelineEpoch: 1 }),
      }),
    );
    BODY_EPHEMERIS.read(body, parent, UT);
    await flush();
    expect(asked).toHaveLength(2);
    await act(async () => {});
  });
});
