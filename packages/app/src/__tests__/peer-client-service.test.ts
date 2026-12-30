import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// vi.mock is hoisted to the top of the file, so FakePeer / FakeDataConnection must be declared via vi.hoisted to be available when the factory runs.
const { FakePeer } = vi.hoisted(() => {
  class FakeDataConnection {
    private listeners = new Map<string, Array<(...args: unknown[]) => void>>();

    on(event: string, cb: (...args: unknown[]) => void) {
      const bucket = this.listeners.get(event) ?? [];
      bucket.push(cb);
      this.listeners.set(event, bucket);
    }

    emit(event: string, ...args: unknown[]) {
      this.listeners.get(event)?.forEach((cb) => {
        cb(...args);
      });
    }

    // PeerJS emits `close` synchronously from `close()` on an open connection.
    close() {
      this.emit("close");
    }
    send(_msg: unknown) {}
    /** Each piece of a message the host sends lands here before `data` fires. */
    dataChannel = new EventTarget();
    /** Present only when a test sets it: the link's own peer connection, whose stats report the pair it selected. */
    peerConnection?: EventTarget & {
      getStats(): Promise<{
        forEach(cb: (s: Record<string, unknown>) => void): void;
      }>;
    };
    /** Give this link a peer connection whose selected pair has these candidate types. */
    selectPair(pair: [string, string]) {
      const stats: Record<string, unknown>[] = [
        { id: "t", type: "transport", selectedCandidatePairId: "p" },
        {
          id: "p",
          type: "candidate-pair",
          localCandidateId: "l",
          remoteCandidateId: "r",
        },
        { id: "l", candidateType: pair[0] },
        { id: "r", candidateType: pair[1] },
      ];
      this.peerConnection = Object.assign(new EventTarget(), {
        getStats: async () => ({
          forEach: (cb: (s: Record<string, unknown>) => void) =>
            stats.forEach(cb),
        }),
      });
    }
  }

  class FakePeer {
    static instances: FakePeer[] = [];
    private listeners = new Map<string, Array<(...args: unknown[]) => void>>();

    _lastConn: FakeDataConnection | null = null;
    _conns: FakeDataConnection[] = [];
    _lastConnectTarget: string | null = null;
    _options: { config?: { iceServers: RTCIceServer[] } } = {};

    constructor(
      _id?: string,
      options?: { config?: { iceServers: RTCIceServer[] } },
    ) {
      this._options = { config: options?.config };
      FakePeer.instances.push(this);
    }

    on(event: string, cb: (...args: unknown[]) => void) {
      const bucket = this.listeners.get(event) ?? [];
      bucket.push(cb);
      this.listeners.set(event, bucket);
    }

    emit(event: string, ...args: unknown[]) {
      this.listeners.get(event)?.forEach((cb) => {
        cb(...args);
      });
    }

    connect(id: string) {
      const conn = new FakeDataConnection();
      this._lastConn = conn;
      this._conns.push(conn);
      this._lastConnectTarget = id;
      return conn;
    }

    destroyed = false;

    destroy() {
      this.destroyed = true;
    }
  }

  return { FakePeer, FakeDataConnection };
});

vi.mock("peerjs", () => ({ default: FakePeer }));

import type { Meta, ServerMessage } from "@ksp-gonogo/sitrep-sdk";
import { Quality, Staleness } from "@ksp-gonogo/sitrep-sdk";
import { sha256Integrity } from "@ksp-gonogo/sitrep-sdk/uplink-load";
import { type Packable, pack, unpack } from "peerjs-js-binarypack";
import { secondsUntil } from "../goNoGo/countdownClock";
import type { ConnStatus } from "../peer/PeerClientService";
import { PeerClientService } from "../peer/PeerClientService";
import { PeerConnectionLostError } from "../peer/PeerConnectionLostError";
import { packHistory } from "../peer/packedHistory";
import { packPaths } from "../peer/packedPaths";
import type { PeerMessage } from "../peer/protocol";
import { liveClient, wirePath } from "../test/livePathReply";

function makeMeta(overrides: Partial<Meta> = {}): Meta {
  return {
    source: "test",
    validAt: 0,
    seq: 0,
    deliveredAt: 0,
    vantage: "test",
    quality: Quality.OnRails,
    active: false,
    staleness: Staleness.Fresh,
    timelineEpoch: 0,
    ...overrides,
  };
}

type FakeConnection = NonNullable<InstanceType<typeof FakePeer>["_lastConn"]>;

/** The broker telling a station that no host holds any id of the code's ring. */
function ringMissing(peer: InstanceType<typeof FakePeer>, code: string) {
  for (let slot = 0; slot < 4; slot += 1) {
    peer.emit(
      "error",
      Object.assign(
        new Error(`Could not connect to peer gonogo-host-${code}-${slot}`),
        { type: "peer-unavailable" },
      ),
    );
  }
}

const hostLinks = new WeakMap<PeerClientService, FakeConnection>();

/** Connect `svc` to a fake host, finishing both halves of the handshake. */
function connectToFakeHost(svc: PeerClientService) {
  svc.connect("HOST");
  const peer = FakePeer.instances[FakePeer.instances.length - 1];
  peer.emit("open");
  const conn = peer._lastConn;
  if (!conn) throw new Error("expected an active peer connection");
  conn.emit("open");
  hostLinks.set(svc, conn);
  return { peer, conn };
}

function connectedSvc() {
  const svc = new PeerClientService();
  const { peer } = connectToFakeHost(svc);
  return { svc, peer };
}

/**
 * The host's end of the station's data channel. A message sent here reaches
 * the service the way a live one does, connecting the station first when the
 * test has not.
 */
function fromHost(svc: PeerClientService): { send(msg: PeerMessage): void } {
  const conn = hostLinks.get(svc) ?? connectToFakeHost(svc).conn;
  return { send: (msg) => conn.emit("data", msg) };
}

describe("PeerClientService", () => {
  it("onSchema unsub removes the listener", () => {
    const svc = new PeerClientService();
    const received: unknown[] = [];
    const unsub = svc.onSchema((sources) => {
      received.push(sources);
    });
    expect(svc._listenerCounts().schema).toBe(1);

    unsub();
    expect(svc._listenerCounts().schema).toBe(0);

    // After unsub, a schema message should not reach the callback
    fromHost(svc).send({
      type: "schema",
      sources: [
        {
          id: "telemetry",
          name: "T",
          keys: [{ key: "v.altitude", label: "Altitude" }],
        },
      ],
    });
    expect(received).toEqual([]);
  });

  it("onData unsub removes the listener", () => {
    const svc = new PeerClientService();
    const hits: Array<[string, string, unknown]> = [];
    const unsub = svc.onData((sourceId, key, value) => {
      hits.push([sourceId, key, value]);
    });

    fromHost(svc).send({
      type: "data",
      sourceId: "telemetry",
      key: "v.altitude",
      value: 42,
    });
    expect(hits).toEqual([["telemetry", "v.altitude", 42]]);

    unsub();
    fromHost(svc).send({
      type: "data",
      sourceId: "telemetry",
      key: "v.altitude",
      value: 99,
    });
    expect(hits).toHaveLength(1);
  });

  it("handleMessage dispatches each peer message type to the right listener set", () => {
    const svc = new PeerClientService();
    const calls: string[] = [];
    svc.onData(() => calls.push("data"));
    svc.onSourceStatus(() => calls.push("source-status"));
    svc.onSchema(() => calls.push("schema"));

    const host = fromHost(svc);
    host.send({
      type: "data",
      sourceId: "s",
      key: "k",
      value: 1,
    });
    host.send({ type: "status", sourceId: "s", status: "connected" });
    host.send({ type: "schema", sources: [] });

    expect(calls).toEqual(["data", "source-status", "schema"]);
  });

  it("captures hello and exposes it via getHostVersion + onHostHello", () => {
    const svc = new PeerClientService();
    const observed: Array<{ version: string; buildTime: string }> = [];
    svc.onHostHello((info) => observed.push(info));

    expect(svc.getHostVersion()).toBeNull();

    fromHost(svc).send({
      type: "hello",
      version: "1.2.3",
      buildTime: "2026-04-25T00:00:00.000Z",
      sessionToken: "session-A",
      generation: 1,
    });

    expect(svc.getHostVersion()).toEqual({
      version: "1.2.3",
      buildTime: "2026-04-25T00:00:00.000Z",
    });
    expect(observed).toEqual([
      { version: "1.2.3", buildTime: "2026-04-25T00:00:00.000Z" },
    ]);
  });

  it("opens one Peer, not two, when the link to the host is lost", () => {
    vi.useFakeTimers();
    try {
      const svc = new PeerClientService();
      const { conn } = connectToFakeHost(svc);
      const before = FakePeer.instances.length;
      conn.emit("close");
      vi.advanceTimersByTime(5_000);
      expect(FakePeer.instances.length).toBe(before + 1);
      svc.disconnect();
    } finally {
      vi.useRealTimers();
    }
  });

  it("reconnects when the host sends nothing for longer than the silence limit", () => {
    vi.useFakeTimers();
    try {
      const svc = new PeerClientService();
      connectToFakeHost(svc);
      const before = FakePeer.instances.length;
      vi.advanceTimersByTime(15_000);
      expect(FakePeer.instances.length).toBeGreaterThan(before);
      svc.disconnect();
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps the link while a large message is still arriving in pieces", () => {
    vi.useFakeTimers();
    try {
      const svc = new PeerClientService();
      const { conn } = connectToFakeHost(svc);
      const before = FakePeer.instances.length;
      for (let second = 0; second < 30; second++) {
        conn.dataChannel.dispatchEvent(new Event("message"));
        vi.advanceTimersByTime(1_000);
      }
      expect(FakePeer.instances.length).toBe(before);
      svc.disconnect();
    } finally {
      vi.useRealTimers();
    }
  });

  it("ignores a connection it has already replaced", () => {
    vi.useFakeTimers();
    try {
      const svc = new PeerClientService();
      const { conn: stale } = connectToFakeHost(svc);
      stale.emit("close");
      vi.advanceTimersByTime(60_000);
      const peer = FakePeer.instances[FakePeer.instances.length - 1];
      peer.emit("open");
      peer._lastConn?.emit("open");
      const statuses: ConnStatus[] = [];
      svc.onConnectionStatus((status) => statuses.push(status));
      stale.emit("close");
      expect(statuses).toEqual([]);
      svc.disconnect();
    } finally {
      vi.useRealTimers();
    }
  });

  it("fires onHostRestart when the host comes back from a reconnect with a new sessionToken", () => {
    vi.useFakeTimers();
    try {
      const svc = new PeerClientService();
      const { conn } = connectToFakeHost(svc);
      let restarts = 0;
      svc.onHostRestart(() => {
        restarts++;
      });
      const hello = (sessionToken: string): PeerMessage => ({
        type: "hello",
        version: "1.0.0",
        buildTime: "t",
        sessionToken,
        generation: 1,
      });
      conn.emit("data", hello("session-A"));
      conn.emit("close");
      vi.advanceTimersByTime(60_000);
      const peer = FakePeer.instances[FakePeer.instances.length - 1];
      peer.emit("open");
      peer._lastConn?.emit("open");
      peer._lastConn?.emit("data", hello("session-A"));
      expect(restarts).toBe(0);

      peer._lastConn?.emit("close");
      vi.advanceTimersByTime(60_000);
      const third = FakePeer.instances[FakePeer.instances.length - 1];
      third.emit("open");
      third._lastConn?.emit("open");
      third._lastConn?.emit("data", hello("session-B"));
      expect(restarts).toBe(1);
      svc.disconnect();
    } finally {
      vi.useRealTimers();
    }
  });

  it("stops reconnecting once the host hands the station to another page, until it is taken back", () => {
    vi.useFakeTimers();
    try {
      const svc = new PeerClientService();
      const { conn } = connectToFakeHost(svc);
      const seen: boolean[] = [];
      svc.onSuperseded((value) => seen.push(value));
      const peers = FakePeer.instances.length;

      conn.emit("data", { type: "station-superseded" });
      conn.emit("close");
      vi.advanceTimersByTime(10 * 60_000);
      expect(svc.isSuperseded()).toBe(true);
      expect(FakePeer.instances.length).toBe(peers);

      svc.takeBack();
      expect(svc.isSuperseded()).toBe(false);
      expect(FakePeer.instances.length).toBe(peers + 1);
      expect(FakePeer.instances[peers]._lastConnectTarget).toBeNull();
      FakePeer.instances[peers].emit("open");
      expect(FakePeer.instances[peers]._lastConnectTarget).toContain("HOST");
      expect(seen).toEqual([true, false]);
      svc.disconnect();
    } finally {
      vi.useRealTimers();
    }
  });

  it("stops reconnecting once the main screen refuses the station, until it asks again", () => {
    vi.useFakeTimers();
    try {
      const svc = new PeerClientService();
      const { conn } = connectToFakeHost(svc);
      const seen: string[] = [];
      svc.onApprovalChange((value) => seen.push(value));
      const peers = FakePeer.instances.length;

      conn.emit("data", { type: "station-approval", state: "pending" });
      conn.emit("data", { type: "station-approval", state: "refused" });
      conn.emit("close");
      vi.advanceTimersByTime(10 * 60_000);
      expect(svc.getApproval()).toBe("refused");
      expect(FakePeer.instances.length).toBe(peers);

      svc.askAgain();
      expect(svc.getApproval()).toBe("unknown");
      expect(FakePeer.instances.length).toBe(peers + 1);
      expect(seen).toEqual(["pending", "refused", "unknown"]);
      svc.disconnect();
    } finally {
      vi.useRealTimers();
    }
  });

  it("sends its credential as the first message on every connection", () => {
    const svc = new PeerClientService();
    svc.connect("HOST");
    const peer = FakePeer.instances[FakePeer.instances.length - 1];
    peer.emit("open");
    const conn = peer._lastConn;
    if (!conn) throw new Error("expected an active peer connection");
    const sent: unknown[] = [];
    conn.send = (msg: unknown) => {
      sent.push(msg);
    };
    conn.emit("open");
    expect(sent[0]).toEqual({
      type: "station-credential",
      credential: expect.stringMatching(/^[0-9a-f]{32}$/),
    });
    svc.disconnect();
  });

  it("fires onHostRestart only when the host's sessionToken changes between hellos", () => {
    const svc = new PeerClientService();
    const host = fromHost(svc);
    const restarts: number[] = [];
    let restartCount = 0;
    svc.onHostRestart(() => {
      restartCount += 1;
      restarts.push(restartCount);
    });

    // First hello: establishes the baseline token. Should NOT fire
    // restart (there's nothing to compare against).
    host.send({
      type: "hello",
      version: "1.0.0",
      buildTime: "2026-05-08T00:00:00.000Z",
      sessionToken: "session-A",
      generation: 1,
    });
    expect(restarts).toEqual([]);

    // Same token again (transient broker reconnect to the same host process): must NOT fire restart.
    host.send({
      type: "hello",
      version: "1.0.0",
      buildTime: "2026-05-08T00:00:00.000Z",
      sessionToken: "session-A",
      generation: 1,
    });
    expect(restarts).toEqual([]);

    // Fresh token (host was refreshed), restart fires.
    host.send({
      type: "hello",
      version: "1.0.0",
      buildTime: "2026-05-08T00:00:00.000Z",
      sessionToken: "session-B",
      generation: 1,
    });
    expect(restarts).toEqual([1]);
  });

  it("_listenerCounts reports per-event-type sizes", () => {
    const svc = new PeerClientService();
    svc.onData(() => {});
    svc.onData(() => {});
    svc.onSchema(() => {});
    expect(svc._listenerCounts()).toEqual({
      data: 2,
      sourceStatus: 0,
      connStatus: 0,
      schema: 1,
    });
  });
});

// Reconnect loop: drives lifecycle via the hoisted FakePeer / FakeDataConnection.
describe("PeerClientService reconnect loop", () => {
  beforeEach(() => {
    FakePeer.instances = [];
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  function driveOpen(peer: InstanceType<typeof FakePeer>) {
    peer.emit("open");
    peer._lastConn?.emit("open");
  }

  it("fires reconnecting → connected when the conn drops and peer is recreated", () => {
    const svc = new PeerClientService({
      retryIntervalMs: 50,
      retryTimeoutMs: 60_000,
    });
    const statuses: ConnStatus[] = [];
    svc.onConnectionStatus((s) => statuses.push(s));

    svc.connect("HOST");
    expect(FakePeer.instances).toHaveLength(1);
    driveOpen(FakePeer.instances[0]);

    // Drop the conn: should schedule a retry
    FakePeer.instances[0]._lastConn?.emit("close");
    expect(statuses).toContain("reconnecting");
    expect(FakePeer.instances).toHaveLength(1); // retry hasn't fired yet

    vi.advanceTimersByTime(50);
    expect(FakePeer.instances).toHaveLength(2);

    driveOpen(FakePeer.instances[1]);
    // Final status sequence should contain the full cycle
    expect(statuses.filter((s) => s === "connected")).toHaveLength(2);
  });

  it("stops with a stated failure when the host channel never opens, and retries on connect", () => {
    const svc = new PeerClientService({
      retryIntervalMs: 10,
      retryTimeoutMs: 60_000,
    });
    const statuses: ConnStatus[] = [];
    const failures: boolean[] = [];
    svc.onConnectionStatus((s) => statuses.push(s));
    svc.onHostChannelFailed((failed) => failures.push(failed));

    svc.connect("HOST");
    for (let i = 0; i < 10; i++) {
      const peer = FakePeer.instances[FakePeer.instances.length - 1];
      peer.emit("open");
      for (const c of peer._conns) c.emit("close");
      vi.advanceTimersByTime(11);
    }

    expect(statuses[statuses.length - 1]).toBe("disconnected");
    expect(failures[failures.length - 1]).toBe(true);
    const attempts = FakePeer.instances.length;
    vi.advanceTimersByTime(60_000);
    expect(FakePeer.instances).toHaveLength(attempts);

    svc.connect("HOST");
    expect(failures[failures.length - 1]).toBe(false);
    expect(FakePeer.instances).toHaveLength(attempts + 1);
  });

  it("gives up with disconnected after exceeding the retry timeout", () => {
    const svc = new PeerClientService({
      retryIntervalMs: 10,
      retryTimeoutMs: 100,
    });
    const statuses: ConnStatus[] = [];
    svc.onConnectionStatus((s) => statuses.push(s));

    svc.connect("HOST");
    driveOpen(FakePeer.instances[0]);

    // Simulate repeated failed reconnects by firing close on each new peer's conn (or peer error) after the retry timer fires.
    for (let i = 0; i < 20; i++) {
      FakePeer.instances[FakePeer.instances.length - 1]?.emit(
        "error",
        new Error("fail"),
      );
      vi.advanceTimersByTime(11);
      if (statuses.includes("disconnected")) break;
    }

    expect(statuses).toContain("disconnected");
  });

  it("keeps trying past the retry timeout while the main screen is not up", () => {
    const svc = new PeerClientService({
      retryIntervalMs: 50,
      retryTimeoutMs: 60_000,
      attemptDeadlineMs: 1_000,
    });
    const statuses: ConnStatus[] = [];
    svc.onConnectionStatus((s) => statuses.push(s));
    svc.connect("Z6HK");

    // Silent attempts and a host missing from the broker, for ten minutes.
    for (let elapsed = 0; elapsed < 10 * 60_000; elapsed += 500) {
      const peer = FakePeer.instances.at(-1);
      if (peer && !peer.destroyed && elapsed % 2_000 === 0) {
        peer.emit("open");
        ringMissing(peer, "Z6HK");
      }
      vi.advanceTimersByTime(500);
    }
    expect(statuses).not.toContain("disconnected");

    // The main appears: the next attempt, whenever the backoff lets it start, connects.
    for (let i = 0; FakePeer.instances.at(-1)?.destroyed && i < 300; i += 1) {
      vi.advanceTimersByTime(100);
    }
    const live = FakePeer.instances.at(-1);
    if (!live) throw new Error("no peer opened");
    driveOpen(live);
    expect(svc.getConnStatus()).toBe("connected");
    svc.disconnect();
  });

  it("ignores peer-unavailable for an auxiliary peer without tearing down host conn", () => {
    const svc = new PeerClientService({
      retryIntervalMs: 50,
      retryTimeoutMs: 60_000,
    });
    const statuses: ConnStatus[] = [];
    svc.onConnectionStatus((s) => statuses.push(s));

    svc.connect("Z6HK");
    driveOpen(FakePeer.instances[0]);
    expect(statuses).toContain("connected");

    // Auxiliary peer.connect() to a missing peer fires peer-unavailable on
    // the shared Peer with the missing peer id in the message, must not
    // tear down the host conn.
    const err = Object.assign(
      new Error("Could not connect to peer ocisly-relay-xyz"),
      { type: "peer-unavailable" },
    );
    FakePeer.instances[0].emit("error", err);

    expect(statuses).not.toContain("reconnecting");
    expect(FakePeer.instances).toHaveLength(1);
  });

  it("does not false-positive when the host id is a substring of the missing peer id", () => {
    const svc = new PeerClientService({
      retryIntervalMs: 50,
      retryTimeoutMs: 60_000,
    });
    const statuses: ConnStatus[] = [];
    svc.onConnectionStatus((s) => statuses.push(s));

    svc.connect("Z6HK");
    driveOpen(FakePeer.instances[0]);

    const err = Object.assign(
      new Error("Could not connect to peer station-Z6HK-foo"),
      { type: "peer-unavailable" },
    );
    FakePeer.instances[0].emit("error", err);

    expect(statuses).not.toContain("reconnecting");
    expect(FakePeer.instances).toHaveLength(1);
  });

  it("treats peer-unavailable for the exact host id as a real outage and retries", () => {
    const svc = new PeerClientService({
      retryIntervalMs: 50,
      retryTimeoutMs: 60_000,
    });
    const statuses: ConnStatus[] = [];
    svc.onConnectionStatus((s) => statuses.push(s));

    svc.connect("Z6HK");
    // Don't open: simulate a fresh attempt where no id of the ring is on the
    // broker. The connect targets are the DERIVED ids (`gonogo-host-Z6HK-<slot>`),
    // so those are what peerjs reports as missing.
    ringMissing(FakePeer.instances[0], "Z6HK");

    expect(statuses).toContain("reconnecting");
    vi.advanceTimersByTime(50);
    expect(FakePeer.instances).toHaveLength(2);
  });

  it("keeps retrying while the host is not on the broker, then connects when it appears", () => {
    const svc = new PeerClientService({
      retryIntervalMs: 50,
      retryTimeoutMs: 60_000,
    });
    const failed: boolean[] = [];
    svc.onHostChannelFailed((f) => failed.push(f));

    svc.connect("Z6HK");
    for (let i = 0; i < 10; i += 1) {
      const peer = FakePeer.instances[i];
      peer.emit("open");
      ringMissing(peer, "Z6HK");
      vi.advanceTimersByTime(50);
    }
    expect(FakePeer.instances).toHaveLength(11);
    expect(failed).not.toContain(true);

    driveOpen(FakePeer.instances[10]);
    expect(FakePeer.instances[10]._lastConnectTarget).toBe(
      "gonogo-host-Z6HK-3",
    );
  });

  it("keeps retrying past a silent broker and connects once the main appears", () => {
    const svc = new PeerClientService({
      retryIntervalMs: 50,
      retryTimeoutMs: 10 * 60_000,
      attemptDeadlineMs: 1_000,
    });
    const failed: boolean[] = [];
    svc.onHostChannelFailed((f) => failed.push(f));
    svc.connect("Z6HK");

    // Attempt 1: the broker answers EXPIRE; every later offer gets no reply.
    FakePeer.instances[0].emit("open");
    ringMissing(FakePeer.instances[0], "Z6HK");
    vi.advanceTimersByTime(50);
    expect(FakePeer.instances).toHaveLength(2);

    for (let i = 1; i < 8; i += 1) {
      FakePeer.instances[i].emit("open");
      // No reply: the deadline fires, then the backoff gap (at most 15 s) passes.
      let waited = 0;
      while (FakePeer.instances.length === i + 1) {
        vi.advanceTimersByTime(100);
        waited += 100;
        expect(waited).toBeLessThanOrEqual(1_000 + 15_000);
      }
      expect(FakePeer.instances).toHaveLength(i + 2);
    }
    expect(failed).not.toContain(true);
    // Every superseded peer was destroyed, only the latest is live.
    const all = FakePeer.instances;
    expect(all.slice(0, -1).every((p) => p.destroyed)).toBe(true);
    expect(all[all.length - 1].destroyed).toBe(false);

    driveOpen(all[all.length - 1]);
    expect(svc.getConnStatus()).toBe("connected");
    // The connected attempt leaves no deadline behind to tear it down.
    vi.advanceTimersByTime(5_000);
    expect(FakePeer.instances).toHaveLength(all.length);
    expect(all[all.length - 1].destroyed).toBe(false);
  });

  it("leaves no timers once disconnected mid-attempt", () => {
    const svc = new PeerClientService({
      retryIntervalMs: 50,
      retryTimeoutMs: 60_000,
      attemptDeadlineMs: 1_000,
    });
    svc.connect("Z6HK");
    FakePeer.instances[0].emit("open");
    svc.disconnect();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("separates a broker this browser can't reach from a host that isn't there", () => {
    const svc = new PeerClientService({
      retryIntervalMs: 50,
      retryTimeoutMs: 60_000,
    });
    const reachable: boolean[] = [];
    svc.onBrokerReachable((r) => reachable.push(r));

    svc.connect("Z6HK");
    // No internet on this device: peerjs never gets a socket to the broker.
    FakePeer.instances[0].emit(
      "error",
      Object.assign(new Error("Lost connection to server."), {
        type: "network",
      }),
    );
    expect(reachable).toEqual([false]);

    // A missing host is the OTHER fault: the broker answered, so it must not move the reachability verdict.
    ringMissing(FakePeer.instances[0], "Z6HK");
    expect(reachable).toEqual([false]);

    // Reaching `open` clears it, once, not on every retry.
    vi.advanceTimersByTime(50);
    driveOpen(FakePeer.instances[1]);
    expect(reachable).toEqual([false, true]);
  });

  it("says the broker closed the socket, not that the device is offline, when it closes after answering", () => {
    const svc = new PeerClientService({
      retryIntervalMs: 50,
      retryTimeoutMs: 60_000,
    });
    const reachable: boolean[] = [];
    const closed: boolean[] = [];
    svc.onBrokerReachable((r) => reachable.push(r));
    svc.onBrokerClosed((c) => closed.push(c));

    svc.connect("Z6HK");
    FakePeer.instances[0].emit("open");
    FakePeer.instances[0].emit(
      "error",
      Object.assign(new Error("Lost connection to server."), {
        type: "network",
      }),
    );
    expect(reachable).toEqual([true]);
    expect(closed).toEqual([false, true]);

    vi.advanceTimersByTime(50);
    driveOpen(FakePeer.instances[1]);
    expect(closed).toEqual([false, true, false]);
  });

  it("replays the last broker verdict to a listener that subscribes later", () => {
    const svc = new PeerClientService({
      retryIntervalMs: 50,
      retryTimeoutMs: 60_000,
    });
    svc.connect("Z6HK");
    FakePeer.instances[0].emit(
      "error",
      Object.assign(new Error("Lost connection to server."), {
        type: "network",
      }),
    );

    const late: boolean[] = [];
    svc.onBrokerReachable((r) => late.push(r));
    expect(late).toEqual([false]);
  });

  it("reconnects when the page is restored from the back/forward cache", () => {
    // Services from earlier tests still listen on window, so assert on this one's own status.
    const svc = new PeerClientService({
      retryIntervalMs: 50,
      retryTimeoutMs: 60_000,
    });
    const statuses: ConnStatus[] = [];
    svc.onConnectionStatus((s) => statuses.push(s));
    svc.connect("HOST");
    driveOpen(FakePeer.instances[0]);
    expect(statuses.at(-1)).toBe("connected");
    statuses.length = 0;

    window.dispatchEvent(new Event("pagehide"));
    // A fresh load rather than a cache restore is left to the connect screen.
    window.dispatchEvent(new PageTransitionEvent("pageshow"));
    expect(statuses).toEqual([]);

    window.dispatchEvent(
      new PageTransitionEvent("pageshow", { persisted: true }),
    );
    expect(statuses).toContain("connecting");
    const peer = FakePeer.instances.at(-1);
    if (!peer) throw new Error("no peer opened");
    driveOpen(peer);
    expect(statuses.at(-1)).toBe("connected");

    svc.disconnect();
    statuses.length = 0;
    window.dispatchEvent(
      new PageTransitionEvent("pageshow", { persisted: true }),
    );
    expect(statuses).toEqual([]);
  });

  it("does not reconnect a station that was taken over or refused when the page is restored", () => {
    const stops: Array<(conn: FakeConnection) => void> = [
      (conn) => conn.emit("data", { type: "station-superseded" }),
      (conn) =>
        conn.emit("data", { type: "station-approval", state: "refused" }),
    ];
    for (const stop of stops) {
      const svc = new PeerClientService({
        retryIntervalMs: 50,
        retryTimeoutMs: 60_000,
      });
      svc.connect("HOST");
      const peer = FakePeer.instances.at(-1);
      if (!peer) throw new Error("no peer opened");
      driveOpen(peer);
      if (!peer._lastConn) throw new Error("no connection");
      stop(peer._lastConn);
      const statuses: ConnStatus[] = [];
      svc.onConnectionStatus((s) => statuses.push(s));

      window.dispatchEvent(new Event("pagehide"));
      window.dispatchEvent(
        new PageTransitionEvent("pageshow", { persisted: true }),
      );
      expect(statuses).toEqual([]);
      expect(svc.getConnStatus()).toBe("disconnected");
      svc.disconnect();
    }
  });

  it("does not reconnect a station that stopped on a host channel that never opens when the page is restored", () => {
    const svc = new PeerClientService({
      retryIntervalMs: 10,
      retryTimeoutMs: 60_000,
    });
    svc.connect("HOST");
    for (let i = 0; i < 10; i++) {
      const peer = FakePeer.instances[FakePeer.instances.length - 1];
      peer.emit("open");
      for (const c of peer._conns) c.emit("close");
      vi.advanceTimersByTime(11);
    }
    expect(svc.getConnStatus()).toBe("disconnected");
    const statuses: ConnStatus[] = [];
    svc.onConnectionStatus((s) => statuses.push(s));
    window.dispatchEvent(new Event("pagehide"));
    window.dispatchEvent(
      new PageTransitionEvent("pageshow", { persisted: true }),
    );
    expect(statuses).toEqual([]);
    svc.disconnect();
  });

  it("a fresh connect cancels a pending retry instead of opening a second Peer", () => {
    const svc = new PeerClientService({
      retryIntervalMs: 50,
      retryTimeoutMs: 60_000,
    });
    svc.connect("HOST");
    driveOpen(FakePeer.instances[0]);
    FakePeer.instances[0]._lastConn?.emit("close");
    expect(svc.getConnStatus()).toBe("reconnecting");

    svc.connect("HOST");
    expect(FakePeer.instances).toHaveLength(2);
    vi.advanceTimersByTime(1_000);

    expect(FakePeer.instances).toHaveLength(2);
    expect(FakePeer.instances[1].destroyed).toBe(false);
    svc.disconnect();
  });

  it("a fresh connect destroys the Peer of the attempt it replaces", () => {
    const svc = new PeerClientService({
      retryIntervalMs: 50,
      retryTimeoutMs: 60_000,
    });
    svc.connect("HOST");
    driveOpen(FakePeer.instances[0]);

    svc.connect("HOST");

    expect(FakePeer.instances).toHaveLength(2);
    expect(FakePeer.instances[0].destroyed).toBe(true);
    expect(FakePeer.instances[1].destroyed).toBe(false);
    svc.disconnect();
  });

  it("disconnect() stops any pending retry", () => {
    const svc = new PeerClientService({
      retryIntervalMs: 50,
      retryTimeoutMs: 60_000,
    });
    svc.connect("HOST");
    driveOpen(FakePeer.instances[0]);

    FakePeer.instances[0]._lastConn?.emit("close");
    // Retry is scheduled but not yet fired
    svc.disconnect();

    vi.advanceTimersByTime(1000);
    // No new FakePeer should be constructed after disconnect
    expect(FakePeer.instances).toHaveLength(1);
  });
});

// queryRange: request/response round-trip + lifetime cleanup.
describe("PeerClientService.sendQueryRange", () => {
  beforeEach(() => {
    FakePeer.instances = [];
  });

  it("rejects if called before the conn is open", async () => {
    const svc = new PeerClientService();
    await expect(
      svc.sendQueryRange("data", "v.altitude", 0, 1_000),
    ).rejects.toThrow(/not connected/);
  });

  it("resolves when a matching query-range-response arrives", async () => {
    const { svc, peer } = connectedSvc();
    if (!peer._lastConn) throw new Error("expected an active peer connection");
    const conn = peer._lastConn;
    const sent: PeerMessage[] = [];
    conn.send = (msg: PeerMessage) => {
      sent.push(msg);
    };

    const pending = svc.sendQueryRange("data", "v.altitude", 0, 1_000);
    const first = sent[0];
    if (!first || first.type !== "query-range-request") {
      throw new Error("expected query-range-request");
    }

    fromHost(svc).send({
      type: "query-range-response",
      requestId: first.requestId,
      t: [100, 200],
      v: [1, 2],
    });

    await expect(pending).resolves.toEqual({ t: [100, 200], v: [1, 2] });
  });

  it("rejects when the host responds with an error", async () => {
    const { svc, peer } = connectedSvc();
    if (!peer._lastConn) throw new Error("expected an active peer connection");
    const conn = peer._lastConn;
    const sent: PeerMessage[] = [];
    conn.send = (msg: PeerMessage) => {
      sent.push(msg);
    };

    const pending = svc.sendQueryRange("data", "v.altitude", 0, 1_000);
    const first = sent[0];
    if (!first || first.type !== "query-range-request") {
      throw new Error("expected query-range-request");
    }

    fromHost(svc).send({
      type: "query-range-response",
      requestId: first.requestId,
      t: [],
      v: [],
      error: "source data has no queryRange",
    });

    await expect(pending).rejects.toThrow(/no queryRange/);
  });

  it("rejects pending queries when the connection drops", async () => {
    const { svc, peer } = connectedSvc();
    if (!peer._lastConn) throw new Error("expected an active peer connection");
    const conn = peer._lastConn;
    conn.send = () => {};

    const pending = svc.sendQueryRange("data", "v.altitude", 0, 1_000);
    conn.emit("close");

    await expect(pending).rejects.toThrow(/closed|disconnected/);
  });

  it("rejects pending queries on explicit disconnect()", async () => {
    const { svc, peer } = connectedSvc();
    if (!peer._lastConn) throw new Error("expected an active peer connection");
    const conn = peer._lastConn;
    conn.send = () => {};

    const pending = svc.sendQueryRange("data", "v.altitude", 0, 1_000);
    svc.disconnect();

    await expect(pending).rejects.toThrow(/disconnected/);
  });

  it("rejects with timeout when no response arrives within timeoutMs", async () => {
    vi.useFakeTimers();
    try {
      const svc = new PeerClientService();
      svc.connect("HOST");
      const peer = FakePeer.instances[0];
      peer.emit("open");
      peer._lastConn?.emit("open");
      if (!peer._lastConn)
        throw new Error("expected an active peer connection");
      peer._lastConn.send = () => {};

      const pending = svc
        .sendQueryRange("data", "v.altitude", 0, 1_000, undefined, 250)
        .catch((e: Error) => e);

      vi.advanceTimersByTime(250);
      const result = await pending;
      if (!(result instanceof Error)) {
        throw new Error(`expected a timeout Error, got: ${String(result)}`);
      }
      expect(result.message).toMatch(/queryRange timeout/);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("PeerClientService.sendUplinkRelay", () => {
  beforeEach(() => {
    FakePeer.instances = [];
  });

  const ARGS = { foo: "bar", n: 42 };

  it("rejects if called before the conn is open", async () => {
    const svc = new PeerClientService();
    await expect(
      svc.sendUplinkRelay("test-uplink", "doThing", ARGS),
    ).rejects.toThrow(/not connected/);
  });

  it("sends a uplink-relay-request carrying uplinkId/method/args and resolves with the result", async () => {
    const { svc, peer } = connectedSvc();
    if (!peer._lastConn) throw new Error("expected an active peer connection");
    const conn = peer._lastConn;
    const sent: PeerMessage[] = [];
    conn.send = (msg: PeerMessage) => {
      sent.push(msg);
    };

    const pending = svc.sendUplinkRelay("test-uplink", "doThing", ARGS);
    const first = sent[0];
    if (!first || first.type !== "uplink-relay-request") {
      throw new Error("expected uplink-relay-request");
    }
    expect(first.uplinkId).toBe("test-uplink");
    expect(first.method).toBe("doThing");
    expect(first.args).toEqual(ARGS);

    fromHost(svc).send({
      type: "uplink-relay-response",
      requestId: first.requestId,
      result: { ok: true },
    });

    await expect(pending).resolves.toEqual({ ok: true });
  });

  it("rejects when the host returns an error, preserving errorMeta on the rejected Error", async () => {
    const { svc, peer } = connectedSvc();
    if (!peer._lastConn) throw new Error("expected an active peer connection");
    const conn = peer._lastConn;
    const sent: PeerMessage[] = [];
    conn.send = (msg: PeerMessage) => {
      sent.push(msg);
    };

    const pending = svc.sendUplinkRelay("test-uplink", "doThing", ARGS);
    const first = sent[0];
    if (!first || first.type !== "uplink-relay-request") {
      throw new Error("expected uplink-relay-request");
    }

    fromHost(svc).send({
      type: "uplink-relay-response",
      requestId: first.requestId,
      error: "handle unavailable on host",
      errorMeta: { isScriptError: true },
    });

    await expect(pending).rejects.toThrow(/unavailable on host/);
    const err: unknown = await pending.catch((e: Error) => e);
    if (typeof err !== "object" || err === null) {
      throw new Error(`expected a rejection object, got: ${String(err)}`);
    }
    expect(Reflect.get(err, "meta")).toEqual({ isScriptError: true });
  });

  it("rejects with timeout when no response arrives within timeoutMs", async () => {
    vi.useFakeTimers();
    try {
      const svc = new PeerClientService();
      svc.connect("HOST");
      const peer = FakePeer.instances[0];
      peer.emit("open");
      peer._lastConn?.emit("open");
      if (!peer._lastConn)
        throw new Error("expected an active peer connection");
      peer._lastConn.send = () => {};

      const pending = svc
        .sendUplinkRelay("test-uplink", "doThing", ARGS, 100)
        .catch((e: Error) => e);

      vi.advanceTimersByTime(100);
      const result = await pending;
      if (!(result instanceof Error)) {
        throw new Error(`expected a rejection Error, got: ${String(result)}`);
      }
      expect(result.message).toMatch(
        /uplink relay timeout \(test-uplink\.doThing\)/,
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it("rejects pending relays when the connection drops", async () => {
    const svc = new PeerClientService();
    svc.connect("HOST");
    const peer = FakePeer.instances[0];
    peer.emit("open");
    peer._lastConn?.emit("open");
    if (!peer._lastConn) throw new Error("expected an active peer connection");
    peer._lastConn.send = () => {};

    const pending = svc.sendUplinkRelay("test-uplink", "doThing", ARGS);
    peer._lastConn.emit("close");

    await expect(pending).rejects.toThrow(/closed|disconnected/);
  });
});

describe("PeerClientService.sendBundleFetch", () => {
  beforeEach(() => {
    FakePeer.instances = [];
  });

  const BUNDLE_URL = "https://example.test/bundle.js";
  const EXPECTED_HASH = "sha256-deadbeef";

  it("reports the bytes of a bundle as its pieces arrive", async () => {
    const { svc, peer } = connectedSvc();
    const conn = peer._lastConn;
    if (!conn) throw new Error("expected an active peer connection");
    const sent: PeerMessage[] = [];
    conn.send = (msg: PeerMessage) => {
      sent.push(msg);
    };
    const progress: Array<[number, number]> = [];
    const pending = svc.sendBundleFetch(BUNDLE_URL, EXPECTED_HASH, {
      onProgress: (received, total) => progress.push([received, total]),
    });
    const request = sent[0];
    if (request?.type !== "uplink-bundle-request") {
      throw new Error("expected uplink-bundle-request");
    }

    const piece = () =>
      conn.dataChannel.dispatchEvent(
        new MessageEvent("message", { data: new ArrayBuffer(16_300) }),
      );
    piece();
    fromHost(svc).send({
      type: "uplink-bundle-size",
      requestId: request.requestId,
      byteLength: 40_000,
    });
    piece();
    piece();
    piece();
    fromHost(svc).send({
      type: "uplink-bundle-response",
      requestId: request.requestId,
      bytes: new Uint8Array(40_000),
    });
    await pending;
    piece();

    expect(progress).toEqual([
      [0, 40_000],
      [16_300, 40_000],
      [32_600, 40_000],
      [40_000, 40_000],
    ]);
  });

  it("rejects if called before the conn is open", async () => {
    const svc = new PeerClientService();
    await expect(
      svc.sendBundleFetch(BUNDLE_URL, EXPECTED_HASH),
    ).rejects.toThrow(/not connected/);
  });

  it("sends an uplink-bundle-request carrying bundleUrl/expectedHash and resolves with an ArrayBuffer of the returned bytes", async () => {
    const { svc, peer } = connectedSvc();
    if (!peer._lastConn) throw new Error("expected an active peer connection");
    const conn = peer._lastConn;
    const sent: PeerMessage[] = [];
    conn.send = (msg: PeerMessage) => {
      sent.push(msg);
    };

    const pending = svc.sendBundleFetch(BUNDLE_URL, EXPECTED_HASH);
    const first = sent[0];
    if (!first || first.type !== "uplink-bundle-request") {
      throw new Error("expected uplink-bundle-request");
    }
    expect(first.bundleUrl).toBe(BUNDLE_URL);
    expect(first.expectedHash).toBe(EXPECTED_HASH);

    const wireBytes = new Uint8Array([1, 2, 3, 4, 5]);
    fromHost(svc).send({
      type: "uplink-bundle-response",
      requestId: first.requestId,
      bytes: wireBytes,
    });

    const result = await pending;
    expect(result).toBeInstanceOf(ArrayBuffer);
    expect(new Uint8Array(result)).toEqual(wireBytes);
  });

  it("resolves with bytes the loader can hash when the wire delivers an ArrayBuffer, as BinaryPack unpacks them", async () => {
    const { svc, peer } = connectedSvc();
    if (!peer._lastConn) throw new Error("expected an active peer connection");
    const sent: PeerMessage[] = [];
    peer._lastConn.send = (msg: PeerMessage) => {
      sent.push(msg);
    };

    const pending = svc.sendBundleFetch(BUNDLE_URL, EXPECTED_HASH);
    const first = sent[0];
    if (!first || first.type !== "uplink-bundle-request") {
      throw new Error("expected uplink-bundle-request");
    }

    const wireBytes = new Uint8Array([1, 2, 3, 4, 5]).buffer;
    fromHost(svc).send({
      type: "uplink-bundle-response",
      requestId: first.requestId,
      bytes: wireBytes,
    });

    const result = await pending;
    expect(result).toBeInstanceOf(ArrayBuffer);
    await expect(sha256Integrity(result)).resolves.toMatch(
      /^sha256-[0-9a-f]{64}$/,
    );
  });

  it("rejects when the host reports an error (e.g. hash mismatch or fetch failure)", async () => {
    const { svc, peer } = connectedSvc();
    if (!peer._lastConn) throw new Error("expected an active peer connection");
    const conn = peer._lastConn;
    const sent: PeerMessage[] = [];
    conn.send = (msg: PeerMessage) => {
      sent.push(msg);
    };

    const pending = svc.sendBundleFetch(BUNDLE_URL, EXPECTED_HASH);
    const first = sent[0];
    if (!first || first.type !== "uplink-bundle-request") {
      throw new Error("expected uplink-bundle-request");
    }

    fromHost(svc).send({
      type: "uplink-bundle-response",
      requestId: first.requestId,
      error: "bundle hash sha256-actual != expected sha256-deadbeef",
    });

    await expect(pending).rejects.toThrow(/hash sha256-actual/);
  });

  it("rejects with timeout when no response arrives within timeoutMs", async () => {
    vi.useFakeTimers();
    try {
      const svc = new PeerClientService();
      svc.connect("HOST");
      const peer = FakePeer.instances[0];
      peer.emit("open");
      peer._lastConn?.emit("open");
      if (!peer._lastConn)
        throw new Error("expected an active peer connection");
      peer._lastConn.send = () => {};

      const pending = svc
        .sendBundleFetch(BUNDLE_URL, EXPECTED_HASH, { timeoutMs: 100 })
        .catch((e: Error) => e);

      vi.advanceTimersByTime(100);
      const result = await pending;
      if (!(result instanceof Error)) {
        throw new Error(`expected a rejection Error, got: ${String(result)}`);
      }
      expect(result.message).toMatch(
        /bundle fetch timeout \(https:\/\/example\.test\/bundle\.js\)/,
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it("fails a bundle or manifest request as a lost connection, whether the link is down or drops under it", async () => {
    const down = new PeerClientService();
    await expect(
      down.sendBundleFetch(BUNDLE_URL, EXPECTED_HASH),
    ).rejects.toBeInstanceOf(PeerConnectionLostError);
    await expect(down.sendManifestFetch(BUNDLE_URL)).rejects.toBeInstanceOf(
      PeerConnectionLostError,
    );

    const { svc, peer } = connectedSvc();
    const conn = peer._lastConn;
    if (!conn) throw new Error("expected an active peer connection");
    conn.send = () => {};
    const outcomes = Promise.allSettled([
      svc.sendBundleFetch(BUNDLE_URL, EXPECTED_HASH),
      svc.sendManifestFetch(BUNDLE_URL),
    ]);
    svc.disconnect();
    for (const outcome of await outcomes) {
      expect(outcome).toMatchObject({
        status: "rejected",
        reason: expect.any(PeerConnectionLostError),
      });
    }
  });

  it("rejects pending bundle fetches when the connection drops", async () => {
    const svc = new PeerClientService();
    svc.connect("HOST");
    const peer = FakePeer.instances[0];
    peer.emit("open");
    peer._lastConn?.emit("open");
    if (!peer._lastConn) throw new Error("expected an active peer connection");
    peer._lastConn.send = () => {};

    const pending = svc.sendBundleFetch(BUNDLE_URL, EXPECTED_HASH);
    peer._lastConn.emit("close");

    await expect(pending).rejects.toThrow(/closed|disconnected/);
  });
});

describe("PeerClientService.sendFlightRpc", () => {
  beforeEach(() => {
    FakePeer.instances = [];
  });

  it("resolves with the host's result on a matching response", async () => {
    const { svc, peer } = connectedSvc();
    if (!peer._lastConn) throw new Error("expected an active peer connection");
    const conn = peer._lastConn;
    const sent: PeerMessage[] = [];
    conn.send = (msg: PeerMessage) => {
      sent.push(msg);
    };

    const pending = svc.sendFlightRpc({ op: "list" });
    const first = sent[0];
    if (!first || first.type !== "flight-rpc-request") {
      throw new Error("expected flight-rpc-request");
    }

    const result = [{ id: "f1", vesselName: "Hopper" }];
    fromHost(svc).send({
      type: "flight-rpc-response",
      requestId: first.requestId,
      result,
    });

    await expect(pending).resolves.toEqual(result);
  });

  it("rejects when the host returns an error", async () => {
    const { svc, peer } = connectedSvc();
    if (!peer._lastConn) throw new Error("expected an active peer connection");
    const conn = peer._lastConn;
    const sent: PeerMessage[] = [];
    conn.send = (msg: PeerMessage) => {
      sent.push(msg);
    };

    const pending = svc.sendFlightRpc({ op: "delete", id: "missing" });
    const first = sent[0];
    if (!first || first.type !== "flight-rpc-request") {
      throw new Error("expected flight-rpc-request");
    }

    fromHost(svc).send({
      type: "flight-rpc-response",
      requestId: first.requestId,
      error: "buffered data source not registered",
    });

    await expect(pending).rejects.toThrow(/buffered data source/);
  });

  it("rejects pending RPCs when the connection drops", async () => {
    const { svc, peer } = connectedSvc();
    if (!peer._lastConn) throw new Error("expected an active peer connection");
    peer._lastConn.send = () => {};

    const pending = svc.sendFlightRpc({ op: "list" });
    peer._lastConn.emit("close");

    await expect(pending).rejects.toThrow(/closed|disconnected/);
  });

  it("waits for connection if called before the conn is open, then sends", async () => {
    const svc = new PeerClientService();
    svc.connect("HOST");
    const peer = FakePeer.instances[0];

    // Kick off the RPC BEFORE peer.open / conn.open fire: unhandled, this would surface as an uncaught "not connected" rejection.
    const pending = svc.sendFlightRpc({ op: "list" });

    // Flush any synchronous resolution paths.
    await Promise.resolve();

    // Now finish the handshake. sendFlightRpc should send + resolve.
    peer.emit("open");
    peer._lastConn?.emit("open");
    if (!peer._lastConn) throw new Error("expected an active peer connection");

    const sent: PeerMessage[] = [];
    peer._lastConn.send = (msg: PeerMessage) => {
      sent.push(msg);
    };

    // Wait for the queued send to flush, then locate the flight RPC.
    await new Promise((r) => setTimeout(r, 0));
    const req = sent.find((m) => m.type === "flight-rpc-request");
    if (!req || req.type !== "flight-rpc-request") {
      throw new Error("expected flight-rpc-request after connect");
    }

    peer._lastConn.emit("data", {
      type: "flight-rpc-response",
      requestId: req.requestId,
      result: [],
    } satisfies PeerMessage);

    await expect(pending).resolves.toEqual([]);
  });

  it("flight-change pushes update getCurrentFlight + fire onFlightChange", () => {
    const { svc } = connectedSvc();
    const seen: Array<unknown> = [];
    svc.onFlightChange((f) => seen.push(f));
    expect(svc.getCurrentFlight()).toBeNull();

    const flight = {
      id: "f1",
      vesselName: "Hopper",
      launchedAt: 0,
      lastSampleAt: 1,
      lastMissionTime: 0,
      sampleCount: 1,
    };
    fromHost(svc).send({
      type: "flight-change",
      flight,
    });

    expect(svc.getCurrentFlight()).toEqual(flight);
    // onFlightChange fires once on subscribe with the cached snapshot, then again on every push.
    expect(seen).toEqual([null, flight]);
  });
});

describe("PeerClientService: GO/NO-GO broadcasts", () => {
  describe("reopened poll sticky replay", () => {
    it("replays a reopened poll to a widget that mounts after the message landed", async () => {
      const svc = new PeerClientService();
      fromHost(svc).send({ type: "gonogo-reset", reopened: true });

      const received: boolean[] = [];
      svc.onGonogoReset((reopened) => received.push(reopened));
      await Promise.resolve();
      expect(received).toEqual([true]);
    });

    it("does not replay once the poll was closed again", async () => {
      const svc = new PeerClientService();
      fromHost(svc).send({ type: "gonogo-reset", reopened: true });
      fromHost(svc).send({ type: "gonogo-reset", reopened: false });

      const received: boolean[] = [];
      svc.onGonogoReset((reopened) => received.push(reopened));
      await Promise.resolve();
      expect(received).toEqual([]);
    });
  });

  describe("countdown sticky replay", () => {
    beforeEach(() => {
      vi.useFakeTimers();
    });
    afterEach(() => {
      vi.useRealTimers();
    });

    // gonogo-countdown-start is a fire-and-forget broadcast.
    it("replays a running countdown to a late subscriber", async () => {
      const svc = new PeerClientService();
      const t0Ms = Date.now() + 8_000;
      fromHost(svc).send({
        type: "gonogo-countdown-start",
        remainingMs: 8_000,
      });

      const received: number[] = [];
      svc.onGonogoCountdownStart((t) => received.push(t));
      // Replay is deferred a microtask so subscribe-then-replay can't re-enter React render.
      await Promise.resolve();
      expect(received).toEqual([t0Ms]);
    });

    it("does not replay after the countdown was cancelled", async () => {
      const svc = new PeerClientService();
      fromHost(svc).send({
        type: "gonogo-countdown-start",
        remainingMs: 8_000,
      });
      fromHost(svc).send({
        type: "gonogo-countdown-cancel",
        reason: "no-go",
      });

      const received: number[] = [];
      svc.onGonogoCountdownStart((t) => received.push(t));
      await Promise.resolve();
      expect(received).toEqual([]);
    });

    it("does not replay a countdown whose t0 already passed", async () => {
      const svc = new PeerClientService();
      fromHost(svc).send({
        type: "gonogo-countdown-start",
        remainingMs: -1_000,
      });

      const received: number[] = [];
      svc.onGonogoCountdownStart((t) => received.push(t));
      await Promise.resolve();
      expect(received).toEqual([]);
    });

    it("shows two stations the same time left whatever their clocks read or their frames' delay", async () => {
      const real = Date.parse("2026-10-28T20:30:00Z");
      const clockOffsetMs = { a: -7_000, b: 4_000 };
      const latencyMs = { a: 20, b: 180 };
      const t0 = { a: 0, b: 0 };

      for (const id of ["a", "b"] as const) {
        const svc = new PeerClientService();
        svc.onGonogoCountdownStart((t) => {
          t0[id] = t;
        });
        vi.setSystemTime(real + latencyMs[id] + clockOffsetMs[id]);
        fromHost(svc).send({
          type: "gonogo-countdown-start",
          remainingMs: 10_000,
        });
        await Promise.resolve();
      }

      const readAt = real + 3_000;
      const left = (id: "a" | "b") =>
        secondsUntil(t0[id], readAt + clockOffsetMs[id]);
      expect(left("a")).toBeCloseTo(7, 0);
      expect(Math.abs(left("a") - left("b"))).toBeLessThan(0.2);
    });

    it("still delivers live countdown events to existing subscribers exactly once", async () => {
      const svc = new PeerClientService();
      const received: number[] = [];
      svc.onGonogoCountdownStart((t) => received.push(t));

      const t0Ms = Date.now() + 8_000;
      fromHost(svc).send({
        type: "gonogo-countdown-start",
        remainingMs: 8_000,
      });
      await Promise.resolve();
      expect(received).toEqual([t0Ms]);
    });
  });
});

// ---------------------------------------------------------------------------
// Sitrep telemetry-stream forwarding: the wire-level plumbing `PeerTransport`
// (packages/app/src/telemetry/PeerTransport.ts) builds on. `PeerTransport`
// itself is tested against a duck-typed fake of this service
// (`PeerTransport.test.ts`); these tests cover the real dispatcher wiring +
// `sendSitrepCommand`'s wire message, which that fake stands in for.
// ---------------------------------------------------------------------------
describe("PeerClientService: sitrep frame/command dispatcher wiring", () => {
  it("dispatches sitrep-frame to onSitrepFrame listeners, unwrapped to the raw ServerMessage", () => {
    const svc = new PeerClientService();
    const received: ServerMessage[] = [];
    svc.onSitrepFrame((m) => received.push(m));

    const message: ServerMessage = {
      type: "stream-data",
      topic: "vessel.orbit",
      payload: { apoapsis: 1 },
      meta: makeMeta(),
    };
    fromHost(svc).send({
      type: "sitrep-frame",
      message,
    });

    expect(received).toEqual([message]);
  });

  it("dispatches sitrep-command-response to onSitrepCommandResponse listeners", () => {
    const svc = new PeerClientService();
    const received: Array<[string, unknown, Meta]> = [];
    svc.onSitrepCommandResponse((requestId, result, meta) =>
      received.push([requestId, result, meta]),
    );

    const meta = makeMeta();
    fromHost(svc).send({
      type: "sitrep-command-response",
      requestId: "c0",
      result: { ok: true },
      meta,
    });

    expect(received).toEqual([["c0", { ok: true }, meta]]);
  });

  it("gives a path answer sent as bytes to its listeners as the points it was", async () => {
    const svc = new PeerClientService();
    const received: unknown[] = [];
    svc.onSitrepCommandResponse((_requestId, result) => received.push(result));
    const live = liveClient();
    const { result } = live.client.dispatch("system.trajectory.fromState", {});
    live.answer([
      wirePath(40),
      { solved: false, refusal: "No path could be computed.", states: [] },
    ]);
    const whole = await result;
    live.dispose();
    const overTheLink = <M extends object>(message: M) =>
      unpack(pack(message as Packable) as ArrayBuffer) as M;
    /* What a station was given before: the client's own answer, each value written by the link's packer. */
    const expected = overTheLink({ result: whole }).result;
    const packed = packPaths(whole);
    if (!packed) throw new Error("the answer did not pack");

    fromHost(svc).send(
      overTheLink({
        type: "sitrep-command-response",
        requestId: "c0",
        ...packed,
        meta: makeMeta(),
      }),
    );

    expect(received).toEqual([expected]);
  });

  it("gives a history answer sent as bytes to its listeners as the frames it was", async () => {
    const svc = new PeerClientService();
    const received: unknown[] = [];
    svc.onSitrepHistory((id, frames) => received.push([id, frames]));
    const frames = [
      {
        type: "stream-data" as const,
        topic: "vessel.flight",
        payload: { altitude: 1, mass: 5.2915158e22 },
        meta: makeMeta(),
      },
    ];
    const packed = await packHistory(frames as never);
    if (!packed) throw new Error("the frames were not packed");

    fromHost(svc).send({
      type: "sitrep-history-response",
      id: "h0",
      ...packed,
      /* The link hands a sent Uint8Array back as a plain ArrayBuffer. */
      json: packed.json.buffer.slice(0) as never,
    });

    await vi.waitFor(() => expect(received).toEqual([["h0", frames]]));
  });

  it("gives a history answer sent as the frames themselves to its listeners", () => {
    const svc = new PeerClientService();
    const received: unknown[] = [];
    svc.onSitrepHistory((id, frames) => received.push([id, frames]));
    const frames = [
      {
        type: "stream-data" as const,
        topic: "body.map",
        payload: [new Uint8Array([1, 2, 3])],
        meta: makeMeta(),
      },
    ];

    fromHost(svc).send({ type: "sitrep-history-response", id: "h1", frames });

    expect(received).toEqual([["h1", frames]]);
  });

  it("dispatches sitrep-command-error to onSitrepCommandError listeners", () => {
    const svc = new PeerClientService();
    const received: Array<[string, string, string]> = [];
    svc.onSitrepCommandError((requestId, code, message) =>
      received.push([requestId, code, message]),
    );

    fromHost(svc).send({
      type: "sitrep-command-error",
      requestId: "c0",
      code: "E_LOST",
      message: "no confirmation",
    });

    expect(received).toEqual([["c0", "E_LOST", "no confirmation"]]);
  });

  it("sendSitrepCommand sends a sitrep-command-request wire message", () => {
    FakePeer.instances = [];
    const svc = new PeerClientService();
    svc.connect("HOST");
    const peer = FakePeer.instances[0];
    peer.emit("open");
    peer._lastConn?.emit("open");
    if (!peer._lastConn) throw new Error("expected an active peer connection");
    const sent: PeerMessage[] = [];
    peer._lastConn.send = (msg: PeerMessage) => {
      sent.push(msg);
    };

    svc.sendSitrepCommand(
      "c0",
      "vessel.control.setSas",
      { enabled: true },
      "Enable SAS",
      "vessel/control",
      undefined,
      { seenBootId: "run-a", seenEpoch: 2 },
    );

    expect(sent).toEqual([
      {
        type: "sitrep-command-request",
        requestId: "c0",
        command: "vessel.control.setSas",
        label: "Enable SAS",
        topic: "vessel/control",
        seenBootId: "run-a",
        seenEpoch: 2,
        args: { enabled: true },
      },
    ]);
  });
});
