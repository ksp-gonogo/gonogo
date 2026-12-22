import type { ModeLayer } from "@ksp-gonogo/sitrep-client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PeerHostService } from "../peer/PeerHostService";
import { joined, unpack } from "../peer/packLayer";
import type { PeerMessage } from "../peer/protocol";
import { approveConnection } from "../test/approveStation";

type Listener = (...args: unknown[]) => void;

const { FakePeer } = vi.hoisted(() => {
  class FakePeer {
    private listeners = new Map<string, Listener[]>();
    static last: FakePeer | null = null;
    disconnected = false;
    constructor(_id?: string) {
      FakePeer.last = this;
      queueMicrotask(() => this.emit("open", "FAKE-PEER-ID"));
    }
    on(event: string, cb: Listener) {
      const bucket = this.listeners.get(event) ?? [];
      bucket.push(cb);
      this.listeners.set(event, bucket);
    }
    emit(event: string, ...args: unknown[]) {
      this.listeners.get(event)?.forEach((cb) => {
        cb(...args);
      });
    }
    reconnect() {}
    destroy() {}
  }
  return { FakePeer };
});

class FakeDataConnection {
  private listeners = new Map<string, Listener[]>();
  peer = "remote-peer";
  sent: PeerMessage[] = [];
  on(event: string, cb: Listener) {
    const bucket = this.listeners.get(event) ?? [];
    bucket.push(cb);
    this.listeners.set(event, bucket);
  }
  emit(event: string, ...args: unknown[]) {
    this.listeners.get(event)?.forEach((cb) => {
      cb(...args);
    });
  }
  send(msg: PeerMessage) {
    this.sent.push(msg);
  }
  close() {}
}

vi.mock("peerjs", () => ({ default: FakePeer }));

const isLayer = (msg: PeerMessage) => msg.type.startsWith("mode-layer");

const noise = (length: number) => {
  let seed = 1;
  return Array.from({ length }, () => {
    seed = (seed * 48_271) % 2_147_483_647;
    return String.fromCharCode(33 + (seed % 90));
  }).join("");
};

/** The layer messages a station was sent, in order, each packed one put back together. Fails on a piece without the pieces before it. */
async function layersOf(conn: FakeDataConnection): Promise<unknown[]> {
  const whole: unknown[] = [];
  let parts: (ArrayBuffer | Uint8Array)[] = [];
  for (const msg of conn.sent) {
    if (msg.type === "mode-layer") whole.push(msg);
    if (msg.type !== "mode-layer-packed") continue;
    expect(msg.part?.index ?? 0).toBe(parts.length);
    parts.push(msg.gz);
    if (msg.part && msg.part.index < msg.part.of - 1) continue;
    whole.push(await unpack(joined(parts)));
    parts = [];
  }
  return whole;
}

/** A station joining is sent the mode layer once, through the paced and packed path. */
describe("the mode layer a joining station is sent", () => {
  beforeEach(() => {
    FakePeer.last = null;
    localStorage.clear();
    vi.stubGlobal(
      "fetch",
      vi.fn(() => Promise.reject(new Error("no network in test"))),
    );
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("is sent once", async () => {
    const host = new PeerHostService();
    host.setModeLayer({
      mode: "planning",
      entry: 1,
      modelled: true,
      frames: ["{}"],
    });
    await host.start();
    const conn = new FakeDataConnection();
    if (!FakePeer.last) throw new Error("no fake peer");
    FakePeer.last.emit("connection", conn);
    conn.emit("open");
    approveConnection(conn);
    await host["layerQueue"];

    const layers = conn.sent.filter((m) => m.type === "mode-layer");
    const packed = conn.sent.filter((m) => m.type === "mode-layer-packed");
    expect(layers.length + (packed.length > 0 ? 1 : 0)).toBe(1);
    host.stop();
  });

  /* The points are the three sends the joined station is given: two pieces of one layer, then the change that follows it. */
  it.each([
    1, 2, 3,
  ])("is sent only whole layers first when it joins at send %i of the layers going out", async (joinAt) => {
    const host = new PeerHostService();
    host.layerPause = async () => {};
    let now = 0;
    host.layerNow = () => (now += 1_000);
    await host.start();
    const join = (peer: string) => {
      const conn = new FakeDataConnection();
      conn.peer = peer;
      if (!FakePeer.last) throw new Error("no fake peer");
      FakePeer.last.emit("connection", conn);
      conn.emit("open");
      approveConnection(conn);
      return conn;
    };
    const first = join("first");
    await host["layerQueue"];

    let late: FakeDataConnection | undefined;
    let sends = 0;
    const send = first.send.bind(first);
    first.send = (msg) => {
      send(msg);
      if (isLayer(msg) && ++sends === joinAt) late = join("late");
    };

    /* Frames that do not compress, so the layer goes in more than one piece. */
    const frames = [noise(60_000)];
    const run = (weight: number) => ({ samples: [], weight });
    const layer: ModeLayer = {
      mode: "planning",
      entry: 1,
      modelled: true,
      revision: 1,
      frames,
    };
    host.setModeLayer({ ...layer, runs: [run(1)] });
    await host["layerQueue"];
    host.setModeLayer({ ...layer, runs: [run(1), run(2)] });
    await host["layerQueue"];
    await host["layerQueue"];

    if (!late) throw new Error("the second station never joined");
    const received = await layersOf(late);
    expect(received[0]).not.toHaveProperty("reuse");
    expect(received.at(-1)).toBeDefined();
    host.stop();
  });
});
