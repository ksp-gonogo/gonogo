import { PerfBudget, type RelayedRun } from "@ksp-gonogo/core";
import { liveRunNow, setLiveRun } from "@ksp-gonogo/sitrep-sdk/spine";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PeerClientService } from "./PeerClientService";
import { PeerHostService } from "./PeerHostService";
import { canPack, pack } from "./packLayer";
import type { PeerMessage } from "./protocol";
import type { StationLink } from "./stationLink";

/** A descent of a craft to the ground as the host relays it: a sample every half second, at the precision a run carries. */
function descent(generation = 1): RelayedRun {
  const n = 430;
  const column = (f: (i: number) => number) =>
    Array.from({ length: n }, (_, i) => f(i));
  return {
    generation,
    startUt: 50_000,
    endUt: 50_215,
    endReason: "the craft reaches the ground",
    gaps: ["terrain ahead of the craft is not known"],
    terminal: true,
    columns: {
      t: column((i) => i * 0.5),
      body: column(() => 1),
      altitudeAsl: column(
        (i) => 192_000 - 440.3171 * i * i * 0.0021 - 1.1234567 * i,
      ),
      orbitalSpeed: column(
        (i) => 2_100.1234567 + 3.14159 * i + Math.sin(i) * 0.37,
      ),
      sma: column((i) => 660_000 - 0.1234567 * i),
      ecc: column((i) => 0.2 + 1e-6 * i),
      inc: column(() => 0.0000123),
      lan: column(() => 0),
      argPe: column((i) => 0.01 * i),
      meanAnomalyAtEpoch: column((i) => 3.1415926 + 0.000312345 * i),
      mu: column(() => 3_531_599_999_999.9995),
    },
    regime: { depth: 250_000, throttle: 0, resting: false },
    steps: {
      "air\0altitudeAsl": [
        { lead: 30, residual: 12.5 },
        { lead: 90, residual: 40.25 },
      ],
    },
  };
}

describe("the host sending the live run to a station", () => {
  afterEach(() => {
    setLiveRun(undefined);
    for (const budget of PerfBudget.getAll()) budget.reset();
  });

  /** The host and a station joined by a stand-in for the data channel. */
  function joinedUp() {
    const host = new PeerHostService();
    const station = new PeerClientService();
    const sent: { bytes: number; kind: string }[] = [];
    host.layerNow = () => 0;
    host.layerPause = async () => {};
    const connection: StationLink = {
      peer: "station-a",
      open: true,
      close: () => {},
      on: () => undefined,
      send: (message: PeerMessage) => {
        sent.push({
          bytes:
            "gz" in message
              ? message.gz.byteLength
              : JSON.stringify(message).length,
          kind: message.type,
        });
        // biome-ignore lint/complexity/useLiteralKeys: the station's intake is private, and a string key is how a test reaches it
        station["handleMessage"](message);
      },
    };
    // biome-ignore lint/complexity/useLiteralKeys: the host's connections are private, and a string key is how a test reaches them
    host["connections"].add(connection);
    return { host, sent, connection };
  }

  it("lands on the station as a run it reads the figures off, spread and gaps included", async () => {
    const { host } = joinedUp();
    host.setLiveRun(descent());
    await vi.waitFor(() =>
      expect(liveRunNow()?.endReason).toBe("the craft reaches the ground"),
    );
    const run = liveRunNow();
    expect(run?.gaps).toEqual(["terrain ahead of the craft is not known"]);
    expect(run?.stateAt(50_010)?.altitudeAsl).toBeGreaterThan(0);
    expect(run?.stateAt(50_010)?.referenceBodyIndex).toBe(1);
    expect(run?.spreadAt(50_100)).toEqual({ altitudeAsl: 40.25 });
    expect(run?.stateAt(50_300)).toBeUndefined();
  });

  it("takes the run away from the station when the host has none", async () => {
    const { host } = joinedUp();
    host.setLiveRun(descent());
    await vi.waitFor(() => expect(liveRunNow()).toBeDefined());
    host.setLiveRun(null);
    await vi.waitFor(() => expect(liveRunNow()).toBeUndefined());
  });

  it("is a few kilobytes packed, and the packed run is counted against its own budget", async () => {
    expect(canPack()).toBe(true);
    const plain = JSON.stringify(descent()).length;
    const packed = (await pack(descent())).byteLength;
    console.info(`live run: ${plain} bytes plain, ${packed} packed`);
    expect(packed).toBeLessThan(plain / 2);
    const { host, sent } = joinedUp();
    host.setLiveRun(descent());
    await vi.waitFor(() => expect(sent.length).toBeGreaterThan(0));
    const budget = PerfBudget.getAll().find(
      (b) => b.name === "PeerHostService.liveRun bytes/sec",
    );
    expect(budget).toBeDefined();
    expect(sent.every((s) => s.kind === "live-run-packed")).toBe(true);
    expect(sent.reduce((n, s) => n + s.bytes, 0)).toBe(packed);
  });

  it("sends a station that joins later the run the host holds", async () => {
    const host = new PeerHostService();
    const station = new PeerClientService();
    host.layerNow = () => 0;
    host.layerPause = async () => {};
    host.setLiveRun(descent());
    await new Promise((r) => setTimeout(r, 20));
    expect(liveRunNow()).toBeUndefined();
    const connection: StationLink = {
      peer: "station-late",
      open: true,
      close: () => {},
      on: () => undefined,
      send: (message: PeerMessage) => {
        // biome-ignore lint/complexity/useLiteralKeys: the station's intake is private, and a string key is how a test reaches it
        station["handleMessage"](message);
      },
    };
    // biome-ignore lint/complexity/useLiteralKeys: the host's waiting room is private, and a string key is how a test reaches it
    host["waiting"].add(connection);
    // biome-ignore lint/complexity/useLiteralKeys: the host's admission is private, and a string key is how a test reaches it
    host["admit"](connection);
    await vi.waitFor(() => expect(liveRunNow()?.endUt).toBe(50_215));
  });
});
