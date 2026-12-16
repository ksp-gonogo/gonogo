import type { ServerMessage, Transport } from "@ksp-gonogo/sitrep-sdk";
import {
  DYNAMIC_WHOLE_TOPIC_PREFIXES,
  hydratePayload,
  parseServerMessage,
} from "@ksp-gonogo/sitrep-sdk";
import { TelemetryClient } from "./client";
import type { Clock } from "./clock";
import { publishProcessorsOn } from "./context";
import type { ReplayFixture } from "./replay-transport";
import { ReplayTransport } from "./replay-transport";
import { TimelineStore, type TimelineStoreOptions } from "./timeline-store";
import { ViewClock } from "./view-clock";

/**
 * Rewrites every frame's `meta.timelineEpoch` to `0` before replay.
 *
 * `StreamRecorder` (`replay-recorder.ts`) has zero epoch awareness, it
 * records raw wire frames straight through an in-game revert/quickload, so a
 * fixture spanning a revert routinely carries more than one distinct
 * `timelineEpoch`. Replayed as-is through the shared `TelemetryClient` →
 * `TimelineStore.ingest` path, the epoch bump on the first post-revert frame
 * triggers the same cross-topic "ghost data" sweep the live view relies on
 * (`ClientTimeline.adoptEpoch`, `timeline-store.ts` `ingest`): every topic's
 * buffer is wiped, and `sampleRange` gates any topic still behind the new
 * epoch to `[]` (`timeline-store.ts` `sampleRange`). That's correct for the
 * live view (hide pre-revert ghosts) and wrong for a whole-mission graph
 * (show everything ever recorded).
 *
 * Normalizing every frame to epoch 0 here, a pre-pass over the fixture,
 * not a change to `ClientTimeline`/`TimelineStore`; means `ingest` never
 * observes a bump, so the sweep and the `sampleRange` gate never fire.
 * Losing the ability to tell pre-/post-revert points apart in the resulting
 * store is fine: a full-history graph wants "everything", not a
 * revert-aware split. Live-view epoch behavior (`TelemetryProvider`,
 * `ReplaySessionController`) is untouched, this only runs inside
 * `buildFullHistoryStore`'s own throwaway `TimelineStore`.
 */
export function stripEpochs(fixture: ReplayFixture): ReplayFixture {
  return {
    ...fixture,
    frames: fixture.frames.map((raw) => {
      const parsed: unknown = JSON.parse(raw);
      if (typeof parsed !== "object" || parsed === null) return raw;
      const message = parsed as ServerMessage;
      if (message.type === "stream-data" || message.type === "event") {
        message.meta = { ...message.meta, timelineEpoch: 0 };
      }
      return JSON.stringify(message);
    }),
  };
}

/**
 * A `Clock` that never waits. Ignores `atUt` entirely and, instead of arming
 * a real or scaled timer, so anything driven by it, here, `ReplayTransport`'s
 * frame-delivery loop: runs straight through with zero `setTimeout`/RAF
 * involvement. `now()` is backed by a monotonically increasing counter (not
 * wall time) so any caller that compares successive `now()` reads for
 * ordering still sees forward progress, even though no real time elapses.
 *
 * `schedule` does not fire `fn` immediately, it queues it. This matters:
 * `ReplayTransport`'s constructor arms (calls `clock.schedule` for) its whole
 * frame list synchronously, before the caller has had a chance to construct
 * a `TelemetryClient` around the transport and register its message
 * listener. If `schedule` fired inline, every frame would be "delivered" to
 * zero listeners and lost before `buildFullHistoryStore` below ever attaches
 * the store. Queueing defers the actual delivery until `drain()` is called
 * once the client/store are wired up, while still requiring no real timers
 * and no fake-timer test setup: just an explicit synchronous flush point.
 *
 * This is the "full-speed" half of `buildFullHistoryStore` below, the
 * `TimelineStore`'s unbounded retention is the other half.
 */
export class InstantClock implements Pick<Clock, "now" | "schedule"> {
  private counter = 0;
  private queue: Array<() => void> = [];

  now(): number {
    return this.counter++;
  }

  schedule(_atUt: number, fn: () => void): () => void {
    let cancelled = false;
    this.queue.push(() => {
      if (!cancelled) fn();
    });
    return () => {
      cancelled = true;
    };
  }

  /**
   * Fires every queued callback, in scheduling order, synchronously. Safe to
   * call once all listeners are attached, `ReplayTransport`'s frames were
   * queued (not yet delivered) at construction time, in ascending
   * `deliveredAt` order, so draining replays them in the same order.
   */
  drain(): void {
    const pending = this.queue;
    this.queue = [];
    for (const fn of pending) fn();
  }
}

/**
 * Replays an entire `ReplayFixture` synchronously into a fresh
 * `TimelineStore` with unbounded retention, then hands the populated store
 * back for `sampleRange` reads over the whole mission.
 *
 * Every production `TimelineStore` construction site (`TelemetryProvider`,
 * `ReplaySessionController.launch`) accepts `ClientTimeline`'s defaults, which
 * bound a live stream: fine for "keep the recent past of the stream", wrong for
 * "graph a whole recorded flight". This helper is the third,
 * offline-range-read-only construction site, and it lifts both bounds.
 *
 * `maxPoints: Number.POSITIVE_INFINITY` is the one that matters now: the point
 * cap is the always-on bound, and at its 1500 default a flight of any length
 * would be truncated to its last 1500 samples. `retentionSeconds:
 * Number.POSITIVE_INFINITY` keeps the UT ceiling lifted too, which is
 * belt-and-braces (the option is opt-in and this is the only site that sets
 * it), stated rather than dropped so a future default cannot quietly re-arm it.
 * Fed by an `InstantClock` so the whole fixture drains in one synchronous call
 * instead of racing real or scaled timers.
 *
 * Frames travel through the *exact* production ingest path,
 * `ReplayTransport` → `TelemetryClient.handleMessage` → `store.ingest`: so
 * there is zero divergence from how the live store or `ReplaySessionController`
 * populate data; only the clock and retention window differ.
 *
 * That "zero divergence" has to cover what the store can resolve, not only
 * what it ingests. A recording carries raw wire topics and nothing else, so
 * without the published processors registered here every derived read
 * off this store (`spaceCenter.state.*`, `system.state.*`, and the rest)
 * answers `undefined`, which is the same answer as "this recording holds
 * nothing for that key".
 */
export function buildFullHistoryStore(fixture: ReplayFixture): TimelineStore {
  return buildFullHistory(fixture).store;
}

/**
 * {@link buildFullHistoryStore}, with the client the store was filled
 * through. A reader that subscribes before it reads, as every hook does,
 * needs the pair. `mode` marks the store as holding a mode's values; see
 * `TimelineStoreOptions.mode`.
 */
export function buildFullHistory(
  fixture: ReplayFixture,
  mode?: TimelineStoreOptions["mode"],
  epochs: "strip" | "all-zero" = "strip",
): {
  client: TelemetryClient;
  store: TimelineStore;
} {
  const clock = new ViewClock({ delaySeconds: () => 0, warpRate: () => 1 });
  const store = new TimelineStore(clock, {
    mode,
    timelineOptions: {
      retentionSeconds: Number.POSITIVE_INFINITY,
      maxPoints: Number.POSITIVE_INFINITY,
    },
    // Match the live store: resolve the injected dynamic namespaces as whole topics so a full-history replay subscribes/samples the same wire strings.
    dynamicWholeTopicPrefixes: DYNAMIC_WHOLE_TOPIC_PREFIXES,
  });
  publishProcessorsOn(store);

  const instantClock = new InstantClock();
  // ReplayTransport arms its whole delivery schedule at construction time,
  // no separate start()/play() call exists (confirmed against
  // ReplaySessionController.launch, which relies on this same constructor-time
  // arming). With InstantClock, "arming" only queues the frames; nothing is
  // actually delivered until drain() runs below, once the client/store chain
  // is fully wired.
  //
  // stripEpochs runs first so a fixture spanning an in-game revert (multiple
  // distinct timelineEpoch values) doesn't trip the live-view ghost-data
  // sweep on ingest: see stripEpochs' doc comment.
  // A caller that has read every frame's epoch as 0, in frames written by JSON.stringify, passes "all-zero": stripping such a frame gives back the same text.
  const transport = new ReplayTransport(
    epochs === "all-zero" ? fixture : stripEpochs(fixture),
    {
      clock: instantClock,
    },
  );
  const client = new TelemetryClient(transport);
  client.attachStore(store);

  instantClock.drain();

  return { client, store };
}

/** The longest a slice of {@link buildFullHistoryAsync} holds the main thread before it gives it back, in milliseconds. */
export const SLICE_MS = 6;

const yielded: Array<() => void> = [];
let yieldChannel: MessageChannel | undefined;

/* Made on first use: a port with a listener keeps a Node process alive, so a script that only imports this module must not hold one. */
function channelToMain(): MessageChannel | undefined {
  if (yieldChannel || typeof MessageChannel === "undefined") {
    return yieldChannel;
  }
  yieldChannel = new MessageChannel();
  yieldChannel.port1.onmessage = () => yielded.shift()?.();
  return yieldChannel;
}

/** Gives the main thread back until the next task, sooner than a timer is allowed to. */
export function backToMain(): Promise<void> {
  return new Promise((resolve) => {
    const channel = channelToMain();
    if (!channel) {
      setTimeout(resolve, 0);
      return;
    }
    yielded.push(resolve);
    channel.port2.postMessage(null);
  });
}

/*
 * The empty store and client a sliced build fills. They are made apart from the
 * build because the functions they keep would otherwise keep everything the
 * build was called with too: its `current` belongs to the caller, so each store
 * would hold whatever its caller was showing before it, one behind the other.
 */
function emptyHistory(mode: TimelineStoreOptions["mode"] | undefined): {
  client: TelemetryClient;
  store: TimelineStore;
  deliver: (message: ServerMessage) => void;
} {
  const clock = new ViewClock({ delaySeconds: () => 0, warpRate: () => 1 });
  const store = new TimelineStore(clock, {
    mode,
    timelineOptions: {
      retentionSeconds: Number.POSITIVE_INFINITY,
      maxPoints: Number.POSITIVE_INFINITY,
    },
    dynamicWholeTopicPrefixes: DYNAMIC_WHOLE_TOPIC_PREFIXES,
  });
  publishProcessorsOn(store);

  const listeners = new Set<(message: ServerMessage) => void>();
  const transport: Transport = {
    status: "connected",
    send() {},
    onMessage(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    onStatusChange() {
      return () => {};
    },
  };
  const client = new TelemetryClient(transport);
  client.attachStore(store);
  return {
    client,
    store,
    deliver: (message) => {
      for (const listener of listeners) listener(message);
    },
  };
}

/**
 * {@link buildFullHistory}, built in slices of at most {@link SLICE_MS} so the
 * screen keeps drawing while a large recording is read and filled into the
 * store. Resolves with the pair when every frame is in, or `undefined` when
 * `current` said it was no longer wanted between slices. Each frame goes the
 * same way as in the whole build, through the client's own ingest in
 * `deliveredAt` order.
 */
export async function buildFullHistoryAsync(
  fixture: ReplayFixture,
  mode: TimelineStoreOptions["mode"] | undefined,
  epochs: "strip" | "all-zero",
  current: () => boolean,
  prepared: readonly StreamMessage[] = [],
): Promise<{ client: TelemetryClient; store: TimelineStore } | undefined> {
  const { client, store, deliver } = emptyHistory(mode);

  const parsed: Array<StreamMessage> = prepared.map((message) =>
    epochs === "strip"
      ? { ...message, meta: { ...message.meta, timelineEpoch: 0 } }
      : { ...message },
  );
  let sliceEnds = performance.now() + SLICE_MS;
  const slice = async (): Promise<boolean> => {
    if (performance.now() < sliceEnds) return true;
    await backToMain();
    sliceEnds = performance.now() + SLICE_MS;
    return current();
  };
  for (const raw of fixture.frames) {
    const message = parseServerMessage(raw);
    if (message.type === "stream-data" || message.type === "event") {
      if (message.type === "stream-data") hydratePayload(message.payload);
      if (epochs === "strip") {
        message.meta = { ...message.meta, timelineEpoch: 0 };
      }
      parsed.push(message);
    }
    if (!(await slice())) return undefined;
  }
  parsed.sort((a, b) => a.meta.deliveredAt - b.meta.deliveredAt);
  for (const message of parsed) {
    deliver(message);
    if (!(await slice())) return undefined;
  }
  return { client, store };
}

export type StreamMessage = Extract<
  ServerMessage,
  { type: "stream-data" | "event" }
>;

/** A frame's text read into the message the client ingests, with its payload hydrated, or `undefined` for a message that is neither data nor an event. */
export function prepareFrame(raw: string): StreamMessage | undefined {
  const message = parseServerMessage(raw);
  if (message.type !== "stream-data" && message.type !== "event") {
    return undefined;
  }
  if (message.type === "stream-data") hydratePayload(message.payload);
  return message;
}
