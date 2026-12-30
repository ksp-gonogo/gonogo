import type {
  GapModel,
  TimelinePoint,
  TimelineStore,
} from "@ksp-gonogo/sitrep-client";
import { sampleModeBands, subscribeTopicRead } from "@ksp-gonogo/sitrep-client";
import type { StreamStatusValue, Value } from "@ksp-gonogo/sitrep-sdk";
import { Staleness } from "@ksp-gonogo/sitrep-sdk";
import { useTelemetrySourceFor } from "@ksp-gonogo/sitrep-sdk/spine";
import { useCallback, useMemo, useRef, useSyncExternalStore } from "react";
import type {
  SeriesBridge,
  SeriesInterpolation,
  SeriesRange,
  SeriesReckonedSpan,
  SeriesStatusSpan,
} from "../types";
import {
  rememberWindowSource,
  type WindowModelledInstant,
} from "./seriesWindowSource";

/**
 * Deliberately carries no `basis`: an empty series has no `t` to be stamped
 * in either clock, and the chart's own
 * no-samples fallback domain is a wall-clock window. Declaring UT here would
 * mislabel that fallback in the one case where there is nothing plotted to
 * check the ladder against.
 */
const EMPTY: SeriesRange = { t: [], v: [] };

/**
 * A sample's own stamped grade, or `null` when it carries none.
 *
 * Deliberately not `TimelineStore.sampleStatus`: that answers for a topic at
 * the view frame, folding in transport state and the heartbeat tracker, which
 * is the right read for "how current is this widget" and the wrong one to ask
 * once per sample. A series needs what the server said about this point. The
 * precedence between the stamped grades is `sampleRawStatus`'s own.
 */
function stalenessToStreamStatus(
  staleness: Staleness | undefined,
): StreamStatusValue | null {
  switch (staleness) {
    case Staleness.LastBeforeBlackout:
      return "last-before-blackout";
    case Staleness.Recorded:
      return "recorded";
    default:
      return null;
  }
}

/**
 * Contiguous runs of stamped, non-live samples, as inclusive index ranges.
 *
 * `Staleness.Held` is deliberately not among them: it is a claim about
 * the newest reading's currency, not about the provenance of a span of
 * history, so a run named with it would state something the wire never did.
 * `recorded` and `last-before-blackout` are per-sample facts about where the
 * sample came from.
 *
 * A consumer names these runs, it does not grade them: every sample here is
 * one the craft measured, so `Graph` draws them exactly as it draws live
 * ones. See `SeriesStatusSpan`, which carries the reasoning.
 */
function buildSpans(
  points: readonly { meta: { staleness?: Staleness } }[],
): SeriesStatusSpan[] {
  const spans: SeriesStatusSpan[] = [];
  let open: SeriesStatusSpan | null = null;
  for (let i = 0; i < points.length; i++) {
    const status = stalenessToStreamStatus(points[i].meta.staleness);
    if (status === null) {
      open = null;
      continue;
    }
    if (open !== null && open.status === status) {
      open.to = i;
      continue;
    }
    open = { from: i, to: i, status };
    spans.push(open);
  }
  return spans;
}

/**
 * The plotted form of one carried gap, made once per judgement. The store hands
 * back the same judgement until something it was judged from moves, so keying
 * on it keeps a bridge's arrays stable across frames and lets the snapshot
 * compare them by identity.
 */
const plottedGaps = new WeakMap<
  Extract<GapModel, { carried: true }>,
  Omit<SeriesBridge, "to">
>();

function plottedGap(
  gap: Extract<GapModel, { carried: true }>,
): Omit<SeriesBridge, "to"> {
  const known = plottedGaps.get(gap);
  if (known) return known;
  const v = gap.v.map((answer) => {
    const n = plotValue(answer);
    return typeof n === "number" ? n : Number.NaN;
  });
  const swing = gap.swing;
  if (swing) {
    const lo = plotValue(swing.lo);
    const hi = plotValue(swing.hi);
    if (typeof lo === "number" && typeof hi === "number") {
      const plotted = { t: gap.t, v, basis: gap.basis, swing: { lo, hi } };
      plottedGaps.set(gap, plotted);
      return plotted;
    }
  }
  const band = gap.band;
  /* The band is what the run missed the closing sample by, so it is a measured spread, never a limit. */
  const plotted =
    band && band.length === v.length
      ? {
          t: gap.t,
          v,
          basis: gap.basis,
          bandLo: v.map((n, k) => n - band[k]),
          bandHi: v.map((n, k) => n + band[k]),
          bandKind: "measured" as const,
        }
      : { t: gap.t, v, basis: gap.basis };
  plottedGaps.set(gap, plotted);
  return plotted;
}

function bridgesEqual(
  a: readonly SeriesBridge[],
  b: readonly SeriesBridge[],
): boolean {
  return (
    a.length === b.length &&
    a.every((bridge, i) => bridge.to === b[i].to && bridge.v === b[i].v)
  );
}

function spansEqual(
  a: readonly SeriesStatusSpan[],
  b: readonly SeriesStatusSpan[],
): boolean {
  return (
    a.length === b.length &&
    a.every(
      (span, i) =>
        span.from === b[i].from &&
        span.to === b[i].to &&
        span.status === b[i].status,
    )
  );
}

function numbersEqual(
  a: readonly number[] | undefined,
  b: readonly number[] | undefined,
): boolean {
  if (a === undefined || b === undefined) return a === b;
  return a.length === b.length && a.every((n, i) => Object.is(n, b[i]));
}

/*
 * The BAND is compared point by point, and it is the one part of a run that
 * can move while every index stays put. A model whose uncertainty widens as
 * the view time runs away from the last contact re-answers the same instants
 * with a wider interval every frame: `from`, `to` and `basis` all hold, so a
 * run-shape comparison would call the snapshot unchanged and the shading would
 * freeze at whatever width it had when the tail first appeared. Exactly the
 * failure `windowEndAt` is in this check for.
 */
function reckonedEqual(
  a: readonly SeriesReckonedSpan[],
  b: readonly SeriesReckonedSpan[],
): boolean {
  return (
    a.length === b.length &&
    a.every(
      (run, i) =>
        run.from === b[i].from &&
        run.to === b[i].to &&
        run.basis === b[i].basis &&
        run.bandKind === b[i].bandKind &&
        numbersEqual(run.bandLo, b[i].bandLo) &&
        numbersEqual(run.bandHi, b[i].bandHi),
    )
  );
}

function spreadEqual(
  a: SeriesRange["spread"],
  b: SeriesRange["spread"],
): boolean {
  if (a === undefined || b === undefined) return a === b;
  return (
    a.lo.length === b.lo.length &&
    a.lo.every((v, i) => Object.is(v, b.lo[i])) &&
    a.hi.every((v, i) => Object.is(v, b.hi[i]))
  );
}

/** Which window is read, and off which store. */
interface AskedWindow {
  store: TimelineStore;
  topic: string;
  windowSec: number;
  leadIn: boolean;
  keepLatest: boolean;
}

/** What a window is built from besides the instant it closes at. A window built from an equal one of these at the same instant comes out the same. */
interface WindowRead {
  epoch: number;
  status: StreamStatusValue;
  revision: number;
  tags: ReturnType<TimelineStore["tagsOf"]>;
  activeCraft: unknown;
}

/** The last window built: what it was built from, and the view times it is the answer for. */
interface BuiltWindow extends WindowRead {
  asked: AskedWindow;
  /** The instant it was closed at. */
  toUt: number;
  /** The first instant after `toUt` at which a window closed there could differ. */
  changesAt: number;
}

function readOf({ store, topic }: AskedWindow): WindowRead {
  return {
    epoch: store.clock.getEpoch(),
    status: store.sampleStatus(topic, store.currentFrame()),
    revision: store.dataRevision(),
    tags: store.tagsOf(topic),
    /* A window holds the active craft's own samples, and a statement already stored comes into force as the view time reaches it. */
    activeCraft: store.sample("ksp.activeVessel"),
  };
}

/**
 * Whether the window last built is still the one asked for. A frame comes on
 * every animation tick and carries the view time a few milliseconds on, which
 * brings a stored sample to neither edge of the window on almost all of them.
 */
function stillStands(
  built: BuiltWindow,
  asked: AskedWindow,
  toUt: number,
): boolean {
  const inForce =
    Object.is(toUt, built.toUt) ||
    (toUt > built.toUt && toUt < built.changesAt);
  if (!inForce) return false;
  const was = built.asked;
  if (
    was.store !== asked.store ||
    was.topic !== asked.topic ||
    was.windowSec !== asked.windowSec ||
    was.leadIn !== asked.leadIn ||
    was.keepLatest !== asked.keepLatest
  ) {
    return false;
  }
  const read = readOf(asked);
  return (
    read.epoch === built.epoch &&
    read.status === built.status &&
    read.revision === built.revision &&
    read.tags === built.tags &&
    read.activeCraft === built.activeCraft
  );
}

/**
 * The first instant after `toUt` at which a window closed there could differ
 * from one closed at `toUt` with nothing new stored: the next whole second,
 * which a live window is closed on, or a stored sample reaching either edge,
 * whichever is sooner. A window whose Topic is held can end in a modelled tail,
 * which runs to the view time itself, so it differs at every instant.
 */
function nextChangeAt(
  { store, topic, windowSec }: AskedWindow,
  status: StreamStatusValue,
  toUt: number,
): number {
  const canHaveTail =
    status !== "live" && status !== "resyncing" && status !== "absent";
  if (canHaveTail) return toUt;
  let changesAt = Math.floor(toUt) + 1;
  for (const raw of store.resolveSubscriptionTopics(topic)) {
    const timeline = store.getTimeline(raw);
    /* The last is where the search for the sample that leads the window in begins. */
    for (const back of [0, windowSec, 2 * windowSec]) {
      const edge = toUt - back;
      const reached = timeline.at(edge);
      if (back > 0 && reached?.validAt === edge) return toUt;
      const next = reached ? timeline.straddle(edge)?.[1] : timeline.earliest();
      if (next) changesAt = Math.min(changesAt, next.validAt + back);
    }
  }
  return changesAt;
}

/** The two ends of a band as the magnitudes a chart shades between. */
export function bandEnds(
  lo: Value | undefined,
  hi: Value | undefined,
): [number | undefined, number | undefined] {
  return [lo?.toWire(), hi?.toWire()];
}

/**
 * The points of an event series that are occurrences. A channel re-sends its
 * newest record on a keyframe so a late subscriber has it, stamped at the
 * keyframe's own instant, and drawn as a point that would be an occurrence that
 * never happened. So a point whose record matches the occurrence before it is a
 * repeat, compared on the whole record so that two occurrences sharing one
 * field are still two.
 */
function occurrencesOf<Payload>(
  points: readonly TimelinePoint<Payload>[],
  store: TimelineStore,
  topic: string,
  fromUt: number,
  toUt: number,
): TimelinePoint<Payload>[] {
  const records = new Map(
    (store.sampleRange<unknown>(topic, fromUt, toUt) ?? []).map((point) => [
      point.validAt,
      JSON.stringify(point.payload),
    ]),
  );
  const kept: TimelinePoint<Payload>[] = [];
  let previous: string | undefined;
  for (const point of points) {
    const record = records.get(point.validAt) ?? JSON.stringify(point.payload);
    if (record === previous) continue;
    previous = record;
    kept.push(point);
  }
  return kept;
}

/**
 * The samples from the one that opens the window onward. A chart ends its time
 * axis on the newest sample, which can trail the view time, so the window opens
 * `windowSec` before that sample where it reaches further back. Nothing is led
 * in to a window with no sample inside it, unless `keepLatest` asks for the
 * latest samples there are.
 */
function fromLeadIn<Payload>(
  points: readonly TimelinePoint<Payload>[],
  fromUt: number,
  windowSec: number,
  keepLatest: boolean,
): TimelinePoint<Payload>[] {
  const newest = points[points.length - 1];
  if (!newest) return [];
  if (newest.validAt < fromUt && !keepLatest) return [];
  const opensAt = Math.min(fromUt, newest.validAt - windowSec);
  let first = 0;
  while (first + 1 < points.length && points[first + 1].validAt <= opensAt) {
    first++;
  }
  return points.slice(first);
}

/**
 * `points` with the last sample before `fromUt` in front of them where they
 * hold none that early. Under high warp two samples can stand much further
 * apart than a window is wide, and the line still has to start at its edge.
 */
function withSampleBefore<Payload>(
  points: readonly TimelinePoint<Payload>[],
  fromUt: number,
  readRange: (
    from: number,
    to: number,
  ) => readonly TimelinePoint<Payload>[] | undefined,
): readonly TimelinePoint<Payload>[] {
  const first = points[0];
  if (!first || first.validAt <= fromUt) return points;
  const before = readRange(Number.NEGATIVE_INFINITY, fromUt)?.at(-1);
  return before ? [before, ...points] : points;
}

/** `points`, or the last two samples up to `toUt` where they hold fewer than two. */
function atLeastLatestTwo<Payload>(
  points: readonly TimelinePoint<Payload>[],
  toUt: number,
  readRange: (
    from: number,
    to: number,
  ) => readonly TimelinePoint<Payload>[] | undefined,
): readonly TimelinePoint<Payload>[] {
  if (points.length >= 2) return points;
  return readRange(Number.NEGATIVE_INFINITY, toUt)?.slice(-2) ?? points;
}

/** A sample as a plottable value: a quantity's magnitude, anything else as-is. */
export function plotValue(payload: unknown): unknown {
  return payload !== null &&
    typeof payload === "object" &&
    "magnitude" in payload
    ? (payload as { magnitude: unknown }).magnitude
    : payload;
}

/**
 * Windowed time-series of one Topic or field path, read off the stream's
 * `TimelineStore`. Empty when no `TelemetryProvider` is mounted.
 *
 * A raw Topic or field path reads its window through `sampleRange`. A derived
 * Topic stores no history of its own, so `sampleProcessorRange` replays the
 * processor's `compute` at every UT its raw inputs changed within the window.
 *
 * `t` is UT seconds. The window closes at `currentFrame().viewUt`, the same
 * frozen view time every other read in the frame uses, which is the confirmed
 * edge while live, so a sample past it does not appear in the history early.
 */
export function useDataSeries(key: string, windowSec: number): SeriesRange {
  return useSeriesWindow(key, windowSec, undefined);
}

export interface SeriesWindowOptions {
  /**
   * Also hand back the last sample at or before the window's start, at its own
   * time, so a chart can draw its line from the window's edge. Only where the
   * series is joined and has a sample inside the window. A reader that counts or
   * compares the samples of the window leaves it off.
   */
  leadIn?: boolean;
  /**
   * With `leadIn`, hand back the latest two samples where the window holds
   * none. Under time warp readings stand further apart than a short window is
   * wide, so a trend drawn only from samples inside it would come and go with
   * each reading.
   */
  keepLatest?: boolean;
}

/**
 * The plottable values of a Topic or field path over the last `windowSec`,
 * led in by the sample before the window and never fewer than the latest two
 * there are. Used for the small trend lines, which draw values and no times.
 */
export function useTrendValues(key: string, windowSec: number): number[] {
  const { v } = useSeriesWindow(key, windowSec, undefined, {
    leadIn: true,
    keepLatest: true,
  });
  return useMemo(
    () =>
      v.filter(
        (value): value is number =>
          typeof value === "number" && Number.isFinite(value),
      ),
    [v],
  );
}

/**
 * The window {@link useDataSeries} reads, closed at `endUt` when one is given
 * and at the view time otherwise. Used by `useSeriesReadings` for a figure cut
 * to one stretch of a flight.
 */
export function useSeriesWindow(
  key: string,
  windowSec: number,
  endUt: number | undefined,
  { leadIn = false, keepLatest = false }: SeriesWindowOptions = {},
): SeriesRange {
  /*
   * The last `SeriesRange` built, so an unchanged read reuses the same object
   * identity instead of handing `useSyncExternalStore` a fresh one every call.
   */
  const lastSnapshotRef = useRef<SeriesRange>(EMPTY);
  const builtRef = useRef<BuiltWindow>();

  const topic = key;
  const { client, store } = useTelemetrySourceFor(topic);

  const subscribeStream = useCallback(
    (onStoreChange: () => void) => {
      if (!client || !store) {
        return () => {};
      }
      // The seam resolves a DERIVED topic to its raw `inputs` (recursively):
      // the exact same raw topics `sampleProcessorRange` below reads via
      // `sampleRange`, so subscribing here is what keeps those raw timelines
      // populated for the replay. It holds the plotted topic's elected
      // reckoner's declared deps up too, which is what the RECKONED tail below
      // needs, and which every point read needs for the same reason.
      const releaseInputs = subscribeTopicRead(client, store, topic);
      /* A span between two samples is flown from the craft as it stood when the span opened, so a chart holds up what it is flown from. */
      const releaseSpanInputs = store
        .spanRunTopics(topic)
        .map((input) => client.subscribe(input, () => {}));
      const releaseWindow = store.holdWindow(topic, windowSec);
      const unsubscribeFrame = store.subscribeFrame(onStoreChange);
      return () => {
        unsubscribeFrame();
        releaseWindow();
        for (const release of releaseSpanInputs) release();
        releaseInputs();
      };
    },
    [client, store, topic, windowSec],
  );

  const getStreamSnapshot = useCallback((): SeriesRange => {
    if (!store) {
      return EMPTY;
    }
    const toUt = endUt ?? store.currentFrame().viewUt;
    const asked = { store, topic, windowSec, leadIn, keepLatest };
    const built = builtRef.current;
    if (built && stillStands(built, asked, toUt)) {
      return lastSnapshotRef.current;
    }
    const read = readOf(asked);
    const snapshot = buildSeries(
      store,
      topic,
      windowSec,
      toUt,
      /* A restart of the game mounts another store, and nothing of the game before is carried into it. */
      built?.asked.store === store ? lastSnapshotRef.current : EMPTY,
      leadIn,
      keepLatest,
    );
    builtRef.current = {
      asked,
      toUt,
      changesAt: nextChangeAt(asked, read.status, toUt),
      ...read,
    };
    lastSnapshotRef.current = snapshot;
    return snapshot;
  }, [store, topic, windowSec, endUt, leadIn, keepLatest]);

  return useSyncExternalStore(subscribeStream, getStreamSnapshot);
}

function buildSeries(
  store: TimelineStore,
  topic: string,
  windowSec: number,
  toUt: number,
  previous: SeriesRange,
  leadIn: boolean,
  keepLatest: boolean,
): SeriesRange {
  const fromUt = toUt - windowSec;
  // A DERIVED topic (`system.state.*` and friends) has no stored range of
  // its own: `sampleRange` always returns `undefined` for it by design
  // (see that method's own doc). `sampleProcessorRange` is the derived-topic
  // counterpart: it replays the processor's `compute` off its raw inputs'
  // own buffered ranges instead. Every other (raw / raw-field-subtopic)
  // topic keeps reading straight off `sampleRange`, unchanged.
  const tags = store.tagsOf(topic);
  const leads = leadIn && tags.kind !== "event";
  const readRange = (from: number, to: number) =>
    store.isProcessorTopic(topic)
      ? store.sampleProcessorRange<unknown>(topic, from, to)
      : store.sampleRange<unknown>(topic, from, to);
  const read = readRange(leads ? fromUt - windowSec : fromUt, toUt);
  const points = leads
    ? fromLeadIn(
        withSampleBefore(
          keepLatest
            ? atLeastLatestTwo(read ?? [], toUt, readRange)
            : (read ?? []),
          fromUt,
          readRange,
        ),
        fromUt,
        windowSec,
        keepLatest,
      )
    : read;
  /*
   * The part of the window nobody measured, off the topic's own forward
   * model. Both halves are read here, at the boundary that draws them, and
   * joined below: a reckoned instant is a presentation-time projection, so it
   * exists nowhere a later read could take it for an observation. See
   * `TimelineStore.sampleReckonedTail`, which is the only thing that mints
   * one and which nothing else in the tree calls.
   */
  const tail = store.sampleReckonedTail<unknown>(topic, fromUt, toUt);
  /*
   * How the value relates in time decides what is drawn between two points:
   * a line for a continuous value, a step for one that stands until it
   * changes, and nothing at all between two occurrences.
   */
  const interpolation: SeriesInterpolation =
    tags.kind === "event"
      ? "none"
      : tags.kind === "discrete"
        ? "step"
        : "linear";
  const observed =
    tags.kind === "event"
      ? occurrencesOf(points ?? [], store, tags.topic, fromUt, toUt)
      : (points ?? []);
  /*
   * A tail with no observed run in front of it is a real window and worth
   * drawing: the last observation can sit off the left edge while the model
   * still answers for everything since. Only a window with neither half is
   * empty.
   */
  if (observed.length === 0 && tail.length === 0) return EMPTY;

  const nextT = observed.map((p) => p.validAt);
  const bandsAt =
    tags.kind === "event"
      ? undefined
      : sampleModeBands(store, topic, fromUt, toUt);
  // Known holes, carried out of the store instead of discarded at this
  // boundary. `meta.gapSinceUt` is the server saying "there is no data
  // between that UT and this sample's own", and until this line it reached
  // the store and stopped: `SeriesRange` was `{t, v}`, so every chart in the
  // tree joined across an outage it had no readings for. Index rather than UT
  // because a chart splits its path by position, not by time.
  // Magnitudes: a series feeds a sparkline and a graph axis, which plot
  // numbers. A declared quantity arrives wrapped from the decode, so
  // without this every stream-backed chart drew nothing.
  const nextV = observed.map((p) => plotValue(p.payload));
  // Kept beside the magnitudes for `useSeriesReadings`, which hands each sample back with its unit and its provenance.
  const payloads = observed.map((p) => p.payload);
  const modelled = new Map<number, WindowModelledInstant>();
  const nextBreaks: number[] = [];
  const nextBridges: SeriesBridge[] = [];
  for (let i = 0; i < observed.length; i++) {
    // The FIRST point cannot open a break in the drawn series: there is no
    // segment before it to break. The hole is real, and it is off the left
    // edge of the window, where a chart already draws nothing.
    if (i === 0) continue;
    // Occurrences are never joined, so there is no line for a hole to break.
    if (interpolation === "none") break;
    if (observed[i].meta.gapSinceUt != null) {
      nextBreaks.push(i);
      continue;
    }
    /*
     * A value that did not move is left joined: the emitter only withholds a
     * sample that compares equal, so a flat segment is what every unsent
     * observation between the two said. One that moved across a span the
     * sampling missed is a line nothing measured: a break where the topic's
     * own model will not carry the span, or where no model claims one that
     * warp thinned, and the model's path beside the chord where it will, for
     * the chart to hold one against the other.
     */
    if (Object.is(nextV[i], nextV[i - 1])) continue;
    const gap = store.gapModel(topic, observed[i - 1], observed[i]);
    if (gap?.carried === false) {
      nextBreaks.push(i);
      continue;
    }
    if (gap?.carried) nextBridges.push({ to: i, ...plottedGap(gap) });
  }
  /*
   * Which runs of the window came off the craft's own recorder rather than
   * off a live link. `breaks` above says what is GONE; this says what is
   * merely LATE, and without it a replayed span and a live span leave the
   * store looking identical, which is the one distinction the blackout model
   * exists to make.
   */
  const nextSpans = buildSpans(observed);
  /*
   * The tail lands AFTER every observation and never among them: it starts at
   * the newest one and runs to the frame's view time, so appending is what
   * keeps `t` ascending. Its runs are named by index, the same currency
   * `breaks` and `spans` use, so a chart splits its path once for all three.
   */
  const nextReckoned: SeriesReckonedSpan[] = [];
  for (const sample of tail) {
    const i = nextT.length;
    nextT.push(sample.atUt);
    /*
     * Through the SAME unwrap the observed half takes, because a modelled
     * instant of a `Value`-typed quantity arrives wrapped exactly as an
     * observed one does.
     */
    nextV.push(plotValue(sample.value));
    payloads.push(sample.value);
    /*
     * A banded instant and an unbanded one do not share a run even under one
     * basis, and neither do two kinds. A run carries ONE `bandKind` over a
     * DENSE `bandLo`/`bandHi`, so folding a bandless instant into a banded
     * run would leave the arrays shorter than the indices they answer for.
     *
     * `kind` is read through the two numbers rather than off `bandKind`
     * alone, so a sample carrying half a band joins the unbanded runs
     * instead of opening a banded one it cannot fill.
     */
    const { bandLo, bandHi } = sample;
    /*
     * The ends cross the same boundary `plotValue` just took the value
     * across, and in the same file on purpose: a tail's band arrives as two
     * quantities in the value's own unit and `SeriesReckonedSpan` holds
     * magnitudes, so this is where the shading stops being a quantity. It
     * used to be unwrapped back in the store, which put the band a layer
     * ahead of the number it describes and left nothing in between able to
     * notice a unit.
     */
    const [lo, hi] = bandEnds(bandLo, bandHi);
    const kind =
      lo !== undefined && hi !== undefined ? sample.bandKind : undefined;
    modelled.set(i, {
      basis: sample.basis,
      band:
        bandLo !== undefined && bandHi !== undefined && kind !== undefined
          ? { lo: bandLo, hi: bandHi, kind }
          : undefined,
    });
    const open = nextReckoned[nextReckoned.length - 1];
    const continues =
      open !== undefined &&
      open.basis === sample.basis &&
      open.to === i - 1 &&
      open.bandKind === kind;
    if (open !== undefined && continues) {
      open.to = i;
      if (lo !== undefined && hi !== undefined && kind !== undefined) {
        open.bandLo?.push(lo);
        open.bandHi?.push(hi);
      }
      continue;
    }
    if (lo !== undefined && hi !== undefined && kind !== undefined) {
      nextReckoned.push({
        from: i,
        to: i,
        basis: sample.basis,
        bandLo: [lo],
        bandHi: [hi],
        bandKind: kind,
      });
      continue;
    }
    nextReckoned.push({ from: i, to: i, basis: sample.basis });
  }

  /*
   * The spread across a mode's alternative runs, one pair per point. The
   * figure itself is inside its own spread, so each end is taken with it; the
   * reckoned tail has no run behind it.
   */
  let nextSpread: { lo: number[]; hi: number[] } | undefined;
  if (bandsAt) {
    const lo: number[] = [];
    const hi: number[] = [];
    for (let i = 0; i < nextT.length; i++) {
      const band = i < observed.length ? bandsAt.get(nextT[i]) : undefined;
      const v = nextV[i];
      const measured = i < observed.length && typeof v === "number";
      lo.push(measured ? Math.min(band?.lo ?? v, v) : Number.NaN);
      hi.push(measured ? Math.max(band?.hi ?? v, v) : Number.NaN);
    }
    nextSpread = { lo, hi };
  }

  // `sampleRange` builds a fresh filtered array (and, for a raw
  // field-subtopic, fresh wrapper `TimelinePoint`s: see its own doc
  // comment) on EVERY call; it is deliberately not frame-memoized like
  // `sample()` is. A naive `{ t: nextT, v: nextV }` here would hand
  // `useSyncExternalStore` a new object identity on every single
  // getSnapshot call even when nothing actually changed, which trips
  // React's "should be cached to avoid an infinite loop" guard (object
  // identity flip-flopping between render-time and effect-time forces an
  // endless re-render). Comparing by VALUE rather than the underlying
  // points' object identity is what actually detects "truly nothing
  // changed" here, cheap at sparkline/window sizes, and reuses the last
  // built `SeriesRange`.
  // `breaks` joins the equality check for the same reason `t` and `v` are in
  // it: a window can slide so that a hole's opening sample changes index
  // while every t and v stays put, and returning the memoised range there
  // would leave a chart drawing across a hole it had already been told about.
  // `spans` joins it for the same reason again: a reacquisition can restamp a
  // run without moving a single t or v.
  //
  // `reckoned` is in it for a reason the other three do not have: the tail is
  // recomputed against a view time that moves every frame, so it is the one
  // annotation that can change while nothing has arrived at all. Its runs
  // move with `t`, so the length check catches most of it, but a model
  // withdrawing at its horizon shortens the runs without shortening `t`.
  /*
   * A live series that stops emitting has not stopped holding its value: the
   * emitter withholds a sample that compares equal, so the last one stands
   * until the view time. The window closes on the whole second at the view
   * time so the chart advances without every frame being a new snapshot.
   * Occurrences hold nothing, and neither does a series the link is not
   * currently confirming.
   */
  const lastObservedAt = observed.length > 0 ? nextT[observed.length - 1] : -1;
  const holdsToViewTime =
    nextReckoned.length === 0 &&
    observed.length > 0 &&
    interpolation !== "none" &&
    store.sampleStatus(topic, store.currentFrame()) === "live" &&
    Math.floor(toUt) > lastObservedAt;
  const windowEndAt =
    nextReckoned.length > 0
      ? toUt
      : holdsToViewTime
        ? Math.floor(toUt)
        : undefined;
  const prev = previous;
  const prevBreaks = prev.breaks ?? [];
  const unchanged =
    prev.t.length === nextT.length &&
    prev.t.every((t, i) => t === nextT[i]) &&
    prev.v.every((v, i) => Object.is(v, nextV[i])) &&
    prevBreaks.length === nextBreaks.length &&
    prevBreaks.every((b, i) => b === nextBreaks[i]) &&
    bridgesEqual(prev.bridges ?? [], nextBridges) &&
    spansEqual(prev.spans ?? [], nextSpans) &&
    reckonedEqual(prev.reckoned ?? [], nextReckoned) &&
    spreadEqual(prev.spread, nextSpread) &&
    /*
     * Only ever set alongside a tail (see below), and there it MUST be
     * compared: a model that has already declined leaves `t` and every run
     * fixed while the view time keeps advancing, and the growing blank
     * between the two is the only thing that changes.
     */
    prev.windowEndAt === windowEndAt &&
    (prev.interpolation ?? "linear") === interpolation;
  if (unchanged) return prev;

  const built: SeriesRange = {
    t: nextT,
    v: nextV,
    // UT seconds, which is what `sampleRange` stamps `validAt` in. Stated
    // rather than left for the consumer to guess: see `SeriesTimeBasis`.
    basis: "ut-seconds",
    breaks: nextBreaks,
    bridges: nextBridges,
    spans: nextSpans,
    reckoned: nextReckoned,
    ...(nextSpread ? { spread: nextSpread } : {}),
    interpolation,
    /*
     * The exact view time where a model answered for part of the window, a
     * whole second of it where a live series holds its last value, otherwise
     * absent: an exact view time in every live snapshot would make every chart
     * re-render at frame rate.
     */
    windowEndAt,
  };
  rememberWindowSource(built, { payloads, modelled });
  return built;
}
