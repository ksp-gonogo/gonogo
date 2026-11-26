import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PeerHostService } from "../peer/PeerHostService";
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
  sent: unknown[] = [];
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
  send(msg: unknown) {
    this.sent.push(msg);
  }
  close() {}
}

vi.mock("peerjs", () => ({ default: FakePeer }));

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

    const layers = (conn.sent as PeerMessage[]).filter(
      (m) => m.type === "mode-layer",
    );
    const packed = (conn.sent as PeerMessage[]).filter(
      (m) => m.type === "mode-layer-packed",
    );
    expect(layers.length + (packed.length > 0 ? 1 : 0)).toBe(1);
    host.stop();
  });
});
