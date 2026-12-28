import type { TimelinePoint } from "../timeline";
import {
  followsThinning,
  markFollowsThinning,
  thinningChoice,
  windowFloorOf,
} from "./window-thinning";
import { writtenSize } from "./written-size";

/**
 * `TimelinePoint` moved to `@ksp-gonogo/sitrep-sdk`: an Uplink writing a derived
 * channel has to name one, and it cannot import this package. Re-exported so
 * app-side imports read the same.
 */

export type { TimelinePoint } from "../timeline";

/** The share of the point bound, newest first, that thinning never touches. */
const WHOLE_SHARE = 1 / 2;

/** The share of the point bound one round of thinning frees beyond what it must, so it runs once in many appends. */
const THINNING_SLACK = 1 / 16;

/*
 * The game saves the launch one physics tick (0.02 s) before the craft's first
 * sample, so a load of that save keeps history ending just short of the craft.
 * The margin covers the rounding of the two game times.
 */
const FIRST_SAMPLE_TICK_SECONDS = 0.025;

export interface ClientTimelineOptions {
  /**
   * An OPT-IN ceiling on how far behind the latest ingested `validAt` points
   * are retained. Unset (and nothing in production sets it) means no UT bound
   * at all: `maxPoints` is the always-on one.
   *
   * A UT window bounds memory only if you assume a sample rate, so it holds a
   * few dozen points of a slow channel and thousands of a fast one for the same
   * nominal cost. And its floor is measured from `latest.validAt`, which a
   * landed blackout dump moves: a dump spanning more than the window destroys
   * its own oldest half, and the pre-outage tail with it, the instant it
   * arrives. Set it only for a consumer that genuinely wants a fixed-UT view
   * and can afford to lose a wider dump.
   */
  retentionSeconds?: number;

  /**
   * The always-on bound: at most this many points per topic, dropping the
   * oldest to make room, or thinning inside a window a reader holds. Bounds memory directly rather than through an assumed
   * sample rate, and is indifferent to how much UT a burst spans, so a blackout
   * dump survives ingest whatever its width.
   *
   * Drop-oldest matches the server-side recorder's own overrun policy
   * (`ChannelEngine.RecorderBudgetBytes`) so the two do not fight: the
   * span nearest the live edge is the one both keep. What a drop cost is
   * readable off `droppedThroughUt` rather than left to be inferred from a
   * hole.
   *
   * 1500, which is about what 300 seconds of a channel emitting at 4 Hz comes
   * to, so the busiest topic's footprint is bounded and every slower one keeps
   * correspondingly more history.
   */
  maxPoints?: number;
}

const DEFAULT_MAX_POINTS = 1500;

/*
 * The payload a timeline holds for each point of its point bound, in characters
 * of JSON. A count alone bounds a Topic of small samples and nothing else: a
 * catalogue of every body is about 25,000 characters a sample, and 1500 of them
 * are tens of megabytes for one Topic. Most Topics write well under this, so
 * they keep every point the count allows.
 */
const WRITTEN_PER_POINT = 4096;

/** What each point's payload writes as JSON, measured once when the point is first held. */
const writtenOf = new WeakMap<object, number>();

/**
 * The buffer of delivered samples for one Topic, kept sorted by `validAt`
 * because samples can arrive out of order. Useful for showing the operator a
 * Topic's recent history and for carrying a value forward between samples. Used
 * by the timeline store and the delay authority.
 *
 * It is bounded by point count and by payload size: at most `maxPoints` are
 * kept, and their payloads written as JSON come to at most 4096 characters for
 * each point of that bound, so a Topic of large samples keeps fewer of them.
 * `droppedThroughUt` reports the edge dropped through. The oldest are dropped
 * first, and the newest point always stays. Where that would cut into a window a reader of the timeline store
 * holds, older points inside the window are thinned instead, the newest half
 * staying whole. A UT window is available on top with `retentionSeconds`.
 *
 * A quickload rewind is detected from the epoch of each incoming sample:
 *
 * - a sample from a lower epoch than the timeline holds is a straggler queued
 *   behind the rewind, and is discarded on arrival
 * - a sample from a higher epoch is a rewind: every existing point is dropped
 *   at once and the timeline adopts the new epoch before the incoming point is
 *   appended, so data from before the rewind is never read afterwards
 */
export class ClientTimeline<Payload = unknown> {
  private points: TimelinePoint<Payload>[] = [];
  private currentEpoch = 0;
  private readonly retentionSeconds: number | undefined;
  private readonly baseMaxPoints: number;
  private maxPoints: number;
  private droppedThrough: number | undefined;
  /** How many of the oldest points `supersedeBefore` has already passed over. */
  private superseded = 0;
  private bridged = false;
  /** The newest point that arrived with no value before it, held after the point bound has dropped it. */
  private appeared: TimelinePoint<Payload> | undefined;
  /** The craft's first sample, kept for the loads that go back to the instant just before it. */
  private firstAtLoad:
    | { keptThroughUt: number; point: TimelinePoint<Payload> }
    | undefined;
  /** What the payloads of the points held write as JSON between them, or `undefined` until it is next summed. */
  private writtenSum: number | undefined = 0;

  /** Bumped on every append that changes the buffer (insert or epoch-reset). Memo key for later tasks. */
  revision = 0;

  constructor(options: ClientTimelineOptions = {}) {
    this.retentionSeconds = options.retentionSeconds;
    this.baseMaxPoints = options.maxPoints ?? DEFAULT_MAX_POINTS;
    this.maxPoints = this.baseMaxPoints;
  }

  /**
   * The `validAt` of the newest point this timeline has dropped to stay inside
   * its own bound, or `undefined` while nothing has been dropped. Data existed
   * at-or-below it and this client no longer has it.
   *
   * The client-side twin of the server's `Meta.gapSinceUt`, and separate from it
   * because the two say different things: that one reports what the subject
   * could not send, this one what the viewer could not keep. A consumer reading
   * a range that starts at-or-below this UT is looking at a truncated span, and
   * has to be told rather than shown a chart that simply starts later and looks
   * complete.
   *
   * Reset by a rewind (`adoptEpoch` / a higher-epoch append), because it
   * describes a record that no longer exists.
   */
  get droppedThroughUt(): number | undefined {
    return this.droppedThrough;
  }

  /** The epoch this timeline currently holds points for. */
  get epoch(): number {
    return this.currentEpoch;
  }

  /**
   * Whether the points held are from before a load that kept history. They
   * stay readable across the store's epoch sweep until the load ends or this
   * timeline's first sample of the new timeline lands.
   */
  get bridging(): boolean {
    return this.bridged;
  }

  /**
   * Answer a `timeline-reset` for this Topic: keep the points validated at or
   * before `keptThroughUt` and drop the rest. With no `keptThroughUt` the load
   * kept no history and everything goes at once.
   *
   * Where the history kept holds no value and a value first appeared one physics
   * tick later, that first point is kept too, dated `keptThroughUt`, and is kept again by
   * a later load to the same instant.
   */
  retainThrough(keptThroughUt: number | undefined): void {
    const keep =
      keptThroughUt === undefined
        ? 0
        : this.firstIndexAfter(keptThroughUt, true);
    const first = this.firstSampleAt(keptThroughUt, keep);
    if (keep < this.points.length) {
      this.points.splice(keep);
      this.writtenSum = undefined;
      this.superseded = Math.min(this.superseded, keep);
      this.revision++;
    }
    // A first sample from after the instant loaded belongs to a flight that has been undone.
    if (
      keptThroughUt === undefined ||
      (this.appeared &&
        this.appeared.validAt - keptThroughUt > FIRST_SAMPLE_TICK_SECONDS)
    ) {
      this.appeared = undefined;
    }
    if (first) {
      this.points.push(first);
      this.writtenSum = undefined;
      this.revision++;
    }
    this.bridged = this.points.length > 0;
  }

  /** The point to stand at `keptThroughUt` where the `keep` points before it hold no value. */
  private firstSampleAt(
    keptThroughUt: number | undefined,
    keep: number,
  ): TimelinePoint<Payload> | undefined {
    if (this.firstAtLoad?.keptThroughUt !== keptThroughUt) {
      this.firstAtLoad = undefined;
    }
    if (keptThroughUt === undefined || this.points[keep - 1]?.payload != null) {
      return undefined;
    }
    const first = this.appeared;
    if (
      first &&
      first.validAt > keptThroughUt &&
      first.validAt - keptThroughUt <= FIRST_SAMPLE_TICK_SECONDS
    ) {
      this.firstAtLoad = {
        keptThroughUt,
        point: { ...first, validAt: keptThroughUt },
      };
    }
    return this.firstAtLoad?.point;
  }

  /** Insert a delivered sample, sorted by `validAt` (tie-break: `meta.seq`). */
  append(point: TimelinePoint<Payload>): void {
    if (point.epoch < this.currentEpoch) {
      // Stale-epoch straggler (queued behind a rewind broadcast); never let pre-rewind data re-enter a post-rewind timeline.
      return;
    }
    if (point.epoch > this.currentEpoch) {
      // Rewind: the superseded timeline is dead. Drop it atomically before
      // adopting the new epoch, so there is no window where a read could
      // see a mix of old and new epoch's points.
      this.points = [];
      this.writtenSum = 0;
      this.currentEpoch = point.epoch;
      this.droppedThrough = undefined;
      this.superseded = 0;
      this.bridged = false;
      this.appeared = undefined;
    }

    const index = this.insertionIndex(point);
    const noneBefore =
      index === 0
        ? this.droppedThrough === undefined
        : this.points[index - 1].payload == null;
    if (noneBefore && point.payload != null) this.appeared = point;
    this.points.splice(index, 0, point);
    if (this.writtenSum !== undefined) this.writtenSum += this.weigh(point);
    this.superseded = Math.min(this.superseded, index);
    this.revision++;

    this.autoEvict();
  }

  /** Latest point with `validAt <= ut` (current epoch only, the buffer never holds stale-epoch points). */
  at(ut: number): TimelinePoint<Payload> | undefined {
    // Points are sorted ascending by validAt, so the last one at or before `ut` is found by halving.
    let low = 0;
    let high = this.points.length;
    while (low < high) {
      const mid = (low + high) >>> 1;
      if (this.points[mid].validAt <= ut) low = mid + 1;
      else high = mid;
    }
    return low === 0 ? undefined : this.points[low - 1];
  }

  /** Latest point with `validAt <= ut` that `matches`, walking back past the points that do not. */
  lastMatchingAt(
    ut: number,
    matches: (point: TimelinePoint<Payload>) => boolean,
  ): TimelinePoint<Payload> | undefined {
    let low = 0;
    let high = this.points.length;
    while (low < high) {
      const mid = (low + high) >>> 1;
      if (this.points[mid].validAt <= ut) low = mid + 1;
      else high = mid;
    }
    for (let i = low - 1; i >= 0; i--) {
      if (matches(this.points[i])) return this.points[i];
    }
    return undefined;
  }

  /**
   * The pair of points straddling `ut`, `[before, after]` where
   * `before.validAt <= ut < after.validAt`. Undefined when `ut` is before
   * the first point or at-or-after the last (nothing to interpolate
   * towards). A hold-last read (`at`) is what T2 consumers use; interpolation
   * lands in a later task: this is the seam it will use.
   */
  straddle(
    ut: number,
  ): [TimelinePoint<Payload>, TimelinePoint<Payload>] | undefined {
    for (let i = 0; i < this.points.length - 1; i++) {
      const before = this.points[i];
      const after = this.points[i + 1];
      if (before.validAt <= ut && ut < after.validAt) return [before, after];
    }
    return undefined;
  }

  /** All points with `validAt` in `[fromUt, toUt]`, inclusive. */
  range(fromUt: number, toUt: number): TimelinePoint<Payload>[] {
    if (!(fromUt <= toUt)) return [];
    // The points are sorted by `validAt`, so the window is one run of them, found by halving from each end rather than by reading every point a long flight has kept.
    return this.points.slice(
      this.firstIndexAfter(fromUt, false),
      this.firstIndexAfter(toUt, true),
    );
  }

  /** Where a window's edge at `ut` falls among the points: after every point at `ut` when `inclusive`, before them when not. */
  private firstIndexAfter(ut: number, inclusive: boolean): number {
    let low = 0;
    let high = this.points.length;
    while (low < high) {
      const mid = (low + high) >>> 1;
      const at = this.points[mid].validAt;
      if (inclusive ? at <= ut : at < ut) low = mid + 1;
      else high = mid;
    }
    return low;
  }

  /** The most recently ingested point: the confirmed edge for this topic. */
  latest(): TimelinePoint<Payload> | undefined {
    return this.points[this.points.length - 1];
  }

  /**
   * Proactively adopt a higher epoch with no incoming sample, a no-op if
   * `epoch` isn't actually higher than the one this timeline currently
   * holds. Used by `TimelineStore`'s cross-topic sweep (guards against
   * "the client ghost"): a rewind confirmed by one topic's
   * ingest doesn't, on its own, tell every other topic's `ClientTimeline` to
   * reset: each timeline only ever learns about a rewind from its own next
   * `append`. Without this, a slow/change-gated topic that hasn't re-sampled
   * since the rewind keeps serving its dead-epoch points indefinitely. The
   * store calls this on every registered timeline the instant any topic's
   * `append` bumps the shared epoch, so the drop happens immediately rather
   * than waiting for that topic's next sample.
   */
  adoptEpoch(epoch: number): void {
    if (epoch <= this.currentEpoch || this.bridged) return;
    this.points = [];
    this.writtenSum = 0;
    this.currentEpoch = epoch;
    this.droppedThrough = undefined;
    this.superseded = 0;
    this.revision++;
  }

  /** How many points this timeline holds. */
  get size(): number {
    return this.points.length;
  }

  /** About how many characters the payloads of the points held write as JSON between them. */
  get written(): number {
    return this.heldWritten();
  }

  /**
   * Drop the oldest points until the payloads held write at most `most`
   * characters of JSON between them. The newest point always stays, and a
   * window a reader of the timeline store holds is thinned before it is cut, as
   * it is at the timeline's own bound. Used by the timeline store to keep every
   * Topic together inside one size.
   */
  shedTo(most: number): void {
    this.autoEvict(most);
  }

  /** The oldest point held, or `undefined` while the timeline is empty. */
  earliest(): TimelinePoint<Payload> | undefined {
    return this.points[0];
  }

  /**
   * Drop every point older than the newest one at or before `ut`, which stays so
   * a hold-last read at `ut` still answers. With `keepNewestOf`, the newest
   * dropped point of each key it names stays too, so a read that walks back to
   * one key's own points still finds that key's newest. What was dropped is
   * recorded in `droppedThroughUt`, so a reader of an older range knows the data
   * existed and is no longer held here.
   */
  trimBefore(
    ut: number,
    keepNewestOf?: (point: TimelinePoint<Payload>) => string | undefined,
  ): void {
    const keepFrom = this.firstIndexAfter(ut, true) - 1;
    if (keepFrom <= 0) return;
    const kept: TimelinePoint<Payload>[] = [];
    if (keepNewestOf) {
      const seen = new Set<string>();
      const onward = keepNewestOf(this.points[keepFrom]);
      if (onward !== undefined) seen.add(onward);
      for (let i = keepFrom - 1; i >= 0; i--) {
        const key = keepNewestOf(this.points[i]);
        if (key === undefined || seen.has(key)) continue;
        seen.add(key);
        kept.unshift(this.points[i]);
      }
    }
    const dropped = keepFrom - kept.length;
    if (dropped === 0) return;
    this.droppedThrough = this.points[keepFrom - 1].validAt;
    this.points = [...kept, ...this.points.slice(keepFrom)];
    this.writtenSum = undefined;
    this.superseded = Math.max(0, this.superseded - dropped);
    this.revision++;
  }

  /** Drop every point with `validAt < ut`. Used to enforce an externally-computed retention bound (e.g. the real delay window). */
  evictBelow(ut: number): void {
    /* The points are sorted by `validAt`, so those below `ut` are one run at the front. A `ut` that compares false with everything (NaN) drops them all. */
    const cut = Number.isNaN(ut)
      ? this.points.length
      : this.firstIndexAfter(ut, false);
    if (cut === 0) return;
    this.points.splice(0, cut);
    this.writtenSum = undefined;
    this.superseded = Math.max(0, this.superseded - cut);
    this.revision++;
  }

  /**
   * Keep `scale` times the configured point bound, for a Topic arriving that many
   * times faster than one sample a second, so the buffer spans the same game
   * time. The payload size bound moves with it. Dropping back evicts the oldest
   * points at once.
   */
  scaleMaxPoints(scale: number): void {
    const maxPoints = Math.round(this.baseMaxPoints * scale);
    if (maxPoints === this.maxPoints) return;
    this.maxPoints = maxPoints;
    this.autoEvict();
  }

  /**
   * Replace the payload of every point older than the one on screen at `ut`,
   * the newest at or before it, with `shed(payload)`. The point on screen and
   * every point after it keep theirs, so a view that reaches `ut` or later
   * reads each sample whole. `ut` must not move back while the epoch holds,
   * which the delayed view edge never does.
   */
  supersedeBefore(
    ut: number,
    shed: (
      payload: TimelinePoint<Payload>["payload"],
    ) => TimelinePoint<Payload>["payload"],
  ): void {
    let onScreen = this.points.length;
    while (onScreen > 0 && this.points[onScreen - 1].validAt > ut) onScreen--;
    onScreen--;
    let changed = false;
    for (let i = this.superseded; i < onScreen; i++) {
      const point = this.points[i];
      const payload = shed(point.payload);
      if (payload === point.payload) continue;
      this.points[i] = { ...point, payload };
      if (this.writtenSum !== undefined) {
        this.writtenSum += this.weigh(this.points[i]) - this.weigh(point);
      }
      if (followsThinning(point)) markFollowsThinning(this.points[i]);
      changed = true;
    }
    this.superseded = Math.max(this.superseded, onScreen);
    if (changed) this.revision++;
  }

  private autoEvict(most = this.maxPoints * WRITTEN_PER_POINT): void {
    const latest = this.latest();
    if (!latest) return;
    if (this.retentionSeconds !== undefined) {
      this.evictBelow(latest.validAt - this.retentionSeconds);
    }
    let room = this.room(most);
    if (this.points.length <= room) return;
    const floor = windowFloorOf(this)?.(latest.validAt);
    if (floor === undefined) {
      this.dropOldest(this.points.length - room);
      return;
    }
    /* The newest point at or before the floor opens the window, so only what precedes it has left. */
    const left = Math.max(0, this.firstIndexAfter(floor, true) - 1);
    this.dropOldest(Math.min(left, this.points.length - room));
    room = this.room(most);
    if (this.points.length <= room) return;
    this.thin(floor, room);
    this.dropOldest(this.points.length - this.room(most));
  }

  /** How many of the points held, newest first, fit inside the point bound and `most` characters of JSON. Never fewer than one, so the newest sample is always readable. */
  private room(most: number): number {
    let written = this.heldWritten();
    let fit = this.points.length;
    for (let i = 0; written > most && fit > 1; i++, fit--) {
      written -= this.weigh(this.points[i]);
    }
    return Math.min(this.maxPoints, fit);
  }

  private heldWritten(): number {
    if (this.writtenSum === undefined) {
      let sum = 0;
      for (const point of this.points) sum += this.weigh(point);
      this.writtenSum = sum;
    }
    return this.writtenSum;
  }

  /* A payload past what an unscaled timeline may hold counts as just past it, so one of megabytes is not walked whole. */
  private weigh(point: TimelinePoint<Payload>): number {
    let size = writtenOf.get(point);
    if (size === undefined) {
      size = writtenSize(point.payload, DEFAULT_MAX_POINTS * WRITTEN_PER_POINT);
      writtenOf.set(point, size);
    }
    return size;
  }

  private dropOldest(count: number): void {
    if (count <= 0) return;
    // Read the drop edge BEFORE splicing: it is the newest point going, which is the one at the boundary.
    this.droppedThrough = this.points[count - 1].validAt;
    if (this.writtenSum !== undefined) {
      for (let i = 0; i < count; i++)
        this.writtenSum -= this.weigh(this.points[i]);
    }
    this.points.splice(0, count);
    this.superseded = Math.max(0, this.superseded - count);
    this.revision++;
  }

  /** Thin the older part of the window that opens at `floor`, leaving its opening points and the newest ones whole. */
  private thin(floor: number, room: number): void {
    const surplus = this.points.length - room;
    const chosen = thinningChoice(
      this.points,
      this.firstIndexAfter(floor, true) + 1,
      this.points.length - Math.floor(room * WHOLE_SHARE),
      surplus + Math.floor(room * THINNING_SLACK),
    );
    if (chosen.size === 0) return;
    let superseded = this.superseded;
    for (const index of chosen) {
      markFollowsThinning(this.points[index + 1]);
      this.droppedThrough = Math.max(
        this.droppedThrough ?? Number.NEGATIVE_INFINITY,
        this.points[index].validAt,
      );
      if (index < this.superseded) superseded--;
    }
    this.points = this.points.filter((_, index) => !chosen.has(index));
    this.writtenSum = undefined;
    this.superseded = superseded;
    this.revision++;
  }

  private insertionIndex(point: TimelinePoint<Payload>): number {
    // Linear scan from the end: append-mostly workload (new samples are
    // usually the newest), so this is O(1) amortized in the common case
    // despite being O(n) worst case for genuinely out-of-order delivery.
    let i = this.points.length;
    while (i > 0) {
      const prev = this.points[i - 1];
      if (
        prev.validAt < point.validAt ||
        (prev.validAt === point.validAt && prev.meta.seq <= point.meta.seq)
      ) {
        break;
      }
      i--;
    }
    return i;
  }
}
