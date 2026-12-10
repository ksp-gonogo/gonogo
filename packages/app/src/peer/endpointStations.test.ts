import { ws } from "msw";
import { setupServer } from "msw/node";
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { encodeFrames, FrameReader } from "./endpointFraming";
import {
  EndpointStations,
  PACED_QUEUE_BYTES,
  QUEUE_REPORT_SETTLED_MS,
} from "./endpointStations";

const URL = "ws://localhost:3002/stations";
const link = ws.link(URL);
const server = setupServer();

beforeAll(() => server.listen());
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

type Client = Parameters<
  Parameters<typeof link.addEventListener<"connection">>[1]
>[0]["client"];

/** An endpoint that sends its status, then records what the main screen sends it. */
function fakeEndpoint(status: Record<string, unknown> = {}) {
  const control: Record<string, unknown>[] = [];
  const data: { sid: number; bytes: Uint8Array }[] = [];
  let client: Client | null = null;
  server.use(
    link.addEventListener("connection", (event) => {
      client = event.client;
      event.client.send(
        JSON.stringify({ type: "status", port: 47100, ...status }),
      );
      event.client.addEventListener("message", (m) => {
        if (typeof m.data === "string") {
          control.push(JSON.parse(m.data));
        } else {
          const buf = new Uint8Array(m.data as ArrayBuffer);
          const sid = new DataView(buf.buffer, buf.byteOffset).getUint32(0);
          data.push({ sid, bytes: buf.slice(4) });
        }
      });
    }),
  );
  return {
    control,
    data,
    send: (f: Record<string, unknown>) => client?.send(JSON.stringify(f)),
    sendData: (sid: number, frame: Uint8Array) => {
      const out = new Uint8Array(4 + frame.byteLength);
      new DataView(out.buffer).setUint32(0, sid);
      out.set(frame, 4);
      client?.send(out.buffer);
    },
    close: () => client?.close(),
  };
}

async function started(): Promise<EndpointStations> {
  const stations = new EndpointStations(() => URL);
  stations.start();
  await vi.waitFor(() => expect(stations.available).toBe(true));
  return stations;
}

describe("the main screen's endpoint socket, asking the relay first", () => {
  it("opens no socket when the relay says it has no station endpoint", async () => {
    let connections = 0;
    server.use(
      link.addEventListener("connection", () => {
        connections += 1;
      }),
    );
    const probe = vi.fn(async () => false);
    const stations = new EndpointStations(() => URL, 50, undefined, probe);
    stations.start();
    await vi.waitFor(() => expect(probe).toHaveBeenCalledTimes(1));
    await new Promise((r) => setTimeout(r, 150));
    stations.stop();
    expect(connections).toBe(0);
    expect(probe).toHaveBeenCalledTimes(1);
    expect(stations.available).toBe(false);
  });

  it("opens the socket when the relay says it has the endpoint", async () => {
    fakeEndpoint();
    const stations = new EndpointStations(
      () => URL,
      50,
      undefined,
      async () => true,
    );
    stations.start();
    await vi.waitFor(() => expect(stations.available).toBe(true));
    stations.stop();
  });

  it("opens no socket while the relay cannot be asked, and opens one once it answers", async () => {
    fakeEndpoint();
    let asked = 0;
    const stations = new EndpointStations(
      () => URL,
      50,
      undefined,
      async () => (asked++ === 0 ? null : true),
    );
    vi.useFakeTimers();
    stations.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(stations.available).toBe(false);
    await vi.advanceTimersByTimeAsync(1_000);
    vi.useRealTimers();
    await vi.waitFor(() => expect(stations.available).toBe(true));
    stations.stop();
  });
});

describe("the main screen's endpoint socket", () => {
  it("is available once the endpoint sends its status", async () => {
    fakeEndpoint();
    const stations = await started();
    stations.stop();
    expect(stations.available).toBe(false);
  });

  it("when the endpoint says another main screen holds it, stays down, reports it and asks again slowly until it can take over", async () => {
    let attempts = 0;
    let busy = true;
    server.use(
      link.addEventListener("connection", (event) => {
        attempts += 1;
        event.client.send(
          JSON.stringify(
            busy ? { type: "busy" } : { type: "status", port: 47100 },
          ),
        );
        if (busy) setTimeout(() => event.client.close(), 5);
      }),
    );
    const stations = new EndpointStations(() => URL, 50);
    const held: boolean[] = [];
    stations.onHeldElsewhere((h) => held.push(h));
    stations.start();
    await vi.waitFor(() => expect(stations.heldElsewhere).toBe(true));
    expect(stations.available).toBe(false);
    await vi.waitFor(() => expect(attempts).toBeGreaterThanOrEqual(3));
    busy = false;
    await vi.waitFor(() => expect(stations.available).toBe(true));
    expect(stations.heldElsewhere).toBe(false);
    expect(held).toEqual([true, false]);
    stations.stop();
  });

  it("waits 10 s before asking again after a busy refusal unless told a shorter interval", async () => {
    server.use(
      link.addEventListener("connection", (event) => {
        event.client.send(JSON.stringify({ type: "busy" }));
        setTimeout(() => event.client.close(), 5);
      }),
    );
    const delays: number[] = [];
    const real = globalThis.setTimeout;
    const spy = vi.spyOn(globalThis, "setTimeout").mockImplementation(((
      fn: () => void,
      ms?: number,
    ) => {
      delays.push(ms ?? 0);
      return real(fn, ms);
    }) as typeof setTimeout);
    const stations = new EndpointStations(() => URL);
    stations.start();
    await vi.waitFor(() => expect(delays).toContain(10_000));
    spy.mockRestore();
    stations.stop();
  });

  it("sends an alive frame on its own timer while open, and stops when stopped", async () => {
    const endpoint = fakeEndpoint();
    const stations = new EndpointStations(() => URL, 50, 20);
    stations.start();
    await vi.waitFor(() => expect(stations.available).toBe(true));
    await vi.waitFor(() =>
      expect(
        endpoint.control.filter((f) => f.type === "alive").length,
      ).toBeGreaterThanOrEqual(3),
    );
    stations.stop();
    await new Promise((resolve) => setTimeout(resolve, 30));
    const after = endpoint.control.length;
    await new Promise((resolve) => setTimeout(resolve, 80));
    expect(endpoint.control).toHaveLength(after);
  });

  it("hands a station's offer to the endpoint and resolves with its answer", async () => {
    const endpoint = fakeEndpoint();
    const stations = await started();
    const { conn, answer } = stations.join("station-a", "v=offer");
    await vi.waitFor(() => expect(endpoint.control).toHaveLength(1));
    const offer = endpoint.control[0] as { sid: number };
    expect(offer).toMatchObject({
      type: "offer",
      peerId: "station-a",
      sdp: "v=offer",
    });
    endpoint.send({ type: "answer", sid: offer.sid, sdp: "v=answer" });
    expect(await answer).toBe("v=answer");
    expect(conn.peer).toBe("station-a");
    expect(conn.open).toBe(false);
    stations.stop();
  });

  it("hands back a connection that hears an open arriving with the answer", async () => {
    const endpoint = fakeEndpoint();
    const stations = await started();
    const { conn } = stations.join("station-a", "v=a");
    const opened = vi.fn();
    conn.on("open", opened);
    await vi.waitFor(() => expect(endpoint.control).toHaveLength(1));
    const sid = endpoint.control[0]?.sid;
    endpoint.send({ type: "answer", sid, sdp: "x" });
    endpoint.send({ type: "open", sid });
    await vi.waitFor(() => expect(opened).toHaveBeenCalledOnce());
    stations.stop();
  });

  it("reads a station's queue as empty once it opens, then as the endpoint reports it", async () => {
    const endpoint = fakeEndpoint();
    const stations = await started();
    const { conn } = stations.join("station-a", "v=a");
    await vi.waitFor(() => expect(endpoint.control).toHaveLength(1));
    const sid = endpoint.control[0]?.sid;
    expect(conn.queuedBytes).toBeNull();

    endpoint.send({ type: "answer", sid, sdp: "x" });
    endpoint.send({ type: "open", sid });
    await vi.waitFor(() => expect(conn.queuedBytes).toBe(0));
    endpoint.send({ type: "queued", sid, bytes: 300_000 });
    await vi.waitFor(() => expect(conn.queuedBytes).toBe(300_000));
    stations.stop();
  });

  describe("a message larger than the endpoint holds for a station", () => {
    async function openStation() {
      const endpoint = fakeEndpoint();
      const stations = await started();
      const { conn } = stations.join("station-a", "v=a");
      await vi.waitFor(() => expect(endpoint.control).toHaveLength(1));
      const sid = Number(endpoint.control[0]?.sid);
      endpoint.send({ type: "answer", sid, sdp: "x" });
      endpoint.send({ type: "open", sid });
      await vi.waitFor(() => expect(conn.open).toBe(true));
      const sentBytes = () =>
        endpoint.data
          .filter((d) => d.sid === sid)
          .reduce((n, d) => n + d.bytes.byteLength, 0);
      const read = () => {
        const reader = new FrameReader();
        const messages: unknown[] = [];
        for (const d of endpoint.data.filter((d) => d.sid === sid)) {
          const message = reader.push(d.bytes);
          if (message !== undefined) messages.push(message);
        }
        return messages;
      };
      return { endpoint, stations, conn, sid, sentBytes, read };
    }

    it("goes out only while the endpoint holds less than half its limit for the station, and the small ones go between", async () => {
      const { endpoint, stations, conn, sid, sentBytes, read } =
        await openStation();
      const map = new Uint8Array(9_000_000).fill(7);

      conn.send({ type: "map", map });
      conn.send({ type: "ping" });
      await vi.waitFor(() => expect(read()).toContainEqual({ type: "ping" }));
      expect(sentBytes()).toBeLessThan(PACED_QUEUE_BYTES + 20_000);

      for (let reported = 1; read().length < 2 && reported < 20; reported++) {
        const before = sentBytes();
        endpoint.send({
          type: "queued",
          sid,
          bytes: reported % 2,
          taken: sentBytes(),
        });
        await vi.waitFor(() => expect(sentBytes()).toBeGreaterThan(before));
      }

      const [ping, whole] = read() as [unknown, { map: Uint8Array }];
      expect(ping).toEqual({ type: "ping" });
      expect(whole.map.byteLength).toBe(9_000_000);
      stations.stop();
    });

    it("counts what was sent since a report that does not say how much the endpoint has taken", async () => {
      const { endpoint, stations, conn, sid, sentBytes } = await openStation();

      conn.send({ type: "map", map: new Uint8Array(9_000_000) });
      await vi.waitFor(() => expect(sentBytes()).toBeGreaterThan(0));
      const before = sentBytes();
      endpoint.send({ type: "queued", sid, bytes: 0 });
      await vi.waitFor(() => expect(conn.queuedBytes).toBe(0));

      expect(sentBytes()).toBe(before);
      stations.stop();
    });

    it("goes on without a report once the endpoint has had time to report a change and did not", async () => {
      const { stations, conn, sentBytes, read } = await openStation();

      conn.send({ type: "map", map: new Uint8Array(3_000_000) });
      await vi.waitFor(() => expect(sentBytes()).toBeGreaterThan(0));
      expect(read()).toHaveLength(0);

      await vi.waitFor(() => expect(read()).toHaveLength(1), {
        timeout: QUEUE_REPORT_SETTLED_MS * 3,
      });
      stations.stop();
    });
  });

  it("carries messages each way for each station once it opens, and keeps two stations apart", async () => {
    const endpoint = fakeEndpoint();
    const stations = await started();
    const a = stations.join("station-a", "v=a");
    const b = stations.join("station-b", "v=b");
    await vi.waitFor(() => expect(endpoint.control).toHaveLength(2));
    const [sa, sb] = endpoint.control.map((f) => Number(f.sid));
    endpoint.send({ type: "answer", sid: sa, sdp: "x" });
    endpoint.send({ type: "answer", sid: sb, sdp: "x" });
    await a.answer;
    await b.answer;
    const ca = a.conn;
    const cb = b.conn;
    const opened: string[] = [];
    ca.on("open", () => opened.push("a"));
    cb.on("open", () => opened.push("b"));
    endpoint.send({ type: "open", sid: sa, path: "internet" });
    endpoint.send({ type: "open", sid: sb, path: "lan" });
    await vi.waitFor(() => expect(opened).toEqual(["a", "b"]));
    expect(ca.path).toBe("internet");
    expect(cb.path).toBe("lan");

    const gotA: unknown[] = [];
    const gotB: unknown[] = [];
    ca.on("data", (d) => gotA.push(d));
    cb.on("data", (d) => gotB.push(d));
    for (const f of encodeFrames({ type: "vote", status: "go" }))
      endpoint.sendData(Number(sb), f);
    await vi.waitFor(() =>
      expect(gotB).toEqual([{ type: "vote", status: "go" }]),
    );
    expect(gotA).toEqual([]);

    ca.send({ type: "hello", version: "1" });
    await vi.waitFor(() => expect(endpoint.data).toHaveLength(1));
    expect(endpoint.data[0]?.sid).toBe(sa);
    expect(
      new FrameReader().push(endpoint.data[0]?.bytes ?? new Uint8Array()),
    ).toEqual({
      type: "hello",
      version: "1",
    });
    stations.stop();
  });

  it.each([
    [true, 0x80000000],
    [false, 0],
  ])("sends a message ahead only to an endpoint that reads the mark (ahead %s)", async (ahead, mark) => {
    const endpoint = fakeEndpoint(ahead ? { ahead: true } : {});
    const stations = await started();
    const s = stations.join("station-a", "v=a");
    await vi.waitFor(() => expect(endpoint.control).toHaveLength(1));
    const sid = Number(endpoint.control[0]?.sid);
    endpoint.send({ type: "answer", sid, sdp: "x" });
    await s.answer;
    endpoint.send({ type: "open", sid, path: "internet" });
    await vi.waitFor(() => expect(s.conn.open).toBe(true));

    s.conn.sendAhead({ type: "host-heartbeat" });
    s.conn.send({ type: "hello", version: "1" });
    await vi.waitFor(() => expect(endpoint.data).toHaveLength(2));
    expect(endpoint.data.map((d) => d.sid >>> 0)).toEqual([
      (sid | mark) >>> 0,
      sid,
    ]);
    expect(
      new FrameReader().push(endpoint.data[0]?.bytes ?? new Uint8Array()),
    ).toEqual({ type: "host-heartbeat" });
    stations.stop();
  });

  it("rejects a join the endpoint refuses", async () => {
    const endpoint = fakeEndpoint();
    const stations = await started();
    const joining = stations.join("station-a", "v=a");
    await vi.waitFor(() => expect(endpoint.control).toHaveLength(1));
    endpoint.send({
      type: "close",
      sid: endpoint.control[0]?.sid,
      reason: "busy",
    });
    await expect(joining.answer).rejects.toThrow(/busy/);
    expect(joining.conn.open).toBe(false);
    stations.stop();
  });

  it("closes a station when the endpoint closes it, and tells the endpoint when the main screen does", async () => {
    const endpoint = fakeEndpoint();
    const stations = await started();
    const joining = stations.join("station-a", "v=a");
    await vi.waitFor(() => expect(endpoint.control).toHaveLength(1));
    const sid = endpoint.control[0]?.sid;
    endpoint.send({ type: "answer", sid, sdp: "x" });
    const { conn } = joining;
    await joining.answer;
    endpoint.send({ type: "open", sid });
    await vi.waitFor(() => expect(conn.open).toBe(true));
    conn.close();
    await vi.waitFor(() =>
      expect(endpoint.control.at(-1)).toEqual({ type: "close", sid }),
    );

    const again = stations.join("station-b", "v=b");
    await vi.waitFor(() => expect(endpoint.control).toHaveLength(3));
    const sid2 = endpoint.control[2]?.sid;
    endpoint.send({ type: "answer", sid: sid2, sdp: "x" });
    await again.answer;
    const c2 = again.conn;
    endpoint.send({ type: "open", sid: sid2 });
    await vi.waitFor(() => expect(c2.open).toBe(true));
    const closed = vi.fn();
    c2.on("close", closed);
    endpoint.send({ type: "close", sid: sid2, reason: "closed" });
    await vi.waitFor(() => expect(closed).toHaveBeenCalledOnce());
    stations.stop();
  });

  it("drops every station when the socket goes, and refuses a join while it is down", async () => {
    const endpoint = fakeEndpoint();
    const stations = await started();
    const joining = stations.join("station-a", "v=a");
    await vi.waitFor(() => expect(endpoint.control).toHaveLength(1));
    endpoint.send({ type: "answer", sid: endpoint.control[0]?.sid, sdp: "x" });
    await joining.answer;
    const { conn } = joining;
    const closed = vi.fn();
    conn.on("close", closed);
    endpoint.close();
    await vi.waitFor(() => expect(stations.available).toBe(false));
    expect(closed).toHaveBeenCalledOnce();
    await expect(stations.join("station-b", "v").answer).rejects.toThrow(
      /not running/,
    );
    stations.stop();
  });

  it("bridges a station's media offer: the endpoint's upstream offer is answered, and the station's answer comes back", async () => {
    const endpoint = fakeEndpoint();
    const stations = await started();
    const joining = stations.join("station-a", "v=a");
    await vi.waitFor(() => expect(endpoint.control).toHaveLength(1));
    const sid = endpoint.control[0]?.sid;
    endpoint.send({ type: "answer", sid, sdp: "x" });
    await joining.answer;
    endpoint.send({ type: "open", sid });
    await vi.waitFor(() => expect(joining.conn.open).toBe(true));

    const upstream = vi.fn(
      async (offer: string) => `sidecar answer to ${offer}`,
    );
    const bridged = stations.bridge(joining.conn, "v=camera-offer", upstream);
    await vi.waitFor(() =>
      expect(endpoint.control.at(-1)).toMatchObject({
        type: "bridge",
        sid,
        sdp: "v=camera-offer",
      }),
    );
    const bid = endpoint.control.at(-1)?.bid;
    endpoint.send({
      type: "bridge-offer",
      bid,
      sdp: "v=endpoint-upstream-offer",
    });
    await vi.waitFor(() =>
      expect(endpoint.control.at(-1)).toEqual({
        type: "bridge-answer",
        bid,
        sdp: "sidecar answer to v=endpoint-upstream-offer",
      }),
    );
    endpoint.send({
      type: "bridge-ready",
      bid,
      sdp: "v=endpoint-station-answer",
    });
    expect(await bridged).toBe("v=endpoint-station-answer");
    stations.stop();
  });

  it("rejects a bridge the endpoint closes, and tells it when the upstream server refuses", async () => {
    const endpoint = fakeEndpoint();
    const stations = await started();
    const joining = stations.join("station-a", "v=a");
    await vi.waitFor(() => expect(endpoint.control).toHaveLength(1));
    const sid = endpoint.control[0]?.sid;
    endpoint.send({ type: "answer", sid, sdp: "x" });
    await joining.answer;
    endpoint.send({ type: "open", sid });
    await vi.waitFor(() => expect(joining.conn.open).toBe(true));

    const closed = stations.bridge(joining.conn, "v=1", async () => "x");
    await vi.waitFor(() =>
      expect(endpoint.control.at(-1)?.type).toBe("bridge"),
    );
    endpoint.send({
      type: "bridge-close",
      bid: endpoint.control.at(-1)?.bid,
      reason: "no such station",
    });
    await expect(closed).rejects.toThrow(/no such station/);

    const refused = stations.bridge(joining.conn, "v=2", async () => {
      throw new Error("sidecar said 503");
    });
    await vi.waitFor(() =>
      expect(endpoint.control.at(-1)?.type).toBe("bridge"),
    );
    const bid = endpoint.control.at(-1)?.bid;
    endpoint.send({ type: "bridge-offer", bid, sdp: "v=up" });
    await expect(refused).rejects.toThrow(/sidecar said 503/);
    await vi.waitFor(() =>
      expect(endpoint.control.at(-1)).toEqual({ type: "bridge-close", bid }),
    );
    stations.stop();
  });
});
