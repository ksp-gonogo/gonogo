import type { EventMsg, StreamData } from "../__generated__/contract";
import type { Transport, TransportStatus } from "../api/transport";
import { parseServerMessage } from "../client";
import type { ServerMessage } from "../envelope";
import { hydratePayload } from "../wrap-units";
import type { Clock } from "./clock";

/**
 * A captured wire recording: the topics subscribed and the raw frames received.
 * Useful for replaying a recorded flight, or a test fixture, through
 * `ReplayTransport`. Produced by `StreamRecorder` and stored with a mission's
 * history.
 *
 * It is the subset of the `reference-wire-fixture.json` shape that this transport
 * needs, and structurally compatible with the full fixture: a caller can
 * `JSON.parse` the real file and pass it straight in, and extra fields
 * (`generatedAtUtc`, `recordingFile`, `frameCount`, `epochsSeen`, ...) are
 * ignored.
 *
 * `frames` are each the exact raw wire text of one captured frame (a
 * `JSON.stringify`'d `ServerMessage`: `stream-data` or `event`).
 */
/**
 * The game time the frames of a recording cover. Frames carried in from before
 * the recording began are not counted. Every time is in UT seconds.
 */
export interface RecordedSpan {
  /** How many frames arrived while recording. */
  arrived: number;
  /** The earliest `meta.deliveredAt` among them. Absent when none stated one. */
  firstDeliveredAt?: number;
  /** The latest `meta.deliveredAt` among them. Absent when none stated one. */
  lastDeliveredAt?: number;
  /** The earliest `meta.validAt` among the frames that stated when they were delivered. Absent when none did. */
  firstValidAt?: number;
  /** The latest `meta.validAt` among the frames that stated when they were delivered. Absent when none did. */
  lastValidAt?: number;
}

export interface ReplayFixture {
  /** The topics this recording session subscribed to. Optional. */
  subscribedTopics?: readonly string[];
  frames: readonly string[];
  /**
   * The game time `frames` cover, as {@link StreamRecorder} counted it while
   * recording. Absent on a fixture made any other way, whose span is read from
   * the frames themselves.
   */
  span?: RecordedSpan;
}

export interface ReplayTransportOptions {
  /**
   * Drives when each frame is delivered. Never real wall time, this is the
   * whole point of `ReplayTransport` as the no-KSP iteration engine: a test
   * (or a headless replay screen) injects a deterministic clock so "replay
   * this recorded flight"
   * never races a real timer. `schedule`'s time domain must match the
   * fixture's own `meta.deliveredAt` units (UT seconds, same convention as
   * `TelemetryClient`'s own `Clock`: see `./clock.ts`'s domain note).
   */
  clock: Pick<Clock, "now" | "schedule">;
  /**
   * When `true`, once every frame has been delivered the replay restarts
   * from the first frame (re-anchored to the clock's `now()` at that
   * moment) instead of going quiet forever. Default `false`, a single
   * pass, matching the recorded session's own length.
   */
  loop?: boolean;
}

interface ScheduledFrame {
  /** Offset (seconds) from the first frame's `deliveredAt`, what actually drives scheduling, never the fixture's raw absolute UT (which belongs to the original recording session, not this replay's clock). */
  offsetFromStart: number;
  message: ServerMessage;
}

/** `true` for the two frame types a captured wire recording ever carries: a `ChannelEngine` capture holds StreamData and EventMsg frames, never `command-response`/`error`. */
function isDataOrEventFrame(
  message: ServerMessage,
): message is StreamData<unknown> | EventMsg {
  return message.type === "stream-data" || message.type === "event";
}

/** A parsed frame with every quantity in its payload restored. */
function whole(message: ServerMessage): ServerMessage {
  if (message.type === "stream-data") hydratePayload(message.payload);
  return message;
}

/**
 * A `Transport` that replays a captured wire recording (the
 * `reference-wire-fixture.json` shape) into a `TelemetryClient`, honouring each
 * frame's own `meta.deliveredAt` cadence under an injected clock. Useful for
 * running the whole dashboard off a recording headlessly, with no KSP restarts
 * and no deployed mod, and for replaying a recorded mission to the operator. Used
 * by the replay session controller.
 *
 * - Delivery order always follows `meta.deliveredAt` ascending, even if
 *   `fixture.frames` is not sorted that way
 * - Timing is anchored, not absolute: the first frame's `deliveredAt` is offset
 *   zero, and every later frame is scheduled at `clock.now()` at construction plus
 *   the frame's `deliveredAt` minus the first, so a fixture recorded at any in-game
 *   UT replays correctly against a test clock that starts at 0 or a production
 *   clock that starts at the current time
 *
 * `send()` does nothing: the fixture is already scoped to exactly the topics the
 * original recording subscribed to, so there is no subscribe or unsubscribe
 * bookkeeping for this transport to honour.
 */
export class ReplayTransport implements Transport {
  readonly status: TransportStatus = "connected";

  private readonly clock: Pick<Clock, "now" | "schedule">;
  private readonly loop: boolean;
  private readonly messageListeners = new Set<
    (message: ServerMessage) => void
  >();
  private readonly statusListeners = new Set<
    (status: TransportStatus) => void
  >();
  private cancelHandles: (() => void)[] = [];

  constructor(fixture: ReplayFixture, options: ReplayTransportOptions) {
    this.clock = options.clock;
    this.loop = options.loop ?? false;

    /*
     * A frame is read as a live socket's text is, so a quantity written as a
     * bare number comes out wrapped. A recording made by the stream recorder
     * holds each quantity already taken apart into its magnitude and unit,
     * because the recorder is handed frames the client has decoded. Those
     * come back from JSON as plain objects, and are restored here so that
     * nothing past this point is handed a quantity without its methods.
     */
    const parsed = fixture.frames
      .map((raw) => whole(parseServerMessage(raw)))
      .filter(isDataOrEventFrame)
      .sort((a, b) => a.meta.deliveredAt - b.meta.deliveredAt);

    const firstDeliveredAt = parsed.length > 0 ? parsed[0].meta.deliveredAt : 0;
    const schedule = parsed.map((message) => ({
      offsetFromStart: message.meta.deliveredAt - firstDeliveredAt,
      message,
    }));
    /* A single pass holds each frame only until it is delivered, and a loop holds them all in its next pass. */
    this.armFrom(this.clock.now(), schedule);
  }

  send(): void {
    // No-op: see class doc comment.
  }

  onMessage(listener: (message: ServerMessage) => void): () => void {
    this.messageListeners.add(listener);
    return () => this.messageListeners.delete(listener);
  }

  onStatusChange(listener: (status: TransportStatus) => void): () => void {
    this.statusListeners.add(listener);
    return () => this.statusListeners.delete(listener);
  }

  /** Cancels every still-pending scheduled delivery. Idempotent; safe to call even if the replay already finished on its own. */
  stop(): void {
    for (const cancel of this.cancelHandles) cancel();
    this.cancelHandles = [];
  }

  private armFrom(anchorUt: number, schedule: readonly ScheduledFrame[]): void {
    let left = schedule.length;
    const handles = schedule.map(({ offsetFromStart, message }) =>
      this.clock.schedule(anchorUt + offsetFromStart, () => {
        this.deliver(message);
        left -= 1;
        if (left === 0 && !this.loop && this.cancelHandles === handles)
          this.cancelHandles = [];
      }),
    );
    this.cancelHandles = handles;

    if (this.loop && schedule.length > 0) {
      const totalSpan = schedule[schedule.length - 1].offsetFromStart;
      const cancelReloop = this.clock.schedule(anchorUt + totalSpan, () =>
        this.armFrom(this.clock.now(), schedule),
      );
      this.cancelHandles.push(cancelReloop);
    }
  }

  private deliver(message: ServerMessage): void {
    for (const listener of this.messageListeners) {
      try {
        listener(message);
      } catch (error) {
        // A listener that throws must not stop the others, or later frames, from being delivered, as in `StubTransport.deliver`.
        console.error("ReplayTransport: message listener threw", error);
      }
    }
  }
}
