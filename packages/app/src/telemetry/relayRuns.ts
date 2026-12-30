import type { StreamData } from "@ksp-gonogo/sitrep-sdk";
import { hasSupersededFields, supersededPayload } from "@ksp-gonogo/sitrep-sdk";
import { weightOf } from "../peer/weightOf";

/**
 * The most of one Topic's run a station that subscribes it is replayed, as the
 * payloads' JSON, beyond its newest frame. A minute of a Topic whose frames
 * are a part list or a scan grid is megabytes of copies of one state, where a
 * minute of a charted Topic's readings is well under this.
 */
export const REPLAY_RUN_BYTES = 1024 * 1024;

const payloadSizes = new WeakMap<StreamData<unknown>, number>();

function payloadBytes(frame: StreamData<unknown>): number {
  let size = payloadSizes.get(frame);
  if (size === undefined) {
    size = weightOf(frame.payload);
    payloadSizes.set(frame, size);
  }
  return size;
}

interface Run {
  frames: StreamData<unknown>[];
  /** What the payloads of `frames` come to as JSON between them. */
  bytes: number;
  /** How many of the oldest frames have had their superseded fields dropped already. */
  passed: number;
}

/**
 * The newest frames of each Topic, held to replay to a station that subscribes
 * the Topic after the main screen did. A run is bounded twice: by a count of
 * frames its caller gives, and by `REPLAY_RUN_BYTES` of payload beyond its
 * newest frame, which is all a replay sends. Used by the relay that forwards
 * the main screen's telemetry to its stations.
 */
export class RelayRuns {
  private readonly runs = new Map<string, Run>();

  /**
   * Adds `frame` to its Topic's run and drops the oldest frames past `kept`
   * and past what a replay sends. A frame from a newer timeline epoch than the
   * run holds empties the run first. With `edgeUt`, the game time on screen,
   * every frame older than the one on screen drops the fields only the sample
   * on screen is read for.
   */
  hold(frame: StreamData<unknown>, kept: number, edgeUt?: number): void {
    let run = this.runs.get(frame.topic);
    if (!run) {
      run = { frames: [], bytes: 0, passed: 0 };
      this.runs.set(frame.topic, run);
    }
    const last = run.frames[run.frames.length - 1];
    if (
      last &&
      (last.meta.timelineEpoch ?? 0) < (frame.meta.timelineEpoch ?? 0)
    ) {
      run.frames.length = 0;
      run.bytes = 0;
      run.passed = 0;
    }
    run.frames.push(frame);
    run.bytes += payloadBytes(frame);
    while (run.frames.length > kept) dropOldest(run);
    if (edgeUt !== undefined && hasSupersededFields(frame.topic)) {
      supersede(frame.topic, run, edgeUt);
    }
    while (
      run.frames.length > 1 &&
      run.bytes - payloadBytes(run.frames[run.frames.length - 1]) >
        REPLAY_RUN_BYTES
    ) {
      dropOldest(run);
    }
  }

  /** Every frame held for `topic`, oldest first. */
  frames(topic: string): readonly StreamData<unknown>[] {
    return this.runs.get(topic)?.frames ?? [];
  }

  /**
   * The frames of `topic` a late subscriber is sent, oldest first: those from
   * timeline epoch `fromEpoch` on, the newest of them always, and the ones
   * before it while together they stay within `REPLAY_RUN_BYTES`.
   */
  replay(topic: string, fromEpoch: number): StreamData<unknown>[] {
    const run = this.frames(topic).filter(
      (frame) => (frame.meta.timelineEpoch ?? 0) >= fromEpoch,
    );
    let from = run.length - 1;
    let bytes = 0;
    while (from > 0) {
      bytes += payloadBytes(run[from - 1]);
      if (bytes > REPLAY_RUN_BYTES) break;
      from--;
    }
    return from <= 0 ? run : run.slice(from);
  }

  clear(): void {
    this.runs.clear();
  }
}

function dropOldest(run: Run): void {
  const dropped = run.frames.shift();
  if (!dropped) return;
  run.bytes -= payloadBytes(dropped);
  run.passed = Math.max(0, run.passed - 1);
}

/* A frame arriving out of order is caught on a later call, once the edge has passed it. */
function supersede(topic: string, run: Run, edgeUt: number): void {
  const { frames } = run;
  let onScreenUt = Number.NEGATIVE_INFINITY;
  for (let i = run.passed; i < frames.length; i++) {
    const validAt = frames[i].meta.validAt;
    if (validAt <= edgeUt && validAt > onScreenUt) onScreenUt = validAt;
  }
  let passed = run.passed;
  for (let i = run.passed; i < frames.length; i++) {
    const frame = frames[i];
    if (frame.meta.validAt >= onScreenUt) continue;
    const payload = supersededPayload(topic, frame.payload);
    if (payload !== frame.payload) {
      const slim = { ...frame, payload };
      run.bytes += payloadBytes(slim) - payloadBytes(frame);
      frames[i] = slim;
    }
    if (i === passed) passed++;
  }
  run.passed = passed;
}
