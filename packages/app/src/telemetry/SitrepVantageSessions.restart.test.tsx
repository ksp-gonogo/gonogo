import {
  TelemetryClient,
  TimelineStore,
  type Transport,
  type TransportStatus,
  ViewClock,
} from "@ksp-gonogo/sitrep-client";
import type {
  ClientMessage,
  ServerMessage,
  StreamData,
} from "@ksp-gonogo/sitrep-sdk";
import { makeMeta } from "@ksp-gonogo/sitrep-sdk/testing";
import { render } from "@ksp-gonogo/test-utils";
import { describe, expect, it } from "vitest";
import type { PeerMessage } from "../peer/protocol";
import {
  type OpenVantageSession,
  SitrepVantageSessions,
  type VantageSessionHost,
} from "./SitrepVantageSessions";

const CRAFT = "vessel:abc-123";

function frame(
  topic: string,
  epoch: number,
  ut: number,
  payload: unknown = { altitudeAsl: ut },
): StreamData<unknown> {
  return {
    type: "stream-data",
    topic,
    payload,
    meta: makeMeta({
      timelineEpoch: epoch,
      validAt: ut,
      deliveredAt: ut,
      seq: ut,
    }),
  };
}

const hello = (bootId: string): ServerMessage => ({
  type: "hello",
  bootId,
  timelineEpoch: 0,
  contractMajor: 1,
  contractMinor: 0,
});

/** The host's session for a pilot at the craft's own vantage, fed by hand as its socket would feed it. */
function mountSession() {
  let feed: ((m: ServerMessage) => void) | undefined;
  let connection: ((connected: boolean) => void) | undefined;
  const openSession: OpenVantageSession = () => ({
    subscribe: () => () => {},
    requestRate: () => () => {},
    onRawMessage: (cb) => {
      feed = cb;
      return () => {
        feed = undefined;
      };
    },
    onConnectionChange: (cb) => {
      connection = cb;
      cb(false);
      return () => {
        connection = undefined;
      };
    },
    dispose: () => {},
  });
  let sink: { cachedFrames(topic: string): PeerMessage[] } | undefined;
  let announce: ((v: readonly string[]) => void) | undefined;
  const host: VantageSessionHost = {
    onRequestedVantagesChanged: (cb) => {
      announce = cb;
      cb([]);
      return () => {};
    },
    attachSitrepSinkFor: (_vantage, attached) => {
      sink = attached;
      return () => {};
    },
    broadcastToVantage: () => {},
  };
  const view = render(
    <SitrepVantageSessions peerHost={host} openSession={openSession} />,
  );
  announce?.([CRAFT]);
  return {
    view,
    feed: (message: ServerMessage) => feed?.(message),
    /** The session's socket opens and the game greets it. */
    connect: (bootId: string) => {
      connection?.(true);
      feed?.(hello(bootId));
    },
    drop: () => connection?.(false),
    answer: (topic: string) =>
      (sink?.cachedFrames(topic) ?? []).flatMap((cached) =>
        cached.type === "sitrep-frame" ? [cached.message] : [],
      ),
  };
}

/** A game three loads in, so on timeline epoch 3, as the session has heard it. */
function mountAFlight() {
  const session = mountSession();
  session.connect("first-run");
  session.feed(frame("vessel.flight", 3, 5000, { altitudeAsl: 70_000 }));
  return session;
}

/** The pilot's link to the host: what the host sends is delivered, replays marked as such. */
class Link implements Transport {
  status: TransportStatus = "connected";
  private readonly listeners = new Set<
    (m: ServerMessage, d?: { replayed: boolean }) => void
  >();
  send(_message: ClientMessage) {}
  onMessage(listener: (m: ServerMessage, d?: { replayed: boolean }) => void) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
  onStatusChange() {
    return () => {};
  }
  deliver(message: ServerMessage, replayed: boolean) {
    for (const l of this.listeners) {
      l(structuredClone(message), { replayed });
    }
  }
}

describe("SitrepVantageSessions: the game is restarted under a session", () => {
  it("answers a subscribe with the Topic's last frame while the game runs", () => {
    const session = mountAFlight();
    expect(session.answer("vessel.flight")).toHaveLength(1);
    session.view.unmount();
  });

  it("answers nothing between the session's stream dropping and the game's next greeting", () => {
    const session = mountAFlight();
    session.drop();
    expect(session.answer("vessel.flight")).toEqual([]);
    session.view.unmount();
  });

  it("answers from the cache again once the same game greets the session", () => {
    const session = mountAFlight();
    session.drop();
    session.connect("first-run");
    expect(session.answer("vessel.flight")).toHaveLength(1);
    session.view.unmount();
  });

  it("answers nothing of the game that ended once a new one greets the session", () => {
    const session = mountAFlight();
    session.drop();
    session.connect("second-run");
    expect(session.answer("vessel.flight")).toEqual([]);
    session.feed(frame("vessel.flight", 0, 100));
    expect(session.answer("vessel.flight")).toEqual([
      frame("vessel.flight", 0, 100),
    ]);
    session.view.unmount();
  });

  it("answers nothing for a Topic not heard since a load, whose frame is of the timeline before it", () => {
    const session = mountAFlight();
    session.feed(frame("vessel.orbit", 4, 4000));
    expect(session.answer("vessel.flight")).toEqual([]);
    expect(session.answer("vessel.orbit")).toHaveLength(1);
    session.view.unmount();
  });

  it("leaves a pilot who starts over on the host's word reading the new game", () => {
    const session = mountAFlight();
    /* The game ends, which drops the session's stream. The host's own screen hears the new game first and tells the pilot to start over; the pilot subscribes again before the session's stream is back. */
    session.drop();
    const answered = session.answer("vessel.flight");
    session.connect("second-run");

    let wall = 0;
    const store = new TimelineStore(
      new ViewClock({
        nowWall: () => wall,
        warpRate: () => 1,
        delaySeconds: () => 0,
      }),
    );
    const link = new Link();
    const pilot = new TelemetryClient(link);
    pilot.attachStore(store);
    pilot.subscribe("vessel.flight", () => {});
    for (const cached of answered) link.deliver(cached, true);
    const seen: string[] = [];
    for (let ut = 100; ut <= 130; ut += 1) {
      wall += 1000;
      const relayed = frame("vessel.flight", 0, ut);
      session.feed(relayed);
      link.deliver(relayed, false);
      store.beginFrame();
      const reading = store.sampleReading<{ altitudeAsl: number }>(
        "vessel.flight",
        store.currentFrame(),
      );
      seen.push(
        reading.state === "observed" || reading.state === "held"
          ? String(Number(reading.value.altitudeAsl))
          : reading.state,
      );
    }
    expect(seen[2]).toBe("102");
    expect(seen[30]).toBe("130");
    session.view.unmount();
  });
});
