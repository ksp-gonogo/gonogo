#!/usr/bin/env node
/**
 * Serve a wire capture written by `record.mjs` back to the app as a stand-in
 * mod, each frame at the instant it was recorded, so a stall seen on the rig
 * can be measured again on any machine with a profiler attached.
 *
 *   node scripts/rig/replay.mjs --wire <file.jsonl[.gz]> --port <n> [--from <s>] [--to <s>] [--speed <x>]
 *
 * The clock starts when the first socket connects, at `--from` seconds into
 * the capture. A Topic is sent only to a socket that subscribed to it, as the
 * mod does, and a subscribe is answered at once with the newest frame the
 * capture holds for that Topic at that instant. A Topic the capture never
 * recorded is answered from the Playwright stub's snapshot when it has one.
 * The host role is granted by the same fake record the Playwright stub uses.
 *
 * `GET /stats` reports the replay position and every Topic asked for that
 * nothing could answer, which is the list of widgets that sat without data.
 */
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { gunzipSync } from "node:zlib";
import { WebSocketServer } from "ws";
import { createHostRecord } from "../../tests/playwright/fake-host-record.mjs";
import { SNAPSHOT } from "../../tests/playwright/sitrep-stream-server.mjs";

const flags = {};
const argv = process.argv.slice(2);
for (let i = 0; i < argv.length; i++) {
  if (argv[i].startsWith("--")) flags[argv[i].slice(2)] = argv[++i];
}
if (!flags.wire || !flags.port) {
  console.error(
    "usage: replay.mjs --wire <file.jsonl[.gz]> --port <n> [--from <s>] [--to <s>] [--speed <x>]",
  );
  process.exit(2);
}
const speed = Number(flags.speed ?? 1);

const bytes = readFileSync(flags.wire);
const text = (flags.wire.endsWith(".gz") ? gunzipSync(bytes) : bytes).toString(
  "utf8",
);

/** One recorded frame: when it arrived, its kind and Topic, and its text as the mod sent it. */
const frames = [];
const HEAD =
  /^\{"recvMs":(\d+),"msg":\{"type":"([^"]+)"(?:,"topic":"([^"]+)")?/;
for (const line of text.split("\n")) {
  const head = HEAD.exec(line);
  if (!head || head[2].startsWith("recorder-")) continue;
  frames.push({
    at: Number(head[1]),
    type: head[2],
    topic: head[3],
    raw: line.slice(line.indexOf('"msg":') + 6, -1),
  });
}
const captureStart = frames[0].at;
const windowStart = captureStart + Number(flags.from ?? 0) * 1000;
const windowEnd = flags.to
  ? captureStart + Number(flags.to) * 1000
  : Number.POSITIVE_INFINITY;

/** The newest frame of each Topic at the replay position, and the newest of each connection-wide kind. */
const newest = new Map();
const newestOfKind = new Map();
let cursor = 0;
function advance(to) {
  const due = [];
  while (cursor < frames.length && frames[cursor].at <= to) {
    const frame = frames[cursor++];
    if (frame.type === "stream-data") newest.set(frame.topic, frame);
    if (frame.type !== "stream-data" && !frame.topic) {
      newestOfKind.set(frame.type, frame);
    }
    due.push(frame);
  }
  return due;
}
advance(windowStart);

const fallbackMeta = () => {
  const like = newest.values().next().value;
  return {
    ...(like ? JSON.parse(like.raw).meta : {}),
    source: "system",
    vantage: "meta",
  };
};

const sockets = new Map();
const unanswered = new Set();
let startedAt = null;
const position = () =>
  startedAt === null
    ? windowStart
    : Math.min(windowStart + (Date.now() - startedAt) * speed, windowEnd);

const hostRecord = createHostRecord({
  send: (ws, frame) => ws.send(JSON.stringify(frame)),
  meta: fallbackMeta,
});

const http = createServer((req, res) => {
  if (req.url === "/stats") {
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(
      JSON.stringify({
        positionSeconds: (position() - captureStart) / 1000,
        done: position() >= windowEnd || cursor >= frames.length,
        sockets: sockets.size,
        unanswered: [...unanswered].sort(),
      }),
    );
    return;
  }
  res.writeHead(req.url === "/health" ? 200 : 404);
  res.end(req.url === "/health" ? "ok\n" : "");
});

const wss = new WebSocketServer({ server: http });
wss.on("connection", (ws) => {
  if (startedAt === null) startedAt = Date.now();
  const topics = new Set();
  sockets.set(ws, topics);
  for (const kind of ["hello", "game-state"]) {
    const frame = newestOfKind.get(kind);
    if (frame) ws.send(frame.raw);
  }
  ws.on("message", (data) => {
    let message;
    try {
      message = JSON.parse(String(data));
    } catch {
      return;
    }
    if (hostRecord.handle(ws, message)) return;
    if (message.type === "ping") {
      ws.send(JSON.stringify({ type: "pong", nonce: message.nonce }));
      return;
    }
    if (message.type === "unsubscribe") {
      topics.delete(message.topic);
      return;
    }
    if (message.type !== "subscribe" || topics.has(message.topic)) return;
    topics.add(message.topic);
    const held = newest.get(message.topic);
    if (held) {
      ws.send(held.raw);
      return;
    }
    if (!(message.topic in SNAPSHOT)) {
      unanswered.add(message.topic);
      return;
    }
    ws.send(
      JSON.stringify({
        type: "stream-data",
        topic: message.topic,
        payload: SNAPSHOT[message.topic],
        meta: fallbackMeta(),
      }),
    );
  });
  ws.on("close", () => {
    sockets.delete(ws);
    hostRecord.closed(ws);
  });
});

setInterval(() => {
  if (startedAt === null) return;
  for (const frame of advance(position())) {
    if (frame.type === "stream-data") unanswered.delete(frame.topic);
    for (const [ws, topics] of sockets) {
      if (ws.readyState !== ws.OPEN) continue;
      if (!frame.topic || topics.has(frame.topic)) ws.send(frame.raw);
    }
  }
}, 4);

http.listen(Number(flags.port), () => {
  console.log(
    `[replay] ${frames.length} frames over ${Math.round((frames.at(-1).at - captureStart) / 1000)} s on ws://localhost:${flags.port}`,
  );
});
