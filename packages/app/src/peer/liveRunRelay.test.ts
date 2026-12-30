import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  cutRun,
  PerfBudget,
  type RelayedRun,
  runFromRelay,
} from "@ksp-gonogo/core";
import { liveRunNow, setLiveRun } from "@ksp-gonogo/sitrep-sdk/spine";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PeerClientService } from "./PeerClientService";
import { PeerHostService } from "./PeerHostService";
import * as packLayer from "./packLayer";
import { canPack, pack, unpack } from "./packLayer";
import type { PeerMessage } from "./protocol";
import type { StationLink } from "./stationLink";

const packFor = pack;
const unpackFor = unpack;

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
    vi.restoreAllMocks();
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
    await vi.waitFor(() => expect(liveRunNow()?.endUt).toBe(50_215));
    expect(sent.every((s) => s.kind === "live-run-packed")).toBe(true);
    /* The run goes nearest first in pieces packed one by one, which costs a little over packing it whole. */
    expect(sent.length).toBeGreaterThan(1);
    expect(sent[0].bytes).toBeLessThan(packed / 4);
    expect(sent.reduce((n, s) => n + s.bytes, 0)).toBeLessThan(packed * 1.1);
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

  it("sends only the parts that changed when the flown samples stand", async () => {
    const { host, sent } = joinedUp();
    host.setLiveRun(descent());
    await vi.waitFor(() => expect(liveRunNow()).toBeDefined());
    const whole = sent.reduce((n, s) => n + s.bytes, 0);
    sent.length = 0;
    const spread = {
      ...descent(2),
      steps: { "air\0altitudeAsl": [{ lead: 30, residual: 99 }] },
      delay: { notKnown: "no contact plan" },
    };
    host.setLiveRun(spread);
    await vi.waitFor(() =>
      expect(liveRunNow()?.spreadAt(50_100)).toEqual({ altitudeAsl: 99 }),
    );
    expect(liveRunNow()?.delayAt?.(50_100)).toEqual({
      notKnown: "no contact plan",
    });
    expect(liveRunNow()?.stateAt(50_010)?.referenceBodyIndex).toBe(1);
    expect(sent.reduce((n, s) => n + s.bytes, 0)).toBeLessThan(whole / 10);

    /* A part the next run no longer has goes from the station's too. */
    const { delay: _delay, ...bare } = spread;
    host.setLiveRun({ ...bare, generation: 3 });
    await vi.waitFor(() => expect(liveRunNow()?.delayAt).toBeUndefined());
  });

  it("sends nothing when the run says what the last one said", async () => {
    const { host, sent } = joinedUp();
    host.setLiveRun(descent());
    await vi.waitFor(() => expect(liveRunNow()).toBeDefined());
    const before = sent.length;
    host.setLiveRun(descent());
    await new Promise((r) => setTimeout(r, 30));
    expect(sent.length).toBe(before);
  });

  it("holds a burst of new flights inside its budget and leaves the station with the last", async () => {
    const host = new PeerHostService();
    const station = new PeerClientService();
    const sent: { at: number; bytes: number }[] = [];
    const connection: StationLink = {
      peer: "station-a",
      open: true,
      close: () => {},
      on: () => undefined,
      send: (message: PeerMessage) => {
        if (message.type === "live-run-packed")
          sent.push({ at: performance.now(), bytes: message.gz.byteLength });
        // biome-ignore lint/complexity/useLiteralKeys: the station's intake is private, and a string key is how a test reaches it
        station["handleMessage"](message);
      },
    };
    // biome-ignore lint/complexity/useLiteralKeys: the host's connections are private, and a string key is how a test reaches them
    host["connections"].add(connection);
    /* Samples that do not pack away, so each flight is some tens of kilobytes. */
    const flight = (generation: number): RelayedRun => {
      const run = descent(generation);
      const noisy = (seed: number) =>
        run.columns.t.map((_, i) => Math.sin(i * 12.9898 + seed) * 43758.5453);
      return {
        ...run,
        endUt: 50_215 + generation,
        columns: {
          ...run.columns,
          altitudeAsl: noisy(generation),
          orbitalSpeed: noisy(generation + 1),
          sma: noisy(generation + 2),
          ecc: noisy(generation + 3),
          inc: noisy(generation + 4),
          lan: noisy(generation + 5),
          argPe: noisy(generation + 6),
          meanAnomalyAtEpoch: noisy(generation + 7),
        },
      };
    };
    expect((await pack(flight(1))).byteLength).toBeGreaterThan(20_000);
    for (let generation = 1; generation <= 8; generation++) {
      host.setLiveRun(flight(generation));
      await new Promise((r) => setTimeout(r, 60));
    }
    await vi.waitFor(() => expect(liveRunNow()?.endUt).toBe(50_223), {
      timeout: 8_000,
    });
    const busiest = Math.max(
      ...sent.map((first) =>
        sent
          .filter((s) => s.at >= first.at && s.at < first.at + 1_000)
          .reduce((n, s) => n + s.bytes, 0),
      ),
    );
    expect(busiest).toBeLessThanOrEqual(60_000);
  }, 15_000);

  describe("nearest first, at an even rate", () => {
    /* An orbit ahead of a coasting craft as the host flew it: 661 samples, with every figure a run carries. */
    const coast = (generation: number): RelayedRun => {
      const run: RelayedRun = JSON.parse(
        readFileSync(
          join(
            process.cwd(),
            "..",
            "core",
            "src",
            "liveRun",
            "recordings",
            "space-weather-climb.json",
          ),
          "utf8",
        ),
      );
      return {
        ...run,
        generation,
        columns: {
          ...run.columns,
          altitudeAsl: run.columns.altitudeAsl.map((m) => m + generation),
        },
      };
    };

    const PIECES = cutRun(coast(1)).tails.length + 1;
    const EVERY_PIECE = Array.from({ length: PIECES }, (_, piece) => piece);

    /** The host and a station on a clock the test moves, with what each message weighed and which pieces of which run the station took. */
    function onAClock() {
      const host = new PeerHostService();
      const station = new PeerClientService();
      const clock = { now: 0 };
      const sent: { at: number; bytes: number }[] = [];
      const took: { run: number; piece: number; readTo?: number }[] = [];
      host.layerNow = () => clock.now;
      host.layerPause = () => new Promise((r) => setTimeout(r, 0));
      /* biome-ignore-start lint/complexity/useLiteralKeys: the station's intake of a piece is private, and a string key is how a test watches it */
      const takeHead = station["takeRunHead"].bind(station);
      const takeTail = station["takeRunTail"].bind(station);
      station["takeRunHead"] = (piece) => {
        takeHead(piece);
        took.push({
          run: piece.head.generation,
          piece: 0,
          readTo: liveRunNow()?.endUt,
        });
      };
      station["takeRunTail"] = (piece) => {
        takeTail(piece);
        took.push({ run: piece.tail, piece: piece.index });
      };
      /* A piece is packed and unpacked with real asynchronous compression, so the clock must not step while either is going on or the pieces bunch up behind it. */
      let inStream = 0;
      const counted = async <T>(work: Promise<T>): Promise<T> => {
        inStream++;
        try {
          return await work;
        } finally {
          inStream--;
        }
      };
      vi.spyOn(packLayer, "pack").mockImplementation((content) =>
        counted(packFor(content)),
      );
      vi.spyOn(packLayer, "unpack").mockImplementation((bytes) =>
        counted(unpackFor(bytes)),
      );
      const held = (): RelayedRun | null => station["heldRun"];
      const whole = (): boolean =>
        station["heldRun"] !== null && station["arrivingRun"] === null;
      /* biome-ignore-end lint/complexity/useLiteralKeys: as above */
      const connection: StationLink = {
        peer: "station-a",
        open: true,
        close: () => {},
        on: () => undefined,
        send: (message: PeerMessage) => {
          if (message.type === "live-run-packed")
            sent.push({ at: clock.now, bytes: message.gz.byteLength });
          // biome-ignore lint/complexity/useLiteralKeys: the station's intake is private, and a string key is how a test reaches it
          station["handleMessage"](message);
        },
      };
      // biome-ignore lint/complexity/useLiteralKeys: the host's connections are private, and a string key is how a test reaches them
      host["connections"].add(connection);
      const pass = async (ms: number) => {
        for (let gone = 0; gone < ms; gone += 250) {
          clock.now += 250;
          do {
            await new Promise((r) => setTimeout(r, 0));
          } while (inStream > 0);
        }
      };
      /** Lets the clock run until the station holds a whole run, every piece of it landed. */
      const landed = async () => {
        for (let tries = 0; tries < 2_000; tries++) {
          if (whole()) return;
          await pass(250);
        }
        throw new Error("the run never landed whole");
      };
      return { host, sent, took, clock, pass, landed, held };
    }

    const busiestSecond = (sent: { at: number; bytes: number }[]) =>
      Math.max(
        ...sent.map((first) =>
          sent
            .filter((s) => s.at >= first.at && s.at < first.at + 1_000)
            .reduce((n, s) => n + s.bytes, 0),
        ),
      );

    it("gives a station the samples just ahead of the craft in the first piece, and the run to the last digit once the last has landed", async () => {
      const { host, took, held, landed } = onAClock();
      const run = coast(1);
      let read: ReturnType<typeof liveRunNow>;
      host.setLiveRun(run);
      await vi.waitFor(() => {
        read = liveRunNow();
        expect(read).toBeDefined();
      });
      await landed();
      expect(took.map((piece) => piece.piece)).toEqual(EVERY_PIECE);
      expect(took[0].readTo).toBe(run.startUt + run.columns.t[63]);
      expect(took[0].readTo).toBeLessThan(run.endUt);
      expect(held()).toEqual(JSON.parse(JSON.stringify(run)));
      expect(liveRunNow()?.endUt).toBe(run.endUt);
      expect(liveRunNow()?.endReason).toBe(run.endReason);
    });

    it("says, while pieces of a first run are still to come, that the rest of it is on its way", async () => {
      const { host, took, landed } = onAClock();
      const run = coast(2);
      host.setLiveRun(run);
      await vi.waitFor(() => expect(took.at(-1)).toMatchObject({ run: 2 }));
      const read = liveRunNow();
      expect(read?.endUt).toBeLessThan(run.endUt);
      expect(read?.endReason).toBe("loading from host");
      expect(read?.stateAt(run.startUt + 20)).toEqual(
        runFromRelay(run).stateAt(run.startUt + 20),
      );
      expect(read?.stateAt(run.endUt - 1)).toBeUndefined();
      await landed();
      expect(liveRunNow()?.endReason).toBe(run.endReason);
    }, 30_000);

    it("goes on reading the run before past the pieces that have landed, at every instant until the last has", async () => {
      const { host, took, pass, landed } = onAClock();
      const before = coast(1);
      host.setLiveRun(before);
      await landed();
      await pass(60_000);
      const run = coast(2);
      host.setLiveRun(run);
      await vi.waitFor(() => expect(took.at(-1)).toMatchObject({ run: 2 }));
      const far = run.endUt - 1;
      expect(liveRunNow()?.stateAt(far)).toEqual(
        runFromRelay(before).stateAt(far),
      );
      expect(liveRunNow()?.stateAt(run.startUt + 20)).toEqual(
        runFromRelay(run).stateAt(run.startUt + 20),
      );
      await landed();
      expect(liveRunNow()?.stateAt(far)).toEqual(
        runFromRelay(run).stateAt(far),
      );
    }, 30_000);

    it("reads nothing of a run the host took away past the pieces of the next, however soon the next follows", async () => {
      const { host, took, pass, landed } = onAClock();
      host.setLiveRun(coast(1));
      await landed();
      await pass(60_000);
      const run = coast(2);
      host.setLiveRun(null);
      host.setLiveRun(run);
      await vi.waitFor(() => expect(took.at(-1)).toMatchObject({ run: 2 }));
      expect(liveRunNow()?.stateAt(run.endUt - 1)).toBeUndefined();
      await landed();
    }, 30_000);

    it("spreads the rest of a run across the time to the next, well under what a station is sent of one in a lump", async () => {
      const { host, sent, held, pass, landed, clock } = onAClock();
      const whole = (await pack(coast(2))).byteLength;
      host.setLiveRun(coast(1));
      await landed();
      /* A first run has no time between runs to go by, so it goes as fast as the ceiling allows. */
      const first = busiestSecond(sent);
      const firstTook = (sent[sent.length - 1].at - sent[0].at) / 1_000;
      expect(first).toBeLessThanOrEqual(50_000);
      await pass(60_000 - clock.now);
      sent.length = 0;
      const started = clock.now;
      host.setLiveRun(coast(2));
      await vi.waitFor(() => expect(sent.length).toBeGreaterThan(0));
      expect(sent[0].at).toBe(started);
      await landed();
      expect(held()).toEqual(JSON.parse(JSON.stringify(coast(2))));
      const total = sent.reduce((n, s) => n + s.bytes, 0);
      const peak = busiestSecond(sent);
      const took = (sent[sent.length - 1].at - started) / 1_000;
      console.info(
        `live run to one station: ${whole} bytes packed whole; unspread, busiest second ${first}, last piece after ${firstTook} s; spread, ${total} bytes, busiest second ${peak}, last piece after ${took} s`,
      );
      expect(peak).toBeLessThanOrEqual(15_000);
      expect(took).toBeGreaterThan(40);
      expect(took).toBeLessThanOrEqual(50);
      expect(total).toBeLessThan(whole * 1.1);
    }, 30_000);

    it("stops sending a run a newer one has taken the place of", async () => {
      const { host, took, held, pass, landed } = onAClock();
      host.setLiveRun(coast(1));
      await landed();
      await pass(60_000);
      host.setLiveRun(coast(2));
      await landed();
      await pass(12_000);
      host.setLiveRun(coast(3));
      /* Its ten later pieces are due 0.96 s apart, so two have gone by now. */
      await pass(2_500);
      host.setLiveRun(coast(4));
      await landed();
      expect(held()).toEqual(JSON.parse(JSON.stringify(coast(4))));
      const third = took.filter((piece) => piece.run === 3);
      expect(third.map((piece) => piece.piece)).toEqual([0, 1, 2]);
      expect(took.slice(-PIECES)).toMatchObject(
        EVERY_PIECE.map((piece) => ({ run: 4, piece })),
      );
    }, 30_000);

    it("keeps the pieces coming when only the run's spread changes while they are on their way", async () => {
      const { host, took, held, pass, landed } = onAClock();
      host.setLiveRun(coast(1));
      await landed();
      await pass(60_000);
      host.setLiveRun(coast(2));
      await vi.waitFor(() => expect(took.at(-1)).toMatchObject({ run: 2 }));
      const wider = {
        ...coast(2),
        generation: 3,
        steps: { "air\0altitudeAsl": [{ lead: 30, residual: 99 }] },
      };
      host.setLiveRun(wider);
      await landed();
      expect(took.slice(-PIECES).map((piece) => piece.piece)).toEqual(
        EVERY_PIECE,
      );
      expect(held()).toEqual(JSON.parse(JSON.stringify(wider)));
    }, 30_000);

    it("lands each run whole before the next when runs come a minute and then ten seconds apart, turn about", async () => {
      const { host, held, pass, landed } = onAClock();
      host.setLiveRun(coast(1));
      await landed();
      let generation = 1;
      const wholeBeforeNext: boolean[] = [];
      for (const gap of [60_000, 10_000, 60_000, 10_000, 60_000, 10_000]) {
        await pass(gap);
        if (generation > 2)
          wholeBeforeNext.push(
            held()?.generation === generation &&
              held()?.columns.t.length === coast(1).columns.t.length,
          );
        generation += 1;
        host.setLiveRun(coast(generation));
      }
      await landed();
      expect(wholeBeforeNext).toEqual([true, true, true, true]);
    }, 60_000);
  });

  it("takes away the run a station held from before when it joins a host that has none", async () => {
    const { host, connection } = joinedUp();
    host.setLiveRun(descent());
    await vi.waitFor(() => expect(liveRunNow()?.endUt).toBe(50_215));
    const restarted = new PeerHostService();
    restarted.layerNow = () => 0;
    restarted.layerPause = async () => {};
    /* biome-ignore-start lint/complexity/useLiteralKeys: the host's waiting room and admission are private, and a string key is how a test reaches them */
    restarted["waiting"].add(connection);
    restarted["admit"](connection);
    /* biome-ignore-end lint/complexity/useLiteralKeys: as above */
    await vi.waitFor(() => expect(liveRunNow()).toBeUndefined());
  });
});
