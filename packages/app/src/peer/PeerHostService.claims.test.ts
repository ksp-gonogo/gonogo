import { afterEach, describe, expect, it, vi } from "vitest";
import { HostJobs } from "../hosting/HostJobs";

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

    readonly sent: unknown[] = [];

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

import { setActiveTelemetryClientForTests } from "@ksp-gonogo/sitrep-client";
import { COMMAND_LOST, FaultCode } from "@ksp-gonogo/sitrep-sdk";
import { type Packable, pack, unpack } from "peerjs-js-binarypack";
import { approveConnection } from "../test/approveStation";
import { liveClient, wirePath } from "../test/livePathReply";
import { PeerHostService, STATION_RELAY_ANSWERS_MOST } from "./PeerHostService";
import { unpackHistory } from "./packedHistory";
import { unpackPaths } from "./packedPaths";

/** `message` as a station holds it once the link's own packer has carried it. */
const overTheLink = (message: object) =>
  unpack(pack(message as Packable) as ArrayBuffer) as {
    result: unknown;
    points?: ArrayBuffer;
  };

const isPackedHistoryAnswer = (
  message: unknown,
): message is { id: string; json: Uint8Array } =>
  typeof message === "object" &&
  message !== null &&
  "type" in message &&
  message.type === "sitrep-history-response" &&
  "id" in message &&
  typeof message.id === "string" &&
  "json" in message &&
  message.json instanceof Uint8Array;

type FakeConn = InstanceType<typeof FakeHub.DataConnection>;

async function connectStation(
  host: PeerHostService,
  peerId: string,
  credential: string,
): Promise<FakeConn> {
  const peer = FakeHub.Peer.registry.get(host.peerId ?? "");
  if (!peer) throw new Error("host peer not registered");
  const conn = new FakeHub.DataConnection(peerId, true);
  peer.emit("connection", conn);
  conn.emit("open");
  await Promise.resolve();
  approveConnection(conn, credential);
  await Promise.resolve();
  conn.sent.length = 0;
  return conn;
}

async function startedHost(): Promise<PeerHostService> {
  const host = new PeerHostService();
  await host.start();
  await Promise.resolve();
  return host;
}

/** A host client whose command results the test settles by hand. */
function controllableClient() {
  const raw = new Set<(message: unknown) => void>();
  const settle = new Map<
    string,
    { resolve: (v: unknown) => void; reject: (e: unknown) => void }
  >();
  setActiveTelemetryClientForTests({
    dispatch: (
      _command: string,
      _args: unknown,
      _label: string,
      _topic: string,
      _vantage: string | undefined,
      requestId?: string,
    ) => {
      const id = requestId ?? "c1";
      const result = new Promise<unknown>((resolve, reject) => {
        settle.set(id, { resolve, reject });
      });
      return { requestId: id, result };
    },
    onRawMessage: (listener: (message: unknown) => void) => {
      raw.add(listener);
      return () => raw.delete(listener);
    },
  } as never);
  return Object.assign(settle, { raw });
}

function send(conn: FakeConn, requestId: string): void {
  conn.emit("data", {
    type: "sitrep-command-request",
    requestId,
    command: "vessel.control.throttle",
    label: "",
    topic: "",
    args: {},
  });
}

function claim(conn: FakeConn, requestIds: string[]): void {
  conn.emit("data", { type: "sitrep-claim", requestIds });
}

const answersTo = (conn: FakeConn, requestId: string) =>
  conn.sent.filter(
    (m) =>
      typeof m === "object" &&
      m !== null &&
      (m as { requestId?: string }).requestId === requestId,
  );

async function flush(): Promise<void> {
  for (let i = 0; i < 5; i++) await Promise.resolve();
}

describe("a station's claim for the answer to its command", () => {
  afterEach(() => {
    setActiveTelemetryClientForTests(undefined);
    FakeHub.reset();
    localStorageMock.clear();
  });

  it("delivers the answer of a command still running when the station rejoins on a new link", async () => {
    const host = await startedHost();
    const settle = controllableClient();
    const first = await connectStation(host, "station-a-1", "cred-a");
    send(first, "a-0");
    await flush();
    first.close();

    const second = await connectStation(host, "station-a-2", "cred-a");
    claim(second, ["a-0"]);
    await flush();
    expect(answersTo(second, "a-0")).toEqual([]);

    settle.get("a-0")?.resolve({ applied: true });
    await flush();

    expect(answersTo(second, "a-0")).toMatchObject([
      { type: "sitrep-command-response", result: { applied: true } },
    ]);
    host.stop();
  });

  it("sends a path answer's points as bytes, and holds them as bytes for a claim", async () => {
    const host = await startedHost();
    const paths = [
      wirePath(500),
      { solved: false, refusal: "No path could be computed.", states: [] },
      wirePath(300, 9000),
    ];
    /* What a station was given before: the client's own answer, each value written by the link's packer. */
    const before = liveClient();
    const whole = before.client.dispatch("system.trajectory.fromState", {});
    before.answer(paths);
    const expected = overTheLink({ result: await whole.result }).result;
    before.dispose();

    const live = liveClient();
    setActiveTelemetryClientForTests(live.client);
    const conn = await connectStation(host, "station-a-1", "cred-a");
    conn.emit("data", {
      type: "sitrep-command-request",
      requestId: "a-0",
      command: "system.trajectory.fromState",
      label: "",
      topic: "",
      args: {},
    });
    await flush();
    live.answer(paths);
    await flush();

    const [answer] = answersTo(conn, "a-0") as {
      result: unknown;
      points?: Uint8Array;
    }[];
    expect(answer.points?.byteLength).toBe(800 * 56);
    const arrived = overTheLink(answer);
    expect(unpackPaths(arrived.result, arrived.points)).toEqual(expected);

    claim(conn, ["a-0"]);
    await flush();
    expect(answersTo(conn, "a-0")[1]).toBe(answer);
    live.dispose();
    host.stop();
  });

  it("answers a history request with the frames as bytes", async () => {
    const host = await startedHost();
    const frames = Array.from({ length: 40 }, (_, n) => ({
      type: "stream-data" as const,
      topic: "vessel.flight",
      payload: { altitude: n, mass: 5.2915158e22 },
      meta: { validAt: n, deliveredAt: n, quality: 1 },
    }));
    const asked: unknown[] = [];
    host.attachSitrepSink({
      subscribe: () => () => {},
      requestRate: () => () => {},
      cachedFrames: () => [],
      history: (topic, fromUt, toUt) => {
        asked.push([topic, fromUt, toUt]);
        return frames as never;
      },
    });
    const conn = await connectStation(host, "station-a-1", "cred-a");
    conn.emit("data", {
      type: "sitrep-history-request",
      id: "h0",
      topic: "vessel.flight",
      fromUt: 0,
      toUt: 40,
    });
    await vi.waitFor(() =>
      expect(conn.sent).toContainEqual(
        expect.objectContaining({ type: "sitrep-history-response" }),
      ),
    );

    expect(asked).toEqual([["vessel.flight", 0, 40]]);
    const [answer] = conn.sent.filter(isPackedHistoryAnswer);
    expect(answer.id).toBe("h0");
    expect(answer.json).toBeInstanceOf(Uint8Array);
    expect(await unpackHistory(answer)).toEqual(frames);
    host.stop();
  });

  it("answers a history request for frames that hold bytes with the frames themselves", async () => {
    const host = await startedHost();
    const frames = [
      {
        type: "stream-data" as const,
        topic: "body.map",
        payload: [new Uint8Array([1, 2, 3])],
        meta: { validAt: 1, deliveredAt: 1, quality: 1 },
      },
    ];
    host.attachSitrepSink({
      subscribe: () => () => {},
      requestRate: () => () => {},
      cachedFrames: () => [],
      history: () => frames as never,
    });
    const conn = await connectStation(host, "station-a-1", "cred-a");
    conn.emit("data", {
      type: "sitrep-history-request",
      id: "h1",
      topic: "body.map",
      fromUt: 0,
      toUt: 2,
    });

    await vi.waitFor(() =>
      expect(conn.sent).toContainEqual({
        type: "sitrep-history-response",
        id: "h1",
        frames,
      }),
    );
    host.stop();
  });

  it("replays an answer that arrived while the station was away", async () => {
    const host = await startedHost();
    const settle = controllableClient();
    const first = await connectStation(host, "station-a-1", "cred-a");
    send(first, "a-0");
    await flush();
    first.close();
    settle.get("a-0")?.resolve({ applied: true });
    await flush();

    const second = await connectStation(host, "station-a-2", "cred-a");
    claim(second, ["a-0"]);
    await flush();

    expect(answersTo(second, "a-0")).toMatchObject([
      { type: "sitrep-command-response", result: { applied: true } },
    ]);
    host.stop();
  });

  it("says it holds no answer for a command it never saw", async () => {
    const host = await startedHost();
    controllableClient();
    const conn = await connectStation(host, "station-a-1", "cred-a");
    claim(conn, ["a-9"]);
    await flush();

    expect(answersTo(conn, "a-9")).toMatchObject([
      { type: "sitrep-command-error", code: FaultCode.ReplyNotReceived },
    ]);
    host.stop();
  });

  it("keeps a bounded size of answers through a long run of large ones, the newest always", async () => {
    const host = await startedHost();
    const settle = controllableClient();
    const conn = await connectStation(host, "station-a-1", "cred-a");
    const answer = { states: "s".repeat(STATION_RELAY_ANSWERS_MOST / 8) };
    const sent = 100;
    for (let i = 0; i < sent; i++) {
      send(conn, `a-${i}`);
      await flush();
      settle.get(`a-${i}`)?.resolve(answer);
      await flush();
    }
    conn.sent.length = 0;

    claim(
      conn,
      Array.from({ length: sent }, (_, i) => `a-${i}`),
    );
    await flush();

    const held = conn.sent.filter(
      (m) =>
        typeof m === "object" &&
        m !== null &&
        "type" in m &&
        m.type === "sitrep-command-response",
    );
    const size = held.reduce<number>(
      (sum, m) => sum + JSON.stringify(m).length,
      0,
    );
    expect(held.length).toBeGreaterThan(1);
    expect(size).toBeLessThanOrEqual(STATION_RELAY_ANSWERS_MOST);
    expect(answersTo(conn, `a-${sent - 1}`)).toMatchObject([
      { type: "sitrep-command-response" },
    ]);
    expect(answersTo(conn, "a-0")).toMatchObject([
      { type: "sitrep-command-error", code: FaultCode.ReplyNotReceived },
    ]);
    host.stop();
  });

  it("keeps the newest answer when it alone is past the bound", async () => {
    const host = await startedHost();
    const settle = controllableClient();
    const conn = await connectStation(host, "station-a-1", "cred-a");
    for (const id of ["a-0", "a-1"]) {
      send(conn, id);
      await flush();
      settle
        .get(id)
        ?.resolve({ states: "s".repeat(STATION_RELAY_ANSWERS_MOST + 1) });
      await flush();
    }
    conn.sent.length = 0;

    claim(conn, ["a-0", "a-1"]);
    await flush();

    expect(answersTo(conn, "a-0")).toMatchObject([
      { type: "sitrep-command-error", code: FaultCode.ReplyNotReceived },
    ]);
    expect(answersTo(conn, "a-1")).toMatchObject([
      { type: "sitrep-command-response" },
    ]);
    host.stop();
  });

  it("never hands one station the answer to another station's command", async () => {
    const host = await startedHost();
    const settle = controllableClient();
    const a = await connectStation(host, "station-a-1", "cred-a");
    send(a, "a-0");
    await flush();
    settle.get("a-0")?.resolve({ applied: true });
    await flush();

    const b = await connectStation(host, "station-b-1", "cred-b");
    claim(b, ["a-0"]);
    await flush();

    expect(answersTo(b, "a-0")).toMatchObject([
      { type: "sitrep-command-error", code: FaultCode.ReplyNotReceived },
    ]);
    host.stop();
  });

  it("sends the station the game's answer to a command the host called lost, when it comes after all", async () => {
    const host = await startedHost();
    const client = controllableClient();
    const conn = await connectStation(host, "station-a-1", "cred-a");
    send(conn, "a-0");
    await flush();

    client.get("a-0")?.reject(
      Object.assign(new Error("no reply by the predicted time"), {
        code: COMMAND_LOST,
      }),
    );
    await flush();
    expect(answersTo(conn, "a-0")).toMatchObject([
      { type: "sitrep-command-error", code: COMMAND_LOST },
    ]);

    for (const listener of client.raw) {
      listener({
        type: "command-response",
        requestId: "a-0",
        result: { success: true },
      });
    }
    await flush();

    expect(answersTo(conn, "a-0")).toMatchObject([
      { type: "sitrep-command-error", code: COMMAND_LOST },
      { type: "sitrep-command-response", result: { success: true } },
    ]);
    host.stop();
  });
});
