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

import { logger } from "@ksp-gonogo/logger";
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

  /** The kind each Topic's channel declares, as the host's stream says it. */
  const kinds: Record<string, "continuous" | "discrete" | "event"> = {
    "vessel.landing": "continuous",
    "vessel.flight": "continuous",
    "vessel.parts": "discrete",
    "flight.started": "event",
  };

  function sized(topic: string, validAt: number, bytes: number): PeerMessage {
    return {
      type: "sitrep-frame",
      message: {
        type: "stream-data",
        topic,
        payload: { validAt, body: "x".repeat(bytes) },
        meta: makeMeta({ validAt, deliveredAt: validAt }),
      },
    };
  }

  /**
   * Gives `conn` a data channel that carries `bytesPerSecond`: what is sent
   * waits in `bufferedAmount` until `drain` has let that much time pass.
   */
  function slowLink(conn: FakeConn, bytesPerSecond: number) {
    const channel = { bufferedAmount: 0 };
    Object.assign(conn, { dataChannel: channel });
    const send = conn.send.bind(conn);
    conn.send = (message?: unknown) => {
      channel.bufferedAmount += JSON.stringify(message).length;
      send(message);
    };
    return {
      channel,
      drain(ms: number) {
        channel.bufferedAmount = Math.max(
          0,
          channel.bufferedAmount - (bytesPerSecond * ms) / 1_000,
        );
      },
    };
  }

  function validAtsOf(conn: FakeConn, topic: string): number[] {
    return conn.sent.flatMap((m) => {
      if (typeof m !== "object" || m === null) return [];
      if (Reflect.get(m, "type") !== "sitrep-frame") return [];
      const message = Reflect.get(m, "message");
      return Reflect.get(message, "topic") === topic
        ? [Number(Reflect.get(Reflect.get(message, "meta"), "validAt"))]
        : [];
    });
  }

  it("is sent only the newest sample of each Topic once its queue is seconds deep, until the queue is short again", async () => {
    vi.useFakeTimers({
      toFake: ["setInterval", "clearInterval", "performance"],
    });
    const lines: string[] = [];
    const transport = {
      send: (entries: readonly { message: string }[]) => {
        for (const entry of entries) lines.push(entry.message);
      },
    };
    vi.spyOn(console, "log").mockImplementation(() => {});
    logger.setEnabled(true);
    logger.addTransport(transport);
    const host = await startedHost();
    host.attachSitrepSink({
      ...makeSink(),
      dataRates: () => report,
      sampleKind: (topic) => kinds[topic],
    });
    const slow = await connectStation(host, "station-slow");
    const quick = await connectStation(host, "station-quick");
    /* 40 KB a second, against 82 KB a second of samples at the lowest rate a station is held to. */
    const link = slowLink(slow, 40_000);
    Object.assign(quick, { dataChannel: { bufferedAmount: 0 } });
    for (const conn of [slow, quick]) {
      for (const topic of Object.keys(kinds)) claim(conn, topic);
    }
    slow.sent.length = 0;
    quick.sent.length = 0;

    const deepest: number[] = [];
    let events = 0;
    let links = 0;
    for (let tick = 0; tick < 1_200; tick++) {
      const ut = 100 + tick / 10;
      host.broadcastToVantage(
        HOST_SESSION,
        sized("vessel.landing", ut, 60_000),
      );
      if (tick % 10 === 0) {
        host.broadcastToVantage(
          HOST_SESSION,
          sized("vessel.flight", ut, 2_000),
        );
        host.broadcastToVantage(
          HOST_SESSION,
          sized("vessel.parts", ut, 20_000),
        );
      }
      if (tick % 50 === 0) {
        events += 1;
        host.broadcastToVantage(HOST_SESSION, sized("flight.started", ut, 200));
      }
      if (tick % 70 === 0) {
        links += 1;
        host.broadcast({ type: "sitrep-link", connected: true });
      }
      vi.advanceTimersByTime(100);
      link.drain(100);
      const second = Math.floor(tick / 10);
      deepest[second] = Math.max(
        deepest[second] ?? 0,
        link.channel.bufferedAmount,
      );
    }
    /* The queue grows until the station is at the lowest rate, then drains at what the link carries: 1.2 MB is thirty seconds of it. */
    expect(Math.max(...deepest.slice(0, 15))).toBeGreaterThan(1_000_000);
    for (const depth of deepest.slice(45)) expect(depth).toBeLessThan(256_000);
    /* Each time the queue clears, what waited goes: one sample of each Topic, not the eighty-odd it replaced. */
    expect(validAtsOf(slow, "vessel.landing").length).toBeLessThan(120);
    const paceLines = lines.filter((line) =>
      line.includes("station station-slow"),
    );
    expect(
      paceLines.some((line) => /newestOnly=yes shed=[1-9]/.test(line)),
    ).toBe(true);
    expect(
      paceLines.some((line) => /sent=vessel\.landing:\d+,/.test(line)),
    ).toBe(true);
    /* The newest sample of each Topic is the one that goes: the last of each is no more than a few seconds old at the end. */
    for (const topic of ["vessel.landing", "vessel.flight", "vessel.parts"]) {
      const sent = validAtsOf(slow, topic);
      expect(sent.at(-1)).toBeGreaterThan(100 + 1_200 / 10 - 5);
      expect(sent).toEqual([...sent].sort((a, b) => a - b));
    }
    /* Nothing that happens once is held back. */
    expect(validAtsOf(slow, "flight.started")).toHaveLength(events);
    expect(
      slow.sent.filter(
        (m) =>
          typeof m === "object" &&
          m !== null &&
          Reflect.get(m, "type") === "sitrep-link",
      ),
    ).toHaveLength(links);
    /* A station that keeps up is sent every sample. */
    expect(validAtsOf(quick, "vessel.landing")).toHaveLength(1_200);
    expect(validAtsOf(quick, "vessel.parts")).toHaveLength(120);
    host.stop();
    logger.removeTransport(transport);
    logger.setEnabled(false);
    vi.restoreAllMocks();
  });

  it("is counted the bytes of a map of a body, with no JSON text written to weigh it", async () => {
    vi.useFakeTimers({
      toFake: ["setInterval", "clearInterval", "performance"],
    });
    const lines: string[] = [];
    const transport = {
      send: (entries: readonly { message: string }[]) => {
        for (const entry of entries) lines.push(entry.message);
      },
    };
    vi.spyOn(console, "log").mockImplementation(() => {});
    logger.setEnabled(true);
    logger.addTransport(transport);
    const host = await startedHost();
    host.attachSitrepSink({ ...makeSink(), dataRates: () => report });
    const conn = await connectStation(host, "station-a");
    Object.assign(conn, { dataChannel: { bufferedAmount: 0 } });
    claim(conn, "bodies.texture.Mun");
    const png = new Uint8Array(2_000_000).fill(137);
    const written: number[] = [];
    const stringify = JSON.stringify;
    vi.spyOn(JSON, "stringify").mockImplementation((value: unknown) => {
      const text = stringify(value);
      written.push(text?.length ?? 0);
      return text;
    });

    host.broadcastToVantage(HOST_SESSION, {
      type: "sitrep-frame",
      message: {
        type: "stream-binary",
        topic: "bodies.texture.Mun",
        segments: [png],
        meta: makeMeta({ validAt: 100, deliveredAt: 100 }),
      },
    } as PeerMessage);
    vi.advanceTimersByTime(10_000);

    expect(Math.max(0, ...written)).toBeLessThan(100_000);
    const counted = lines
      .map((line) => /sent=bodies\.texture\.Mun:(\d+)/.exec(line)?.[1])
      .find((bytes) => bytes !== undefined);
    expect(Number(counted)).toBeGreaterThanOrEqual(2_000_000);
    expect(Number(counted)).toBeLessThan(2_001_000);
    host.stop();
    logger.removeTransport(transport);
    logger.setEnabled(false);
    vi.restoreAllMocks();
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
