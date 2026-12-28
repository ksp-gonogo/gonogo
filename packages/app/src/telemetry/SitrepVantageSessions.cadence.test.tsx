import {
  TelemetryClient,
  TimelineStore,
  type Transport,
  type TransportStatus,
  ViewClock,
} from "@ksp-gonogo/sitrep-client";
import type { ClientMessage, ServerMessage } from "@ksp-gonogo/sitrep-sdk";
import { makeMeta } from "@ksp-gonogo/sitrep-sdk/testing";
import { render } from "@ksp-gonogo/test-utils";
import { describe, expect, it } from "vitest";
import { PeerClientService } from "../peer/PeerClientService";
import { PeerHostService } from "../peer/PeerHostService";
import type { PeerMessage } from "../peer/protocol";
import type { StationLink } from "../peer/stationLink";
import { PeerTransport } from "./PeerTransport";
import { SitrepVantageSessions } from "./SitrepVantageSessions";

/** Sent when it changes, and repeated every {@link KEYFRAME} seconds besides. */
const QUIET = "vessel.comms";
/** Sent every second, so a screen's clock keeps moving. */
const PACER = "vessel.flight";
const KEYFRAME = 30;
const START = 1000;

/** The game's end of one connection: it answers a subscribe as the mod does and sends a Topic only while it is subscribed. */
class Game implements Transport {
  status: TransportStatus = "connected";
  keyframe: number | undefined = KEYFRAME;
  readonly held = new Set<string>();
  private readonly listeners = new Set<(m: ServerMessage) => void>();
  private readonly statusListeners = new Set<(s: TransportStatus) => void>();
  private seq = 0;

  send(message: ClientMessage) {
    if (message.type === "subscribe") {
      this.held.add(message.topic);
      this.ack(message.topic);
    }
    if (message.type === "unsubscribe") this.held.delete(message.topic);
  }
  onMessage(listener: (m: ServerMessage) => void) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
  onStatusChange(listener: (s: TransportStatus) => void) {
    this.statusListeners.add(listener);
    return () => this.statusListeners.delete(listener);
  }
  deliver(message: ServerMessage) {
    for (const l of this.listeners) l(structuredClone(message));
  }
  greet(bootId: string) {
    this.deliver({
      type: "hello",
      bootId,
      timelineEpoch: 0,
      contractMajor: 1,
      contractMinor: 0,
    });
  }
  say(topic: string, ut: number) {
    if (!this.held.has(topic)) return;
    this.deliver({
      type: "stream-data",
      topic,
      payload: { ut },
      meta: makeMeta({ validAt: ut, deliveredAt: ut, seq: ++this.seq }),
    });
  }
  ack(topic: string) {
    this.deliver({
      type: "event",
      topic,
      name: "subscribed",
      meta: makeMeta({}),
      ...(this.keyframe === undefined
        ? {}
        : { keyframeIntervalUt: this.keyframe }),
    });
  }
  private setStatus(status: TransportStatus) {
    this.status = status;
    for (const l of this.statusListeners) l(status);
  }
  drop() {
    this.setStatus("disconnected");
  }
  /** The connection opens again: the greeting goes first, then the answers to the subscribes sent once more. */
  reconnect(bootId: string) {
    this.setStatus("connected");
    this.greet(bootId);
    for (const topic of this.held) this.ack(topic);
  }
}

interface Screen {
  client: TelemetryClient;
  store: TimelineStore;
}

function screenOver(transport: Transport, now: () => number): Screen {
  const client = new TelemetryClient(transport);
  const store = new TimelineStore(
    new ViewClock({
      nowWall: now,
      warpRate: () => 1,
      delaySeconds: () => 0,
    }),
  );
  client.attachStore(store);
  client.subscribe(PACER, () => {});
  return { client, store };
}

function statusOf(screen: Screen, topic = QUIET) {
  screen.store.beginFrame();
  return screen.store.sampleStatus(topic);
}

/**
 * A host with a session at the active craft, the pilots joined to it, and a
 * main screen with its own connection to the same game to compare them with.
 * The host's relay, the session and the pilots' links are the app's own.
 */
function flight() {
  let ut = START;
  const now = () => ut - START;
  const host = new PeerHostService();
  host.layerNow = () => 0;
  host.layerPause = async () => {};
  const game = new Game();
  const view = render(
    <SitrepVantageSessions
      peerHost={host}
      openSession={() => {
        const client = new TelemetryClient(game);
        return {
          subscribe: (topic, cb) => client.subscribe(topic, cb),
          requestRate: () => () => {},
          onRawMessage: (cb) => client.onRawMessage(cb),
          onConnectionChange: (cb) => client.onConnectionChange(cb),
          dispose: () => client.dispose(),
        };
      }}
    />,
  );
  const mainGame = new Game();
  const main = screenOver(mainGame, now);
  main.client.subscribe(QUIET, () => {});

  const join = (name: string) => {
    const pilot = new PeerClientService({ seat: "pilot", fliesOwnRun: true });
    const heard: ServerMessage[] = [];
    const toPilot: StationLink = {
      peer: name,
      open: true,
      close: () => {},
      on: () => undefined,
      send: (message: PeerMessage) => {
        if (message.type === "sitrep-frame") heard.push(message.message);
        // biome-ignore lint/complexity/useLiteralKeys: the station's intake is private, and a string key is how a test reaches it
        pilot["handleMessage"](message);
      },
    };
    const toHost: StationLink = {
      peer: "gonogo-host",
      open: true,
      close: () => {},
      on: () => undefined,
      // biome-ignore lint/complexity/useLiteralKeys: the host's intake is private, and a string key is how a test reaches it
      send: (message: PeerMessage) => host["handleIncoming"](message, toPilot),
    };
    // biome-ignore lint/complexity/useLiteralKeys: the host's connections are private, and a string key is how a test reaches them
    host["connections"].add(toPilot);
    // biome-ignore lint/complexity/useLiteralKeys: the station's link is private, and a string key is how a test reaches it
    pilot["conn"] = toHost;
    // biome-ignore lint/complexity/useLiteralKeys: the station's status is private, and a string key is how a test reaches it
    pilot["connStatus"] = "connected";
    toPilot.send({ type: "station-approval", state: "approved" });
    const screen = screenOver(new PeerTransport(pilot), now);
    screen.client.followActiveCraft();
    return {
      ...screen,
      heard,
      read: () => screen.client.subscribe(QUIET, () => {}),
      /** The keyframe intervals this screen has been told for the quiet Topic, in order. */
      told: () =>
        heard.flatMap((m) =>
          m.type === "event" && m.topic === QUIET && m.name === "subscribed"
            ? [m.keyframeIntervalUt]
            : [],
        ),
    };
  };

  /** Fly to `end`, the quiet Topic sent at each of `sends`, calling `each` once a second. */
  const fly = (
    end: number,
    sends: readonly number[],
    each: (ut: number) => void = () => {},
  ) => {
    while (ut < end) {
      ut += 1;
      for (const g of [game, mainGame]) {
        g.say(PACER, ut);
        if (sends.includes(ut)) g.say(QUIET, ut);
      }
      each(ut);
    }
  };
  return { view, game, join, fly, main };
}

/** Four quick sends, as when a craft's control or signal changes several times in a row. */
const BURST = [START + 1, START + 2, START + 3, START + 4];
const BURST_END = START + 4;

describe("a pilot joined through a host's session at the craft, reading a Topic sent only when it changes", () => {
  it("keeps it live between its keyframes after a quick burst", () => {
    const f = flight();
    const pilot = f.join("pilot");
    pilot.read();
    const seen = new Set<string>();
    f.fly(
      BURST_END + 3 * KEYFRAME,
      [...BURST, ...[1, 2, 3].map((n) => BURST_END + n * KEYFRAME)],
      () => seen.add(statusOf(pilot)),
    );
    expect([...seen]).toEqual(["live"]);
    f.view.unmount();
  });

  it("tells a screen that joins later how often it is repeated", () => {
    const f = flight();
    f.join("pilot").read();
    f.fly(START + 1, BURST);
    const late = f.join("late");
    late.read();
    expect(late.told()).toEqual([KEYFRAME]);
    const seen = new Set<string>();
    f.fly(BURST_END + KEYFRAME, [...BURST, BURST_END + KEYFRAME], () =>
      seen.add(statusOf(late)),
    );
    expect([...seen]).toEqual(["live"]);
    f.view.unmount();
  });

  it("calls it held when it does go silent, at the moment a main screen does", () => {
    const f = flight();
    const pilot = f.join("pilot");
    pilot.read();
    const turned: Record<string, number> = {};
    f.fly(BURST_END + 4 * KEYFRAME, BURST, (ut) => {
      if (statusOf(pilot) === "held") turned.pilot ??= ut;
      if (statusOf(f.main) === "held") turned.main ??= ut;
    });
    expect(turned.main).toBeGreaterThan(BURST_END + KEYFRAME);
    expect(turned.pilot).toBe(turned.main);
    f.view.unmount();
  });

  it("takes the interval of the newest subscribe, for the screen that asked and for the next to join", () => {
    const f = flight();
    const pilot = f.join("pilot");
    const stop = pilot.read();
    f.fly(BURST_END, BURST);
    stop();
    expect(f.game.held.has(QUIET)).toBe(false);

    f.game.keyframe = 2 * KEYFRAME;
    pilot.read();
    expect(pilot.told().at(-1)).toBe(2 * KEYFRAME);
    const late = f.join("late");
    late.read();
    expect(late.told()).toEqual([2 * KEYFRAME]);
    f.view.unmount();
  });

  it("sends the interval of a Topic to no screen that does not read it", () => {
    const f = flight();
    const reader = f.join("reader");
    const other = f.join("other");
    reader.read();
    f.game.greet("first-run");
    f.game.drop();
    f.game.reconnect("first-run");
    expect(reader.told().length).toBeGreaterThan(1);
    expect(other.told()).toEqual([]);

    expect(f.join("late").told()).toEqual([]);
    f.view.unmount();
  });

  it("forgets the interval of a game that ended once the session reaches the next", () => {
    const f = flight();
    const pilot = f.join("pilot");
    f.game.greet("first-run");
    const stop = pilot.read();
    f.fly(BURST_END, BURST);

    f.game.drop();
    const between = f.join("between");
    between.read();
    expect(between.told()).toEqual([]);

    f.game.keyframe = 2 * KEYFRAME;
    f.game.greet("second-run");
    const early = f.join("early");
    early.read();
    expect(early.told()).toEqual([]);

    f.game.reconnect("second-run");
    const late = f.join("late");
    late.read();
    expect(late.told()).toEqual([2 * KEYFRAME]);
    expect(between.told()).toEqual([2 * KEYFRAME]);
    expect(pilot.told().at(-1)).toBe(2 * KEYFRAME);
    stop();
    f.view.unmount();
  });
});
