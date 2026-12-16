import {
  enumerateTopicFields,
  type ModeBand,
  type ModeForming,
  type ModeRun,
  type ModeSample,
  type PlanDevice,
} from "@ksp-gonogo/sitrep-sdk";
import {
  isDashboardTopic,
  type OverlayRun,
  type TelemetryOverlay,
  type TimelineStore,
} from "@ksp-gonogo/sitrep-sdk/spine";
import {
  buildFullHistory,
  buildFullHistoryAsync,
  prepareFrame,
  type StreamMessage,
} from "./full-history-replay";

/**
 * Everything a mode shows on one screen: the mode, whether its values are a
 * model's, and the frames its source supplied, as the mod's own `stream-data` frames with
 * the mode's id in `meta.mode`. The hosting screen makes one from its source's
 * output and sends the same value to every station.
 */
export interface ModeLayer {
  mode: string;
  /** `mode.state`'s `entry` when the frames were supplied, so a layer from an earlier time the mode was on is not shown. */
  entry: number;
  /** True when the values are worked out by a model, false when they were observed in a game at some time. */
  modelled: boolean;
  frames: readonly string[];
  /**
   * Counts each change to `frames` while the mode is on. A layer sent again
   * with the same number has the same frames, and only its runs differ, so a
   * screen keeps the store it built and what it shows stays as it is.
   */
  revision?: number;
  /** Alternative runs of the craft beside the one in `frames`. See `ModeSourceOutput.runs`. */
  runs?: readonly LayerRun[];
  /** The runs still being worked out. See `ModeSourceOutput.forming`. */
  forming?: ModeForming;
  /** Stretches of the timeline the Timeline shades. See `ModeSourceOutput.bands`. */
  bands?: readonly ModeBand[];
  /** Where the star is overhead along the timeline. See `ModeSourceOutput.subsolar`. */
  subsolar?: readonly { ut: number; latitude: number; longitude: number }[];
  /** The stretch each step of the plan covers. See `ModeSourceOutput.steps`. */
  steps?: readonly {
    id: string;
    kind: string;
    fromUt: number;
    toUt: number;
    unknown?: boolean;
    unmet?: boolean;
  }[];
  /** What `frames` hold, from where they were built, so a screen replays them without reading each one for it. Absent where the frames were not built so. */
  summary?: LayerSummary;
}

/**
 * What a layer's frames hold, worked out by what built them: the Topics in
 * the order they first appear, and the earliest `validAt`. Given only for
 * frames that each read epoch 0, written by JSON.stringify.
 */
export interface LayerSummary {
  topics: readonly string[];
  firstValidAt: number;
}

/** `a`'s frames followed by `b`'s, as one summary. */
export function joinedSummary(a: LayerSummary, b: LayerSummary): LayerSummary {
  return {
    topics: [...new Set([...a.topics, ...b.topics])],
    firstValidAt: Math.min(a.firstValidAt, b.firstValidAt),
  };
}

/* A summary sent from another screen is used only in the shape this one reads; otherwise the frames are read for it. */
function summaryOf(layer: ModeLayer): LayerSummary | undefined {
  const s = layer.summary;
  return s &&
    Array.isArray(s.topics) &&
    s.topics.every((t) => typeof t === "string") &&
    Number.isFinite(s.firstValidAt)
    ? s
    : undefined;
}

/** One alternative run on a layer: its weight and its samples, as plain values a station is sent. */
export interface LayerRun {
  weight: number;
  landed?: boolean;
  devices?: readonly PlanDevice[];
  steps?: readonly {
    id: string;
    kind: string;
    fromUt: number;
    toUt: number;
    unknown?: boolean;
    unmet?: boolean;
  }[];
  samples: readonly { topic: string; validAt: number; payload: unknown }[];
}

/* A run's samples as a layer carries them, kept by the source's own array, so a run published again is the same array and can be told from a new one. */
const layerSamples = new WeakMap<object, LayerRun["samples"]>();

/** A source's runs as a layer carries them. A weight that is absent, or not above zero, counts as 1. A run whose samples are the array the source published before is given the samples it was given then. */
export function modeRuns(runs: readonly ModeRun[] | undefined): LayerRun[] {
  return (runs ?? []).map((run) => {
    let samples = layerSamples.get(run.samples);
    if (!samples) {
      samples = run.samples.map(({ topic, validAt, payload }) => ({
        topic,
        validAt,
        payload,
      }));
      layerSamples.set(run.samples, samples);
    }
    return {
      weight: run.weight !== undefined && run.weight > 0 ? run.weight : 1,
      ...(run.landed === true ? { landed: true } : {}),
      ...(run.devices ? { devices: run.devices } : {}),
      ...(run.steps ? { steps: run.steps } : {}),
      samples,
    };
  });
}

/**
 * What of the layer sent before it a layer sent to a station leaves out,
 * for the station to put back from the one it holds: its frames, and its
 * first `runs` runs.
 */
export interface LayerReuse {
  frames: boolean;
  runs: number;
}

/* Devices and steps are rebuilt by the source on every publish, so they are equal by what they say, not by identity. */
const sameList = (a: readonly unknown[] | undefined, b: typeof a) =>
  a === b || (a && b ? JSON.stringify(a) === JSON.stringify(b) : false);

const sameRun = (a: LayerRun, b: LayerRun) =>
  a.samples === b.samples &&
  a.weight === b.weight &&
  a.landed === b.landed &&
  sameList(a.devices, b.devices) &&
  sameList(a.steps, b.steps);

/**
 * `next` as it is sent to a station that holds `sent`: without the frames
 * when they are the frames of `sent`, and without the runs `sent` began with.
 * A prediction's runs arrive in batches, and each batch is then sent as its
 * own runs alone. With nothing to leave out, `next` whole and no `reuse`.
 */
export function layerDelta(
  sent: ModeLayer | null | undefined,
  next: ModeLayer,
): { layer: ModeLayer; reuse?: LayerReuse } {
  if (!sent || sent.mode !== next.mode || sent.entry !== next.entry)
    return { layer: next };
  const frames = next.revision !== undefined && sent.revision === next.revision;
  const before = sent.runs ?? [];
  const now = next.runs ?? [];
  let runs = 0;
  while (runs < before.length && runs < now.length) {
    if (!sameRun(before[runs], now[runs])) break;
    runs += 1;
  }
  /* A layer that lost runs is sent whole: a station only ever adds to what it holds. */
  if (runs < before.length) runs = 0;
  if (!frames && runs === 0) return { layer: next };
  const { summary: _left, ...rest } = next;
  return {
    layer: {
      ...(frames ? rest : next),
      frames: frames ? [] : next.frames,
      ...(next.runs ? { runs: now.slice(runs) } : {}),
    },
    reuse: { frames, runs },
  };
}

/**
 * The whole layer from one sent by {@link layerDelta} and the layer the
 * station holds, or `undefined` when the station does not hold what was left
 * out, in which case it keeps what it has.
 */
export function applyLayerDelta(
  held: ModeLayer | undefined,
  layer: ModeLayer,
  reuse: LayerReuse,
): ModeLayer | undefined {
  if (!held || held.mode !== layer.mode || held.entry !== layer.entry)
    return undefined;
  if (reuse.frames && held.revision !== layer.revision) return undefined;
  const kept = held.runs ?? [];
  if (kept.length < reuse.runs) return undefined;
  const runs = [...kept.slice(0, reuse.runs), ...(layer.runs ?? [])];
  const summary = reuse.frames ? held.summary : layer.summary;
  const { summary: _sent, ...rest } = layer;
  return {
    ...rest,
    frames: reuse.frames ? held.frames : layer.frames,
    ...(summary ? { summary } : {}),
    ...(runs.length > 0 ? { runs } : {}),
  };
}

/**
 * The first field `topic`'s contract gives its payload that `payload` lacks,
 * or `undefined` when it has them all. A field that is present and null counts
 * as given: the contract says which fields may be null, and a null is an
 * answer.
 */
export function missingTopicField(
  topic: string,
  payload: unknown,
): string | undefined {
  if (payload === null || typeof payload !== "object") return "(the payload)";
  const has = payload as Record<string, unknown>;
  const fields = new Set(
    enumerateTopicFields(topic).map((field) => field.path.split(".")[0] ?? ""),
  );
  return [...fields].find((field) => has[field] === undefined);
}

/**
 * A source's samples as the frames a store is filled from, each carrying the
 * mode's id. Returns the reason instead when a sample is for one of the
 * dashboard's own Topics, or lacks a field its Topic's contract gives it.
 */
export function modeFrames(
  mode: string,
  samples: readonly ModeSample[],
): { frames: string[]; summary?: LayerSummary } | { refused: string } {
  const frames: string[] = [];
  const topics = new Set<string>();
  const ordered = [...samples].sort((a, b) => a.validAt - b.validAt);
  for (const [index, sample] of ordered.entries()) {
    if (isDashboardTopic(sample.topic)) {
      return {
        refused: `${sample.topic} is the dashboard's own, which no mode answers`,
      };
    }
    const missing = missingTopicField(sample.topic, sample.payload);
    if (missing !== undefined) {
      return {
        refused: `a ${sample.topic} sample has no ${missing}, which its contract gives it`,
      };
    }
    frames.push(
      JSON.stringify({
        type: "stream-data",
        topic: sample.topic,
        payload: sample.payload,
        meta: {
          source: "mode",
          validAt: sample.validAt,
          seq: index + 1,
          deliveredAt: sample.validAt,
          vantage: "meta",
          active: true,
          staleness: 0,
          timelineEpoch: 0,
          sampleId: index + 1,
          ...(sample.quality === undefined ? {} : { quality: sample.quality }),
          ...(sample.bands === undefined ? {} : { bands: sample.bands }),
          mode,
        },
      }),
    );
    topics.add(sample.topic);
  }
  return ordered.length === 0
    ? { frames }
    : {
        frames,
        summary: { topics: [...topics], firstValidAt: ordered[0].validAt },
      };
}

/* A frame is the text of one stream message, which is a JSON object. */
function frameOf<T extends object>(raw: string): T {
  const value: unknown = JSON.parse(raw);
  if (typeof value !== "object" || value === null) {
    throw new Error(`a frame is not a JSON object: ${raw.slice(0, 64)}`);
  }
  return value as T;
}

/* Frame lists a source built already stamped, by the mode they were stamped for, with their summary where the source gave one. */
const stamped = new WeakMap<
  readonly string[],
  { mode: string; summary?: LayerSummary }
>();

/**
 * Marks `frames` as already a layer's frames for `mode`: each one's meta
 * stamped with the mode last, and no frame of one of the dashboard's own
 * Topics, so {@link recordedModeFrames} hands the same list on without
 * reading it again. Returns `frames`.
 */
export function stampedModeFrames(
  mode: string,
  frames: readonly string[],
  summary?: LayerSummary,
): readonly string[] {
  stamped.set(frames, { mode, ...(summary ? { summary } : {}) });
  return frames;
}

/** The summary `frames` were marked with by {@link stampedModeFrames} for `mode`, if any. */
export function stampedSummary(
  mode: string,
  frames: readonly string[],
): LayerSummary | undefined {
  const marked = stamped.get(frames);
  return marked?.mode === mode ? marked.summary : undefined;
}

/**
 * Frames recorded off the stream as a layer's frames: each stamped with the
 * mode's id, and the dashboard's own Topics left out, since a screen reads
 * those from the live game whatever the mode. Anything that is not a reading
 * or an event is left out too.
 */
export function recordedModeFrames(
  mode: string,
  frames: readonly string[],
): readonly string[] {
  if (stamped.get(frames)?.mode === mode) return frames;
  const kept: string[] = [];
  for (const raw of frames) {
    const message = frameOf<{
      type?: string;
      topic?: string;
      meta?: Record<string, unknown>;
    }>(raw);
    if (message.type !== "stream-data" && message.type !== "event") continue;
    if (!message.topic || isDashboardTopic(message.topic)) continue;
    kept.push(JSON.stringify({ ...message, meta: { ...message.meta, mode } }));
  }
  return kept;
}

/**
 * The live game's world as a mode's layer needs it: which Topics are world
 * Topics, and the newest frame the live stream holds of each Topic.
 */
export interface LiveWorld {
  /** Whether a Topic is about the world and not a craft, by what the running mod states. */
  isWorld: (topic: string) => boolean;
  /** Whether a Topic is kept at home once delivered, by what the running mod states. Such a Topic is read from the live game and not copied into the layer. */
  isKeptAtHome?: (topic: string) => boolean;
  /** The newest frame the live stream holds of each subscribed Topic. */
  held: readonly { topic: string; payload: unknown; meta: object }[];
}

interface LayerFrame {
  topic: string;
  meta?: { validAt?: number; timelineEpoch?: number };
}

type Samples = { validAt: number; payload: unknown }[];

/** The payload in force at `ut`: the newest sample at or before then, or the first. */
function inForce(samples: Readonly<Samples>, ut: number): unknown {
  let lo = 0;
  let hi = samples.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if ((samples[mid]?.validAt ?? Infinity) <= ut) lo = mid;
    else hi = mid - 1;
  }
  return samples[lo]?.payload;
}

/* A run's samples grouped by Topic and in time order, kept by the run's own array of samples, so a run sent again in a later batch is grouped and sorted once. */
const groupedSamples = new WeakMap<object, Map<string, Samples>>();

/** A layer's runs by Topic, each run's samples in time order. */
function runsByTopic(
  runs: readonly LayerRun[] | undefined,
): Map<string, OverlayRun[]> {
  const byTopic = new Map<string, OverlayRun[]>();
  for (const run of runs ?? []) {
    let ofRun = groupedSamples.get(run.samples);
    if (!ofRun) {
      ofRun = new Map<string, Samples>();
      for (const sample of run.samples) {
        const samples = ofRun.get(sample.topic) ?? [];
        ofRun.set(sample.topic, samples);
        samples.push({ validAt: sample.validAt, payload: sample.payload });
      }
      for (const samples of ofRun.values())
        samples.sort((a, b) => a.validAt - b.validAt);
      groupedSamples.set(run.samples, ofRun);
    }
    for (const [topic, samples] of ofRun) {
      const held = byTopic.get(topic) ?? [];
      byTopic.set(topic, held);
      held.push({
        weight: run.weight,
        landed: run.landed === true,
        ...(run.devices ? { devices: run.devices } : {}),
        ...(run.steps ? { steps: run.steps } : {}),
        samples,
      });
    }
  }
  return byTopic;
}

/**
 * For each figure the runs give at `validAt`, the least and greatest of them,
 * as the plain numbers the runs carry. The store takes each band with the
 * figure it reads itself, and states none where every run agrees with it.
 */
function bandsAcross(
  runs: readonly OverlayRun[],
  validAt: number,
): Record<string, { lo: number; hi: number }> | undefined {
  if (runs.length === 0) return undefined;
  const bands: Record<string, { lo: number; hi: number }> = {};
  for (const run of runs) {
    const payload = inForce(run.samples, validAt);
    if (payload === null || typeof payload !== "object") continue;
    for (const [key, v] of Object.entries(payload)) {
      if (typeof v !== "number") continue;
      const held = bands[key];
      bands[key] = held
        ? { lo: Math.min(held.lo, v), hi: Math.max(held.hi, v) }
        : { lo: v, hi: v };
    }
  }
  return bands;
}

/** For each store a layer was built into, how its runs bound a field of a Topic it holds. */
const bandReaders = new WeakMap<
  TimelineStore,
  (
    topic: string,
    fromUt: number,
    toUt: number,
  ) => Map<number, { lo: number; hi: number }> | undefined
>();

/**
 * The least and greatest of a record field across the alternative runs a
 * layer's store was built with, for each point of the field read over
 * `fromUt` to `toUt`, by the point's time. `undefined` where the store is not a
 * mode layer's, the Topic is not a field of one the layer holds, or no run
 * bounds a point. Read by the series hook behind a chart that shades the
 * spread.
 */
export function sampleModeBands(
  store: TimelineStore,
  topic: string,
  fromUt: number,
  toUt: number,
): Map<number, { lo: number; hi: number }> | undefined {
  return bandReaders.get(store)?.(topic, fromUt, toUt);
}

/** For each store a layer was built into, how its runs are replaced. */
const runSetters = new WeakMap<
  TimelineStore,
  (runs: readonly LayerRun[] | undefined) => void
>();

/**
 * `overlay` holding `runs` in place of the runs it had, over the same store.
 * What the store shows is untouched, so a tile reading a figure does not
 * blink; the bands it reads are worked out from the new runs from then on.
 * For an overlay {@link buildModeLayer} made.
 */
export function withModeRuns(
  overlay: TelemetryOverlay,
  runs: readonly LayerRun[] | undefined,
): TelemetryOverlay {
  runSetters.get(overlay.store)?.(runs);
  return { ...overlay };
}

/* A layer's frames read one by one, for a layer without a summary: its Topics in the order they first appear, its earliest frame, and whether every frame reads epoch 0. */
function readFrames(frames: readonly string[]): {
  topics: string[];
  first?: { validAt: number; epoch: number };
  allZero: boolean;
} {
  const topics = new Set<string>();
  let first: { validAt: number; epoch: number } | undefined;
  let allZero = true;
  for (const raw of frames) {
    const frame = frameOf<LayerFrame>(raw);
    topics.add(frame.topic);
    if (frame.meta?.timelineEpoch !== 0) allZero = false;
    const at = frame.meta?.validAt;
    if (typeof at !== "number") continue;
    if (first === undefined || at < first.validAt)
      first = { validAt: at, epoch: frame.meta?.timelineEpoch ?? 0 };
  }
  return { topics: [...topics], ...(first ? { first } : {}), allZero };
}

/**
 * A layer as the second stream a screen reads the game from, or `undefined`
 * when the layer holds no sample at all. A mode answers for the whole craft
 * or for none of it: with any sample, every Topic about a craft is read from
 * the layer and one it has no sample for is not known; with none, the mode
 * has nothing to show and every tile stays on the live game.
 *
 * A Topic about the world is read from the live game, unless the layer holds
 * it. Given `world`, the layer's own store is also handed the live game's
 * newest value of each world Topic the layer lacks, in force from the layer's
 * first moment, so that what the store works out for itself, such as an orbit
 * carried forward about a body, has the bodies to work with. Those values are
 * as they stood when the layer was built.
 */
export function buildModeLayer(
  layer: ModeLayer,
  world?: LiveWorld,
): TelemetryOverlay | undefined {
  const plan = planModeLayer(layer, world);
  if (!plan) return undefined;
  return finishModeLayer(
    layer,
    plan,
    buildFullHistory(
      {
        subscribedTopics: plan.fixture.subscribedTopics,
        frames: [...plan.borrowed.map((b) => b.text()), ...plan.fixture.frames],
      },
      plan.options,
      plan.epochs,
    ),
    world,
  );
}

/**
 * {@link buildModeLayer}, built in slices so a layer of tens of thousands of
 * frames does not hold the screen. Resolves `undefined` when the layer holds
 * no sample, or when `current` said the result was no longer wanted between
 * slices.
 */
export async function buildModeLayerSliced(
  layer: ModeLayer,
  world: LiveWorld | undefined,
  current: () => boolean,
): Promise<TelemetryOverlay | undefined> {
  const plan = planModeLayer(layer, world);
  if (!plan) return undefined;
  const built = await buildFullHistoryAsync(
    plan.fixture,
    plan.options,
    plan.epochs,
    current,
    plan.borrowed.flatMap((b) => b.message() ?? []),
  );
  return built ? finishModeLayer(layer, plan, built, world) : undefined;
}

interface ModeLayerPlan {
  /** The layer's own frames, without the live world frames it borrows. */
  fixture: { subscribedTopics: string[]; frames: readonly string[] };
  borrowed: BorrowedFrame[];
  options: NonNullable<Parameters<typeof buildFullHistory>[1]>;
  epochs: "strip" | "all-zero";
  topics: readonly string[];
  runsOf: (topic: string) => readonly OverlayRun[];
  setRuns: (next: ModeLayer["runs"]) => number;
}

function planModeLayer(
  layer: ModeLayer,
  world?: LiveWorld,
): ModeLayerPlan | undefined {
  if (layer.frames.length === 0) return undefined;
  const summary = summaryOf(layer);
  const read = summary ? undefined : readFrames(layer.frames);
  /*
   * The runs beside the main one. They are held outside the store, which is
   * filled from the main run alone, so they can be replaced as more arrive
   * without the store being built again.
   */
  let runs = runsByTopic(layer.runs);
  let runsVersion = 0;
  const runsOf = (topic: string): readonly OverlayRun[] =>
    runs.get(topic) ?? [];
  const topics = summary?.topics ?? read?.topics ?? [];
  const first = summary
    ? { validAt: summary.firstValidAt, epoch: 0 }
    : read?.first;
  const borrowed =
    world && first ? borrowedWorld(layer.mode, first, topics, world) : [];
  /* Every frame of a layer is written by JSON.stringify, so where each one's epoch reads 0 the replay's stripping would give back the same text. The borrowed frames carry the epoch of the layer's first frame. */
  const allZero = summary !== undefined || read?.allZero === true;
  return {
    fixture: {
      subscribedTopics: [...topics, ...borrowed.map((b) => b.topic)],
      frames: layer.frames,
    },
    borrowed,
    options: {
      id: layer.mode,
      modelled: layer.modelled,
      bands: (topic, validAt) => bandsAcross(runsOf(topic), validAt),
      bandsVersion: () => runsVersion,
    },
    epochs: allZero ? "all-zero" : "strip",
    topics,
    runsOf,
    setRuns: (next) => {
      runs = runsByTopic(next);
      runsVersion += 1;
      return runsVersion;
    },
  };
}

function finishModeLayer(
  layer: ModeLayer,
  plan: ModeLayerPlan,
  built: ReturnType<typeof buildFullHistory>,
  world?: LiveWorld,
): TelemetryOverlay {
  /* Taken out of the plan, because what the store keeps here would otherwise keep every frame it was filled from. */
  const { topics, runsOf, setRuns } = plan;
  runSetters.set(built.store, (next) => {
    setRuns(next);
    /* A new frame tells every reader of the store to read again, which is how a chart shading the bands learns they changed. */
    built.store.beginFrame();
  });
  bandReaders.set(built.store, (topic, fromUt, toUt) => {
    /* The field's own Topic is the longest layer Topic it is under, the rest of its name being the path into the payload. */
    const parent = topics
      .filter((t) => topic.startsWith(`${t}.`))
      .sort((a, b) => b.length - a.length)[0];
    if (!parent) return undefined;
    const path = topic.slice(parent.length + 1);
    const out = new Map<number, { lo: number; hi: number }>();
    for (const point of built.store.sampleRange<Record<string, unknown>>(
      parent,
      fromUt,
      toUt,
    ) ?? []) {
      if (point.payload === null) continue;
      const band = bandsAcross(runsOf(parent), point.validAt)?.[path];
      if (band) out.set(point.validAt, band);
    }
    return out.size > 0 ? out : undefined;
  });
  return {
    mode: layer.mode as TelemetryOverlay["mode"],
    // Only what the mode itself supplied: a borrowed world Topic is still read from the live game, which keeps it current.
    topics,
    wholeCraft: true,
    ...(world
      ? {
          isWorld: world.isWorld,
          ...(world.isKeptAtHome ? { isKeptAtHome: world.isKeptAtHome } : {}),
        }
      : {}),
    runs: runsOf,
    ...(layer.forming ? { forming: layer.forming } : {}),
    ...(layer.subsolar && layer.subsolar.length > 0
      ? { subsolar: layer.subsolar }
      : {}),
    ...(layer.steps && layer.steps.length > 0 ? { steps: layer.steps } : {}),
    client: built.client,
    store: built.store,
  };
}

/** The live game's world Topics the layer lacks, as frames stamped with the layer's first moment and its timeline. */
function borrowedWorld(
  mode: string,
  first: { validAt: number; epoch: number },
  topics: readonly string[],
  world: LiveWorld,
): BorrowedFrame[] {
  const start = first.validAt;
  const has = new Set(topics);
  return world.held
    .filter(
      (frame) =>
        !has.has(frame.topic) &&
        !isDashboardTopic(frame.topic) &&
        world.isWorld(frame.topic) &&
        !isBytes(frame.payload),
    )
    .map((frame) => {
      const text = () => {
        const payload = writtenPayload(frame.payload);
        const meta = JSON.stringify({
          ...frame.meta,
          validAt: start,
          deliveredAt: start,
          timelineEpoch: first.epoch,
          mode,
        });
        return `{"type":"stream-data","topic":${JSON.stringify(frame.topic)}${
          payload === undefined ? "" : `,"payload":${payload}`
        },"meta":${meta}}`;
      };
      return {
        topic: frame.topic,
        text,
        message: () =>
          preparedFrame(frame, `${mode}|${start}|${first.epoch}`, text),
      };
    });
}

/**
 * Whether a held payload is the segments of an opaque frame, as a body's
 * biome map is.
 */
function isBytes(payload: unknown): boolean {
  /*
   * Such a payload is left with the live game. Its bytes have no JSON form,
   * so a layer's copy would be megabytes of text read back as an object keyed
   * by every index, which no reader could use and each build would pay for.
   */
  return (
    Array.isArray(payload) &&
    payload.length > 0 &&
    payload.every((segment) => ArrayBuffer.isView(segment))
  );
}

/** A live world frame stamped for a layer, as text for a replay and as the message it reads into. */
interface BorrowedFrame {
  topic: string;
  text: () => string;
  message: () => StreamMessage | undefined;
}

/*
 * A held frame is read into a message once for each place it is stamped at,
 * for as long as its payload object is held, so each batch of a prediction
 * reuses it instead of reading the same world again.
 */
const preparedFrames = new WeakMap<
  object,
  Map<string, StreamMessage | undefined>
>();

function preparedFrame(
  frame: { topic: string; payload: unknown; meta: object },
  stamp: string,
  text: () => string,
): StreamMessage | undefined {
  const holder = frame.payload;
  if (typeof holder !== "object" || holder === null) {
    return prepareFrame(text());
  }
  const key = `${stamp}|${frame.topic}|${JSON.stringify(frame.meta)}`;
  let byStamp = preparedFrames.get(holder);
  if (!byStamp) {
    byStamp = new Map();
    preparedFrames.set(holder, byStamp);
  }
  if (!byStamp.has(key)) byStamp.set(key, prepareFrame(text()));
  return byStamp.get(key);
}

/*
 * A held frame's payload is the big part of a borrowed frame and changes only
 * when the game sends a newer one, so its text is kept for as long as the
 * payload object is, and a layer built again reuses it.
 */
const writtenPayloads = new WeakMap<object, string | undefined>();

function writtenPayload(payload: unknown): string | undefined {
  if (typeof payload !== "object" || payload === null) {
    return JSON.stringify(payload);
  }
  if (writtenPayloads.has(payload)) return writtenPayloads.get(payload);
  const text = JSON.stringify(payload);
  writtenPayloads.set(payload, text);
  return text;
}

/* The screen's own source's layer is shown over the host's, so neither clears the other's. */
let own: ModeLayer | undefined;
let relayed: ModeLayer | undefined;
const listeners = new Set<() => void>();

function shown(): ModeLayer | undefined {
  return own ?? relayed;
}

/** The layer this screen shows, or `undefined` in live mode or before the mode's source has supplied anything. */
export function getModeLayer(): ModeLayer | undefined {
  return shown();
}

/** Sets the layer this screen's own mode source supplies. It is shown over any the host sent. */
export function setModeLayer(layer: ModeLayer | undefined): void {
  if (own === layer) return;
  const before = shown();
  own = layer;
  if (shown() !== before) for (const l of listeners) l();
}

/** The layer the host last sent this station, whether or not it is shown. */
export function getRelayedModeLayer(): ModeLayer | undefined {
  return relayed;
}

/** Sets the layer the host sent this station, shown while this screen's own source supplies none. */
export function setRelayedModeLayer(layer: ModeLayer | undefined): void {
  if (relayed === layer) return;
  const before = shown();
  relayed = layer;
  if (shown() !== before) for (const l of listeners) l();
}

export function onModeLayerChange(cb: () => void): () => void {
  listeners.add(cb);
  return () => listeners.delete(cb);
}
