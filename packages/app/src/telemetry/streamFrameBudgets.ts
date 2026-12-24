import { PerfBudget } from "@ksp-gonogo/core";
import type { StreamFrameInfo } from "@ksp-gonogo/sitrep-client";
import { type ServerMessage, Staleness } from "@ksp-gonogo/sitrep-sdk";

/**
 * Soft cap on `stream-data` frames delivered off the live Sitrep WebSocket
 * (the repo mandates a sample/dispatch-rate `PerfBudget` per data source; the
 * streaming ingest had none).
 *
 * **Metric choice: frames/sec, not wire-bytes.** The mod's channel engine is
 * change-gated + keyframed, so both byte volume and frame count are bursty on
 * keyframe boundaries; neither is smooth. Frame count is picked because the
 * three regressions a budget must catch here, a runaway server tick rate, a
 * duplicated subscription (same topic fanned twice), and a reconnect storm
 * re-sending every keyframe: all show up directly as excess frames, whereas a
 * byte budget would also trip on a legitimately large one-off keyframe payload
 * (a big `trackingStation.bodies`/parts snapshot) that isn't a rate problem at all.
 *
 * **Threshold.** Steady state across the ~15 streamed channels at their mixed
 * cadences (vessel.orbit ~1 Hz, most others slower, occasional keyframes) sits
 * comfortably under ~150 frames/sec even under warp catch-up bursts. 750
 * leaves ~5x headroom: tight enough to flag a runaway/duplicated stream,
 * loose enough to absorb a normal keyframe burst.
 */
export const SITREP_STREAM_BUDGET = new PerfBudget({
  name: "Telemetry stream frames/sec",
  threshold: 750,
  windowMs: 1000,
  unit: "frames",
});

/**
 * Soft cap on replayed frames: the recorded history the mod hands a screen the
 * first time it is shown a craft, and a late screen subscribing to a craft
 * already being read. {@link SITREP_STREAM_BUDGET} counts live traffic only.
 *
 * The map trail draws and the graphs keep every replayed frame, so none can be
 * thinned away. Measured on the mod: a screen joining a craft someone is
 * already reading is sent 52 frames per Topic, and the first view of a craft
 * nobody was reading is about 300 per Topic (the 600 UT first-view span at one
 * reading per 2 UT). The Topics that follow the active craft are the 17 in
 * `VesselViewProvider.LaneTopics`, the comms link, the power, two robotics and
 * five science Topics, 26 in all. The parts, power, robotics and science are
 * read far less often than the rest, so counting them at the same rate
 * overstates the burst.
 *
 * Worst case, the first view of a background craft: 26 Topics x 300 frames =
 * 7800 in one burst. The threshold is twice that, so one correct burst
 * never trips it, and a replay sent three times inside a
 * second (a resubscribe loop, the same history sent again and again) does.
 */
export const SITREP_REPLAY_BUDGET = new PerfBudget({
  name: "Telemetry replayed frames/sec",
  threshold: 15_600,
  windowMs: 1000,
  unit: "frames",
});

/** Counts one delivered `stream-data` frame against the live budget, or the replay budget when the mod marks it as recorded history. */
export function recordStreamFrame(
  info: StreamFrameInfo,
  now: number = Date.now(),
): void {
  (info.replayed ? SITREP_REPLAY_BUDGET : SITREP_STREAM_BUDGET).record(1, now);
}

/** Whether a raw frame is recorded history the mod handed over, not a live reading. */
export function isReplayedMessage(message: ServerMessage): boolean {
  return (
    message.type === "stream-data" &&
    message.meta?.staleness === Staleness.Recorded
  );
}
