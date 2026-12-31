import { PerfBudget, type RelayedRun } from "@ksp-gonogo/core";
import { liveRunNow, setLiveRun } from "@ksp-gonogo/sitrep-sdk/spine";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PeerClientService } from "./PeerClientService";
import { PeerHostService } from "./PeerHostService";
import { PACING_LOOK_MS, pack, unpack } from "./packLayer";
import type { PeerMessage } from "./protocol";
import type { StationLink } from "./stationLink";

/** A descent whose altitudes sit `offset` metres above the last one's, so a newer run carries new samples. */
function descent(generation: number, offset: number): RelayedRun {
  const n = 430;
  const column = (f: (i: number) => number) =>
    Array.from({ length: n }, (_, i) => f(i));
  return {
    generation,
    startUt: 50_000,
    endUt: 50_215,
    endReason: "the craft reaches the ground",
    gaps: [],
    terminal: true,
    columns: {
      t: column((i) => i * 0.5),
      body: column(() => 1),
      altitudeAsl: column((i) => offset + 192_000 - 1.1234567 * i),
      orbitalSpeed: column((i) => 2_100.1234567 + Math.sin(i) * 0.37),
      sma: column((i) => 660_000 - 0.1234567 * i),
      ecc: column((i) => 0.2 + 1e-6 * i),
      inc: column(() => 0.0000123),
      lan: column(() => 0),
      argPe: column((i) => 0.01 * i),
      meanAnomalyAtEpoch: column((i) => 3.1415926 + 0.000312345 * i),
      mu: column(() => 3_531_599_999_999.9995),
    },
    regime: { depth: 250_000, throttle: 0, resting: false },
    steps: {},
  };
}

describe("a newer live run set while an older one is still going out", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    setLiveRun(undefined);
    for (const budget of PerfBudget.getAll()) budget.reset();
  });

  it("never puts a piece of one message between two pieces of another", async () => {
    const host = new PeerHostService();
    const station = new PeerClientService();
    let now = 0;
    host.layerNow = () => now;
    host.layerPause = async () => {
      now += PACING_LOOK_MS;
      /* Long enough for the newer run to be packed while the older one waits. */
      await new Promise((r) => setTimeout(r, 4));
    };
    const parts: { index: number; of: number }[] = [];
    let messagesBegun = 0;
    const link = (peer: string, take: (m: PeerMessage) => void) => {
      // biome-ignore lint/complexity/useLiteralKeys: the host's connections are private, and a string key is how a test reaches them
      host["connections"].add({
        peer,
        open: true,
        close: () => {},
        on: () => undefined,
        send: take,
      } satisfies StationLink);
    };
    link("station-a", (message) => {
      if (message.type === "live-run-packed" && message.part) {
        parts.push(message.part);
        /* The second message is the first run's later part, which goes out on its own. */
        if (message.part.index === 0 && ++messagesBegun === 2) {
          host.setLiveRun(descent(2, 1_000));
        }
      }
      // biome-ignore lint/complexity/useLiteralKeys: the station's intake is private, and a string key is how a test reaches it
      station["handleMessage"](message);
    });
    /* Every other station makes each piece smaller, so a message is sent in several. */
    for (let i = 0; i < 49; i++) link(`station-${i}`, () => {});

    host.setLiveRun(descent(1, 0));
    await vi.waitFor(
      () =>
        expect(liveRunNow()?.stateAt(50_200)?.altitudeAsl).toBeGreaterThan(
          192_000,
        ),
      { timeout: 4_000 },
    );

    expect(messagesBegun).toBeGreaterThan(2);
    const cutInto = parts.filter(
      (part, i) =>
        part.index > 0 &&
        (parts[i - 1]?.index !== part.index - 1 ||
          parts[i - 1]?.of !== part.of),
    );
    expect(cutInto).toEqual([]);
  });

  it("leaves no rejection behind when a run arrives cut short", async () => {
    const whole = await pack(descent(1, 0));
    await expect(unpack(whole.slice(0, whole.length / 2))).rejects.toThrow();
    await new Promise((r) => setTimeout(r, 20));
  });
});
