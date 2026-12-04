#!/usr/bin/env node
/**
 * The mod, played back from a wire recording (`wire-fixture.mjs`), stepped by
 * the spec rather than by the clock. A main screen pointed at this port reads
 * the recording through its real `WebSocketTransport`, and its stations get it
 * from the main over the real peer path, so what differs between screens is
 * what the app does with one stream and never a difference in what each was
 * sent.
 *
 * It answers a connection as the mod does: the recording's `hello` and current
 * `game-state` on open, and on `subscribe` the recorded `subscribed` ack and the
 * latest frame of that topic delivered so far, stamped as delivered at the
 * replay's current instant (a screen's clock follows `deliveredAt`). A topic the recording never
 * carried is not acknowledged. `ping` gets its `pong`, so a paused replay is a
 * quiet stream and not a dead one.
 *
 * The recording's `system.uplinks` roster names each installed Uplink's client
 * bundle at a CDN. A folder under `tests/fixtures/uplink-bundles/<id>/` holding
 * `<id>.client.txt` (the client, stored as text) and its `gonogo-uplink.json` sidecar is served here instead,
 * at `/uplink-bundles/<id>/<file>`, and the roster a screen is sent points at
 * it with `expectedClientHash` set to that bundle's own hash. The sidecar is
 * served with `apiVersion` set to the sdk's current `EXTENSION_API_VERSION`,
 * so the fixture stands for a release built against this tree's surface and
 * still loads after a release moves that version. An installed
 * Uplink with no folder is sent with no client, so a screen never goes to the
 * network for it and never reads it as an Uplink that failed to load.
 *
 * Control, over HTTP on the same port (JSON bodies):
 *
 *   POST /replay/load     { fixture }  path to a .jsonl, relative to the repo
 *                                      root or absolute; drops every connection
 *                                      and rewinds to before the first frame
 *   POST /replay/advance  { toMs }     sends every frame up to `toMs` after
 *                                      the recording's first frame
 *   GET  /replay/state                 { fixture, cursorMs, durationMs, clients, subscribed, answered }
 *                                      (subscribed: every topic some connection holds;
 *                                      answered: command id -> times a handler answered it)
 */
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { createServer } from "node:http";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { WebSocketServer } from "ws";
import { createHostRecord } from "./fake-host-record.mjs";
import { deliveredAt, readWireFixture } from "./wire-fixture.mjs";
import { commandHandlers, Refusal } from "./wire-replay-commands.mts";

const PORT = Number.parseInt(process.env.WIRE_REPLAY_PORT ?? "18098", 10);
const REPO_ROOT = resolve(fileURLToPath(import.meta.url), "../../..");

const UPLINKS_TOPIC = "system.uplinks";
const BUNDLE_DIR = resolve(REPO_ROOT, "tests/fixtures/uplink-bundles");
const BUNDLE_ROUTE = /^\/uplink-bundles\/([\w-]+)\/([\w.-]+)$/;
const EXTENSION_API_FILE = resolve(
  REPO_ROOT,
  "mod/sitrep-sdk/src/compat-versions.ts",
);
const EXTENSION_API_LINE =
  /^export const EXTENSION_API_VERSION(?:: string)? = "(\d+\.\d+\.\d+)";$/m;

/** The extension API version this tree's sdk declares, read from its source. */
function extensionApiVersion() {
  const match = EXTENSION_API_LINE.exec(
    readFileSync(EXTENSION_API_FILE, "utf8"),
  );
  if (!match) {
    throw new Error(`${EXTENSION_API_FILE} has no EXTENSION_API_VERSION line`);
  }
  return match[1];
}

/** A fixture sidecar as served: the stored manifest claiming the tree's extension API. */
function servedManifest(file) {
  const manifest = JSON.parse(readFileSync(file, "utf8"));
  return JSON.stringify({ ...manifest, apiVersion: extensionApiVersion() });
}

/** The `sha256-` plus hex form of a bundle's bytes, as the app's loader computes it. */
function sha256Integrity(bytes) {
  return `sha256-${createHash("sha256").update(bytes).digest("hex")}`;
}

/** The fixture bundle for Uplink `id`, or `null` when no folder holds one. */
function fixtureBundle(id) {
  const file = resolve(BUNDLE_DIR, id, `${id}.client.txt`);
  return existsSync(file) ? readFileSync(file) : null;
}

/** `frame` with each installed Uplink's client served from this server; see the module comment. */
function withServedBundles(frame, port) {
  if (frame.type !== "stream-data" || frame.topic !== UPLINKS_TOPIC) {
    return frame;
  }
  const uplinks = frame.payload?.uplinks;
  if (!Array.isArray(uplinks)) return frame;
  return {
    ...frame,
    payload: {
      ...frame.payload,
      uplinks: uplinks.map((entry) => {
        if (!entry.clientSource) return entry;
        const bundle = fixtureBundle(entry.id);
        if (bundle === null) {
          return { ...entry, expectedClientHash: null, clientSource: null };
        }
        return {
          ...entry,
          expectedClientHash: sha256Integrity(bundle),
          clientSource: {
            url: `http://localhost:${port}/uplink-bundles/${entry.id}/${entry.id}.client.js`,
            devPath: null,
          },
        };
      }),
    },
  };
}

function isAck(frame) {
  return frame.type === "event" && frame.name === "subscribed";
}

/** Every frame that is about one topic and so goes only to a connection subscribed to it. */
function topicOf(frame) {
  return frame.type === "stream-data" || frame.type === "event"
    ? frame.topic
    : undefined;
}

async function readJson(req) {
  let text = "";
  for await (const chunk of req) text += chunk;
  return text === "" ? {} : JSON.parse(text);
}

export function startWireReplayServer({ port = PORT } = {}) {
  let fixture = null;
  let rows = [];
  /** Index of the next row to send. */
  let next = 0;
  let cursorMs = -1;
  let hello = null;
  let gameState = null;
  /** The latest `meta.deliveredAt` sent: the replay's current instant. */
  let nowUt = 0;
  /** topic -> latest `stream-data` frame sent. */
  const latest = new Map();
  /** topic -> recorded `subscribed` ack. */
  const acks = new Map();
  /** socket -> its subscribed topics. */
  const clients = new Map();
  /** command id -> how many times a handler has answered it since the recording was loaded. */
  const answered = new Map();

  function send(ws, frame) {
    if (ws.readyState === ws.OPEN) {
      ws.send(JSON.stringify(withServedBundles(frame, port)));
    }
  }

  function load(path) {
    for (const ws of clients.keys()) ws.terminate();
    clients.clear();
    fixture = path;
    rows = readWireFixture(resolve(REPO_ROOT, path));
    next = 0;
    cursorMs = -1;
    latest.clear();
    acks.clear();
    answered.clear();
    hello = rows.find((row) => row.frame.type === "hello")?.frame ?? null;
    gameState = null;
    nowUt = 0;
    for (const { frame } of rows) {
      if (isAck(frame) && !acks.has(frame.topic)) acks.set(frame.topic, frame);
    }
  }

  function advance(toMs) {
    const t0 = rows[0]?.t ?? 0;
    let sent = 0;
    while (next < rows.length && rows[next].t - t0 <= toMs) {
      const { frame } = rows[next];
      next += 1;
      sent += 1;
      if (isAck(frame)) continue;
      if (frame.type === "hello") hello = frame;
      if (frame.type === "game-state") gameState = frame;
      if (frame.type === "stream-data") latest.set(frame.topic, frame);
      nowUt = Math.max(nowUt, frame.meta?.deliveredAt ?? 0);
      const topic = topicOf(frame);
      for (const [ws, topics] of clients) {
        if (topic === undefined || topics.has(topic)) send(ws, frame);
      }
    }
    cursorMs = Math.max(cursorMs, toMs);
    return sent;
  }

  function state() {
    const durationMs = rows.length > 0 ? rows.at(-1).t - rows[0].t : 0;
    const subscribed = new Set();
    for (const topics of clients.values()) {
      for (const topic of topics) subscribed.add(topic);
    }
    return {
      fixture,
      cursorMs,
      durationMs,
      clients: clients.size,
      subscribed: [...subscribed].sort(),
      answered: Object.fromEntries(answered),
    };
  }

  const http = createServer(async (req, res) => {
    const reply = (status, body) => {
      res.writeHead(status, { "Content-Type": "application/json" });
      res.end(JSON.stringify(body));
    };
    try {
      const bundle = BUNDLE_ROUTE.exec(req.url ?? "");
      if (req.method === "GET" && bundle) {
        /*
         * The bundle is kept as .txt so source scans do not read a built file.
         * The sidecar is asked for as `<id>.gonogo-uplink.json` and kept as the
         * folder's one `gonogo-uplink.json`.
         */
        const stored = bundle[2]
          .replace(/\.client\.js$/, ".client.txt")
          .replace(/^[\w-]+\.gonogo-uplink\.json$/, "gonogo-uplink.json");
        const file = resolve(BUNDLE_DIR, bundle[1], stored);
        if (!file.startsWith(`${BUNDLE_DIR}/`) || !existsSync(file)) {
          return reply(404, { error: "no such bundle file" });
        }
        const isManifest = bundle[2].endsWith(".json");
        res.writeHead(200, {
          "Content-Type": isManifest ? "application/json" : "text/javascript",
          "Access-Control-Allow-Origin": "*",
        });
        return res.end(isManifest ? servedManifest(file) : readFileSync(file));
      }
      if (req.url === "/health") return reply(200, { ok: true });
      if (req.url === "/replay/state") return reply(200, state());
      if (req.method === "POST" && req.url === "/replay/load") {
        const { fixture: path } = await readJson(req);
        if (typeof path !== "string") return reply(400, { error: "fixture" });
        load(path);
        return reply(200, state());
      }
      if (req.method === "POST" && req.url === "/replay/advance") {
        const { toMs } = await readJson(req);
        if (typeof toMs !== "number") return reply(400, { error: "toMs" });
        if (fixture === null) return reply(409, { error: "nothing loaded" });
        const sent = advance(toMs);
        return reply(200, { ...state(), sent });
      }
      return reply(404, { error: "not found" });
    } catch (error) {
      return reply(500, { error: String(error) });
    }
  });

  // The mod accepts the socket at its root, as WebSocketTransport expects.
  const wss = new WebSocketServer({ server: http });
  const frameMeta = () => ({
    source: "wire-replay",
    validAt: nowUt,
    seq: 0,
    deliveredAt: nowUt,
    vantage: "",
    quality: 0,
    active: true,
    staleness: 0,
    timelineEpoch: 0,
  });
  const hostRecord = createHostRecord({ send, meta: frameMeta });
  /** Answers a command from the handler table, as the mod does. */
  async function answerCommand(ws, message) {
    answered.set(message.command, (answered.get(message.command) ?? 0) + 1);
    let result;
    try {
      const fields = await commandHandlers[message.command](message.args ?? {});
      result = { success: true, ...fields };
    } catch (error) {
      result =
        error instanceof Refusal
          ? {
              success: false,
              errorCode: error.errorCode,
              reason: error.message,
            }
          : { success: false, errorCode: "internal", reason: String(error) };
    }
    send(ws, {
      type: "command-response",
      requestId: message.requestId,
      result,
      meta: frameMeta(),
    });
  }

  wss.on("connection", (ws) => {
    const topics = new Set();
    clients.set(ws, topics);
    if (hello) send(ws, hello);
    if (gameState) send(ws, gameState);

    ws.on("message", (raw) => {
      let message;
      try {
        message = JSON.parse(raw.toString("utf8"));
      } catch {
        return;
      }
      if (hostRecord.handle(ws, message)) return;
      if (
        message?.type === "command-request" &&
        Object.hasOwn(commandHandlers, message.command)
      ) {
        answerCommand(ws, message);
        return;
      }
      if (message?.type === "ping") {
        send(ws, { type: "pong", nonce: message.nonce ?? "" });
      }
      if (message?.type === "subscribe" && typeof message.topic === "string") {
        topics.add(message.topic);
        const ack = acks.get(message.topic);
        if (ack) send(ws, ack);
        const frame = latest.get(message.topic);
        if (frame) send(ws, deliveredAt(frame, nowUt));
      }
      if (message?.type === "unsubscribe") topics.delete(message.topic);
    });
    ws.on("close", () => {
      clients.delete(ws);
      hostRecord.closed(ws);
    });
  });

  http.listen(port, () => {
    process.stdout.write(`[wire-replay] listening on ws://localhost:${port}\n`);
  });
  for (const sig of ["SIGINT", "SIGTERM"]) {
    process.on(sig, () => http.close(() => process.exit(0)));
  }
  return http;
}

const isMain =
  process.argv[1] && import.meta.url === `file://${process.argv[1]}`;
if (isMain) startWireReplayServer();
