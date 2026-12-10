import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FrameReader } from "./endpointFraming";
import { EndpointConnection, HELD_LIMIT_BYTES } from "./endpointStations";

const MIB = 1024 * 1024;
/** What the relay's endpoint drops a station at, `defaultMaxBuffered` in endpoint.go. */
const ENDPOINT_MAX_BUFFERED = 4 * MIB;
/** How often the endpoint reports a station's queue when it has changed, `queueReportInterval` in endpoint.go. */
const ENDPOINT_REPORT_MS = 500;
const TICK_MS = 10;

/**
 * The relay's endpoint as one station's link sees it: what the main screen
 * hands it waits in a buffer that drains at the link's rate, the main screen is
 * told the buffer every 500 ms when it has changed, and a frame arriving while
 * more than 4 MiB waits closes the station as too far behind. A frame reaches
 * the endpoint `transitMs` after it is handed over, as it does while the main
 * screen's socket to the relay is busy, so a report can miss frames already
 * on their way. Each report carries every byte the endpoint has taken from
 * the main screen.
 */
function endpointModel(linkBytesPerSecond: number, transitMs = 0) {
  let buffered = 0;
  let taken = 0;
  let reported = 0;
  let peak = 0;
  let dropped: number | null = null;
  const reader = new FrameReader();
  const received: unknown[] = [];
  const conn = new EndpointConnection(
    "station-a",
    1,
    (_sid, frame) => {
      if (transitMs === 0) arrive(frame);
      else setTimeout(() => arrive(frame), transitMs);
    },
    () => {},
  );
  function arrive(frame: Uint8Array) {
    if (dropped !== null) return;
    if (buffered > ENDPOINT_MAX_BUFFERED) {
      dropped = performance.now();
      conn.markClosed();
      return;
    }
    buffered += frame.byteLength;
    taken += frame.byteLength;
    peak = Math.max(peak, buffered);
    const message = reader.push(frame);
    if (message !== undefined) received.push(message);
  }
  conn.markOpen("lan");
  const drain = setInterval(() => {
    buffered = Math.max(0, buffered - (linkBytesPerSecond * TICK_MS) / 1000);
  }, TICK_MS);
  const report = setInterval(() => {
    const bytes = Math.round(buffered);
    if (dropped !== null || bytes === reported) return;
    reported = bytes;
    conn.reportQueue(bytes, taken);
  }, ENDPOINT_REPORT_MS);
  return {
    conn,
    received,
    peak: () => peak,
    droppedAt: () => dropped,
    stop: () => {
      clearInterval(drain);
      clearInterval(report);
    },
  };
}

/** A relayed frame of about `bytes` once packed, numbered so its order can be read back. */
function frameOf(topic: string, n: number, bytes: number) {
  return { type: "sitrep-frame", topic, n, body: new Uint8Array(bytes) };
}

/**
 * What a main screen holding a minute of a flight sends a station that joins
 * with a layout reading the craft's parts and a build plan: the part list
 * 47 times at 96 KB and the plan 183 times at 20 KB, none of them large enough
 * to be sent in paced pieces.
 */
function joinBurst() {
  return [
    ...Array.from({ length: 47 }, (_, n) => frameOf("vessel.parts", n, 96_000)),
    ...Array.from({ length: 183 }, (_, n) => frameOf("build.plan", n, 20_000)),
  ];
}

/** The queue below which the main screen goes on with a subscribe replay, `REPLAY_QUEUE_BYTES` in PeerHostService. */
const REPLAY_QUEUE_BYTES = 64 * 1024;

/** Sends `messages` the way the main screen replays a Topic's run: while the station's queue reads below the replay mark, looking again on the next macrotask. */
function replay(
  conn: EndpointConnection,
  messages: readonly ReturnType<typeof frameOf>[],
) {
  let next = 0;
  const slice = () => {
    while (
      next < messages.length &&
      (conn.queuedBytes ?? 0) < REPLAY_QUEUE_BYTES
    ) {
      conn.send(messages[next++]);
    }
    if (next < messages.length && conn.open) setTimeout(slice, 0);
  };
  slice();
}

describe("what the main screen hands the relay's endpoint for one station", () => {
  beforeEach(() => {
    vi.useFakeTimers({
      toFake: [
        "setTimeout",
        "clearTimeout",
        "setInterval",
        "clearInterval",
        "performance",
        "Date",
      ],
    });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("never passes what the endpoint drops a station at while a join's runs are replayed on a link of 1 MB a second", async () => {
    const endpoint = endpointModel(1_000_000);
    const burst = joinBurst();

    replay(endpoint.conn, burst);
    await vi.advanceTimersByTimeAsync(30_000);

    expect(endpoint.droppedAt()).toBeNull();
    expect(endpoint.peak()).toBeLessThan(ENDPOINT_MAX_BUFFERED);
    expect(endpoint.received).toHaveLength(burst.length);
    expect(
      (endpoint.received as { topic: string; n: number }[])
        .filter((m) => m.topic === "vessel.parts")
        .map((m) => m.n),
    ).toEqual(Array.from({ length: 47 }, (_, n) => n));
    endpoint.stop();
  });

  it("never passes what the endpoint drops a station at when a join's burst meets a link its live stream already fills and frames take time to reach it", async () => {
    const endpoint = endpointModel(400_000, 400);
    const burst = [
      ...Array.from({ length: 40 }, (_, n) =>
        frameOf("vessel.parts", n, 96_000),
      ),
      frameOf("planning.share", 0, 921_693),
    ];
    let live = 0;
    const flight = setInterval(() => {
      for (let n = 0; n < 2; n++)
        endpoint.conn.send(frameOf("vessel.flight", live++, 20_000));
    }, 100);

    await vi.advanceTimersByTimeAsync(1_490);
    for (const message of burst) endpoint.conn.send(message);
    await vi.advanceTimersByTimeAsync(10_000);
    clearInterval(flight);
    await vi.advanceTimersByTimeAsync(10_000);

    expect(endpoint.droppedAt()).toBeNull();
    expect(endpoint.peak()).toBeLessThan(ENDPOINT_MAX_BUFFERED);
    expect(endpoint.received).toHaveLength(burst.length + live);
    endpoint.stop();
  });

  it("carries a body's 9 MB map, with the small messages sent after it arriving before it", async () => {
    const endpoint = endpointModel(1_000_000);

    endpoint.conn.send(frameOf("bodies.texture.Mun", 0, 8_883_761));
    for (let n = 0; n < 20; n++) {
      endpoint.conn.send(frameOf("vessel.flight", n, 900));
    }
    await vi.advanceTimersByTimeAsync(30_000);

    expect(endpoint.droppedAt()).toBeNull();
    expect(endpoint.peak()).toBeLessThan(ENDPOINT_MAX_BUFFERED);
    const topics = (endpoint.received as { topic: string }[]).map(
      (m) => m.topic,
    );
    expect(topics).toHaveLength(21);
    expect(topics.at(-1)).toBe("bodies.texture.Mun");
    endpoint.stop();
  });

  it("counts what it is still holding back for the station in the station's queue", async () => {
    const endpoint = endpointModel(1_000_000);

    for (let n = 0; n < 37; n++) {
      endpoint.conn.send(frameOf("vessel.parts", n, 96_000));
    }

    expect(endpoint.conn.queuedBytes).toBeGreaterThan(256 * 1024);
    expect(endpoint.peak()).toBeLessThan(ENDPOINT_MAX_BUFFERED);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(endpoint.conn.queuedBytes).toBe(0);
    expect(endpoint.received).toHaveLength(37);
    endpoint.stop();
  });

  it("closes a station whose link carries so little that more than the endpoint's own limit waits for it here", async () => {
    const endpoint = endpointModel(20_000);
    const closed = vi.fn();
    endpoint.conn.on("close", closed);

    for (let n = 0; closed.mock.calls.length === 0 && n < 2_000; n++) {
      endpoint.conn.send(frameOf("vessel.parts", n, 96_000));
      await vi.advanceTimersByTimeAsync(100);
    }

    expect(closed).toHaveBeenCalledOnce();
    expect(endpoint.droppedAt()).toBeNull();
    expect(endpoint.peak()).toBeLessThan(ENDPOINT_MAX_BUFFERED);
    expect(HELD_LIMIT_BYTES).toBe(ENDPOINT_MAX_BUFFERED);
    endpoint.stop();
  });
});
