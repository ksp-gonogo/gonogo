import { describe, expect, it } from "vitest";
import { fetchHttp } from "./command";

const URL_ = "https://raw.githubusercontent.com/o/r/main/x.json";

const answer = (status: number, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify({ ok: true }), { status, headers });

/** A network that gives `replies` in turn, then repeats the last, and records the waits. */
function network(...replies: (Response | Error)[]) {
  const waits: number[] = [];
  let reads = 0;
  const http = fetchHttp(
    {},
    {
      fetch: async () => {
        const reply = replies[Math.min(reads++, replies.length - 1)];
        if (reply instanceof Error) throw reply;
        return (reply as Response).clone();
      },
      sleep: async (ms) => {
        waits.push(ms);
      },
    },
  );
  return { http, waits, reads: () => reads };
}

describe("reading a channel", () => {
  it.each([
    429, 500, 502, 503, 504,
  ])("reads again after a %i", async (status) => {
    const net = network(answer(status), answer(200));
    await expect(net.http.json(URL_)).resolves.toEqual({ ok: true });
    expect(net.reads()).toBe(2);
  });

  it("reads again after a network failure, for bytes too", async () => {
    const net = network(new TypeError("fetch failed"), answer(200));
    await expect(net.http.bytes(URL_)).resolves.toBeInstanceOf(Uint8Array);
    expect(net.reads()).toBe(2);
  });

  it("reads again when the body stops arriving", async () => {
    const cut = answer(200);
    cut.clone = () =>
      new Response(
        new ReadableStream({
          start: (c) => c.error(new TypeError("terminated")),
        }),
      );
    const net = network(cut, answer(200));
    await expect(net.http.json(URL_)).resolves.toEqual({ ok: true });
  });

  it("gives up after four reads, each wait longer, with the answer it got", async () => {
    const net = network(answer(503));
    await expect(net.http.json(URL_)).rejects.toThrow(`${URL_} answered 503`);
    expect(net.reads()).toBe(4);
    expect(net.waits).toEqual([1_000, 3_000, 9_000]);
  });

  it("passes on the network's own error when it stays down", async () => {
    const net = network(new TypeError("fetch failed"));
    await expect(net.http.json(URL_)).rejects.toThrow("fetch failed");
    expect(net.reads()).toBe(4);
  });

  it.each([403, 404])("does not read a %i again", async (status) => {
    const net = network(answer(status), answer(200));
    await expect(net.http.json(URL_)).rejects.toThrow(`answered ${status}`);
    expect(net.reads()).toBe(1);
  });

  it("does not read again a body that is not JSON", async () => {
    const net = network(new Response("<html>"));
    await expect(net.http.json(URL_)).rejects.toThrow(SyntaxError);
    expect(net.reads()).toBe(1);
  });

  it("waits as long as Retry-After asks, in seconds or as a date", async () => {
    const seconds = network(answer(429, { "Retry-After": "12" }), answer(200));
    await seconds.http.json(URL_);
    expect(seconds.waits).toEqual([12_000]);

    const date = new Date(Date.now() + 20_000).toUTCString();
    const dated = network(answer(503, { "Retry-After": date }), answer(200));
    await dated.http.json(URL_);
    expect(dated.waits[0]).toBeGreaterThan(15_000);
    expect(dated.waits[0]).toBeLessThanOrEqual(20_000);
  });

  it("never waits more than a minute, or less than its own wait", async () => {
    const long = network(answer(429, { "Retry-After": "3600" }), answer(200));
    await long.http.json(URL_);
    expect(long.waits).toEqual([60_000]);

    const zero = network(answer(503, { "Retry-After": "0" }), answer(200));
    await zero.http.json(URL_);
    expect(zero.waits).toEqual([1_000]);
  });
});
