import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  CORE_PUBLISHED_PROCESSORS,
  DYNAMIC_WHOLE_TOPIC_PREFIXES,
  TelemetryClient,
  TimelineStore,
  ViewClock,
} from "@ksp-gonogo/sitrep-client";
import { parseServerMessage } from "@ksp-gonogo/sitrep-sdk";
import { createFakeWallClock } from "@ksp-gonogo/sitrep-sdk/testing";
import { describe, expect, it } from "vitest";

const RECORDED = 3;

/*
 * A craft at 50x through a 39 s loss of its route home, then 12 s at 1x after
 * the route returns. Its recording reaches the reader in three lumps, each
 * after a live sample of a later game time has already arrived.
 */
const RECORDING = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../../../tests/fixtures/wire/recorded-replay-then-live.jsonl",
);

interface Frame {
  type?: string;
  topic?: string;
  meta?: { validAt: number; staleness: number };
}

interface Step {
  /** Topics whose newest sample by game time is not a replay, yet read as one. */
  wronglyRecorded: string[];
  statuses: Map<string, string>;
  replaysHeld: number;
}

/** Replays the capture in the order and at the pace it arrived, reading every topic's status after each frame. */
function replay(): Step[] {
  const rows = readFileSync(RECORDING, "utf8")
    .split("\n")
    .filter((line) => line.trim() !== "")
    .map((line) => {
      const row: { t: number; f: Frame } = JSON.parse(line);
      return row;
    });

  let listener: ((message: unknown) => void) | undefined;
  const transport = {
    status: "connected" as const,
    send() {},
    onMessage(l: (message: unknown) => void) {
      listener = l;
      return () => {};
    },
    onStatusChange: () => () => {},
  };
  const wall = createFakeWallClock(0);
  const clock = new ViewClock({
    nowWall: wall.now,
    warpRate: () => 1,
    delaySeconds: () => 0,
  });
  const store = new TimelineStore(clock, {
    dynamicWholeTopicPrefixes: DYNAMIC_WHOLE_TOPIC_PREFIXES,
  });
  for (const processor of CORE_PUBLISHED_PROCESSORS) {
    store.publishProcessor(processor);
  }
  clock.suspendFrames();
  // biome-ignore lint/suspicious/noExplicitAny: the replay feeds the transport the way a socket does
  const client = new TelemetryClient(transport as any);
  client.attachStore(store);

  const newest = new Map<string, { validAt: number; staleness: number }>();
  const steps: Step[] = [];
  let replaysHeld = 0;
  const start = rows.find((row) => row.f.type === "stream-data")?.t ?? 0;
  let at = 0;
  for (const row of rows) {
    const frame = row.f;
    if (frame.type === "stream-data") {
      const seconds = (row.t - start) / 1000;
      wall.advanceBy(seconds - at);
      at = seconds;
    }
    listener?.(parseServerMessage(JSON.stringify(frame)));
    if (frame.type !== "stream-data" || !frame.topic || !frame.meta) continue;

    if (frame.meta.staleness === RECORDED) replaysHeld++;
    const known = newest.get(frame.topic);
    if (!known || frame.meta.validAt >= known.validAt) {
      newest.set(frame.topic, frame.meta);
    }

    clock.emitFrame();
    const token = store.beginFrame();
    const statuses = new Map<string, string>();
    const wronglyRecorded: string[] = [];
    for (const [topic, meta] of newest) {
      const status = store.sampleStatus(topic, token);
      statuses.set(topic, status);
      if (status === "recorded" && meta.staleness !== RECORDED) {
        wronglyRecorded.push(topic);
      }
    }
    steps.push({ wronglyRecorded, statuses, replaysHeld });
  }
  return steps;
}

describe("a recording replayed around live samples", () => {
  it("never reads a topic as recorded while its newest sample is a live one", () => {
    const steps = replay();
    expect(steps.at(-1)?.replaysHeld).toBeGreaterThan(0);
    expect(steps.flatMap((step) => step.wronglyRecorded)).toEqual([]);
  });

  it("reads every topic as live 12 s after the route home returned", () => {
    const last = replay().at(-1);
    expect([...(last?.statuses ?? [])].sort()).toEqual([
      ["comms.link", "live"],
      ["time.warp", "live"],
      ["vessel.control", "live"],
      ["vessel.orbit", "live"],
    ]);
  });
});
