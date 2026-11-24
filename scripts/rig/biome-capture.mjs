#!/usr/bin/env node
/**
 * Saves each body's published biome map from a running Gonogo mod: subscribes
 * `bodies.biomes.<body>` for every body named and writes the frame's three
 * binary-lane segments beside each other, ready for the equality check.
 *
 *   node scripts/rig/biome-capture.mjs <outDir> <body> [<body>...] [--url <ws>] [--wait <s>]
 *
 * Reaching the rig means tunnelling its port first: ssh -f -N -L 8090:127.0.0.1:8090 deck.
 * Each body writes <outDir>/<body>.header.json, .palette.bin and .runs.bin, or
 * <body>.none when the mod answered with no segments (no map the game can read).
 * Lives in the repository because `ws` resolves from the importing file's directory.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import WebSocket from "ws";

/** The topic for a body: its UTF-8 bytes, letters, digits, `_` and `-` as they are, every other byte as %XX. */
export function biomeTopic(body) {
  let key = "";
  for (const byte of new TextEncoder().encode(body)) {
    const char = String.fromCharCode(byte);
    key += /^[A-Za-z0-9_-]$/.test(char)
      ? char
      : `%${byte.toString(16).toUpperCase().padStart(2, "0")}`;
  }
  return `bodies.biomes.${key}`;
}

/** The segments of a binary-lane frame: magic, lane, header length, JSON header, then the segments the header sizes. */
export function parseBinaryFrame(data) {
  const bytes = new Uint8Array(data);
  if (bytes[0] !== 0x9e) return undefined;
  const headerLength = (bytes[2] << 8) | bytes[3];
  const header = JSON.parse(
    new TextDecoder().decode(bytes.subarray(4, 4 + headerLength)),
  );
  let at = 4 + headerLength;
  const segments = [];
  for (const size of header.segments ?? []) {
    segments.push(bytes.slice(at, at + size));
    at += size;
  }
  return { topic: header.topic, segments };
}

async function main() {
  const args = process.argv.slice(2);
  const flags = {};
  const positional = [];
  for (let i = 0; i < args.length; i++) {
    if (args[i].startsWith("--")) flags[args[i].slice(2)] = args[++i];
    else positional.push(args[i]);
  }
  const [outDir, ...bodies] = positional;
  if (!outDir || bodies.length === 0) {
    console.error(
      "usage: biome-capture.mjs <outDir> <body>... [--url ws] [--wait s]",
    );
    process.exit(2);
  }
  mkdirSync(outDir, { recursive: true });
  const byTopic = new Map(bodies.map((b) => [biomeTopic(b), b]));
  const waiting = new Set(byTopic.keys());
  const socket = new WebSocket(flags.url ?? "ws://127.0.0.1:8090");
  const done = (code) => {
    socket.close();
    process.exit(code);
  };
  const timer = setTimeout(
    () => {
      console.error(`no frame for: ${[...waiting].join(", ")}`);
      done(1);
    },
    Number(flags.wait ?? 120) * 1000,
  );
  socket.on("error", (e) => {
    console.error(String(e.message));
    done(1);
  });
  socket.on("message", (data) => {
    /* Every frame arrives as a binary WebSocket message: a JSON one starts with "{", a binary-lane one with its magic byte. */
    if (new Uint8Array(data)[0] === 0x7b) {
      let message;
      try {
        message = JSON.parse(String(data));
      } catch {
        return;
      }
      if (message?.type === "hello") {
        for (const topic of byTopic.keys()) {
          socket.send(JSON.stringify({ type: "subscribe", topic }));
        }
      }
      return;
    }
    const frame = parseBinaryFrame(data);
    if (!frame || !waiting.has(frame.topic)) return;
    const body = byTopic.get(frame.topic);
    if (frame.segments.length < 3) {
      writeFileSync(join(outDir, `${body}.none`), "");
    } else {
      writeFileSync(join(outDir, `${body}.header.json`), frame.segments[0]);
      writeFileSync(join(outDir, `${body}.palette.bin`), frame.segments[1]);
      writeFileSync(join(outDir, `${body}.runs.bin`), frame.segments[2]);
    }
    console.log(
      `${body}: ${frame.segments.map((s) => s.byteLength).join(" + ")} bytes`,
    );
    waiting.delete(frame.topic);
    if (waiting.size === 0) {
      clearTimeout(timer);
      done(0);
    }
  });
}

if (import.meta.url === `file://${process.argv[1]}`) main();
