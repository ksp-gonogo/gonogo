/**
 * What re-syncs the sitrep refcount.
 *
 * The host holds one upstream subscription per topic any connected station
 * says it is reading, and that refcount is what decides what the host pulls
 * from the mod. It is fed by events, so every event that can go missing is a
 * claim that never comes back: PeerJS can lose an open connection without
 * firing `close`, and `stop()` empties the live set without any connection
 * closing at all. Both leave the count above what the live stations justify,
 * and the count can only climb.
 *
 * Two independent recoveries, one per failure: the ICE liveness detector gives
 * the host the same "this connection is dead" signal a station already acts on,
 * and reconciling against the live connections repairs whatever the events
 * missed. Each test below goes red if its own half is removed.
 */

import { makeMeta } from "@ksp-gonogo/sitrep-sdk/testing";
import { afterEach, describe, expect, it, vi } from "vitest";

const { FakeHub } = vi.hoisted(() => {
  /** Enough RTCPeerConnection for `attachIceDiagnostics` to watch. */
  class FakePeerConnection {
    iceConnectionState: RTCIceConnectionState = "connected";
    iceGatheringState: RTCIceGatheringState = "complete";
    connectionState: RTCPeerConnectionState = "connected";
    signalingState: RTCSignalingState = "stable";
    private listeners = new Map<string, Array<() => void>>();

    addEventListener(event: string, cb: () => void) {
      const bucket = this.listeners.get(event) ?? [];
      bucket.push(cb);
      this.listeners.set(event, bucket);
    }

    /** The silent death: ICE goes terminal and PeerJS says nothing. */
    fail() {
      this.iceConnectionState = "failed";
      for (const cb of this.listeners.get("iceconnectionstatechange") ?? [])
        cb();
    }
  }

  class FakeDataConnection {
    private listeners = new Map<string, Array<(...args: unknown[]) => void>>();
    peer: string;
    open = true;
    peerConnection: FakePeerConnection | undefined;

    constructor(peer: string, withPeerConnection: boolean) {
      this.peer = peer;
      this.peerConnection = withPeerConnection
        ? new FakePeerConnection()
        : undefined;
    }

    on(event: string, cb: (...args: unknown[]) => void) {
      const bucket = this.listeners.get(event) ?? [];
      bucket.push(cb);
      this.listeners.set(event, bucket);
    }

    emit(event: string, ...args: unknown[]) {
      for (const cb of this.listeners.get(event) ?? []) cb(...args);
    }

    sent: unknown[] = [];

    send(message?: unknown) {
      this.sent.push(message);
    }

    close() {
      this.open = false;
      this.emit("close");
    }
  }

  class FakePeer {
    static registry = new Map<string, FakePeer>();
    private listeners = new Map<string, Array<(...args: unknown[]) => void>>();
    id: string;

    constructor(id?: string) {
      this.id = id ?? `peer-${Math.random().toString(36).slice(2, 10)}`;
      FakePeer.registry.set(this.id, this);
      queueMicrotask(() => this.emit("open", this.id));
    }

    on(event: string, cb: (...args: unknown[]) => void) {
      const bucket = this.listeners.get(event) ?? [];
      bucket.push(cb);
      this.listeners.set(event, bucket);
    }

    emit(event: string, ...args: unknown[]) {
      for (const cb of this.listeners.get(event) ?? []) cb(...args);
    }

    destroy() {}
  }

  return {
    FakeHub: {
      Peer: FakePeer,
      DataConnection: FakeDataConnection,
      reset() {
        FakePeer.registry.clear();
      },
    },
  };
});

vi.mock("peerjs", () => ({ default: FakeHub.Peer }));

const localStorageMock = {
  store: new Map<string, string>(),
  getItem(k: string) {
    return this.store.get(k) ?? null;
  },
  setItem(k: string, v: string) {
    this.store.set(k, v);
  },
  removeItem(k: string) {
    this.store.delete(k);
  },
  clear() {
    this.store.clear();
  },
};
vi.stubGlobal("localStorage", localStorageMock);

import { approveConnection } from "../test/approveStation";
import { asDataConnection } from "../test/peerFakes";
import { HOST_SESSION, PeerHostService } from "./PeerHostService";
import type { PeerMessage } from "./protocol";

const TOPIC = "thirdparty.readout";

/** Records what the host currently holds upstream, the way `SitrepPeerRelay` supplies it. */
function makeSink(frames: Record<string, PeerMessage[]> = {}) {
  const live = new Set<string>();
  /** How many fast-tier requests the host holds upstream on each topic. */
  const rates = new Map<string, number>();
  return {
    live,
    rates,
    subscribe(topic: string) {
      live.add(topic);
      return () => live.delete(topic);
    },
    requestRate(topic: string) {
      rates.set(topic, (rates.get(topic) ?? 0) + 1);
      return () => {
        const left = (rates.get(topic) ?? 1) - 1;
        if (left > 0) rates.set(topic, left);
        else rates.delete(topic);
      };
    },
    cachedFrames(topic: string): PeerMessage[] {
      return frames[topic] ?? [];
    },
  };
}

type FakeConn = InstanceType<typeof FakeHub.DataConnection>;

/** Bring a station up on the host and hand back its host-side connection. */
async function connectStation(
  host: PeerHostService,
  peerId: string,
  { withPeerConnection = true } = {},
): Promise<FakeConn> {
  const peer = FakeHub.Peer.registry.get(host.peerId ?? "");
  if (!peer) throw new Error("host peer not registered");
  const conn = new FakeHub.DataConnection(peerId, withPeerConnection);
  peer.emit("connection", asDataConnection(conn));
  conn.emit("open");
  approveConnection(conn, `cred-${peerId}`);
  await Promise.resolve();
  return conn;
}

function claim(conn: FakeConn, topic: string): void {
  conn.emit("data", { type: "sitrep-subscribe", topic });
}

async function startedHost(): Promise<PeerHostService> {
  const host = new PeerHostService();
  await host.start();
  await Promise.resolve();
  return host;
}

describe("the sitrep refcount re-syncs", () => {
  afterEach(() => {
    FakeHub.reset();
    localStorageMock.clear();
  });

  it("releases a station's claims when its connection dies without a close event", async () => {
    const host = await startedHost();
    const sink = makeSink();
    host.attachSitrepSink(sink);

    const conn = await connectStation(host, "station-a");
    claim(conn, TOPIC);
    expect(sink.live.has(TOPIC)).toBe(true);

    // ICE goes terminal and PeerJS never fires `close`. This is the failure the
    // station half already carries a workaround for; the host now sees it too.
    conn.peerConnection?.fail();

    expect(sink.live.has(TOPIC)).toBe(false);
    host.stop();
  });

  it("marks the history it replays to a subscribing station as a replay", async () => {
    const host = await startedHost();
    const frame: PeerMessage = {
      type: "sitrep-frame",
      message: {
        type: "game-state",
        state: "ready",
        scene: "FLIGHT",
        bootId: "run-a",
        timelineEpoch: 0,
      },
    };
    host.attachSitrepSink(makeSink({ [TOPIC]: [frame] }));

    const conn = await connectStation(host, "station-a");
    claim(conn, TOPIC);

    expect(conn.sent).toContainEqual({
      ...frame,
      replay: true,
      sentAt: expect.any(Number),
    });
    host.stop();
  });

  it("counts a station that came back after a silent death once, not twice", async () => {
    const host = await startedHost();
    const sink = makeSink();
    host.attachSitrepSink(sink);

    const first = await connectStation(host, "station-a-1");
    claim(first, TOPIC);
    first.peerConnection?.fail();

    // A reconnecting station arrives under a fresh peer id (`openPeer` re-rolls the session token), so nothing about the id says it is the same device.
    const second = await connectStation(host, "station-a-2");
    claim(second, TOPIC);
    expect(sink.live.has(TOPIC)).toBe(true);

    // One station wanted it, so one departure must be enough to drop it.
    second.close();
    expect(sink.live.has(TOPIC)).toBe(false);
    host.stop();
  });

  it("drops claims held by connections the host no longer has, whatever lost them", async () => {
    const host = await startedHost();
    const sink = makeSink();
    const detach = host.attachSitrepSink(sink);

    // No underlying peer connection, so the liveness detector is blind here: reconciliation is the only thing that can answer for this station.
    const conn = await connectStation(host, "station-a", {
      withPeerConnection: false,
    });
    claim(conn, TOPIC);
    expect(sink.live.has(TOPIC)).toBe(true);

    // `stop()` empties the live connection set without any connection closing, so nothing released what that station was reading.
    host.stop();
    expect(sink.live.has(TOPIC)).toBe(false);

    // And the claim must not come back when the host's own stream reconnects and every upstream subscription is rebuilt from the refcounts.
    detach();
    const rebuilt = makeSink();
    host.attachSitrepSink(rebuilt);
    expect(rebuilt.live.size).toBe(0);
  });

  it("keeps a live station's claim while another station's is reconciled away", async () => {
    const host = await startedHost();
    const sink = makeSink();
    host.attachSitrepSink(sink);

    const leaving = await connectStation(host, "station-a");
    const staying = await connectStation(host, "station-b");
    claim(leaving, TOPIC);
    claim(staying, TOPIC);

    leaving.peerConnection?.fail();

    // Two stations asked, one is gone: the topic is still wanted.
    expect(sink.live.has(TOPIC)).toBe(true);
    staying.close();
    expect(sink.live.has(TOPIC)).toBe(false);
    host.stop();
  });
});

describe("a station's rate tier reaches the host's stream", () => {
  afterEach(() => {
    FakeHub.reset();
    localStorageMock.clear();
  });

  function askFast(conn: FakeConn, topic: string, tier = "fast"): void {
    conn.emit("data", { type: "sitrep-set-rate", topic, tier });
  }

  it("holds a station's fast tier upstream while it reads the topic, and lets go when it stops", async () => {
    const host = await startedHost();
    const sink = makeSink();
    host.attachSitrepSink(sink);

    const conn = await connectStation(host, "station-a");
    askFast(conn, TOPIC);
    expect(sink.rates.has(TOPIC)).toBe(false);

    claim(conn, TOPIC);
    expect(sink.rates.get(TOPIC)).toBe(1);

    conn.emit("data", { type: "sitrep-unsubscribe", topic: TOPIC });
    expect(sink.rates.has(TOPIC)).toBe(false);
    host.stop();
  });

  it("asking base withdraws the station's request", async () => {
    const host = await startedHost();
    const sink = makeSink();
    host.attachSitrepSink(sink);

    const conn = await connectStation(host, "station-a");
    claim(conn, TOPIC);
    askFast(conn, TOPIC);
    askFast(conn, TOPIC, "base");

    expect(sink.rates.has(TOPIC)).toBe(false);
    host.stop();
  });

  it("keeps the topic fast while any station still asks, and drops a station's request when it leaves", async () => {
    const host = await startedHost();
    const sink = makeSink();
    host.attachSitrepSink(sink);

    const first = await connectStation(host, "station-a");
    const second = await connectStation(host, "station-b");
    for (const conn of [first, second]) {
      claim(conn, TOPIC);
      askFast(conn, TOPIC);
    }
    expect(sink.rates.get(TOPIC)).toBe(2);

    first.close();
    expect(sink.rates.get(TOPIC)).toBe(1);
    second.peerConnection?.fail();
    expect(sink.rates.has(TOPIC)).toBe(false);
    host.stop();
  });

  it("asks the rebuilt stream again when the host's own client is replaced", async () => {
    const host = await startedHost();
    const detach = host.attachSitrepSink(makeSink());

    const conn = await connectStation(host, "station-a");
    claim(conn, TOPIC);
    askFast(conn, TOPIC);

    detach();
    const rebuilt = makeSink();
    host.attachSitrepSink(rebuilt);

    expect(rebuilt.rates.get(TOPIC)).toBe(1);
    host.stop();
  });
});

describe("a station that falls behind", () => {
  afterEach(() => {
    vi.useRealTimers();
    FakeHub.reset();
    localStorageMock.clear();
  });

  const report = {
    tiers: [
      { tier: "base", samplesPerSecond: 1 },
      { tier: "fast", samplesPerSecond: 10 },
    ],
    topics: [{ topic: "vessel.landing", tier: "fast", samplesPerSecond: 10 }],
  };

  function frame(topic: string, validAt: number): PeerMessage {
    return {
      type: "sitrep-frame",
      message: {
        type: "stream-data",
        topic,
        payload: { validAt },
        meta: makeMeta({ validAt, deliveredAt: validAt }),
      },
    };
  }

  function sentOf(conn: FakeConn, topic: string): number {
    return conn.sent.filter(
      (m) =>
        typeof m === "object" &&
        m !== null &&
        Reflect.get(m, "type") === "sitrep-frame" &&
        Reflect.get(Reflect.get(m, "message"), "topic") === topic,
    ).length;
  }

  it("is sent a fast Topic at half the rate while its queue is backed up, and every other Topic whole", async () => {
    vi.useFakeTimers({
      toFake: ["setInterval", "clearInterval", "performance"],
    });
    const host = await startedHost();
    host.attachSitrepSink({ ...makeSink(), dataRates: () => report });
    const slow = await connectStation(host, "station-slow");
    const quick = await connectStation(host, "station-quick");
    Object.assign(slow, { dataChannel: { bufferedAmount: 400_000 } });
    Object.assign(quick, { dataChannel: { bufferedAmount: 0 } });
    for (const conn of [slow, quick]) {
      claim(conn, "vessel.landing");
      claim(conn, "vessel.flight");
    }

    vi.advanceTimersByTime(1_000);
    slow.sent.length = 0;
    quick.sent.length = 0;
    for (let i = 0; i <= 10; i++) {
      host.broadcastToVantage(
        HOST_SESSION,
        frame("vessel.landing", 100 + i / 10),
      );
      host.broadcastToVantage(
        HOST_SESSION,
        frame("vessel.flight", 100 + i / 10),
      );
    }

    expect(sentOf(slow, "vessel.landing")).toBe(6);
    expect(sentOf(slow, "vessel.flight")).toBe(11);
    expect(sentOf(quick, "vessel.landing")).toBe(11);
    host.stop();
  });

  it("is slowed on its own report that it is behind, with an empty queue", async () => {
    vi.useFakeTimers({
      toFake: ["setInterval", "clearInterval", "performance"],
    });
    const host = await startedHost();
    host.attachSitrepSink({ ...makeSink(), dataRates: () => report });
    const conn = await connectStation(host, "station-a");
    Object.assign(conn, { dataChannel: { bufferedAmount: 0 } });
    conn.emit("data", {
      type: "station-pace",
      loopLagMs: 5,
      frameMs: 400,
      backlogMs: 0,
    });
    claim(conn, "vessel.landing");

    vi.advanceTimersByTime(1_000);
    conn.sent.length = 0;
    for (let i = 0; i <= 10; i++) {
      host.broadcastToVantage(
        HOST_SESSION,
        frame("vessel.landing", 100 + i / 10),
      );
    }

    expect(sentOf(conn, "vessel.landing")).toBe(6);
    host.stop();
  });
});

describe("a frame sent to a Topic's readers", () => {
  afterEach(() => {
    FakeHub.reset();
    localStorageMock.clear();
  });

  it("goes to the stations reading that Topic and to no other", async () => {
    const host = await startedHost();
    host.attachSitrepSink(makeSink());
    const reader = await connectStation(host, "station-reader");
    const other = await connectStation(host, "station-other");
    claim(reader, "bodies.texture.Kerbin");
    claim(other, "bodies.texture.Mun");
    reader.sent.length = 0;
    other.sent.length = 0;

    host.broadcastToReaders(HOST_SESSION, "bodies.texture.Kerbin", {
      type: "sitrep-frame",
      message: {
        type: "stream-binary",
        topic: "bodies.texture.Kerbin",
        segments: [new Uint8Array([1])],
        meta: makeMeta({ validAt: 1, deliveredAt: 1 }),
      },
    });

    const maps = (conn: FakeConn) =>
      conn.sent.filter(
        (m) =>
          typeof m === "object" &&
          m !== null &&
          Reflect.get(m, "type") === "sitrep-frame" &&
          Reflect.get(Reflect.get(m, "message"), "type") === "stream-binary",
      );
    expect(maps(reader)).toHaveLength(1);
    expect(maps(other)).toHaveLength(0);
    host.stop();
  });
});

describe("a subscribe replay of a long run", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    FakeHub.reset();
    localStorageMock.clear();
  });

  const run = (count: number): PeerMessage[] =>
    Array.from({ length: count }, (_, i) => ({
      type: "sitrep-frame" as const,
      message: {
        type: "stream-data" as const,
        topic: TOPIC,
        payload: i,
        meta: makeMeta({ validAt: i }),
      },
    }));

  const isFrame = (
    message: unknown,
  ): message is Extract<PeerMessage, { type: "sitrep-frame" }> =>
    typeof message === "object" &&
    message !== null &&
    Reflect.get(message, "type") === "sitrep-frame";

  const validAts = (conn: FakeConn): number[] =>
    conn.sent.flatMap((message) =>
      isFrame(message) && message.message.type === "stream-data"
        ? [message.message.meta.validAt]
        : [],
    );

  /** Each read of the clock moves it a millisecond on, so a slice ends after a few frames. */
  function slowClock(): void {
    let now = 0;
    vi.spyOn(performance, "now").mockImplementation(() => (now += 1));
  }

  it("sends the oldest and newest frames at once and the rest in later slices, all of them in the end", async () => {
    const host = await startedHost();
    host.attachSitrepSink(makeSink({ [TOPIC]: run(200) }));
    const conn = await connectStation(host, "station-a");
    vi.useFakeTimers();
    slowClock();

    claim(conn, TOPIC);
    const first = validAts(conn);
    expect(first.slice(0, 2)).toEqual([0, 199]);
    expect(first.length).toBeLessThan(20);

    vi.runAllTimers();
    expect([...validAts(conn)].sort((a, b) => a - b)).toEqual(
      Array.from({ length: 200 }, (_, i) => i),
    );
    host.stop();
  });

  it("stops sending the rest once the station lets the Topic go", async () => {
    const host = await startedHost();
    host.attachSitrepSink(makeSink({ [TOPIC]: run(200) }));
    const conn = await connectStation(host, "station-a");
    vi.useFakeTimers();
    slowClock();

    claim(conn, TOPIC);
    const sent = validAts(conn).length;
    conn.emit("data", { type: "sitrep-unsubscribe", topic: TOPIC });
    vi.runAllTimers();
    expect(validAts(conn).length).toBe(sent);
    host.stop();
  });
});
