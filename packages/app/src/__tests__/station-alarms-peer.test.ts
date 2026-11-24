import { memoryStorage } from "@ksp-gonogo/core/test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AlarmClientService } from "../alarms/AlarmClientService";
import { AlarmHostService } from "../alarms/AlarmHostService";
import type { AlarmTrigger } from "../alarms/types";
import { PeerClientService } from "../peer/PeerClientService";
import { PeerHostService } from "../peer/PeerHostService";
import { asPeerMessage, type PeerMessage } from "../peer/protocol";
import type { StationLink } from "../peer/stationLink";
import { approveConnection } from "../test/approveStation";

type Listener = (...args: unknown[]) => void;

const { FakePeer } = vi.hoisted(() => {
  class FakePeer {
    private listeners = new Map<string, Listener[]>();
    static last: FakePeer | null = null;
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

vi.mock("peerjs", () => ({ default: FakePeer }));

/** The host's end of a station's link: what the station sends is emitted as data, and what the host sends is kept. */
class HostEnd {
  private listeners = new Map<string, Listener[]>();
  peer = "station-peer";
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

/** The station's end: what it sends reaches the host's end as data. */
function stationLink(to: HostEnd): StationLink {
  return {
    peer: "host-peer",
    open: true,
    send: (data) => to.emit("data", data),
    close: () => {},
    on: () => undefined,
  };
}

const TIME: AlarmTrigger = { kind: "time", ut: 9_000, leadSeconds: 10 };

describe("a station creating an alarm, through the real peer path", () => {
  let host: PeerHostService | null = null;
  let alarms: AlarmHostService | null = null;

  beforeEach(() => {
    FakePeer.last = null;
    localStorage.clear();
    vi.stubGlobal(
      "fetch",
      vi.fn(() => Promise.reject(new Error("no network in test"))),
    );
  });
  afterEach(() => {
    alarms?.dispose();
    host?.stop();
    vi.unstubAllGlobals();
  });

  /** A main screen with its alarms, and an approved station linked to it by the real peer classes. */
  async function pair(seat?: "pilot") {
    host = new PeerHostService();
    await host.start();
    alarms = new AlarmHostService(host, {
      storage: memoryStorage(),
      tickIntervalMs: 3_600_000,
    });
    const end = new HostEnd();
    FakePeer.last?.emit("connection", end);
    end.emit("open");
    approveConnection(end);
    const peer = new PeerClientService(seat ? { seat } : {});
    peer["conn"] = stationLink(end);
    /* What the main screen sends reaches the station, a message at a time. */
    const delivered = new Set<unknown>();
    const pump = () => {
      for (const raw of end.sent) {
        if (delivered.has(raw)) continue;
        delivered.add(raw);
        const msg = asPeerMessage(raw);
        if (msg) peer["handleMessage"](msg as PeerMessage);
      }
    };
    return { end, pump, station: new AlarmClientService(peer) };
  }

  it.each([
    ["station", undefined],
    ["pilot seat", "pilot"],
  ] as const)("reaches the main screen's list from a %s, and comes back in its own", async (_name, seat) => {
    const { pump, station } = await pair(seat);

    station.addAlarm({ name: "From a station", trigger: TIME });

    const held = alarms?.snapshot().alarms ?? [];
    expect(held.map((a) => a.name)).toEqual(["From a station"]);
    expect(held[0].createdBy).toBe("station-peer");
    pump();
    expect(station.snapshot().alarms.map((a) => a.name)).toEqual([
      "From a station",
    ]);
  });

  it("carries a threshold on a reading and an action group to fire, as the alarms editor makes them", async () => {
    const { station } = await pair();
    const threshold: AlarmTrigger = {
      kind: "threshold",
      dataKey: "vessel.flight.altitudeAsl",
      topic: "vessel.flight",
      fieldPath: "altitudeAsl",
      op: ">=",
      value: 55_000,
      sustainSeconds: 0,
      vantage: "scet",
    };

    station.addAlarm({
      name: "Fairing",
      trigger: threshold,
      onFire: [{ kind: "action-group", action: "AG2" }],
    });

    const held = alarms?.snapshot().alarms ?? [];
    expect(held).toHaveLength(1);
    expect(held[0].trigger).toMatchObject({
      kind: "threshold",
      vantage: "scet",
    });
    expect(held[0].onFire).toEqual([{ kind: "action-group", action: "AG2" }]);
  });
});
