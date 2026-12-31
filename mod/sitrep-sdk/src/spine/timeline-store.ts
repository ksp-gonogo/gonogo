import type {
  SystemBodies,
  TrackingStationCatalog,
} from "../__generated__/contract";
import {
  type DataRateReport,
  type Meta,
  Quality,
  Staleness,
} from "../__generated__/contract";
import { GENERATED_TOPIC_IDS } from "../__generated__/topic-map";
import type { Transport } from "../api/transport";
import {
  channelKindOf,
  type DeclaredSampleKinds,
  readDeclaredSampleKinds,
  sampleKindOf,
} from "../channel-tags";
import {
  contractTagsGeneration,
  type SampleKind,
  valueTagsOf,
} from "../contract-tags";
import {
  hasSupersededFields,
  samplesPerSecondOf,
  supersededPayload,
  tierSamplesPerSecondOf,
} from "../data-rate";
import {
  type DeclaredDelayRoles,
  type DelayLane,
  delayLaneOf,
  isKeptAtHomeTopic,
  isWorldTopic,
  readDeclaredDelayRoles,
} from "../delay-roles";
import { markHeldBySilence } from "../held-by-silence";
import { magnitudeOr, type Quantityish } from "../magnitude";
import { PerfBudget } from "../perf/PerfBudget";
import { splitRawFieldSubtopic } from "../raw-field-split";
import type {
  AnyReckonerDefinition,
  BandKind,
  DepWindow,
  HeldGrade,
  ReckonedBands,
  ReckonerWindow,
  ReckoningBasis,
  ReckoningDecline,
  TopicModel,
  UncertaintyBand,
} from "../reading";
import { bandIsWellFormed } from "../reading";
import {
  type OwnedReckonableValue,
  reckonableInputSpelling,
  reckonableValuesOf,
} from "../reckonability";
import { getRuntimeRegisteredTopicIds } from "../runtime-topic-registry";
import { dynamicValue, isValue, type Value } from "../unit-system/value";
import {
  CATALOG_FALLBACK_INPUTS,
  CATALOG_FALLBACK_TOPICS,
  catalogIdentityPoint,
  catalogOrbitPoint,
} from "./catalog-fallback";
import {
  type ReckonerFor,
  readingFrom,
  type TopicReading,
} from "./client-reading";
import {
  ClientTimeline,
  type ClientTimelineOptions,
  type TimelinePoint,
} from "./client-timeline";
import { ClockLeaps } from "./clock-leaps";
import {
  CRAFT_SOURCE_PREFIX,
  craftOfPoint,
  craftSourceOf,
  isFromCraftNode,
} from "./craft-of-point";
import {
  HeartbeatTracker,
  type HeartbeatTrackerOptions,
} from "./heartbeat-tracker";
import { type LiveRunState, liveRunGeneration, withSpanRun } from "./live-run";
import { withoutLiveRun } from "./live-run-withheld";
import { PREDICTED_TOPICS } from "./prediction-adapter";
import {
  processorInputTopics,
  processorRuntimeFor,
  recordPublishedEvaluation,
  runProcessorCompute,
} from "./processorEvaluator";
import {
  type AnyProcessorDefinition,
  type Dep,
  getProcessor,
  isProcessorDep,
  isReadingDep,
  isSubjectDep,
  type ProcessorFrame,
  type PublishedProcessorDefinition,
  type SubjectDep,
} from "./processors";
import { reckonerGeneration } from "./reckoner-generation";
import {
  CORE_RECKONER_OWNER,
  getReckoner,
  getReckonerConflicts,
} from "./reckoners";
import { shareEqual } from "./share-equal";
import {
  SPAN_RUN_TOPICS,
  type SpanAsk,
  spanFlyerSet,
  spanRunFor,
  spanRunsVersion,
} from "./span-runs";
import type { StreamStatusValue } from "./stream-status";
import { worstStatus } from "./stream-status";
import type { Certainty, ViewClock } from "./view-clock";
import { followsThinning, setWindowFloor } from "./window-thinning";

/**
 * The frozen view-time token for one frame or read cycle. Useful for making every
 * reading drawn in one frame show the same instant. Taken by the stream hooks and
 * the view clock. Every read goes through a `FrameToken`, and a token's `viewUt`
 * never changes after it is minted: no method reads "the current time" and hands
 * back a fresh UT per call.
 */
export interface FrameToken {
  readonly viewUt: number;
  /**
   * The same instant for a channel the mod declares `DelayRole.TrueNow`: the
   * live estimate, with no signal delay subtracted. Frozen at mint alongside
   * `viewUt` and for the same reason, so a frame that reads both kinds of topic
   * reads each of them at one instant rather than at whatever the clock had
   * reached by that particular read.
   *
   * A whole signal delay ahead of `viewUt` at a real delay and equal to it at
   * zero, which is why nothing in the tree could see the difference until the
   * mod started classifying: with `delaySeconds()` at 0 the two edges are the
   * same number.
   */
  readonly trueNowViewUt: number;
  /**
   * The craft's present (SCET), the instant every reading in the frame is
   * reckoned to. Sampling, staleness and certainty stay on {@link viewUt}; see
   * `ViewClock.scetUt` for how it relates to it.
   */
  readonly scetUt: number;
  /** When a command sent this frame reaches the craft; see `ViewClock.commandArrivalUt`. */
  readonly commandArrivalUt: number;
  /**
   * Internal validity marker, bumped by every `beginFrame()` call. Not
   * meant to be read by callers, it's what lets `sample()` detect a token
   * a caller cached across a frame boundary and fall back to the current
   * frame instead of honoring a frozen-in-the-past `viewUt` forever.
   */
  readonly generation: number;
  /**
   * Whether `viewUt` sits at-or-before the `ViewClock`'s certainty horizon
   * as of the moment this token was minted. Computed once
   * here: not recomputed against the live clock on each read, for the
   * same frame-coherence reason values are memoized per token: a mid-frame
   * `ingest` that nudges the horizon forward must not flip a read's
   * certainty mid-frame any more than it can flip its value. See
   * `TimelineStore.sampleCertainty`.
   */
  readonly certainty: Certainty;
  /** {@link certainty} for {@link trueNowViewUt}, against the true-now horizon. Classifying a true-now read against the delayed horizon would report `"predicted"` for every one of them, the reading being a signal delay past it by construction. */
  readonly trueNowCertainty: Certainty;
}

/**
 * Freeze both view times and both certainties off one clock, in one place.
 *
 * One place because the two mint sites (the constructor and `beginFrame`) have
 * to agree: a token minted with only one lane filled in would read every
 * true-now topic at `undefined` view time, and a constructor that quietly
 * disagreed with `beginFrame` would do it only on the first frame.
 */
function mintToken(clock: ViewClock, generation: number): FrameToken {
  const viewUt = clock.viewUt("delayed");
  const trueNowViewUt = clock.viewUt("true-now");
  const scetUt = clock.scetUt(viewUt);
  return {
    viewUt,
    trueNowViewUt,
    scetUt,
    commandArrivalUt: clock.commandArrivalUt(scetUt),
    generation,
    certainty: clock.certaintyFor(viewUt, "delayed"),
    trueNowCertainty: clock.certaintyFor(trueNowViewUt, "true-now"),
  };
}

/**
 * Where a store that keeps only the window its readers draw gets older points
 * from: the one screen that holds the full run. Used by a station's store, which
 * asks the main screen over PeerJS.
 *
 * @category Stream fixture
 */
export interface HistorySource {
  /** The points of `topic` with `validAt` in `[fromUt, toUt]`, oldest first. Rejects when the main screen cannot answer. */
  request(
    topic: string,
    fromUt: number,
    toUt: number,
  ): Promise<readonly TimelinePoint<unknown>[]>;
}

/** Seconds of game time kept beyond what readers hold, so a hold-last read at the view edge finds its neighbours. */
const HELD_WINDOW_FLOOR_SECONDS = 10;

export interface TimelineStoreOptions {
  timelineOptions?: ClientTimelineOptions;
  /** Per-topic keyframe intervals and the staleness margin that decide when a reading is held for want of a new frame. */
  heartbeatOptions?: HeartbeatTrackerOptions;
  /**
   * Dynamic-namespace prefixes (each ending in `.`) whose topics are whole raw
   * wire topics despite having 3+ dot-segments. A generated topic list cannot
   * stand in for this: these ids are computed at runtime (per body, per part,
   * per CPU) and so have no member in any list to match against, which is why
   * the prefix mechanism survives `splitRawFieldSubtopic`'s longest-known-topic
   * lookup rather than being folded into it. A topic that
   * `startsWith` any of these resolves to its own identity in
   * `resolveRawFieldSubtopic` (and thus `resolveSubscriptionTopics`), instead of
   * being mis-split into a `<domain.channel>.<fieldPath>` parent that no channel
   * publishes. Injected (never hard-coded) so this mod-agnostic store names no
   * mod token: the app passes `DYNAMIC_WHOLE_TOPIC_PREFIXES`
   * (`map-topic.ts`).
   */
  dynamicWholeTopicPrefixes?: readonly string[];
  /**
   * How the store holds up a topic a {@link SubjectDep} resolved, for as long
   * as that subject stands. Returns its own release.
   *
   * The store owns this lifetime and nothing else can: the subject is not known
   * at subscribe time, so the read's own set (`subscribeTopicRead`, resolved
   * once when the read mounts) cannot contain it, and a model declaring a
   * per-subject input without this would decline `input-absent` for ever while
   * nothing anywhere held the topic up. That is not a hypothetical failure
   * mode: a declared-but-unsubscribed dep has made
   * one widget decline while the widget beside it reckoned fine.
   *
   * Injected rather than a client, for the same reason the processor evaluator
   * takes an injected subscribe: this store is mod-agnostic and holds no
   * transport. Absent, a subject dep still resolves against whatever is already
   * flowing and simply never holds anything up itself, which is the honest
   * degradation for a test double that wires no subscriber.
   */
  subscribeDynamicTopic?: (topic: string) => () => void;
  /**
   * The mode whose values this store holds, for a store filled by a mode's
   * source. Every reading it builds carries `from`: the mode's id, and
   * whether its values are worked out by a model or were observed in a game
   * at some time. Absent on the store of the live game.
   */
  mode?: {
    id: string;
    modelled: boolean;
    /**
     * The low and high end of each figure of a sample, by dotted path, where
     * the mode works them out and the sample does not state them: from the
     * alternative runs it holds, which may grow while the store stands.
     */
    bands?: (
      topic: string,
      validAt: number,
      payload: unknown,
    ) => Readonly<Record<string, { lo: number; hi: number }>> | undefined;
    /** Changes whenever `bands` would answer differently for the same sample, so a reading built before the change is not kept. */
    bandsVersion?: () => number;
  };
}

/**
 * Whether a model claiming `covered` has answered for a read of `fieldPath`.
 *
 * Segment-wise, never a string prefix: `relativePosition` must not answer for
 * `relativePositionError`, which is a different field that happens to start
 * with the same characters. `""` covers only the payload root: it says the
 * record is under the model's claim, and a field no other entry names is a
 * copy of the last observation.
 */
function coversPath(covered: string, fieldPath: readonly string[]): boolean {
  if (covered === "") return fieldPath.length === 0;
  const segments = covered.split(".");
  if (segments.length > fieldPath.length) return false;
  return segments.every((segment, i) => segment === fieldPath[i]);
}

/** Walk a dotted path into a modelled payload, the read half of `coversPath`. */
function walkFieldPath(value: unknown, fieldPath: readonly string[]): unknown {
  let cursor = value;
  for (const segment of fieldPath) {
    if (cursor === null || typeof cursor !== "object") return undefined;
    cursor = (cursor as Record<string, unknown>)[segment];
  }
  return cursor;
}

/**
 * Which lane a published processor is read in: the most conservative of its
 * declared inputs.
 *
 * A processor with no inputs is as current as the frame either way, so it takes
 * the delayed lane with everything else rather than being special-cased into the
 * one that can run ahead.
 *
 * Reads its declared deps and not what `compute` consulted, because the lane has
 * to be decided before `compute` runs. A processor that consults a subset of its
 * deps is therefore read no more current than the input it declared and skipped,
 * which is the safe direction of that inaccuracy.
 */
function processorLane(
  def: AnyProcessorDefinition,
  declaredLane: (topic: string) => DelayLane,
): DelayLane {
  const inputs = [...processorInputTopics(def)];
  return inputs.length > 0 &&
    inputs.every((topic) => declaredLane(topic) === "true-now")
    ? "true-now"
    : "delayed";
}

/**
 * What a processor's dependencies resolve against: a live frame, or one instant
 * of a replay over stored history.
 */
interface ProcessorDepSource {
  viewUt: number;
  point(topic: string): TimelinePoint<unknown> | undefined;
  reading(topic: string): TopicReading<unknown>;
  processor(id: string): ProcessorRun;
  /** Whether this run counts against the evaluation budget. A replay of history does not, so a chart rebuild cannot trip it. */
  live: boolean;
}

/** One processor evaluated, and the oldest input instant it consumed. */
interface ProcessorRun {
  computed: unknown;
  result: unknown;
  oldest: number;
}

/** Synthetic envelope `Meta` stamped on a published processor's point. Status is read through `sampleStatus`, so this only has to satisfy the `Meta` shape every `TimelinePoint` carries. */
function processorMeta(viewUt: number, epoch: number): Meta {
  return {
    source: "derived",
    validAt: viewUt,
    seq: 0,
    deliveredAt: viewUt,
    vantage: "derived",
    quality: Quality.OnRails,
    active: true,
    staleness: Staleness.Fresh,
    timelineEpoch: epoch,
  };
}

/**
 * One instant a model answered for, and what answered. Useful for drawing a
 * modelled tail beyond the last observation. Minted only by
 * `TimelineStore.sampleReckonedTail` and handed straight to the boundary that
 * draws it. Never an observation.
 *
 * It is not a `TimelinePoint`. A `TimelinePoint` is what the vessel sent and
 * carries a `Meta` full of the wire's own claims about provenance and staleness;
 * there is nothing true to put in those fields for an instant nothing arrived at.
 */
export interface ReckonedSample<Payload> {
  /** The UT the model answered for. */
  atUt: number;
  /**
   * The model's answer: a finite `number`, or a finite `Value` with its unit
   * still on it. A payload that arrived wrapped stays wrapped all the way to
   * the boundary that plots it, which is the only place a magnitude is taken.
   */
  value: Payload;
  /** What the model reckoned this instant from. See {@link ReckoningBasis}. */
  basis: ReckoningBasis;
  /**
   * How well the model knew this instant, present only where the model offered
   * a band for the root path.
   *
   * In the value's own unit: {@link ReckonedBound} resolves to the same quantity
   * type `value` carries, so an end in another unit is a compile error and is
   * dropped. The magnitudes are taken where the value's is, when the series is
   * plotted, so the three reach the chart together.
   *
   * The three move together. Either all of `bandLo`, `bandHi` and `bandKind`
   * are here or none is; a half-band is a producer bug and reads downstream as
   * no band at all.
   */
  bandLo?: ReckonedBound<Payload>;
  bandHi?: ReckonedBound<Payload>;
  bandKind?: BandKind;
}

/**
 * The quantity one end of a {@link ReckonedSample}'s band is in: whatever the
 * sample's own value is in. Useful for drawing the range a modelled value may fall
 * in.
 *
 * A sample whose value is a bare magnitude still gets a wrapped end, because a
 * band is only ever minted from an {@link UncertaintyBand} and that type's ends are
 * `Value`s whatever the payload holds. `Value` with its unit left open is the
 * answer there: nothing in the payload says what the number measures, so nothing
 * here can promise the end agrees with it.
 */
export type ReckonedBound<Payload> =
  Payload extends Value<infer Unit> ? Value<Unit> : Value;

/**
 * What a topic's own model says happened across the part of a gap between two
 * samples that nothing observed. Useful for drawing a chart line across a gap
 * only where a model vouches for it. Returned by {@link TimelineStore.gapModel} and
 * used by the series hook that feeds charts.
 *
 * `carried: false` is a model that claimed the plotted path at the earlier sample
 * and withdrew before the span ended, so nothing can say what the value did there.
 * `carried: false, unclaimed: true` is the same answer reached with no model at
 * all: nothing claims the plotted path, and the span is wider than the mod samples
 * at when warp is not thinning it, so the part beyond that is one the sampling
 * skipped and a chord across it is a path nothing observed. `carried: true` holds
 * the model's answers at instants strictly inside the span, for a chart to hold
 * its own chord against: this type says what the model claims, and only the chart
 * knows whether a difference is one it can draw.
 */
export type GapModel =
  | { readonly carried: false }
  | { readonly carried: false; readonly unclaimed: true }
  | {
      readonly carried: true;
      readonly basis: ReckoningBasis;
      readonly t: readonly number[];
      /** The model's answers at `t`, wrapped exactly as a reckoned tail's are. */
      readonly v: readonly unknown[];
      /**
       * How far either side of each answer in `v` the value may lie, in the
       * answer's own unit: nothing where the span opens, growing in step with
       * time to the difference between the run and the sample that closes the
       * span. Absent where the model states no such difference.
       */
      readonly band?: readonly number[];
      /**
       * The lowest and highest answers the model gives across a span that
       * holds more than one orbit, wrapped exactly as `v` is. Present only on
       * such a span, where a line through `v` would alias the swing, so a chart
       * draws this range across the span in place of a line.
       */
      readonly swing?: { readonly lo: unknown; readonly hi: unknown };
    };

/** Counts the stores made, so each names its own spans. */
let spanRunScopes = 0;

/** The topics the prediction engine flies, whose spans are read off a run flown across them. */
const ENGINE_TOPICS: ReadonlySet<string> = new Set(PREDICTED_TOPICS);

/** The Topics read off a run for where the craft is alone, with nothing of what it carries. */
const PATH_TOPICS: ReadonlySet<string> = new Set([
  "vessel.flight",
  "vessel.orbit",
  "vessel.orbit.truth",
  "vessel.target",
  "vessel.dock",
]);

/** The answer for a span wider than warp-free sampling that no model claims. */
const UNCLAIMED: GapModel = { carried: false, unclaimed: true };

/** The `meta.source` a payload carries about itself, or `undefined` where it carries none. */
function payloadMetaSource(payload: unknown): string | undefined {
  if (typeof payload !== "object" || payload === null) return undefined;
  if (!("meta" in payload)) return undefined;
  const { meta } = payload;
  if (typeof meta !== "object" || meta === null || !("source" in meta)) {
    return undefined;
  }
  return typeof meta.source === "string" ? meta.source : undefined;
}

/** The game's statement of which craft is active. */
const ACTIVE_VESSEL_TOPIC = "ksp.activeVessel";

/**
 * How many instants inside one unobserved span the model is asked about. Enough
 * to draw one full swing of an orbit smoothly, which is the most a single span
 * can hide before the samples themselves start to alias it.
 */
const GAP_MODEL_SAMPLES = 24;

/** The most instants one span holding many orbits is read at to find the lowest and highest the value reaches. */
const SWING_SAMPLES_MOST = 960;

/** The orbital period of a run's state in seconds, or `undefined` where the orbit is not closed. */
function periodOf(state: LiveRunState | undefined): number | undefined {
  if (!state || !(state.ecc < 1) || !(state.sma > 0) || !(state.mu > 0))
    return undefined;
  return 2 * Math.PI * Math.sqrt(state.sma ** 3 / state.mu);
}

/** Whether an answer is a finite figure, a value or a bare number, that the answers either side of it can be ordered against. */
function isOrderable(answer: unknown): answer is Value | number {
  return isValue(answer)
    ? answer.isFinite()
    : typeof answer === "number" && Number.isFinite(answer);
}

/** How one answer of a field orders against another of the same field: below zero where `a` is lower. */
function compareAnswers(a: Value | number, b: Value | number): number {
  if (isValue(a)) return a.compare(b);
  if (isValue(b)) return -b.compare(a);
  return a - b;
}

/**
 * The most instants one reckoned tail may be sampled at.
 *
 * A resolution cap, never a horizon: exceeding it widens the stride so the tail
 * still reaches the view time, because shortening it instead would silently
 * draw a shorter horizon than the model actually claimed, which is the one
 * thing this cap must not be able to do.
 *
 * 48 draws a conic smoothly at any chart width this app renders, and bounds the
 * per-frame cost of asking a model for a value at a few thousand a second across
 * a dashboard's worth of plotted series.
 */
const MAX_RECKONED_TAIL_SAMPLES = 48;

/** Halvings spent locating where a model's reach ends: the boundary lands within 1/4096 of one stride. */
const RECKONED_EDGE_BISECTIONS = 12;

/** The engine-built roster whose `delayRoles` block decides every declared topic's lane. */
const UPLINK_ROSTER_TOPIC = "system.uplinks";

/** The report that names the active craft in its `meta.source` the moment the game switches, ahead of every delayed reading of the craft itself. */
const ACTIVE_CRAFT_TOPIC = "comms.delay";
const DATA_RATES_TOPIC = "system.dataRates";
const WARP_TOPIC = "time.warp";

/** The domain of the topics that describe whichever craft is active. */
const ACTIVE_VESSEL_TOPIC_PREFIX = "vessel.";

/**
 * The command centre's figures about the active craft whose payloads do not name
 * the craft: its route, its signal, its centre, its link's grading and each
 * centre's delay to it. Each is the active craft's only once recorded after that
 * craft became active, so a screen never shows the craft left behind's figure as
 * the new craft's.
 */
const UNNAMED_ACTIVE_CRAFT_FIGURES: ReadonlySet<string> = new Set([
  "comms.path",
  "comms.signal",
  "comms.commandCentre",
  "comms.degrade",
  "commandCentre.activeVesselDelay",
]);

/**
 * The active craft's own telemetry whose payloads do not name the craft. A
 * reading of one made before a switch is the craft left behind's, so it is
 * withheld from the current view until the new craft's first arrives.
 */
const UNNAMED_CRAFT_TELEMETRY: ReadonlySet<string> = new Set([
  "comms.connectivity",
  "comms.control",
  "dv.stages",
  "dv.summary",
  "isru.converters",
  "isru.drills",
  "parts.power",
  "robotics.available",
  "robotics.servos",
  "science.experimentBreakdown",
  "science.experiments",
  "science.instruments",
  "science.lab",
  "science.sensors",
  "science.transmissions",
  "vessel.gameWindows",
  "vessel.inventory",
  "vessel.light",
]);

/** The game's list of the other craft it offers to switch to, read with no delay. */
const SWITCHABLE_VESSELS_TOPIC = "ksp.switchableVessels";

const CORE_TOPIC_IDS: ReadonlySet<string> = new Set(GENERATED_TOPIC_IDS);

/** The reports of the active craft's link, which the mod sends through a blackout. */
const LINK_REPORT_TOPICS: ReadonlySet<string> = new Set([
  "comms.link",
  "comms.connectivity",
  "comms.control",
]);

/** The warp rate a `time.warp` payload states, or 0 where it states none. */
function warpRateOf(payload: unknown): number {
  if (typeof payload !== "object" || payload === null) return 0;
  return magnitudeOr((payload as { warpRate?: Quantityish }).warpRate, 0);
}

/** The least UT between two keyframes that a `time.warp` payload states, or 0 where it states none. */
function keyframeFloorGapOf(payload: unknown): number {
  if (typeof payload !== "object" || payload === null) return 0;
  const { keyframeFloorSec } = payload as { keyframeFloorSec?: Quantityish };
  const gap = warpRateOf(payload) * magnitudeOr(keyframeFloorSec, 0);
  return Number.isFinite(gap) && gap > 0 ? gap : 0;
}

/** The vessel id a `ksp.activeVessel` payload names, or `undefined` for a withdrawn statement or one with none. */
function statedVesselId(payload: unknown): string | undefined {
  if (typeof payload !== "object" || payload === null) return undefined;
  if (!("vesselId" in payload)) return undefined;
  const id = payload.vesselId;
  return typeof id === "string" && id !== "" ? id : undefined;
}

/** Whether a `ksp.switchableVessels` payload offers the craft `id`, or `undefined` for a withdrawn list. */
function offersCraft(payload: unknown, id: string): boolean | undefined {
  if (typeof payload !== "object" || payload === null) return undefined;
  const entries = (payload as { entries?: unknown }).entries;
  if (!Array.isArray(entries)) return undefined;
  const wanted = id.toLowerCase();
  return entries.some(
    (entry: { vesselId?: unknown } | null) =>
      typeof entry?.vesselId === "string" &&
      entry.vesselId.toLowerCase() === wanted,
  );
}

/**
 * How long, in milliseconds, a load must run before it is shown. Useful for
 * keeping a brief scene change from flashing every reading as held and back. A
 * scene change that takes less than this is never shown. It is a property of what
 * an operator will tolerate on screen, so it lives here and not in the contract.
 */
export const GAME_LOADING_ONSET_MS = 750;

function hasSignalDelay(seconds: number): boolean {
  return seconds > 0 && Number.isFinite(seconds);
}

/**
 * How long after a load ends a Topic may keep standing on readings from before
 * it, waiting for the mod to send what its command centre had heard at the save.
 * Past this the Topic blanks until its first fresh reading.
 */
const LOAD_BRIDGE_GRACE_MS = 5000;

/**
 * How long a Topic with no subscriber keeps its timeline. A widget that
 * unmounts and mounts again within this keeps its history; past it the
 * timeline is dropped, so the per-subject Topics of every vessel and body the
 * tab has shown do not accumulate.
 */
const IDLE_TIMELINE_GRACE_MS = 60_000;

/** How long a notice about a game load stays on screen, in seconds: the "Game loaded" banner, and the status line of a command the load undid. */
export const GAME_LOAD_NOTICE_SECONDS = 10;

/**
 * What the game is doing as the operator is shown it, with the scene being loaded
 * or the one that stands. Useful for telling the operator the game is loading.
 * Returned by the game status hook and read by the mission banner.
 */
export interface GameStatus {
  readonly state: "ready" | "loading" | "no-game";
  readonly scene: string;
}

/**
 * How far apart to sample a reckoned tail: the cadence the observations
 * themselves were arriving at, widened if that would overrun the resolution
 * cap.
 *
 * Matching the observed cadence rather than picking a number is what keeps the
 * modelled run drawn at the same fidelity as the measured run beside it, so the
 * eye reads the change in stroke rather than a change in how blocky the line
 * is. With fewer than two observations in the window there is no cadence to
 * match and the whole tail is one stride.
 */
function reckonedTailStep(
  inWindowUts: readonly number[],
  lastObservedUt: number,
  toUt: number,
): number {
  const span = toUt - lastObservedUt;
  const gaps: number[] = [];
  for (let i = 1; i < inWindowUts.length; i++) {
    gaps.push(inWindowUts[i] - inWindowUts[i - 1]);
  }
  gaps.sort((a, b) => a - b);
  // Median, not mean: one long pause inside the window is exactly the thing a mean would let dominate the cadence of everything after it.
  const cadence = gaps.length > 0 ? gaps[gaps.length >> 1] : span;
  const floor = span / MAX_RECKONED_TAIL_SAMPLES;
  return Math.max(cadence > 0 ? cadence : span, floor);
}

/**
 * A model's answer as something a line can be drawn through, or nothing.
 *
 * The finiteness test for a `Value` is the algebra's own `isFinite()` rather
 * than `Number.isFinite` over an unwrapped magnitude, so asking whether a
 * quantity is drawable costs no unwrap: the whole point of carrying the wrapper
 * this far is that the magnitude is taken once, where the chart is built.
 *
 * See {@link TimelineStore.sampleReckonedTail}'s "Only a continuous quantity
 * gets a tail" for what the exclusions buy and which shape still slips through.
 */
function plottableQuantity(raw: unknown): number | Value | undefined {
  if (typeof raw === "number") return Number.isFinite(raw) ? raw : undefined;
  if (isValue(raw)) return raw.isFinite() ? raw : undefined;
  return undefined;
}

/**
 * Whether a band is about the quantity the model just answered with, rather
 * than merely about some quantity.
 *
 * `bandIsWellFormed` asks whether the three ends agree with each other, which a
 * band in the wrong unit passes. This is the other half: the band's own `value`
 * is contractually the number `reckon` produced at that path, so where the
 * reckoned value is a quantity the two units have to be the same string.
 *
 * A bare-magnitude value is accepted with any band, because there is nothing to
 * compare it against and refusing every band on those topics would take the
 * shading off the one shape that has carried it longest.
 */
function bandDescribes(
  drawable: number | Value,
  band: UncertaintyBand,
): boolean {
  return !isValue(drawable) || drawable.unit === band.value.unit;
}

/**
 * The newest run of `points` with no break in the record inside it.
 *
 * A window that spans a blackout must not be handed over whole: a model given
 * samples from either side of one draws a trend through an outage it has no
 * readings for, which is the same falsehood as a chart joining a line across
 * it. So the run is cut at the newest break and whatever survives goes to the
 * model, where the reckoner's own `minSamples` decides whether it is still
 * enough. That is why there is no separate "the window hit a gap" rejection:
 * truncating feeds the floor that already exists.
 *
 * Two things count as a break, and both are positive claims. `meta.gapSinceUt`
 * is the producer saying data existed before this sample and is gone, set only
 * on the first sample after the break, so that sample is kept and everything
 * older is dropped. A tombstone (`payload === null`) is the value confirmed
 * absent and later back, which is a change of regime and not a reading, so it
 * goes too.
 *
 * Nothing here looks at the interval between samples, and nothing here may. The
 * stream is change-gated: a topic carries a point only when its value actually
 * changed, so a quiet minute and a minute of blackout are the same shape in the
 * buffer and opposite facts about the world. Only a claim can tell them apart.
 */
function contiguousTail<Payload>(
  points: readonly TimelinePoint<Payload>[],
): TimelinePoint<Payload>[] {
  for (let i = points.length - 1; i >= 0; i--) {
    const point = points[i];
    if (point.payload === null) return points.slice(i + 1);
    if (point.meta.gapSinceUt != null) return points.slice(i);
  }
  return [...points];
}

/**
 * A window as the store resolved it, plus whether a break is what shortened it.
 *
 * The flag exists for the decline sentence and nothing else. "The window holds
 * two samples" and "the window holds two samples because the other four are on
 * the far side of a blackout" send an operator to different places, and only
 * the store is in a position to tell them apart.
 */
interface ResolvedWindow<Payload> {
  readonly points: TimelinePoint<Payload>[];
  readonly truncatedAtBreak: boolean;
}

/**
 * `points` reduced to at most `max`, keeping both ends and spreading the rest
 * evenly by index.
 *
 * `maxSamples` is a cost cap, not a rejection, so a fuller window thins and the
 * model runs. Spreading by index rather than by UT is deliberate: an even
 * spread in time would need an expected interval, and the change-gated stream
 * does not have one.
 */
function thinTo<Payload>(
  points: TimelinePoint<Payload>[],
  max: number,
): TimelinePoint<Payload>[] {
  if (max <= 0) return [];
  if (points.length <= max) return points;
  if (max === 1) return [points[points.length - 1]];
  const last = points.length - 1;
  const out: TimelinePoint<Payload>[] = [];
  for (let i = 0; i < max; i++) {
    out.push(points[Math.round((i * last) / (max - 1))]);
  }
  return out;
}

/**
 * What a tail walk needs from a topic's model: when the observations stop, the
 * cadence they were arriving at, and one question the walk can ask per instant.
 */
interface ReckonedWalk {
  /** The newest instant an observation behind this topic exists for. */
  lastObservedUt: number;
  /** Every observed instant, unfiltered: the caller windows and sorts them. */
  inWindowUts: number[];
  /**
   * The model's answer for one instant, or nothing where it declines.
   *
   * `band` is the root-path band where the model offered one, and it is asked
   * per instant rather than once for the walk because widening with elapsed
   * time is the whole content of a band: one interval reused down the tail
   * would draw a parallel-sided ribbon and assert that carrying a value
   * further costs nothing.
   */
  answerAt(at: number):
    | {
        value: unknown;
        basis: ReckoningBasis;
        band?: UncertaintyBand;
      }
    | undefined;
}

/**
 * Model answers asked for a reckoned tail.
 *
 * Every one is provider-supplied compute on the frame path, and there are up to
 * `MAX_RECKONED_TAIL_SAMPLES` of them per plotted series per frame. The cap
 * bounds one tail; this catches the case the cap cannot see, which is a
 * dashboard that has quietly acquired enough modelled traces to spend the frame
 * budget on arithmetic nobody measured. The tail is memoised per frame, so a
 * healthy dashboard of four modelled series sits near 6k/sec at 60fps.
 */
const RECKONED_TAIL_BUDGET = new PerfBudget({
  name: "Reckoned tail derives/sec",
  threshold: 20_000,
  windowMs: 1000,
  unit: "derives",
});

/**
 * The bands a mode's source stated for a sample, as a reading carries them:
 * each end in the unit of the figure it bounds. A path whose figure is not a
 * quantity, or whose ends are not numbers, is left out.
 */
function modeBands(
  payload: unknown,
  meta: unknown,
  worked?: Readonly<Record<string, { lo: number; hi: number }>>,
): ReckonedBands | undefined {
  const own =
    meta !== null && typeof meta === "object"
      ? (meta as { bands?: unknown }).bands
      : undefined;
  // What the sample states wins over what was worked out for it.
  const stated = {
    ...worked,
    ...(own !== null && typeof own === "object" ? own : {}),
  };
  const bands: Record<string, UncertaintyBand> = {};
  for (const [path, ends] of Object.entries(stated)) {
    let figure: unknown = payload;
    for (const key of path.split(".")) {
      figure =
        figure !== null && typeof figure === "object"
          ? (figure as Record<string, unknown>)[key]
          : undefined;
    }
    const { lo, hi } = (ends ?? {}) as { lo?: unknown; hi?: unknown };
    if (!isValue(figure) || typeof lo !== "number" || typeof hi !== "number") {
      continue;
    }
    // The figure itself is inside its own band, so each end is taken with it.
    const low = dynamicValue(figure.unit, lo).min(figure);
    const high = dynamicValue(figure.unit, hi).max(figure);
    // Worked out from runs that all agree with the figure, there is no band to state.
    const workedOnly = !(
      own !== null &&
      typeof own === "object" &&
      path in own
    );
    if (workedOnly && low.equals(high)) continue;
    bands[path] = { value: figure, lo: low, hi: high, kind: "bound" };
  }
  return Object.keys(bands).length > 0 ? bands : undefined;
}

/**
 * The most the points of every Topic in one timeline store hold between them,
 * in characters of their payloads written as JSON: 128 MB. Past it the store
 * drops the oldest points of its largest Topics, the newest point of each
 * always staying.
 */
export const TIMELINE_STORE_WRITTEN_MOST = 128 * 1024 * 1024;

/** The share of the store's size one cut frees beyond what it must, so it runs once in many samples. */
const WRITTEN_MOST_SLACK = 1 / 16;

/**
 * Holds every Topic's recent samples, and answers what each one reads at the
 * instant the dashboard is showing. Useful for keeping every widget on screen
 * showing the same instant. Used by the telemetry context provider and the stream
 * hooks.
 *
 * Reads go through a frame token, so every component reading in the same frame
 * sees the same instant:
 *
 * - In React, `subscribeFrame` and `sample` read at the token `currentFrame()`
 *   holds
 * - In a drawing loop of your own, pass `sample(topic, token)` the token from
 *   `currentFrame()`, or one you made with `beginFrame()`
 *
 * Published processors are read through
 * `sample` the same way.
 *
 * Every Topic's points together hold at most `TIMELINE_STORE_WRITTEN_MOST`
 * characters of payload written as JSON. Past it the oldest points of the
 * largest Topics are dropped, and `droppedThroughUt` on each Topic's timeline
 * reports the edge dropped through.
 *
 * @category Stream fixture
 */
export class TimelineStore {
  private readonly timelines = new Map<string, ClientTimeline<unknown>>();
  /* Revisions of dropped timelines stay in the sum, so `dataRevision` only ever grows and moves on every change. */
  private droppedRevision = 0;
  private publishedRegistrations = 0;
  /* One timer per Topic the client no longer has a subscriber for; cleared by a new subscriber. */
  private readonly idleTimers = new Map<
    string,
    ReturnType<typeof setTimeout>
  >();
  /* When a Topic with an idle timer was last read, so a Topic something still reads is not dropped under it. */
  private readonly idleReads = new Map<string, number>();
  /**
   * Samples a game second each Topic above one arrives at, from the latest
   * `system.dataRates`. A Topic's timeline keeps its point bound times this, so
   * it spans the same game time at any rate.
   */
  private readonly topicRates = new Map<string, number>();
  private readonly publishedProcessors = new Map<
    string,
    PublishedProcessorDefinition
  >();
  /*
   * What each topic last resolved to. A read resolves its topic several times and every reader
   * reads on every frame, so the answers are kept. A lane depends on the published processors and
   * on the roles the mod states, so `lanes` is emptied when either changes. A split depends only on
   * the Topic registry, which refuses a registration that would change a split already handed out.
   */
  private readonly lanes = new Map<string, DelayLane>();
  /** What `tagsOf` worked out for each key, emptied when anything in `tagsKeptFor` changes. */
  private readonly tagsKept = new Map<
    string,
    ReturnType<TimelineStore["tagsOf"]>
  >();
  private tagsKeptFor:
    | {
        registered: readonly string[];
        generation: number;
        kinds: DeclaredSampleKinds | undefined;
      }
    | undefined;
  private readonly rawFieldSplits = new Map<
    string,
    { rawTopic: string; fieldPath: string[] } | null
  >();

  /*
   * The readings and statuses already worked out in one frame and one epoch, by Topic alone.
   * Every reader asks again on every frame, and the frame's own cache is keyed by a string built
   * for each call, so a repeated read is answered from here before that key is built. It only
   * ever holds what that cache holds, and is emptied when a processor is published, since that
   * can change which answer a Topic resolves to.
   */
  private frameReads:
    | {
        token: FrameToken;
        epoch: number;
        readings: Map<string, unknown>;
        statuses: Map<string, StreamStatusValue>;
      }
    | undefined;
  private readonly frameListeners = new Set<() => void>();
  /* Seconds each raw Topic's readers draw, one entry per live hold. Only read while a history source is set. */
  private readonly heldWindows = new Map<string, Set<{ seconds: number }>>();
  /* The span last asked the history source for, per raw Topic and epoch, so a gap is requested once. */
  private readonly askedFrom = new Map<
    string,
    { epoch: number; fromUt: number; toUt: number }
  >();
  private historySource: HistorySource | undefined;
  private currentToken: FrameToken;
  private generation = 0;

  /**
   * The topic each reckoner's {@link SubjectDep} currently holds up, keyed by
   * the reckoner's own topic.
   *
   * One entry per reckoner topic, not per subject: a model has one subject at a
   * time, and a route that moves to a different relay should stop holding up
   * the old relay's orbit rather than accumulate both. The entry is replaced
   * (old released first) when the subject changes, and swept when the reckon
   * stops happening at all, which is what "the last reader goes" looks like
   * from in here: nothing reads, nothing reckons, nothing touches the entry.
   */
  private readonly subjectSubscriptions = new Map<
    string,
    { topic: string; release: () => void; generation: number }
  >();

  /**
   * The subscribe seam {@link holdSubjectTopic} uses, late-bound.
   *
   * A store is built before its client and outlives a client swap
   * (`attachStore`/`subscribeStore` re-wire the same store to a new one), so a
   * subscribe captured at construction would be a dead client's after the first
   * swap. Set from the provider's effect and cleared on unmount, exactly as
   * `ProcessorRuntime.setTopicSubscriber` does for a processor's inputs.
   *
   * The constructor option remains for a caller that has one up front, which is
   * every test double.
   */
  private dynamicSubscriber?: (topic: string) => () => void;

  /**
   * Wire (or clear) the subscribe a per-subject dep's topic is held up with.
   *
   * Clearing releases what is currently held: those subscriptions belong to the
   * client going away, and keeping their releases would call a dead client's.
   */
  setDynamicSubscriber(
    subscribe: ((topic: string) => () => void) | undefined,
  ): void {
    this.dynamicSubscriber = subscribe;
    if (subscribe !== undefined) return;
    for (const entry of this.subjectSubscriptions.values()) entry.release();
    this.subjectSubscriptions.clear();
  }

  /**
   * Per-`FrameToken` memoization cache, gives frame coherence: the same
   * `(token, topic)` read always returns the same result for that token's
   * lifetime. Keyed by token object identity via a `WeakMap` so it never
   * needs manual cleanup, once a token is no longer referenced anywhere
   * (including as `currentToken`), its cache entry is collected too. The
   * first `sample(topic, token)` read for a given `(token, topic)` pair is
   * authoritative for that token's whole lifetime; a mid-frame `ingest`
   * cannot flip it. Also the seam published processors reuse instead of
   * building their own per-frame cache.
   */
  private readonly frameCache = new WeakMap<FrameToken, Map<string, unknown>>();

  /**
   * What each published processor answered last, and the point served for each of
   * its field subtopics. A frame whose `compute` comes out structurally equal
   * hands back these same objects, so a reader comparing by reference sees a
   * change only when the record really moved. Keyed by definition, so a
   * channel re-registered under the same topic starts clean.
   */
  private readonly publishedCarry = new WeakMap<
    AnyProcessorDefinition,
    { value: unknown; points: Map<string, TimelinePoint<unknown>> }
  >();

  /**
   * Each raw field subtopic's point, per parent point, so a field read of a
   * record that did not change hands back the same object on every frame.
   * Weak, so a parent that leaves the buffer takes its fields with it.
   */
  private readonly rawFieldPoints = new WeakMap<
    TimelinePoint<unknown>,
    Map<string, TimelinePoint<unknown>>
  >();

  /**
   * Last `Reading` per topic, with the inputs it was built from, so a reading's
   * identity tracks its data rather than the frame it was read in. Deliberately
   * not the frame cache, which is keyed on a token that changes every ingest
   * tick: see `sampleReading` for why that distinction is load-bearing.
   */
  /**
   * One judgement per plotted topic per later sample of a gap, with everything
   * it was judged from. Weak, so a sample that leaves the buffer takes its
   * judgements with it.
   */
  /** Names this store's spans apart from another store's, where the runs flown across them are held. */
  private readonly spanRunScope = ++spanRunScopes;
  private readonly gapModels = new WeakMap<
    TimelinePoint<unknown>,
    Map<string, { readonly key: string; readonly answer: GapModel | undefined }>
  >();
  private readonly readings = new Map<
    string,
    {
      point: TimelinePoint<unknown> | undefined;
      status: StreamStatusValue;
      epoch: number;
      /** The instants the reading was built for. Only a reckoning depends on them. */
      reckonUt: number;
      receivedUt: number;
      /** Whether the topic was known unowned. Flips the arm with no other input changing. */
      unowned: boolean;
      /** Whether the topic was held by silence. A leap of the clock turns it with no other input changing. */
      silent: boolean;
      /**
       * The decline that was on the reading, flattened to a comparable string.
       * Its own input, because it is a function of other topics' data.
       */
      declineKey: string | undefined;
      /** The bands the mode worked out for the Topic, flattened to a comparable string. */
      bandsKey: string | undefined;
      /** The live run the reading was built against. */
      liveRun: number;
      reading: TopicReading<unknown>;
    }
  >();

  /**
   * Topics the mod answered a subscribe for with nothing, so nothing will ever
   * publish them. Fed by `TelemetryClient`, which owns the ack tracker that
   * decides it; the store only remembers the verdict and folds it into the arm.
   *
   * A `Set` of the exceptional case rather than a status per topic, because the
   * overwhelming majority of topics are owned and saying so costs nothing.
   */
  private readonly unownedTopics = new Set<string>();

  /**
   * The topics whose input rules are being settled right now, so a cycle among
   * models cannot recurse forever.
   *
   * Enforcing the rules means asking each declared input's own model how far it
   * reaches and how well it knows its answer, which is another registered model
   * with its own declared inputs. Nothing forbids two owners registering models
   * that name each other's topics, and a cycle would otherwise be a stack
   * overflow on a frame rather than a decline. A topic already on this set is
   * skipped: a model cannot bound itself, and the model that started the walk is
   * the one whose answer is being judged.
   */
  private readonly enforcingInputRules = new Set<string>();

  private readonly clockLeaps = new ClockLeaps();
  /** The UT the newest sample on each topic arrived at, on this timeline. */
  private readonly newestArrivalUt = new Map<string, number>();
  /** Missed-keyframe-heartbeat tracker backing `sampleStatus`'s client-inferred `"held"`. */
  readonly heartbeats: HeartbeatTracker;

  /**
   * Whole-transport connectivity, fed by `setTransportConnected`/
   * `attachTransport` (the "transport-down short-circuit": see
   * `sampleRawStatus`). Defaults to `true` (connected) so a caller that never
   * wires this up sees today's pure per-topic heartbeat inference unchanged,
   * this is opt-in, so `TimelineStore` needs no direct `Transport`
   * reference by default.
   */
  private transportConnected = true;
  private readonly connectionListeners = new Set<() => void>();

  /**
   * What the game is doing, as the mod last said and as the operator is shown
   * it: a load is shown only once it has run `GAME_LOADING_ONSET_MS`, so a
   * scene change that takes no time at all changes nothing on screen. The
   * state the mod last said is `told`, and the one acted on is `shown`.
   */
  private gameShown: GameStatus = { state: "ready", scene: "" };
  private gameOnset: ReturnType<typeof setTimeout> | undefined;
  private bridgeGrace: ReturnType<typeof setTimeout> | undefined;
  private delayedAtLoadStart = false;
  private readonly gameListeners = new Set<() => void>();

  /**
   * The delay roles the mod stated on the newest `system.uplinks` delivered.
   * `undefined` before one arrives and when the newest carried none (a mod older
   * than contract 16.13), which leaves every lane on the generated core table.
   *
   * Captured at ingest rather than read off that topic's timeline, because a
   * role is a fact about the running mod rather than about a moment: a rewind
   * that empties the roster's timeline must not drop every Uplink channel back
   * into the delayed lane until the next keyframe.
   */
  private declaredRoles: DeclaredDelayRoles | undefined;

  /**
   * The craft the game has active, as a `meta.source`, captured at ingest. The
   * game's own statement of it (`ksp.activeVessel`) names the new craft the
   * moment of a switch; the `meta.source` of the newest `comms.delay` is the
   * fallback while that statement has not been heard, and for a linked craft it
   * can name the craft left behind for a whole signal delay after the switch.
   * Either way, after a switch every delayed reading in the timelines is still
   * about the old craft.
   */
  private activeCraftSource: string | undefined;

  /** Whether the game's statement of the active craft has been heard, which then outranks the delay report. */
  private activeCraftStated = false;
  /** When the game last named a craft other than the one before it as active on this timeline, or negative infinity before any change. */
  private activeCraftSinceUt = Number.NEGATIVE_INFINITY;
  /**
   * When the operator last switched to another craft on this timeline, or
   * negative infinity before any switch. Unlike `activeCraftSinceUt` it stays
   * put when a docking or an undocking gives the craft being flown another id.
   */
  private craftSwitchedAtUt = Number.NEGATIVE_INFINITY;
  /** Whether the newest statement of the active craft named one, rather than withdrawing it. */
  private activeCraftNamed = false;
  /** When the game began naming the craft it names now, or negative infinity before it named any on this timeline. */
  private activeCraftNamedAtUt = Number.NEGATIVE_INFINITY;
  /** The newest change of the active craft's id, until the game's list of other craft says whether it was a switch. */
  private unsettledCraftChange:
    | { from: string; to: string; ut: number; priorSwitchUt: number }
    | undefined;

  /** The sample kinds the mod stated on the newest `system.uplinks`, captured at ingest for the same reason the roles are. */
  private declaredKinds: DeclaredSampleKinds | undefined;

  constructor(
    readonly clock: ViewClock,
    private readonly options: TimelineStoreOptions = {},
  ) {
    this.currentToken = mintToken(clock, this.generation);
    this.heartbeats = new HeartbeatTracker(options.heartbeatOptions);
  }

  /**
   * Set whole-transport connectivity.
   * While `false`, `sampleStatus` short-circuits every topic that has
   * confirmed data to `"disconnected"` immediately, instead of letting each
   * one independently drift into `"held"` on its own heartbeat margin;
   * see `sampleRawStatus` for the full precedence against server-stamped
   * staleness and a confirmed `"absent"` tombstone, both of which still win
   * outright over this.
   */
  setTransportConnected(connected: boolean): void {
    if (this.transportConnected === connected) return;
    this.transportConnected = connected;
    for (const listener of this.connectionListeners) listener();
  }

  /**
   * Whether the stream to the mod is open, as the transport last said. True
   * until a transport says otherwise.
   */
  streamConnected(): boolean {
    return this.transportConnected;
  }

  /** Called whenever {@link streamConnected} changes. Returns an unsubscribe function. */
  subscribeStreamConnected(listener: () => void): () => void {
    this.connectionListeners.add(listener);
    return () => {
      this.connectionListeners.delete(listener);
    };
  }

  /**
   * Set what the game is doing, from the mod's `game-state` frame.
   *
   * A load takes effect after `GAME_LOADING_ONSET_MS`, and a second request
   * inside that window starts the count again. Everything else takes effect at
   * once: the end of a load, so a reading is never held a moment longer than
   * the game is loading, and the main menu, where there is no load to be brief.
   * A state this build does not know is read as `"ready"`.
   *
   * While shown as `"loading"` or `"no-game"`, every Topic that has a value
   * reads held with that grade, and one that never had a value stays pending.
   */
  setGameState(state: string, scene: string): void {
    if (this.gameOnset !== undefined) {
      clearTimeout(this.gameOnset);
      this.gameOnset = undefined;
    }
    if (this.bridgeGrace !== undefined) {
      clearTimeout(this.bridgeGrace);
      this.bridgeGrace = undefined;
    }
    if (state === "loading" && !this.loadRequested) {
      this.delayedAtLoadStart = hasSignalDelay(this.clock.delaySeconds());
    }
    this.loadRequested = state === "loading";
    this.loadScene = scene;
    if (!this.loadRequested) this.savePredatesCraft = undefined;
    this.gameRunning = state === "ready";
    if (!this.loadRequested) this.endBridgesAfterLoad();
    if (state === "loading") {
      this.gameOnset = setTimeout(() => {
        this.gameOnset = undefined;
        this.showGameStatus({ state: "loading", scene });
      }, GAME_LOADING_ONSET_MS);
      return;
    }
    this.showGameStatus({
      state: state === "no-game" ? "no-game" : "ready",
      scene,
    });
  }

  /**
   * Answer a `timeline-reset` the mod sent for `topic`. While a load is in
   * progress and kept history, the Topic's readings at or before
   * `keptThroughUt` stand, graded `"loading"`, until the load ends. A load that
   * kept none empties the Topic here. A reset with no load in progress leaves
   * the readings to the first sample of the new timeline.
   *
   * No frame is begun here: the change is read from the next frame its caller
   * begins.
   */
  noteTimelineReset(topic: string, keptThroughUt: number | undefined): void {
    const timeline = this.timelines.get(topic);
    if (!timeline) return;
    if (keptThroughUt === undefined) {
      timeline.retainThrough(undefined);
      return;
    }
    if (!this.loadRequested) return;
    /* Asked at the load's first reset, while the craft's own history is still whole. */
    this.savePredatesCraft ??= this.loadingFlightWithNoCraftAt(keptThroughUt);
    if (this.savePredatesCraft) {
      this.standOnShownReading(topic, timeline, keptThroughUt);
    } else {
      timeline.retainThrough(keptThroughUt);
    }
  }

  private loadScene = "";
  private savePredatesCraft: boolean | undefined;

  /*
   * A revert to launch goes back to a save written before the craft was in
   * flight, so the history kept through it is of the Space Center with no
   * active vessel, which says nothing about the flight being loaded.
   */
  private loadingFlightWithNoCraftAt(keptThroughUt: number): boolean {
    const craft = this.timelines.get(ACTIVE_VESSEL_TOPIC);
    if (this.loadScene !== "FLIGHT" || !craft?.latest()) return false;
    return (craft.at(keptThroughUt)?.payload ?? null) === null;
  }

  /**
   * Keep only the reading on screen, stamped early enough to be read at the
   * view time the load goes back to.
   */
  private standOnShownReading(
    topic: string,
    timeline: ClientTimeline,
    keptThroughUt: number,
  ): void {
    /* Never the newest reading, which with a delay may not have reached the screen yet. */
    const shown = timeline.at(this.clock.viewUt(this.laneForTopic(topic)));
    timeline.retainThrough(undefined);
    if (!shown) return;
    const delay = this.clock.delaySeconds() ?? 0;
    timeline.append({ ...shown, validAt: keptThroughUt - delay });
    timeline.retainThrough(keptThroughUt);
  }

  /*
   * With a delay the mod sends each Topic what its command centre had heard at
   * the save a tick after the load ends, so a Topic keeps its readings until its
   * first reading of the new timeline replaces them, or the grace runs out. With
   * no delay the loaded world's own first frame is the next thing sent and the
   * Topic blanks at once until it arrives.
   */
  private endBridgesAfterLoad(): void {
    /*
     * The delay is read again at the end of the load only as a second
     * opinion: the load empties the Topics the delay is learned from, so on a
     * first load it can read zero here while the screen was delayed before.
     */
    if (
      !this.delayedAtLoadStart &&
      !hasSignalDelay(this.clock.delaySeconds())
    ) {
      this.endBridges();
      return;
    }
    this.bridgeGrace = setTimeout(() => {
      this.bridgeGrace = undefined;
      this.endBridges();
    }, LOAD_BRIDGE_GRACE_MS);
  }

  /**
   * Empty every timeline still standing on readings from before a load that
   * kept history: the load is over, and the mod now holds each channel's first
   * frame back, so nothing from before it is shown.
   */
  private endBridges(): void {
    let ended = false;
    for (const timeline of this.timelines.values()) {
      if (!timeline.bridging) continue;
      timeline.retainThrough(undefined);
      ended = true;
    }
    if (ended) this.beginFrame();
  }

  /** What the game is doing as the operator is shown it. */
  gameStatus(): GameStatus {
    return this.gameShown;
  }

  /** Called whenever {@link gameStatus} changes. Returns an unsubscribe function. */
  subscribeGameStatus(listener: () => void): () => void {
    this.gameListeners.add(listener);
    return () => {
      this.gameListeners.delete(listener);
    };
  }

  private loadRequested = false;

  /** Whether the game last said it was running a scene: not loading one, and not at its main menu. */
  private gameRunning = false;
  private lastRunningUt: number | undefined;
  /** The delivery the clock's estimate stands on. */
  private clockedDelivery: { ut: number; epoch: number } | undefined;
  private resetFrom: { epoch: number; ut: number } | undefined;

  /**
   * The UT this screen was showing, in the epoch before the current one, if
   * the game was running a scene then. Undefined when no game was running
   * before the current epoch began, as on a screen that connected at the main
   * menu. Useful for saying how far a load moved the game from where the
   * operator last saw it. Used by the banner that announces a loaded game.
   */
  utBeforeReset(): number | undefined {
    return this.resetFrom?.epoch === this.clock.getEpoch()
      ? this.resetFrom.ut
      : undefined;
  }

  private showGameStatus(status: GameStatus): void {
    if (
      status.state === this.gameShown.state &&
      status.scene === this.gameShown.scene
    ) {
      return;
    }
    const readingsMove = status.state !== this.gameShown.state;
    this.gameShown = status;
    if (readingsMove) this.beginFrame();
    for (const listener of this.gameListeners) listener();
  }

  /**
   * Convenience wiring of `setTransportConnected` directly off a `Transport`
   * (or anything with the same `status`/`onStatusChange` shape, e.g. the one
   * `TelemetryClient` holds), seeds the current status immediately and
   * keeps it live via `onStatusChange`. Only `"connected"` counts as
   * connected; `"reconnecting"`/`"error"`/`"disconnected"` all collapse to
   * the same disconnected input: this layer only distinguishes "the
   * link is currently reliable" from "it isn't"; the finer `TransportStatus`
   * taxonomy is presentation detail this layer doesn't need. Returns an
   * unsubscribe function.
   */
  attachTransport(
    transport: Pick<Transport, "status" | "onStatusChange">,
  ): () => void {
    this.setTransportConnected(transport.status === "connected");
    return transport.onStatusChange((status) => {
      this.setTransportConnected(status === "connected");
    });
  }

  /** Whether `point` came from a craft's own node after a later delivery on the same timeline. */
  private trailsTheClock(point: TimelinePoint<unknown>): boolean {
    return isFromCraftNode(point) && this.isBehindTheClock(point);
  }

  private isBehindTheClock(point: TimelinePoint<unknown>): boolean {
    const clocked = this.clockedDelivery;
    return (
      clocked !== undefined &&
      clocked.epoch === point.epoch &&
      point.meta.deliveredAt < clocked.ut
    );
  }

  /**
   * Append a delivered sample for `topic` and feed its timing into the
   * shared `ViewClock`. Does not advance the frame, ingest and frame
   * advance are independent (many samples can arrive within one frame; the
   * frame only advances on `beginFrame()`).
   *
   * Store-level epoch guard (avoids "the client ghost", a stale point
   * surviving a reconnect/epoch bump):
   * the store, not any individual `ClientTimeline`, is the epoch
   * authority. A point tagged with an epoch lower than the shared clock's
   * current epoch is refused outright, even for a topic whose
   * `ClientTimeline` has never been touched (a freshly-created timeline
   * defaults to epoch 0, which would otherwise wrongly admit a pre-rewind
   * straggler as if it were live). If this ingest is the one that bumps the
   * clock's epoch, every other registered timeline is swept forward to the
   * new epoch immediately, so a topic that hasn't re-sampled since the
   * rewind goes cold right away instead of continuing to serve dead-epoch
   * points until it happens to receive its own next sample.
   */
  ingest<Payload>(
    topic: string,
    point: TimelinePoint<Payload>,
    options: { replayed?: boolean } = {},
  ): void {
    const priorEpoch = this.clock.getEpoch();
    if (point.epoch < priorEpoch) {
      // Stale-epoch straggler by the store's authoritative epoch, refused, not merely masked at read time.
      return;
    }

    if (point.epoch > priorEpoch) {
      // Rewind confirmed by THIS point: clear heartbeat history BEFORE
      // recording its own arrival below, so a pre-reset expectation can
      // never wrongly flag (or wrongly clear) a Held grade during the
      // resynchronizing period that follows. This point's own arrival still
      // counts as a fresh heartbeat for its topic once the clear has run.
      this.heartbeats.reset();
      this.clockLeaps.reset();
      this.newestArrivalUt.clear();
      /* A switch of craft happened on the timeline it was seen on, and a load can take the game back to before it. */
      this.activeCraftSinceUt = Number.NEGATIVE_INFINITY;
      this.craftSwitchedAtUt = Number.NEGATIVE_INFINITY;
      this.activeCraftNamedAtUt = Number.NEGATIVE_INFINITY;
      this.unsettledCraftChange = undefined;
      if (this.lastRunningUt !== undefined) {
        this.resetFrom = { epoch: point.epoch, ut: this.lastRunningUt };
        this.lastRunningUt = undefined;
      }
    }

    this.timelineFor<Payload>(topic).append(point);
    if (this.historySource) this.keepHeldWindow(topic);
    this.keepWithinWrittenMost();
    if (topic === DATA_RATES_TOPIC) {
      this.applyDataRates(point.payload as DataRateReport | null);
    }
    if (topic === ACTIVE_CRAFT_TOPIC && !this.activeCraftStated) {
      this.activeCraftSource =
        craftSourceOf(point.payload) ?? this.activeCraftSource;
    }
    if (topic === ACTIVE_VESSEL_TOPIC) {
      const id = statedVesselId(point.payload);
      if (id !== undefined) {
        const source = `${CRAFT_SOURCE_PREFIX}${id}`;
        if (!this.activeCraftNamed || source !== this.activeCraftSource) {
          this.activeCraftNamedAtUt = point.validAt;
        }
        if (this.activeCraftStated && source !== this.activeCraftSource) {
          this.activeCraftSinceUt = point.validAt;
          this.unsettledCraftChange =
            this.activeCraftNamed && this.activeCraftSource !== undefined
              ? {
                  from: this.activeCraftSource.slice(
                    CRAFT_SOURCE_PREFIX.length,
                  ),
                  to: id,
                  ut: point.validAt,
                  priorSwitchUt: this.craftSwitchedAtUt,
                }
              : undefined;
          this.craftSwitchedAtUt = point.validAt;
        }
        this.activeCraftSource = source;
        this.activeCraftStated = true;
      }
      this.activeCraftNamed = id !== undefined;
    }
    if (topic === ACTIVE_VESSEL_TOPIC || topic === SWITCHABLE_VESSELS_TOPIC) {
      this.settleCraftChange();
    }
    if (topic === UPLINK_ROSTER_TOPIC) {
      this.declaredRoles = readDeclaredDelayRoles(point.payload);
      this.lanes.clear();
      this.declaredKinds = readDeclaredSampleKinds(point.payload);
    }
    /*
     * A recorded sample can arrive after live ones delivered later than it, so
     * like a replayed one it never takes the clock back. Neither does one from a
     * craft's own node, which can be stated long after it was due. A game whose
     * UT really went back says so on the mod's own Topics too.
     */
    const ofThePast =
      options.replayed === true ||
      point.meta.staleness === Staleness.Recorded ||
      this.trailsTheClock(point);
    this.clock.observeSample(
      point.validAt,
      point.meta.deliveredAt,
      point.epoch,
      ofThePast,
    );
    if (!ofThePast) this.clockLeaps.noteDelivery(point.meta.deliveredAt);
    if (!ofThePast || !this.isBehindTheClock(point)) {
      this.clockedDelivery = { ut: point.meta.deliveredAt, epoch: point.epoch };
    }
    if (this.gameRunning && !options.replayed) {
      const ut = this.clock.utNowEstimate();
      if (Number.isFinite(ut)) this.lastRunningUt = ut;
    }
    if (hasSupersededFields(topic)) {
      this.timelineFor<Payload>(topic).supersedeBefore(
        this.clock.certaintyHorizonUt(),
        (payload) => supersededPayload(topic, payload),
      );
    }
    // Every live sample, keyframe or change-emission alike, confirms the link
    // is alive as of this arrival. A recorded one does not: it describes the
    // past, and can be delivered while the craft is still out of contact.
    // Deliberately keyed on `meta.deliveredAt`, never `point.validAt` (see
    // `HeartbeatTracker`'s doc comment for why).
    if (point.meta.staleness !== Staleness.Recorded) {
      this.heartbeats.noteArrival(topic, point.meta.deliveredAt);
      this.newestArrivalUt.set(
        topic,
        Math.max(
          point.meta.deliveredAt,
          this.newestArrivalUt.get(topic) ?? Number.NEGATIVE_INFINITY,
        ),
      );
      this.heartbeats.noteTransit(
        topic,
        point.meta.deliveredAt - point.validAt,
      );
      if (topic === WARP_TOPIC) {
        this.heartbeats.noteFloorGap(
          keyframeFloorGapOf(point.payload),
          point.validAt,
        );
        this.clockLeaps.noteWarp(warpRateOf(point.payload), point.validAt);
      }
    }

    const newEpoch = this.clock.getEpoch();
    if (newEpoch > priorEpoch) {
      for (const lagging of this.timelines.values()) {
        lagging.adoptEpoch(newEpoch);
      }
    }
  }

  /**
   * Make a reader's window of `topic` count as needed, for as long as the
   * returned release has not been called. A Topic at its point bound thins the
   * older points inside the longest held window instead of losing the window's
   * start. With a history source set, a Topic keeps only that window plus a
   * short floor, and older points are asked for from the source when a hold
   * needs them. Without one the store keeps every point its bound allows. Used by the series hook behind charts and sparklines.
   */
  holdWindow(topic: string, seconds: number): () => void {
    const hold = { seconds };
    const rawTopics = this.rawTopicsOf(topic);
    /*
     * A span the engine flies is flown from the craft as it stood when the span
     * opened, so what it is flown from is kept as far back as the Topic itself.
     */
    for (const raw of this.spanRunTopics(topic)) {
      if (!rawTopics.includes(raw)) rawTopics.push(raw);
    }
    for (const raw of rawTopics) {
      let holds = this.heldWindows.get(raw);
      if (!holds) {
        holds = new Set();
        this.heldWindows.set(raw, holds);
      }
      holds.add(hold);
    }
    if (this.historySource) {
      for (const raw of rawTopics) this.keepHeldWindow(raw);
    }
    return () => {
      for (const raw of rawTopics) {
        this.heldWindows.get(raw)?.delete(hold);
        if (this.historySource) this.keepHeldWindow(raw);
      }
    };
  }

  /**
   * Keep only the window readers hold, fetching older points from `source`
   * when a reader asks for more than is held. Useful on a screen that is not the
   * one holding the full run. Returns the function that puts the store back to
   * keeping everything its bound allows.
   */
  setHistorySource(source: HistorySource): () => void {
    this.historySource = source;
    for (const topic of this.timelines.keys()) this.keepHeldWindow(topic);
    return () => {
      if (this.historySource === source) this.historySource = undefined;
    };
  }

  /** How many points all Topics hold between them. */
  heldPointCount(): number {
    let total = 0;
    for (const timeline of this.timelines.values()) total += timeline.size;
    return total;
  }

  /** About how many characters the payloads of every Topic's points write as JSON between them. */
  heldWritten(): number {
    let total = 0;
    for (const timeline of this.timelines.values()) total += timeline.written;
    return total;
  }

  private keepWithinWrittenMost(): void {
    if (this.heldWritten() <= TIMELINE_STORE_WRITTEN_MOST) return;
    /*
     * The level every Topic is cut down to is the one that leaves the total at
     * the target: Topics below it keep everything, so only the largest lose
     * points, and they end level with each other.
     */
    const sizes = [...this.timelines.values()]
      .map((timeline) => timeline.written)
      .sort((a, b) => a - b);
    let left = TIMELINE_STORE_WRITTEN_MOST * (1 - WRITTEN_MOST_SLACK);
    let level = 0;
    for (let i = 0; i < sizes.length; i++) {
      const sharing = sizes.length - i;
      if (sizes[i] * sharing > left) {
        level = left / sharing;
        break;
      }
      left -= sizes[i];
    }
    for (const timeline of this.timelines.values()) {
      if (timeline.written > level) timeline.shedTo(level);
    }
  }

  private rawTopicsOf(topic: string): string[] {
    const out = new Set<string>();
    for (const wire of this.resolveSubscriptionTopics(topic)) {
      out.add(this.resolveRawFieldSubtopic(wire)?.rawTopic ?? wire);
    }
    return [...out];
  }

  /** The longest window any live hold names for `raw`, or zero. */
  private heldSeconds(raw: string): number {
    let need = 0;
    for (const hold of this.heldWindows.get(raw) ?? []) {
      need = Math.max(need, hold.seconds);
    }
    return need;
  }

  /** The earliest UT a window of `need` seconds reaches back to, with the short floor kept behind it. */
  private windowStartUt(latestUt: number, need: number): number {
    const viewUt = this.clock.viewUt("delayed");
    const anchor = Number.isFinite(viewUt)
      ? Math.min(latestUt, viewUt)
      : latestUt;
    return anchor - need - HELD_WINDOW_FLOOR_SECONDS;
  }

  /** Where a full timeline of `raw` has to thin rather than drop. Occurrences are never thinned: each is its own fact. */
  private heldWindowFloor(raw: string, latestUt: number): number | undefined {
    const need = this.heldSeconds(raw);
    if (need === 0 || this.tagsOf(raw).kind === "event") return undefined;
    return this.windowStartUt(latestUt, need);
  }

  private keepHeldWindow(raw: string): void {
    const timeline = this.timelines.get(raw);
    const latest = timeline?.latest();
    if (!timeline || !latest) return;
    const need = this.heldSeconds(raw);
    const fromUt = this.windowStartUt(latest.validAt, need);
    /*
     * A topic that follows the active craft keeps each craft's newest reading,
     * because a read walks back to the active craft's own: the game names a new
     * craft just after its reading arrives, and the view can lie behind that
     * reading until the delay to the craft is known.
     */
    timeline.trimBefore(
      fromUt,
      this.followsActiveCraft(raw) ? craftOfPoint : undefined,
    );
    if (need > 0) this.fetchHeldWindow(raw, timeline, fromUt);
  }

  private fetchHeldWindow(
    raw: string,
    timeline: ClientTimeline<unknown>,
    fromUt: number,
  ): void {
    const source = this.historySource;
    const earliest = timeline.earliest();
    if (!source || !earliest || earliest.validAt <= fromUt) return;
    const asked = this.askedFrom.get(raw);
    const epoch = timeline.epoch;
    const toUt = earliest.validAt;
    if (
      asked &&
      asked.epoch === epoch &&
      asked.fromUt <= fromUt &&
      asked.toUt >= toUt
    ) {
      return;
    }
    this.askedFrom.set(raw, { epoch, fromUt, toUt });
    source
      .request(raw, fromUt, toUt)
      .then((points) => {
        if (this.historySource !== source || timeline.epoch !== epoch) return;
        const held = new Set(
          timeline.range(fromUt, toUt).map((p) => `${p.validAt}:${p.meta.seq}`),
        );
        for (const point of points) {
          if (point.epoch !== epoch) continue;
          const key = `${point.validAt}:${point.meta.seq}`;
          if (held.has(key)) continue;
          held.add(key);
          timeline.append(point);
        }
      })
      .catch(() => {
        if (this.askedFrom.get(raw)?.fromUt === fromUt) {
          this.askedFrom.delete(raw);
        }
      });
  }

  /** The per-topic `ClientTimeline`, created on first access. */
  getTimeline<Payload>(topic: string): ClientTimeline<Payload> {
    return this.timelineFor<Payload>(topic);
  }

  /**
   * Publish a processor as a Topic on this store. From this point on,
   * `sample(def.topic, token)`, and every reactive read built on it,
   * transparently returns the processor's value for the frame instead of reading
   * a raw `ClientTimeline`, so a caller never needs to know whether a topic is
   * raw or computed. If `def.fields` is set, `"<topic>.<field>"` subtopics are
   * resolved too (`resolvePublishedTopic`).
   *
   * `id` and `owner` are optional for a processor that is not in the registry,
   * and `deps` may name a Topic no generated list knows. Publishing the same
   * `topic` twice replaces the previous definition, useful for hot-reload and
   * test setup, not a guarded no-op.
   */
  publishProcessor<Values extends readonly unknown[], Payload>(def: {
    id?: string;
    owner?: string;
    topic: string;
    fields?: boolean;
    deps: readonly (Dep | string)[];
    compute: (
      values: Values,
      frame: ProcessorFrame,
    ) => Payload | null | undefined;
  }): void {
    this.publishedRegistrations++;
    this.lanes.clear();
    this.frameReads = undefined;
    this.publishedProcessors.set(def.topic, {
      ...def,
      id: def.id ?? def.topic,
      owner: def.owner ?? CORE_RECKONER_OWNER,
      deps: def.deps as readonly Dep[],
      compute: def.compute as PublishedProcessorDefinition["compute"],
    });
  }

  /**
   * A number that changes whenever anything a read of history rests on changes:
   * a sample stored, evicted or rewound away on any Topic, or a model or
   * published processor registered. Useful for a reader that rebuilds a window of history on
   * every frame to skip the rebuild while the view time and this number both
   * stand still, since nothing it reads can have moved. Used by the series hook
   * behind charts and sparklines.
   */
  dataRevision(): number {
    let revision =
      this.droppedRevision +
      reckonerGeneration() +
      this.publishedRegistrations +
      (this.options.mode?.bandsVersion?.() ?? 0);
    for (const timeline of this.timelines.values()) {
      revision += timeline.revision;
    }
    return revision;
  }

  /**
   * Whether a processor is already published under `topic`. Lets a caller adding
   * processors after construction leave an existing one alone, so a topic keeps
   * the model it was built with rather than the model whichever import landed
   * last.
   */
  hasPublishedProcessor(topic: string): boolean {
    return this.publishedProcessors.has(topic);
  }

  /**
   * Mint a new frozen `FrameToken` from the clock's current `viewUt()` and
   * make it `currentFrame()`'s value. Call once per animation frame / read
   * cycle (e.g. from `clock.onFrame` or a widget's own rAF loop); never
   * once per read.
   */
  beginFrame(): FrameToken {
    this.generation++;
    this.releaseUntouchedSubjects();
    this.currentToken = mintToken(this.clock, this.generation);
    for (const listener of this.frameListeners) listener();
    return this.currentToken;
  }

  /**
   * Drop the dynamic subscription of any reckoner that did not reckon on the
   * previous frame.
   *
   * A mounted read samples every frame, so a live subject is touched every
   * frame and survives. One frame of grace rather than zero, because the sweep
   * runs before this frame's reads: judging on the frame just begun would
   * release every entry before anything had a chance to touch it.
   */
  private releaseUntouchedSubjects(): void {
    for (const [topic, entry] of this.subjectSubscriptions) {
      if (entry.generation >= this.generation - 1) continue;
      entry.release();
      this.subjectSubscriptions.delete(topic);
    }
  }

  /**
   * Hold up `subjectTopic` for `reckonerTopic`, replacing whatever that
   * reckoner was holding up before.
   *
   * Marked with the current generation on every call, including when the topic
   * is unchanged: the mark is what {@link releaseUntouchedSubjects} reads, so a
   * standing subject has to re-assert itself each frame to stay held.
   */
  private holdSubjectTopic(reckonerTopic: string, subjectTopic: string): void {
    const held = this.subjectSubscriptions.get(reckonerTopic);
    if (held?.topic === subjectTopic) {
      held.generation = this.generation;
      return;
    }
    held?.release();
    const subscribe =
      this.dynamicSubscriber ?? this.options.subscribeDynamicTopic;
    if (!subscribe) {
      this.subjectSubscriptions.delete(reckonerTopic);
      return;
    }
    this.subjectSubscriptions.set(reckonerTopic, {
      topic: subjectTopic,
      release: subscribe(subjectTopic),
      generation: this.generation,
    });
  }

  /** The token minted by the most recent `beginFrame()` call. What every reactive read uses; never recomputed per read. */
  currentFrame(): FrameToken {
    return this.currentToken;
  }

  /**
   * `topic`'s certainty in this frame: `"confirmed"` when the view time its
   * delay lane is read at sat at-or-before that lane's certainty horizon when
   * the token was minted, `"predicted"` past it.
   *
   * Per topic because a frame has two view times, a signal delay apart, and each
   * is judged against its own horizon: a true-now channel can have reported up
   * to the instant it is read at while a delayed one has not. Rides alongside a
   * value/status read for the same topic and frame, never inside either
   * (`sample()` for the value, `sampleStatus()` for staleness and absence, this
   * for certainty), and the three compose freely: a topic can be `"predicted"`
   * and `"resyncing"` at once, or `"confirmed"` and `"held"`. Mirrors
   * `sample()`/`sampleStatus()`'s stale-token fallback.
   */
  sampleCertainty(
    topic: string,
    token: FrameToken = this.currentToken,
  ): Certainty {
    const effectiveToken =
      token.generation === this.generation ? token : this.currentToken;
    return this.laneForTopic(topic) === "true-now"
      ? effectiveToken.trueNowCertainty
      : effectiveToken.certainty;
  }

  /** Passthrough to the shared clock's certainty horizon, the first-class SDK value (`sdk.view.certaintyHorizonUt()`). */
  certaintyHorizonUt(): number {
    return this.clock.certaintyHorizonUt();
  }

  /**
   * The raw wire topics that must actually be subscribed (via
   * `TelemetryClient.subscribe`) to keep `topic` resolvable, the
   * published-processor input ref-counting mechanism. A published processor's own
   * topic (or one of its `"<topic>.<field>"` subtopics) is never itself a
   * subscribable wire topic; no server channel produces it, so a caller
   * that naively subscribed to the derived topic name would never receive
   * any data and the channel would silently stay "not whole yet" forever.
   * This resolves `topic` down to the declared `inputs` it actually needs,
   * recursively (a published processor can depend on another one), de-duplicated, and defended against a malformed cyclical
   * declaration (an authoring bug, never expected in practice) via a
   * visited-set guard rather than an infinite loop.
   *
   * Identity (`[topic]`) for a topic that isn't derived at all, a genuinely
   * raw topic subscribes to itself, same as before this method existed.
   */
  resolveSubscriptionTopics(topic: string): string[] {
    const out = new Set<string>();
    this.collectSubscriptionTopics(topic, out, new Set());
    return [...out];
  }

  /**
   * The raw wire topics `topic`'s elected reckoner needs subscribed before it
   * will answer, on top of the ones {@link resolveSubscriptionTopics} already
   * names.
   *
   * A model declares its inputs and `registeredReckoning` refuses to run it
   * with one of them missing, which is the whole point of declaring them. But
   * nothing was holding those inputs up. A read subscribed the topic it was
   * reading and a published processor's deps, and a raw topic's reckoner deps
   * are neither, so a lone plot of `vessel.flight.altitudeAsl` declined with
   * `input-absent` for ever and drew no tail, while the same plot beside a
   * widget reading `vessel.orbit` drew one. Whether a model runs is not
   * supposed to be a fact about the rest of the dashboard.
   *
   * The ladder is `rawReckonedWalk`'s, deliberately: the topic's own
   * registration, else the record's where `topic` is a field of one. Read
   * through `getReckoner` rather than off any list here, so an Uplink-owned
   * model is served exactly as core's is.
   *
   * ## Depth is one, and that is not an oversight
   *
   * A dep is resolved by `registeredReckoning` with a bare `sample()`, which
   * consults no model, so a dep's own reckoner never runs for it and that
   * reckoner's deps are never read. Walking further would subscribe topics
   * nothing was going to ask for, and a dep that is itself reckonable is
   * exactly where such a walk could go round in a circle. Each dep still passes
   * through `resolveSubscriptionTopics`, so a derived dep expands to its raw
   * inputs under that method's own cycle guard.
   *
   * A `ProcessorHandle` dep names no wire topic and is skipped: a processor is
   * ref-count activated rather than subscribed (`ProcessorRuntime.activate`),
   * and subscribing its inputs without activating it leaves its value
   * `undefined` anyway. Nothing in the tree declares one on a reckoner today,
   * and the point layer has the same hole.
   */
  reckonerDepTopics(topic: string): string[] {
    const parsed = this.resolveRawFieldSubtopic(topic);
    const elected =
      getReckoner(topic) ?? (parsed ? getReckoner(parsed.rawTopic) : undefined);
    const out = new Set<string>(
      this.vesselInputTopics(parsed?.rawTopic ?? topic),
    );
    for (const dep of (elected?.definition.deps ?? []) as readonly Dep[]) {
      const depTopic = TimelineStore.depTopic(dep);
      if (depTopic === undefined) continue;
      for (const wireTopic of this.resolveSubscriptionTopics(depTopic)) {
        out.add(wireTopic);
      }
    }
    return [...out];
  }

  /**
   * The wire Topics a span of `topic` between two recorded samples is flown
   * from, or none where the prediction engine does not fly that Topic. A chart
   * holds these up beside its own read, so one drawn alone has its spans
   * flown exactly as one drawn beside a widget that reads the orbit. A point
   * read flies no span and holds none of them. Used by the series hook behind
   * charts and sparklines.
   */
  spanRunTopics(topic: string): string[] {
    if (!this.rawTopicsOf(topic).some((raw) => ENGINE_TOPICS.has(raw)))
      return [];
    const out = new Set<string>();
    for (const input of SPAN_RUN_TOPICS) {
      for (const raw of this.rawTopicsOf(input)) out.add(raw);
    }
    return [...out];
  }

  /**
   * The topics a read of the active craft's figures needs besides its own: the
   * game's statement of which craft is active, which tells a craft's own
   * samples from the previous craft's, for a figure that names no craft the
   * game's list of other craft, which tells a switch from a docking, and for
   * the orbit and identity the catalog and bodies they fall back to until the
   * craft's own arrive.
   */
  private vesselInputTopics(raw: string): string[] {
    if (this.resolvePublishedTopic(raw)) return [];
    if (this.laneForTopic(raw) === "true-now") return [];
    if (UNNAMED_CRAFT_TELEMETRY.has(raw)) {
      return [ACTIVE_VESSEL_TOPIC, SWITCHABLE_VESSELS_TOPIC];
    }
    return CATALOG_FALLBACK_TOPICS.includes(raw)
      ? [ACTIVE_VESSEL_TOPIC, ...CATALOG_FALLBACK_INPUTS]
      : [ACTIVE_VESSEL_TOPIC];
  }

  private collectSubscriptionTopics(
    topic: string,
    out: Set<string>,
    visiting: Set<string>,
  ): void {
    const resolved = this.resolvePublishedTopic(topic);
    if (!resolved) {
      // Raw record field-subtopic: the raw wire topic that must
      // actually be subscribed is the record itself (`"time.warp"`), never
      // the literal dotted field string (`"time.warp.warpRate"`): nothing
      // publishes to the latter. See `resolveRawFieldSubtopic`/`sample()`'s
      // matching branch.
      const rawField = this.resolveRawFieldSubtopic(topic);
      out.add(rawField ? rawField.rawTopic : topic);
      return;
    }
    const parentTopic = resolved.def.topic;
    if (visiting.has(parentTopic)) return; // cyclical declaration, break, don't loop forever
    visiting.add(parentTopic);
    for (const input of processorInputTopics(resolved.def)) {
      this.collectSubscriptionTopics(input, out, visiting);
    }
  }

  /**
   * True when `topic` names a `"<parent>.<field>"` subtopic whose parent
   * resolved to a whole, non-tombstoned computed record (the processor
   * genuinely ran) but `field` is not a key on the record it produced, a
   * structurally dead mapping (e.g. a stale migration-table entry pointing
   * at a field a `compute` never emits), as opposed to ordinary
   * "not whole yet" loading (parent has no point at all yet) or a confirmed
   * absence (parent tombstoned): both of which return `false` here, same as
   * a healthy field that just hasn't arrived.
   *
   * `sample()` alone can't make this distinction: `samplePublished`'s field
   * lookup collapses "unknown field name" and "not whole yet" onto the same
   * `undefined` return, deliberately (see its own doc comment). This is a
   * separate diagnostic read for a caller that needs to tell "still loading, keep waiting" apart
   * from "this can never resolve, fall back to another source"; never
   * folded into `sample()`'s own return value.
   *
   * This guard covers both derived
   * channel parents and raw record field-subtopics (`resolveRawFieldSubtopic`,
   * e.g. `"vessel.resources.resources.<name>.current"`). A raw fieldpath
   * that's wrong or has drifted would otherwise serve a permanent
   * `undefined` with no fallback (the FuelStatus-class
   * bug: `useTelemetry(vesselKey) ?? 0` turning a silent resolution
   * failure into an empty gauge). The second branch below applies the exact
   * same "whole-but-missing-field = unresolvable" check to a raw parent,
   * walking the full fieldpath (which may be 1+ segments, unlike the
   * single-segment published-processor case above) via the same walk
   * `sampleRawFieldSubtopic`/`sampleRange` use.
   */
  isUnresolvableField(
    topic: string,
    token: FrameToken = this.currentToken,
  ): boolean {
    const dot = topic.lastIndexOf(".");
    if (dot === -1) return false;
    const parentTopic = topic.slice(0, dot);
    const field = topic.slice(dot + 1);

    if (this.publishedProcessors.has(parentTopic)) {
      const parentPoint = this.sample<Record<string, unknown>>(
        parentTopic,
        token,
      );
      if (!parentPoint || parentPoint.payload === null) return false;
      return !(field in parentPoint.payload);
    }

    const rawField = this.resolveRawFieldSubtopic(topic);
    if (!rawField) return false;

    const parentPoint = this.sample<Record<string, unknown>>(
      rawField.rawTopic,
      token,
    );
    if (!parentPoint || parentPoint.payload === null) return false;

    let cursor: unknown = parentPoint.payload;
    for (const segment of rawField.fieldPath) {
      if (
        cursor === null ||
        typeof cursor !== "object" ||
        !(segment in (cursor as object))
      ) {
        return true; // whole parent, but this field path doesn't resolve
      }
      cursor = (cursor as Record<string, unknown>)[segment];
    }
    return false;
  }

  /**
   * `true` when `topic` names a registered published processor, its own topic
   * or one of its `"<topic>.<field>"` subtopics (`resolveDerivedTopic`).
   * `false` for a raw topic, including a raw record field-subtopic
   * (`resolveRawFieldSubtopic`, e.g. `"vessel.orbit.sma"`), that string
   * looks derived-shaped (it has dots) but resolves to a real wire record's
   * timeline, not a published processor. What `sampleRange`
   * consults to decide "there's a stored history to range over" (a raw
   * topic always has one, a published processor's never does, it's a per-frame
   * computed value, see `sampleRange`'s own doc) versus `isUnresolvableField`
   * above, which asks a narrower question (a specific field name on an
   * otherwise-whole derived record) for a different caller.
   */
  isProcessorTopic(topic: string): boolean {
    return this.resolvePublishedTopic(topic) !== undefined;
  }

  /**
   * Windowed range read for a raw topic (or raw record field-subtopic): the
   * backfill side of a historical series read, where `sample()` is the live
   * side. Mirrors `sample()`'s raw-topic / raw-field-subtopic resolution
   * (`resolveRawFieldSubtopic`, see `timeline-store-raw-fields.test.ts`) but
   * returns every buffered point in `[fromUt, toUt]` instead of one
   * hold-last read.
   *
   * Returns `undefined`, not an empty array, when `topic` resolves to a
   * registered published processor (`isProcessorTopic`): a computed value is
   * computed fresh per frame from whatever its inputs currently hold
   * (`samplePublished`), never stored as its own buffered history, so there is
   * structurally nothing to range over. This is the caller's "give up,
   * permanently, on this topic" signal: distinct from an empty array,
   * which means "genuinely nothing landed in the window yet" and may fill
   * in on a later read as more samples arrive.
   *
   * For a literal raw topic, returns the points of its `ClientTimeline.range`.
   * A topic that follows the active craft gives only the active craft's own
   * readings, and those that name no craft, as `sample()` does. A store that
   * holds a whole recorded flight gives every craft's.
   *
   * For a raw record field-subtopic, reads the parent raw topic's range and
   * extracts `fieldPath` from each point's payload: skipping (never
   * fabricating a value for) a tombstoned parent point or one whose payload
   * doesn't have the field, the same two "nothing to serve" cases
   * `sampleRawFieldSubtopic` treats identically for a single read.
   *
   * Bounded to the current epoch, exactly like `sample()`'s raw path, a
   * timeline still sitting on a lower epoch (hasn't re-sampled since a
   * rewind) reads as empty rather than serving dead-epoch history into a
   * live series.
   */
  sampleRange<Payload>(
    topic: string,
    fromUt: number,
    toUt: number,
  ): TimelinePoint<Payload>[] | undefined {
    if (this.resolvePublishedTopic(topic)) return undefined;

    const epoch = this.clock.getEpoch();
    const rawField = this.resolveRawFieldSubtopic(topic);
    if (!rawField) {
      const timeline = this.timelineFor<Payload>(topic);
      if (timeline.epoch < epoch && !timeline.bridging) return [];
      return this.activeCraftsOwnIn(topic, timeline, fromUt, toUt);
    }

    const parentTimeline = this.timelineFor<Record<string, unknown>>(
      rawField.rawTopic,
    );
    if (parentTimeline.epoch < epoch && !parentTimeline.bridging) return [];

    const out: TimelinePoint<Payload>[] = [];
    for (const point of this.activeCraftsOwnIn(
      rawField.rawTopic,
      parentTimeline,
      fromUt,
      toUt,
    )) {
      if (point.payload === null) continue; // tombstone, nothing to extract
      let cursor: unknown = point.payload;
      let resolved = true;
      for (const segment of rawField.fieldPath) {
        if (
          cursor === null ||
          typeof cursor !== "object" ||
          !(segment in (cursor as object))
        ) {
          resolved = false;
          break;
        }
        cursor = (cursor as Record<string, unknown>)[segment];
      }
      if (!resolved) continue; // unknown field on this point, nothing to serve
      out.push({
        validAt: point.validAt,
        payload: cursor as Payload,
        meta: point.meta,
        epoch: point.epoch,
      });
    }
    return out;
  }

  /**
   * Windowed series for a published processor: the counterpart to `sampleRange`
   * (which structurally can't serve one: nothing is ever stored for a computed
   * Topic). Useful for plotting one as a series, as a graph widget does.
   *
   * Runs `compute` again at every UT any of its input Topics actually changed at
   * within `[fromUt, toUt]` (a change-gated raw timeline only ever carries a point
   * when something changed, so this is exactly the set of instants the result
   * could have changed too), its deps resolved by hold-last lookup over each
   * input's own buffered range (queried from `-Infinity` through `toUt`, so an
   * input that last changed before `fromUt` still resolves correctly at the first
   * in-window instant; `ClientTimeline`'s own retention window bounds this, not an
   * unbounded scan). A processor dep is replayed at the same instant.
   *
   * No status is recorded for a past instant, so a `{ reading }` dep is handed in
   * as observed at its last sample, and as pending before its first.
   *
   * Returns `undefined` when `topic` doesn't resolve to a published processor at
   * all (mirrors `sampleRange`'s contract): callers are expected to gate on
   * `isProcessorTopic` first, same as `sampleRange`'s own callers gate the other
   * way.
   */
  sampleProcessorRange<Payload>(
    topic: string,
    fromUt: number,
    toUt: number,
  ): TimelinePoint<Payload>[] | undefined {
    const resolved = this.resolvePublishedTopic(topic);
    if (!resolved) return undefined;
    const { def, field } = resolved;

    const epoch = this.clock.getEpoch();

    const inputRanges = new Map<string, TimelinePoint<unknown>[]>();
    const changeUts = new Set<number>();
    for (const inputTopic of processorInputTopics(def)) {
      const points =
        this.sampleRange<unknown>(inputTopic, -Infinity, toUt) ?? [];
      inputRanges.set(inputTopic, points);
      for (const point of points) {
        if (point.validAt >= fromUt && point.validAt <= toUt) {
          changeUts.add(point.validAt);
        }
      }
    }

    const sortedUts = [...changeUts].sort((a, b) => a - b);
    const out: TimelinePoint<Payload>[] = [];

    for (const ut of sortedUts) {
      const point = (
        inputTopic: string,
      ): TimelinePoint<unknown> | undefined => {
        const points = inputRanges.get(inputTopic);
        if (!points || points.length === 0) return undefined;
        let last: TimelinePoint<unknown> | undefined;
        for (const candidate of points) {
          if (candidate.validAt <= ut) last = candidate;
          else break;
        }
        return last;
      };
      const source: ProcessorDepSource = {
        viewUt: ut,
        point,
        reading: (inputTopic) => {
          const at = point(inputTopic);
          return readingFrom(at, at ? "live" : "resyncing", {
            reckonUt: ut,
            receivedUt: ut,
          });
        },
        processor: (id) => this.runNestedProcessor(id, source),
        live: false,
      };

      const { computed: value } = this.runProcessor(def, source);
      if (value === undefined) continue; // not whole yet at this instant

      if (value !== null && field && !(field in (value as object))) continue; // unknown field name

      const resolvePayload = (): unknown => {
        if (value === null) return null; // confirmed absence
        if (field) return (value as Record<string, unknown>)[field];
        return value;
      };
      const payload = resolvePayload();

      out.push({
        validAt: ut,
        payload: payload as Payload,
        meta: processorMeta(ut, epoch),
        epoch,
      });
    }

    return out;
  }

  /**
   * The part of a series nobody measured: what the topic's own forward model
   * says the quantity did between the last observation and `toUt`.
   *
   * `sampleProcessorRange` above emits a point only where a declared input
   * changed, which is exactly right for history and is why a chart of a
   * modelled quantity simply stopped at the last thing that arrived. During a
   * blackout no input changes, so the trace ended and said nothing about
   * whether the value was knowable. This is the other half: it asks the topic's
   * model for instants that had no observation behind them, and stamps each one
   * with the basis the model claimed for it.
   *
   * The model is the one `sampleReading` consults: the one registered for the
   * topic, else a field read borrowing its record's. Core's models and an
   * author's are both read through `getReckoner`, so a chart cannot draw one and
   * silently drop the other.
   *
   * ## Deliberately not a `TimelinePoint`, and deliberately not merged in
   *
   * A reckoned instant is a presentation-time projection, so it must never be
   * reachable as an observation. Keeping it in its own return type and its own
   * method is what makes that structural rather than a convention: nothing
   * stores one, the mission-history replay reaches for `sampleProcessorRange` and
   * never this, and a recording exported later cannot contain one. The one
   * caller that wants both halves joins them at the boundary that draws them,
   * and says which indices came from here.
   *
   * ## The horizon is the model's, and it is asked at every instant
   *
   * There is no cutoff here and no window constant, for the same reason
   * `Reading` carries no horizon field: a model withdraws by declining, and the
   * absence of an answer is the statement of trust. The difference a series
   * makes is that the question gets asked once per instant instead of once per
   * frame, so a horizon inside the window is expressible at all. The walk stops
   * at the first instant the model declines: a model gets worse with
   * age and never better, so a decline is the end of the tail rather than a
   * hole in it.
   *
   * ## Only a continuous quantity gets a tail, and it keeps its unit
   *
   * A model that moves a flag, a mode name or a vector may be perfectly honest
   * at a point and still have nothing a line can say: joining two states of an
   * enum draws a slope through values that do not exist. So a tail is emitted
   * only for a finite `number` or a finite `Value`, which excludes booleans,
   * strings, vectors and whole records by construction. A numeric enum would
   * pass this test and is the one shape to keep out of a plotted key by hand.
   *
   * A `Value` comes back wrapped, because every `vessel.flight` field is one and
   * a bare-number test would draw nothing for a carried altitude on every frame
   * of a descent. The magnitude is taken once, where the series is
   * plotted, so nothing between the model and the chart holds a number that has
   * forgotten what it measures.
   *
   * Returns an empty array for a topic with no model, or nothing yet observed,
   * which are the same answer to the caller: there is no tail to draw.
   */
  sampleReckonedTail<Payload>(
    topic: string,
    fromUt: number,
    toUt: number,
  ): ReckonedSample<Payload>[] {
    const epoch = this.clock.getEpoch();
    return this.memoize(
      this.currentToken,
      `\0reckontail\0${topic}\0${fromUt}\0epoch\0${epoch}`,
      () => this.computeReckonedTail<Payload>(topic, fromUt, toUt),
    );
  }

  private computeReckonedTail<Payload>(
    topic: string,
    fromUt: number,
    toUt: number,
  ): ReckonedSample<Payload>[] {
    const walk = this.rawReckonedWalk(topic, fromUt, toUt);
    // Nothing observed, or the newest observation IS the view time: either way there is no interval for a model to have carried anything across.
    if (!walk || walk.lastObservedUt >= toUt) return [];

    const inWindow = [...new Set(walk.inWindowUts)]
      .filter((ut) => ut >= fromUt && ut <= toUt)
      .sort((a, b) => a - b);
    const step = reckonedTailStep(inWindow, walk.lastObservedUt, toUt);
    const out: ReckonedSample<Payload>[] = [];
    const sampleAt = (
      at: number,
    ): ReckonedSample<Payload> | "declined" | "undrawable" => {
      RECKONED_TAIL_BUDGET.record();
      const answer = walk.answerAt(at);
      if (!answer) return "declined";
      const drawable = plottableQuantity(answer.value);
      if (drawable === undefined) return "undrawable";
      const sample: ReckonedSample<Payload> = {
        atUt: at,
        value: drawable as Payload,
        basis: answer.basis,
      };
      /*
       * A malformed band is dropped and the instant still drawn. The value is
       * the model's answer either way, and refusing the point over a bad
       * interval would turn a shading bug into a hole in the trace. A band in
       * some OTHER unit than the value goes the same way: it is internally
       * coherent, so `bandIsWellFormed` has nothing to say about it, and what
       * makes it wrong is only visible against the quantity it claims to
       * describe. That comparison is possible at all because the ends stay
       * wrapped; while they were written out as bare magnitudes, a band in
       * seconds reached two numeric slots a chart reads as metres.
       *
       * The cast is the one `value` above already takes, and for the same
       * reason: this method is generic over a payload it reaches by runtime
       * path, so `Payload` is not resolved here, and the two checks on the condition
       * above are what establish the agreement `ReckonedBound<Payload>` states.
       */
      if (
        answer.band &&
        bandIsWellFormed(answer.band) &&
        bandDescribes(drawable, answer.band)
      ) {
        sample.bandLo = answer.band.lo as ReckonedBound<Payload>;
        sample.bandHi = answer.band.hi as ReckonedBound<Payload>;
        sample.bandKind = answer.band.kind;
      }
      return sample;
    };
    let reachedFrom = walk.lastObservedUt;
    for (let ut = walk.lastObservedUt + step; ; ut += step) {
      /*
       * The last stride lands on `toUt` exactly rather than short of it: the
       * right-hand end of the tail is the frame's own view time, and stopping a
       * fraction of a step early would leave a gap between the model and the
       * moment the whole frame is drawn for.
       */
      const at = ut >= toUt - step * 0.5 ? toUt : ut;
      const sample = sampleAt(at);
      if (sample === "undrawable") break;
      if (sample === "declined") {
        const edge = this.reckonedTailEdge(
          sampleAt,
          reachedFrom,
          at,
          out.length,
        );
        if (edge) out.push(edge);
        break;
      }
      out.push(sample);
      reachedFrom = at;
      if (at >= toUt) break;
    }
    return out;
  }

  /**
   * The last instant in `[good, declined)` the model still answers for, found
   * by bisection, so a tail whose stride overshoots the model's reach draws up
   * to the boundary and stops there instead of drawing nothing.
   *
   * `good` is a verified answer only once the walk has pushed a sample (`pushed`
   * above zero); before that it is the last observation, which is asked first
   * and ends the search when the model already declines there.
   *
   * A model's reach is taken as a single boundary: it answers up to some
   * instant and declines beyond it.
   */
  private reckonedTailEdge<Payload>(
    sampleAt: (
      at: number,
    ) => ReckonedSample<Payload> | "declined" | "undrawable",
    good: number,
    declined: number,
    pushed: number,
  ): ReckonedSample<Payload> | undefined {
    let lo = good;
    let edge: ReckonedSample<Payload> | undefined;
    if (pushed === 0) {
      const opening = sampleAt(lo);
      if (typeof opening === "string") return undefined;
    }
    let hi = declined;
    for (let i = 0; i < RECKONED_EDGE_BISECTIONS; i++) {
      const mid = (lo + hi) / 2;
      const answer = sampleAt(mid);
      if (typeof answer === "string") {
        hi = mid;
      } else {
        lo = mid;
        edge = answer;
      }
    }
    return edge;
  }

  /**
   * What the prediction engine says happened across the part of the gap
   * between two consecutive samples that no observation covers, or `undefined`
   * where nothing covers it and nothing claims to.
   *
   * ## Only the span the sampling missed is asked about
   *
   * `time.warp.observationQuantumUt` is how far apart the mod's samples of the
   * game were, read off the `time.warp` sample in force at the later point. A
   * gap wider than that is a quiet channel: the mod looked once a quantum and
   * found nothing worth sending. So the unobserved span is the last quantum of
   * the gap, or the whole gap where it is shorter, which at 1x is one second
   * and under high warp is one physics tick of thousands. A gap that opened
   * under warp and closed after it ended is read by the wider of the two
   * quanta. Under warp, a Topic the engine flies is asked about the whole gap,
   * because the quantum is only the least the samples can be apart.
   *
   * ## The span is flown from the craft as it stood when the span opened
   *
   * Each Topic the engine is flown from is read as it stood at the earlier
   * sample, and a pilot input not known then is taken as released. A span the
   * engine is still flying, or cannot fly for want of the craft as it was, is
   * not carried (`carried: false`), and neither is a field the run does not
   * predict. Where it is carried, `band` grows to what the run missed the
   * closing sample by.
   *
   * ## Where nothing claims the span
   *
   * `time.warp.sampleIntervalUt` is the spacing the mod samples at while warp is
   * not thinning it, the resolution every chart has always drawn its chords at.
   * A span no wider than that is left to the chart as it always was, and the
   * answer is `undefined`. A wider one the engine does not fly is `unclaimed`:
   * the sampling skipped the part beyond it, and nothing stands behind a chord
   * across it. Where the host states no such interval, nothing can tell the two
   * apart, and the answer stays `undefined`.
   *
   * ## Only a continuous value has a gap to carry
   *
   * A discrete value stands until the sample that changes it and an event has
   * no line between occurrences, so neither is drawn across the gap and
   * neither is asked about it. The kind is the field's own, so a continuous
   * value inside a discrete Topic is still bridged.
   */
  gapModel(
    topic: string,
    before: TimelinePoint<unknown>,
    after: TimelinePoint<unknown>,
  ): GapModel | undefined {
    if (this.tagsOf(topic).kind !== "continuous") return undefined;
    const gap = after.validAt - before.validAt;
    if (!(gap > 0)) return undefined;
    /* A pair this client thinned apart was sampled in between, so it is drawn as the chord it always was. */
    const closingRecord = this.timelineFor<unknown>(
      this.resolveRawFieldSubtopic(topic)?.rawTopic ?? topic,
    ).at(after.validAt);
    if (closingRecord && followsThinning(closingRecord)) return undefined;
    /* Asked once per pair of points a chart draws, so the warp in force is looked up and its record is never copied. */
    const warpRecord = this.timelineFor<{
      observationQuantumUt?: Quantityish | null;
      sampleIntervalUt?: Quantityish | null;
    }>("time.warp");
    const warpAt = (ut: number) =>
      warpRecord.epoch < this.clock.getEpoch()
        ? undefined
        : warpRecord.at(ut)?.payload;
    const warp = warpAt(after.validAt);
    const quantumOf = (payload: typeof warp) =>
      magnitudeOr(payload?.observationQuantumUt, Number.NaN);
    const closing = quantumOf(warp);
    if (!(closing > 0)) return undefined;
    /*
     * A gap that opened under warp and closed after it ended was sampled at
     * the spacing warp set, so the wider of the two spacings is the one it is
     * judged by.
     */
    const opening = quantumOf(warpAt(before.validAt));
    const quantum = opening > closing ? opening : closing;
    const sampleInterval = magnitudeOr(
      warp?.sampleIntervalUt,
      Number.POSITIVE_INFINITY,
    );

    const rawTopic = this.resolveRawFieldSubtopic(topic)?.rawTopic ?? topic;
    if (this.engineFlies(rawTopic)) {
      return this.engineGapModel(
        topic,
        before,
        after,
        quantum > sampleInterval ? gap : Math.min(gap, quantum),
        sampleInterval,
      );
    }
    /* A span the engine does not fly is not carried: wider than the game's own sampling it is a gap, and no wider it is the chord it always was. */
    return Math.min(gap, quantum) > sampleInterval ? UNCLAIMED : undefined;
  }

  /** Whether a span of `rawTopic` is read off a run the prediction engine flies across it. */
  private engineFlies(rawTopic: string): boolean {
    if (!ENGINE_TOPICS.has(rawTopic) || !spanFlyerSet()) return false;
    return getReckoner(rawTopic)?.owner === CORE_RECKONER_OWNER;
  }

  /**
   * The judgement on a span of a Topic the prediction engine flies: the run
   * flown across it from the readings that stood when it opened, read the way
   * the live run is read. A span no wider than the game's own sampling is left
   * to the chart. One the engine is still flying, or cannot fly for want of the
   * craft as it was then, is not carried, and neither is a field the run does
   * not predict.
   */
  private engineGapModel(
    topic: string,
    before: TimelinePoint<unknown>,
    after: TimelinePoint<unknown>,
    span: number,
    sampleInterval: number,
  ): GapModel | undefined {
    if (!(span > sampleInterval)) return undefined;
    const parsed = this.resolveRawFieldSubtopic(topic);
    const rawTopic = parsed?.rawTopic ?? topic;
    const fieldPath = parsed?.fieldPath ?? [];
    const token = this.currentToken;
    if (this.activeCraftAt(token, rawTopic).sinceUt > before.validAt)
      return UNCLAIMED;
    const records = parsed
      ? this.sampleRange<unknown>(rawTopic, before.validAt, after.validAt)
      : undefined;
    const opened = parsed
      ? records?.find((point) => point.validAt === before.validAt)
      : before;
    const closed = parsed
      ? records?.find((point) => point.validAt === after.validAt)
      : after;
    if (!opened || !closed || opened.payload === null) return undefined;
    const epoch = this.clock.getEpoch();
    const key = `${before.validAt}\0${after.validAt}\0${span}\0${epoch}\0${spanRunsVersion()}`;
    let byTopic = this.gapModels.get(closed);
    if (!byTopic) {
      byTopic = new Map();
      this.gapModels.set(closed, byTopic);
    }
    const cached = byTopic.get(topic);
    if (cached?.key === key) return cached.answer;

    const pathOnly = PATH_TOPICS.has(rawTopic);
    const ask = (): SpanAsk => {
      const readings: Record<string, TimelinePoint<unknown>> = {};
      for (const input of SPAN_RUN_TOPICS) {
        const point = this.sampleAsOf(input, before.validAt, token);
        if (point && point.payload !== null) readings[input] = point;
      }
      return {
        fromUt: before.validAt,
        toUt: after.validAt,
        readings,
        ...(pathOnly ? { pathOnly } : {}),
      };
    };
    /* A span is held by what is read off its run, since a run shared for the path starts from another span's stored amounts. */
    const run = spanRunFor(
      `${this.spanRunScope}\0${epoch}\0${before.validAt}\0${after.validAt}\0${pathOnly ? "path" : "all"}`,
      ask,
    );
    const answer = ((): GapModel => {
      if (run === "asking" || run === undefined || run.notKnown !== undefined)
        return { carried: false };
      const answerAt = (at: number) =>
        withSpanRun(run, () => {
          const reckoned = this.registeredReckoning<unknown>(
            rawTopic,
            token,
            opened,
            "held",
            at,
          );
          if (!reckoned || !("model" in reckoned)) return undefined;
          const model = reckoned.model as TopicModel<unknown>;
          const moved = model.modelled.find((entry) =>
            coversPath(entry.path, fieldPath),
          );
          if (!moved) return undefined;
          return {
            basis: moved.basis,
            value: walkFieldPath(model.reckon(at), fieldPath),
          };
        });
      const from = after.validAt - span;
      const inside = Array.from(
        { length: GAP_MODEL_SAMPLES },
        (_, k) => from + (span * (k + 1)) / (GAP_MODEL_SAMPLES + 1),
      );
      const opening = answerAt(from);
      const closing = answerAt(after.validAt);
      if (!opening || !closing) return { carried: false };
      const v: unknown[] = [];
      for (const at of inside) {
        const answered = answerAt(at);
        if (!answered) return { carried: false };
        v.push(answered.value);
      }
      /* What the run missed the closing sample by, which the band reaches at the span's end. */
      const predicted = closing.value;
      const read = walkFieldPath(closed.payload, fieldPath);
      /* The band is plotted beside the path's own figures, which are numbers in the value's unit. */
      const missed =
        isValue(predicted) &&
        isValue(read) &&
        read.unit === predicted.unit &&
        read.isFinite() &&
        predicted.isFinite()
          ? read.minus(predicted).abs().magnitude
          : undefined;
      const period = periodOf(run.stateAt(from));
      if (period !== undefined && span > period) {
        const count = Math.min(
          Math.ceil(span / period) * GAP_MODEL_SAMPLES,
          SWING_SAMPLES_MOST,
        );
        let lo: Value | number | undefined;
        let hi: Value | number | undefined;
        for (let k = 0; k <= count; k++) {
          const answered = answerAt(from + (span * k) / count)?.value;
          if (!isOrderable(answered)) return { carried: false };
          if (lo === undefined || compareAnswers(answered, lo) < 0)
            lo = answered;
          if (hi === undefined || compareAnswers(answered, hi) > 0)
            hi = answered;
        }
        if (lo !== undefined && hi !== undefined)
          return {
            carried: true,
            basis: opening.basis,
            t: inside,
            v,
            swing: { lo, hi },
          };
      }
      return {
        carried: true,
        basis: opening.basis,
        t: inside,
        v,
        ...(missed === undefined
          ? {}
          : { band: inside.map((at) => (missed * (at - from)) / span) }),
      };
    })();
    byTopic.set(topic, { key, answer });
    return answer;
  }

  /**
   * A raw topic's tail, off the model an Uplink registered for it.
   *
   * The same ladder `sampleReading` walks: a whole-topic reckoner, or a field
   * read borrowing its record's model. Wired because a registration seam that reaches the point
   * layer and stops there is a half-built extension point, and an author whose
   * model draws a propagated marker on the map but leaves a plot of the same
   * quantity ending mid-window has nothing to tell them that is by design.
   *
   * The model is re-asked at every instant rather than resolved once and pulled
   * repeatedly, which is the only way its horizon is expressible at all:
   * `TopicModel` has no failure return by design, so a model withdraws by not
   * being offered, and offering is what the reckoner call is.
   *
   * Root coverage is required for the same reason `readingFrom` requires it: a
   * model that moves one field of forty-seven has not answered for the value
   * this read asked about. For a field subtopic `fieldScopedReckoner` has
   * already narrowed, and the root it claims is the narrowed value's.
   */
  private rawReckonedWalk(
    topic: string,
    fromUt: number,
    toUt: number,
  ): ReckonedWalk | undefined {
    const token = this.currentToken;
    const reckoner =
      this.registeredReckonerFn<unknown>(topic, token) ??
      this.fieldScopedReckoner<unknown>(topic, token);
    if (!reckoner) return undefined;
    const point = this.sample<unknown>(topic, token);
    if (!point || point.payload === null) return undefined;
    const status = this.sampleStatus(topic, token);
    /*
     * The three statuses that are not a missed update. A tail FILLS a silence,
     * and there is no silence in any of them, so there is nothing to draw.
     *
     * This deliberately no longer matches `readingFrom`, which does consult a
     * reckoner on a live reading: a POINT reading asks "is this quantity
     * forward-modelled", which a conic answers yes to whether or not the last
     * packet was late, while a tail asks "what happened during the gap", which
     * has no answer when there was no gap. The two questions diverged when
     * reckonability came off the staleness discriminant, and the divergence is
     * the correct outcome rather than an oversight.
     */
    if (status === "live" || status === "resyncing" || status === "absent") {
      return undefined;
    }
    const observed = this.sampleRange<unknown>(topic, fromUt, toUt) ?? [];
    return {
      lastObservedUt: point.validAt,
      inWindowUts: observed.map((p) => p.validAt),
      answerAt: (at) => {
        const model = reckoner(point, status, at);
        const root = model?.modelled.find((entry) => entry.path === "");
        if (!model || !root) return undefined;
        return {
          value: model.reckon(at),
          basis: root.basis,
          band: model.bandAt?.(at)?.[""],
        };
      },
    };
  }

  /**
   * Imperative tier: read `topic` at a frame token's frozen `viewUt`
   * (defaults to `currentFrame()`: there is no per-read "now").
   *
   * Three behaviours combine here:
   * - **Stale-token fallback**: a `token` from a superseded frame (its
   *   `generation` doesn't match the store's current one, e.g. a caller
   *   cached a token across a `beginFrame()` boundary) is not honored;
   *   the read is routed to `currentFrame()` instead.
   * - **Store-level epoch guard**: if `topic`'s timeline is
   *   still sitting on an epoch lower than the shared clock's, it's treated
   *   as cold (`undefined`) rather than serving its dead-epoch data, this
   *   is what actually closes the cross-topic ghost even in the split
   *   second before `ingest`'s proactive sweep has touched it, and for a
   *   timeline that gets lazily created (via `timelineFor`) after a rewind.
   * - **Frame-coherent memoization**: the first read of a given
   *   `(topic, token)` pair is authoritative for that token's whole
   *   lifetime, so a mid-frame `ingest` can't flip the answer mid-read-cycle
   *   (tearing): the change only surfaces once a new `beginFrame()` mints a
   *   new token. **Except across an epoch bump**:
   *   the memo key folds in `clock.getEpoch()`, same as the published-processor
   *   path below, so a mid-token quickload rewind is a cache miss rather
   *   than a replayed pre-bump ghost: including to a published processor's
   *   dep reading this same topic through this same token.
   */
  sample<Payload>(
    topic: string,
    token: FrameToken = this.currentToken,
  ): TimelinePoint<Payload> | undefined {
    return this.sampleInLane<Payload>(topic, token, undefined);
  }

  /**
   * {@link sample}, with the delay lane pinned rather than taken from the
   * topic's own declaration.
   *
   * Only a published processor pins one, and only to its own lane: a processor whose
   * inputs are a mix reads all of them delayed, so its output is never stamped
   * more current than its most delayed input and never blends two instants a
   * signal delay apart into one value. See {@link evaluateProcessor}.
   */
  private sampleInLane<Payload>(
    topic: string,
    token: FrameToken,
    laneOverride: DelayLane | undefined,
    modelled = false,
  ): TimelinePoint<Payload> | undefined {
    const raw = this.sampleInLaneUnfiltered<Payload>(
      topic,
      token,
      laneOverride,
    );
    const own =
      raw &&
      !this.isReportedByOtherVessel(topic, raw, token) &&
      !this.predatesCraftSwitch(topic, raw, token)
        ? raw
        : undefined;
    if (own && own.payload !== null) return own;
    return (this.catalogFallback<Payload>(topic, token, modelled) ?? own) as
      | TimelinePoint<Payload>
      | undefined;
  }

  /**
   * Whether the point a reading of `topic` is built from is the active craft's
   * catalog entry carried forward, rather than a sample the craft sent. A
   * consumer that acts on an orbit it was sent, such as a burn planner, asks
   * this and declines while it holds.
   */
  isCatalogFallback(
    topic: string,
    token: FrameToken = this.currentToken,
  ): boolean {
    const point = this.sampleInLane<unknown>(topic, token, undefined, true);
    return point !== undefined && this.catalogFallbackPoints.has(point);
  }

  /**
   * Whether the newest reading `topic` holds is one the active craft sent: it
   * names that craft and is not a withdrawal. It looks at what has arrived
   * here, not at what the view shows, so it answers true while the craft's
   * reading is held back by a delay not yet known. Useful for telling the
   * operator the craft's data is on its way when it is not on screen yet. Used
   * by the alarm host service.
   */
  hasArrivedFromActiveCraft(topic: string): boolean {
    this.noteRead(topic);
    const timeline = this.timelines.get(topic);
    if (!timeline) return false;
    if (timeline.epoch < this.clock.getEpoch() && !timeline.bridging) {
      return false;
    }
    const active = this.activeVesselId(this.currentToken);
    if (active === undefined) return false;
    const own = `${CRAFT_SOURCE_PREFIX}${active}`.toLowerCase();
    // Each craft's readings arrive after its own delay, so a nearer craft's can be newer than the active craft's own.
    const newestOwn = timeline.lastMatchingAt(
      Number.POSITIVE_INFINITY,
      (point) => payloadMetaSource(point.payload)?.toLowerCase() === own,
    );
    return newestOwn !== undefined && newestOwn.payload !== null;
  }

  /** The game's statement of which craft is active, or `undefined` while it names none. */
  private activeVesselId(token: FrameToken): string | undefined {
    const active = this.sample("ksp.activeVessel", token)?.payload;
    const id =
      typeof active === "object" && active !== null && "vesselId" in active
        ? active.vesselId
        : undefined;
    return typeof id === "string" && id !== "" ? id : undefined;
  }

  /** Points built from the catalog, kept so the same inputs give the same point and a reading's identity holds between frames. */
  private readonly catalogFallbacks = new Map<
    string,
    { catalog: unknown; bodies: unknown; point: TimelinePoint<unknown> }
  >();
  private readonly catalogFallbackPoints = new WeakSet<object>();

  /**
   * The craft the game names as active, as the command centre's catalog has it,
   * for a craft whose own `vessel.identity` or `vessel.orbit` has not arrived.
   * The orbit is offered only to a reading, which models it forward and marks
   * it so; the identity is a held fact and is offered to any read. Nothing
   * crosses that the centre does not already hold under its own delay.
   */
  private catalogFallback<Payload>(
    topic: string,
    token: FrameToken,
    modelled: boolean,
  ): TimelinePoint<Payload> | undefined {
    if (!CATALOG_FALLBACK_TOPICS.includes(topic)) return undefined;
    if (topic === "vessel.orbit" && !modelled) return undefined;
    const id = this.activeVesselId(token);
    if (id === undefined) return undefined;
    const [catalogTopic, bodiesTopic] = CATALOG_FALLBACK_INPUTS;
    const catalog = this.sample<TrackingStationCatalog>(catalogTopic, token);
    const bodies = this.sample<SystemBodies>(bodiesTopic, token);
    const key = `${topic}\0${id}`;
    const held = this.catalogFallbacks.get(key);
    if (held && held.catalog === catalog && held.bodies === bodies) {
      return held.point as TimelinePoint<Payload>;
    }
    const point =
      topic === "vessel.orbit"
        ? catalogOrbitPoint(catalog, bodies, id)
        : catalogIdentityPoint(catalog, id);
    if (!point) {
      this.catalogFallbacks.delete(key);
      return undefined;
    }
    this.catalogFallbackPoints.add(point);
    this.catalogFallbacks.set(key, { catalog, bodies, point });
    return point as TimelinePoint<Payload>;
  }

  private sampleInLaneUnfiltered<Payload>(
    topic: string,
    token: FrameToken,
    laneOverride: DelayLane | undefined,
  ): TimelinePoint<Payload> | undefined {
    const effectiveToken =
      token.generation === this.generation ? token : this.currentToken;
    const lane = laneOverride ?? this.laneForTopic(topic);
    const viewUt = this.viewUtFor(effectiveToken, lane);

    const resolved = this.resolvePublishedTopic(topic);
    if (resolved) {
      // Outer memoize keyed by the EXACT requested topic (parent or a field
      // subtopic): this is what gives a re-read within the same frame back
      // the identical `TimelinePoint` object (referential stability for
      // React bail-out, mirroring the raw-topic path below), on top of the
      // inner memoize inside `evaluateProcessor` that keeps `compute` itself
      // running only once per frame regardless of how many field subtopics
      // of the same parent are read.
      //
      // The key folds in the CURRENT epoch, memos must die
      // by epoch: unlike the frame-coherent raw-topic path below (which
      // deliberately freezes for the token's whole lifetime), a derived
      // value must NOT survive a mid-frame epoch bump
      // (quickload rewind) for the rest of the frame. Folding epoch into the
      // key makes a post-bump read a fresh cache miss, so it falls through to
      // `samplePublished` and recomputes against the new epoch instead of
      // serving pre-reset output.
      const epoch = this.clock.getEpoch();
      return this.memoize(
        effectiveToken,
        `${topic}\0epoch\0${epoch}\0lane\0${lane}`,
        () => this.samplePublished<Payload>(resolved, effectiveToken, epoch),
      );
    }

    // Folds in the CURRENT epoch: exactly like the published-processor key above,
    // guarding against the same class of stale-epoch ghost. Without this, the
    // first read of a given (token, topic) pair is authoritative for the
    // token's whole lifetime (frame-coherence, intentional for an
    // ordinary mid-frame ingest): but a mid-frame EPOCH BUMP is not an
    // ordinary ingest: it's a quickload rewind that the store's cross-topic
    // sweep (`ingest`) already propagates to every `ClientTimeline`
    // immediately. An unkeyed cache would keep replaying the pre-bump
    // `TimelinePoint` object for the rest of the token's life, including to
    // any published processor's dep that reads this same topic through this
    // same token: defeating the epoch guard below and the sweep that just
    // ran. Folding epoch into the key makes a post-bump read a fresh cache
    // miss, so it falls through to the guard/`timeline.at` again instead.
    const epoch = this.clock.getEpoch();
    const literal = this.memoize(
      effectiveToken,
      `${topic}\0epoch\0${epoch}\0lane\0${lane}`,
      () => {
        const timeline = this.timelineFor<Payload>(topic);
        if (timeline.epoch < epoch && !timeline.bridging) return undefined;
        return this.activeCraftsOwnAt(topic, timeline, viewUt, effectiveToken);
      },
    );
    if (literal !== undefined) return literal;

    // Raw record field-subtopic fallback, which is what the retired flat key
    // vocabulary used to depend on and what a dotted read still uses:
    // `topic` is a `"<domain>.<channel>.<field...>"` string with no
    // registered-published-processor match: e.g. `"time.warp.warpRate"`. No
    // wire message is EVER published to that literal string; the real wire
    // topic is `"time.warp"`, a whole record `{ warpRate, warpRateIndex,
    // warpMode, paused }`. See `resolveRawFieldSubtopic`'s own doc for the
    // longest-known-topic rule that decides where the split falls.
    //
    // Deliberately tried SECOND, only once the literal read above came back
    // `undefined`: never first. A topic string that genuinely IS a raw
    // topic in its own right, even a 3+-segment one (`use-timeline-stream
    // .test.tsx` ingests straight into `"vessel.flight.altitudeAsl"` as a
    // literal topic against a bare store), must keep reading its own literal
    // timeline; shadowing it unconditionally with the field-split
    // interpretation would silently stop that from ever resolving.
    const rawField = this.resolveRawFieldSubtopic(topic);
    if (!rawField) return literal;
    return this.memoize(
      effectiveToken,
      `\0rawfield\0${topic}\0epoch\0${epoch}\0lane\0${lane}`,
      () =>
        this.sampleRawFieldSubtopic<Payload>(
          rawField,
          effectiveToken,
          laneOverride,
        ),
    );
  }

  /**
   * The point an active-vessel topic shows at `ut`: the active craft's own
   * newest reading. After a switch the timeline holds readings of both craft,
   * each reaching the screen after its own craft's delay, so a nearer craft's
   * newer readings can lie past the active craft's; those are passed over, and
   * a topic with no reading of the active craft yet shows none.
   *
   * While no craft was flown, as at a wreck, the topic was withdrawn. The craft
   * flown next kept reporting into its own lane meanwhile, so a reading from
   * that lane is shown over the withdrawal, however much older it is.
   */
  private activeCraftsOwnAt<Payload>(
    topic: string,
    timeline: ClientTimeline<Payload>,
    ut: number,
    token: FrameToken,
  ): TimelinePoint<Payload> | undefined {
    const point = timeline.at(ut);
    if (point === undefined || !this.followsActiveCraft(topic)) {
      return point;
    }
    const active = this.activeCraftSourceAt(token);
    if (active === undefined) return point;
    const subject = craftOfPoint(point);
    if (subject === active) return point;
    const noCraftFlown = this.withdrawnWithNoCraftFlown(point);
    if (subject === undefined && !noCraftFlown) return point;
    const own = timeline.lastMatchingAt(
      ut,
      (candidate) => craftOfPoint(candidate) === active,
    );
    if (noCraftFlown && !(own && isFromCraftNode(own))) return point;
    return own;
  }

  /** Whether `point` is an active-vessel topic's withdrawal from before the game named the craft now active, made while it named none. */
  private withdrawnWithNoCraftFlown(point: TimelinePoint<unknown>): boolean {
    return (
      point.payload === null &&
      !isFromCraftNode(point) &&
      point.validAt < this.activeCraftNamedAtUt &&
      !this.holdsWholeFlight()
    );
  }

  /**
   * The points an active-vessel topic holds in `[fromUt, toUt]` that are the
   * active craft's own, by the rule `activeCraftsOwnAt` reads one point by. A
   * point that names no craft stays, but for a withdrawal the active craft's own
   * lane reported through. After a switch the mod sends the new
   * craft's past readings at the times they were taken, so they lie among those
   * of the craft flown at the time.
   */
  private activeCraftsOwnIn<Payload>(
    topic: string,
    timeline: ClientTimeline<Payload>,
    fromUt: number,
    toUt: number,
  ): TimelinePoint<Payload>[] {
    const points = timeline.range(fromUt, toUt);
    if (this.holdsWholeFlight() || !this.followsActiveCraft(topic)) {
      return points;
    }
    const active = this.activeCraftSourceAt(this.currentToken);
    if (active === undefined) return points;
    const reportedThrough = points.some(
      (point) => isFromCraftNode(point) && craftOfPoint(point) === active,
    );
    return points.filter((point) => {
      const subject = craftOfPoint(point);
      if (subject !== undefined) return subject === active;
      return !(reportedThrough && this.withdrawnWithNoCraftFlown(point));
    });
  }

  /** Whether this store is filled with a flight from end to end, which may have changed craft, so no one craft is the active one for all of it. */
  private holdsWholeFlight(): boolean {
    return (
      this.options.mode !== undefined ||
      this.options.timelineOptions?.maxPoints === Number.POSITIVE_INFINITY
    );
  }

  /** Whether `topic` describes whichever craft is active: core's `vessel.` domain, and every Topic the mod lists as following the active craft. */
  private followsActiveCraft(topic: string): boolean {
    return (
      topic.startsWith(ACTIVE_VESSEL_TOPIC_PREFIX) ||
      this.declaredRoles?.followsActiveCraft?.has(topic) === true
    );
  }

  /** The active craft as a payload's `meta.source` names it, lower-cased: from the game's own statement, else from the newest delay report. */
  private activeCraftSourceAt(token: FrameToken): string | undefined {
    // A store moved about on a whole flight names the craft active at the moment on screen, never the last one the flight had.
    if (this.options.mode !== undefined) {
      return this.activeCraftAt(
        token,
        ACTIVE_VESSEL_TOPIC_PREFIX,
      ).source?.toLowerCase();
    }
    const id = this.activeVesselId(token);
    const source =
      id !== undefined ? `${CRAFT_SOURCE_PREFIX}${id}` : this.activeCraftSource;
    return source?.toLowerCase();
  }

  /** The frozen view time `token` exposes for `lane`. Both are minted together, so which one a read takes is the only thing a lane decides. */
  private viewUtFor(token: FrameToken, lane: DelayLane): number {
    return lane === "true-now" ? token.trueNowViewUt : token.viewUt;
  }

  /**
   * Which lane `topic` is read in, for every shape of topic this store serves
   * rather than only the declared ones.
   *
   * A published processor takes the most conservative of its inputs
   * ({@link processorLane}). A raw field subtopic takes its parent record's lane,
   * because `time.warp.warpRate` is the same wire frame as `time.warp` and
   * reading the two at different instants would be the same record disagreeing
   * with itself. Anything else is its own declaration, and an undeclared
   * topic is delayed.
   */
  private laneForTopic(topic: string): DelayLane {
    const known = this.lanes.get(topic);
    if (known !== undefined) return known;
    const lane = this.resolveLane(topic);
    this.lanes.set(topic, lane);
    return lane;
  }

  private resolveLane(topic: string): DelayLane {
    const derived = this.resolvePublishedTopic(topic);
    if (derived) return processorLane(derived.def, this.declaredLane);
    /* The whole topic is asked first because a topic under a TrueNow dynamic
       namespace is its own wire topic, and the generic field split would
       otherwise cut it into a parent no prefix matches. A field subtopic of a
       static channel is never itself declared, so asking it first costs that
       read nothing. */
    if (this.declaredLane(topic) === "true-now") return "true-now";
    const rawField = this.resolveRawFieldSubtopic(topic);
    return rawField ? this.declaredLane(rawField.rawTopic) : "delayed";
  }

  /**
   * What the contracts say about the value a key names, a Topic or a Topic with a
   * field path (`vessel.propulsion.dryMass`, `comms.path.hops.0.strength`):
   * how it relates in time, whether it identifies its list entry, and the
   * models declared on it. A whole Topic answers for its channel and for every
   * model on it.
   */
  tagsOf(key: string): {
    /** The wire topic the key reads, which is the key itself for a whole Topic. */
    readonly topic: string;
    /** The field path inside that topic's payload, empty for a whole Topic. */
    readonly path: readonly string[];
    readonly kind: SampleKind;
    readonly entryKey: boolean;
    readonly reckonable: readonly OwnedReckonableValue[];
  } {
    /*
     * A chart asks once for every pair of points it draws, and the answer
     * only moves when a contract, a Topic or its units registers or the mod's
     * roster of kinds arrives, so it is kept until one of those does.
     */
    const registered = getRuntimeRegisteredTopicIds();
    const generation = contractTagsGeneration();
    if (
      this.tagsKeptFor?.registered !== registered ||
      this.tagsKeptFor.generation !== generation ||
      this.tagsKeptFor.kinds !== this.declaredKinds
    ) {
      this.tagsKept.clear();
      this.tagsKeptFor = { registered, generation, kinds: this.declaredKinds };
    }
    const kept = this.tagsKept.get(key);
    if (kept !== undefined) return kept;
    const worked = this.workOutTags(key);
    this.tagsKept.set(key, worked);
    return worked;
  }

  private workOutTags(key: string): ReturnType<TimelineStore["tagsOf"]> {
    // A Topic under a declared namespace is its own wire topic, so it is asked whole before any split into fields.
    const whole = channelKindOf(key, this.declaredKinds) !== undefined;
    const split = whole ? undefined : this.resolveRawFieldSubtopic(key);
    const topic = split?.rawTopic ?? key;
    const path = split?.fieldPath ?? [];
    const matches = (declared: string) => {
      const pattern = declared === "" ? [] : declared.split(".");
      return (
        pattern.length === path.length &&
        pattern.every((part, i) => part === "*" || part === path[i])
      );
    };
    const entryKey = [...(valueTagsOf(topic)?.paths ?? [])].some(
      ([declared, tags]) => tags.entryKey === true && matches(declared),
    );
    const rows = reckonableValuesOf(topic);
    return {
      topic,
      path,
      kind: sampleKindOf(topic, path, this.declaredKinds),
      entryKey,
      reckonable:
        path.length === 0 ? rows : rows.filter((row) => matches(row.field)),
    };
  }

  /** A whole declared topic's lane, by the roles the mod stated when it has stated any. */
  private readonly declaredLane = (topic: string): DelayLane =>
    delayLaneOf(topic, this.declaredRoles);

  /**
   * The parent record's model, scoped to one field subtopic.
   *
   * A model is per topic because physics needs siblings (Kepler wants eight
   * elements at once, dead reckoning a position and a velocity), and its
   * expression is per field because a payload is not one reckoning class:
   * `vessel.target` carries relative geometry that propagates beside identity
   * fields only a command changes beside metadata. Registration is therefore
   * keyed on the record, and a field read borrows the record's model and asks
   * whether it covers that path, which is the same parent-delegation
   * `sample()` and `sampleStatus()` already do for value and status.
   *
   * The model is handed the parent's point, not the narrowed field point: a
   * dead-reckoner given `{x, y, z}` alone cannot see the velocity it needs.
   * Only the result is narrowed.
   */
  private fieldScopedReckoner<Payload>(
    topic: string,
    token: FrameToken,
  ): ReckonerFor<Payload> | undefined {
    const parsed = this.resolveRawFieldSubtopic(topic);
    if (!parsed) return undefined;
    const parentReckoner = this.registeredReckonerFn<unknown>(
      parsed.rawTopic,
      token,
    );
    if (!parentReckoner) return undefined;
    return (_point, grade, reckonUt) => {
      const parentPoint = this.sample<unknown>(parsed.rawTopic, token);
      if (!parentPoint || parentPoint.payload === null) return undefined;
      const model = parentReckoner(
        parentPoint as TimelinePoint<unknown>,
        grade,
        reckonUt,
      );
      const covering = model?.modelled.find((entry) =>
        coversPath(entry.path, parsed.fieldPath),
      );
      if (!model || !covering) return undefined;
      return {
        // From this read's point of view the whole (narrowed) value is modelled, so the root is what it claims.
        modelled: [{ path: "", basis: covering.basis }],
        ...(model.gaps ? { gaps: model.gaps } : {}),
        reckon: (at) =>
          walkFieldPath(model.reckon(at), parsed.fieldPath) as Payload,
        /*
         * The band is looked up at the EXACT field path, never inherited from
         * a shorter one the way `covering` inherits a basis. A basis is a
         * property of the model and is true of every path it moves; a band is
         * two numbers in one quantity's unit, so a band on the payload root is
         * not this field's band and borrowing it would put a metre interval
         * around a speed.
         */
        bandAt: (at) => {
          const field = model.bandAt?.(at)?.[parsed.fieldPath.join(".")];
          return field ? { "": field } : undefined;
        },
      };
    };
  }

  /**
   * One step of a declared input's dotted path, or `undefined` when the payload
   * does not carry it. `null` counts as carried-and-absent, `false` and `0` do
   * not: `frameRotating` is a declared input whose whole job is to be `false`
   * most of the time.
   */
  private static walkPath(payload: unknown, path: string): unknown {
    let current = payload;
    for (const segment of path.split(".")) {
      if (current === null || typeof current !== "object") return undefined;
      current = (current as Record<string, unknown>)[segment];
    }
    return current;
  }

  /**
   * The decline for a declared input that did not arrive, named the way the
   * contract names it.
   *
   * A reckoner declares its inputs in `Dep` notation and the contract declares
   * them as `relativeVelocity` / `@vessel.orbit` / `@vessel.orbit#mu`. Where the
   * two name the same Topic the contract's spelling wins, so the string a widget
   * renders and the string the mark carries are the same string; a dep the
   * contract does not name falls back to the same `@topic` shape rather than to
   * a second convention.
   */
  private static absentInput(topic: string, dep: Dep): ReckoningDecline {
    return {
      reason: "input-absent",
      input: TimelineStore.inputSpelling(topic, dep),
    };
  }

  /**
   * How one declared dep is named to an operator: the contract's own spelling
   * where the contract names the same Topic, and the `@topic` shape otherwise.
   *
   * Shared by both declines that name an input, because a reader who is told
   * `@vessel.orbit` ran out and `@vessel.orbit` did not arrive should be reading
   * the same string for the same thing.
   */
  private static inputSpelling(topic: string, dep: Dep): string {
    if (typeof dep !== "string") {
      /*
       * A subject dep names no topic until a subject is in hand, and the two
       * callers that reach here (the absent-input and the horizon declines)
       * both run where one is not. The resolve loop names the RESOLVED topic
       * itself when it has one, so this is only the un-subjected spelling.
       */
      if (isSubjectDep(dep)) return "@<per-subject>";
      return "reading" in dep ? `@${dep.reading}` : dep.id;
    }
    const declared = reckonableValuesOf(topic)
      .flatMap((row) => row.inputs)
      .find((input) => input.topic === dep);
    return declared ? reckonableInputSpelling(declared) : `@${dep}`;
  }

  /**
   * The Topic a dep names, or `undefined` for a processor handle, which names
   * none, and for a subject dep, whose topic is not known until a reckon
   * resolves its subject.
   */
  private static depTopic(dep: Dep): string | undefined {
    if (typeof dep === "string") return dep;
    if (isSubjectDep(dep)) return undefined;
    return "reading" in dep ? dep.reading : undefined;
  }

  /**
   * One declared input, resolved for the frame the model is running for.
   *
   * The notation is a Processor's `Dep`, unchanged, because a reckoner's inputs
   * are the same kind of thing and a second spelling would be two vocabularies
   * to keep in step. The resolution differs in one place and deliberately: a
   * Topic id gives the `TimelinePoint`, not the bare payload a processor gets,
   * because a forward model withdraws on facts that live on the envelope
   * (`meta.quality` is what tells the conic the craft is under physics) and a
   * payload-only resolution would hide them behind an `undefined` the model
   * could not tell from an absent channel.
   */
  /**
   * The sample of `topic` that stood at `ut`: the last one at or before it. A
   * Topic whose values stand until restated, such as the bodies' table, and
   * that holds nothing that early gives its first sample, the only statement
   * of that fact the record has. `undefined` for a sample another craft
   * reported.
   */
  private sampleAsOf(
    topic: string,
    ut: number,
    token: FrameToken,
  ): TimelinePoint<unknown> | undefined {
    const timeline = this.timelineFor<unknown>(topic);
    if (timeline.epoch < this.clock.getEpoch() && !timeline.bridging) {
      return undefined;
    }
    const standing =
      sampleKindOf(topic, [], this.declaredKinds) !== "continuous";
    const point =
      timeline.at(ut) ??
      (standing
        ? timeline.range(Number.NEGATIVE_INFINITY, Number.POSITIVE_INFINITY)[0]
        : undefined);
    if (!point || this.isReportedByOtherVessel(topic, point, token)) {
      return undefined;
    }
    return point;
  }

  private resolveReckonerDep(dep: Dep, token: FrameToken): unknown {
    if (typeof dep === "string") return this.sample<unknown>(dep, token);
    if ("reading" in dep)
      return this.sampleReading<unknown>(dep.reading, token);
    /*
     * A subject dep is resolved by the second pass in `registeredReckoning`,
     * which is the only place the subject exists, so it never arrives here.
     * Narrowed rather than left to the fallthrough below: the compiler caught
     * that this function would otherwise have read `.id` off it and asked the
     * processor registry for `undefined`, which answers `undefined`, which is
     * spelled the same as an absent input.
     */
    if (isSubjectDep(dep)) return undefined;
    return processorRuntimeFor(this).value(dep.id);
  }

  /**
   * A registered model for `topic` with its inputs already resolved, the reason
   * nothing ran, or `undefined` when nobody has registered one.
   *
   * The three answers are distinct and the caller needs all three: a model to
   * offer, a refusal to render, or nothing at all, which is what lets the
   * remaining ladder rungs (a published processor's label, a field read borrowing
   * its record's model) still be tried.
   *
   * ## A declared input that did not arrive declines before the model runs
   *
   * That is the whole point of declaring them. A model that reached for whatever
   * it liked could not be told from one whose inputs never came: both answer
   * nothing, and a caller sees a silent absence on a value the contract promised
   * was carriable. So a `deps` entry resolving to nothing is a decline the store
   * builds, naming the input the way the contract spells it where the contract
   * names it at all, and the model is never asked a question it cannot answer.
   *
   * A `ReadingDep` never resolves to nothing (`sampleReading` always answers,
   * `pending` included), so declaring one is a way to say "hand me this Topic's
   * currency and let me judge it" rather than "refuse without it".
   *
   * ## The window is resolved before the deps, and it is the other refusal
   *
   * A `minSamples` the record cannot meet means the model has nothing to take a
   * trend from, so it is settled first and the deps are never read: there is no
   * point resolving four inputs for a model that is not going to run. It is the
   * only rejection the window has. `maxSamples` thins and the model runs, and a
   * window truncated at a gap simply arrives shorter, where the same floor
   * judges it.
   *
   * A dep that opted into a window resolving to no points is the same answer as
   * an un-windowed dep resolving to `undefined`, and gets the same decline: the
   * input the contract named did not arrive.
   */
  private registeredReckoning<Payload>(
    topic: string,
    token: FrameToken,
    point: TimelinePoint<Payload> | undefined,
    grade: HeldGrade | undefined,
    reckonUt: number,
  ):
    | { readonly owner: string; readonly model: TopicModel<Payload, unknown> }
    | { readonly declined: ReckoningDecline }
    | undefined {
    const elected = getReckoner(topic);
    if (!elected) return undefined;
    if (!point || point.payload === null) return undefined;
    // Registration refuses an Event channel core declares; one only the mod's roster names is caught here.
    if (channelKindOf(topic, this.declaredKinds) === "event") {
      return {
        declined: {
          reason: "model-inapplicable",
          note: "each sample is one occurrence at its own time, so there is nothing between two of them to carry forward",
        },
      };
    }
    const definition = elected.definition;

    const own = this.windowedHistory(topic, token, point, definition.window);
    const floor = definition.window?.minSamples ?? 1;
    if (own.points.length < floor) {
      return { declined: TimelineStore.tooLittleHistory(own, floor) };
    }

    /*
     * Two passes, because a subject dep's topic is a function of the others. The
     * fixed deps resolve first, positionally, and the subject selector is then
     * handed that array: `comms.delay` reads its relay's guid out of the
     * `comms.path` point sitting at index 0. Pre-sized rather than pushed so a
     * subject dep's own slot is filled in place and every fixed dep keeps the
     * index the model destructures it at.
     */
    const resolved: unknown[] = new Array(definition.deps.length);
    for (const [index, dep] of definition.deps.entries()) {
      if (isSubjectDep(dep)) continue;
      if (typeof dep === "string") {
        const depWindow = definition.depWindows?.[dep];
        if (depWindow) {
          const anchor = this.sample<unknown>(dep, token);
          const { points } = this.windowedHistory(
            dep,
            token,
            anchor,
            depWindow,
          );
          if (points.length === 0) {
            return { declined: TimelineStore.absentInput(topic, dep) };
          }
          resolved[index] = points;
          continue;
        }
      }
      const value = this.resolveReckonerDep(dep, token);
      if (value === undefined) {
        return { declined: TimelineStore.absentInput(topic, dep) };
      }
      resolved[index] = value;
    }
    for (const [index, dep] of definition.deps.entries()) {
      if (!isSubjectDep(dep)) continue;
      const subjectId = dep.subject(point, resolved);
      /*
       * NO SUBJECT IS NOT A MISSING INPUT, and conflating the two would break
       * the commonest case. A `comms.delay` route straight home has no relay,
       * so there is no vessel whose orbit is wanted and the model runs exactly
       * as it does today; declining here would refuse every direct route to fix
       * the relayed one. The dep resolves to `undefined`, which is what its
       * declared type already says it can be, and the model branches.
       */
      if (subjectId === undefined) {
        resolved[index] = undefined;
        continue;
      }
      const subjectTopic = dep.forSubject(subjectId);
      /*
       * Held BEFORE it is sampled, and deliberately not after: the first reckon
       * is the one that discovers the subject, so sampling first would decline
       * on a topic nobody had asked the wire for yet and only hold it up as a
       * consequence of that decline. Holding first means the decline below is
       * the honest "it has not arrived YET", and the next frame has it.
       */
      this.holdSubjectTopic(topic, subjectTopic);
      const value = this.sample<unknown>(subjectTopic, token);
      if (value === undefined) {
        return {
          declined: { reason: "input-absent", input: `@${subjectTopic}` },
        };
      }
      resolved[index] = value;
    }
    const viewUt = this.viewUtFor(token, this.laneForTopic(topic));
    const ask = () =>
      definition.reckon(point, resolved, {
        grade,
        reckonUt,
        viewUt,
        history: own.points,
        ...(this.catalogFallbackPoints.has(point) ? { fromCatalog: true } : {}),
      });
    const answer =
      this.options.mode === undefined ? ask() : withoutLiveRun(ask);
    if ("declined" in answer) return { declined: answer.declined };

    /*
     * The input rules are applied AFTER the model is chosen, because a
     * registration is not always one model: `vessel.flight` returns a conic
     * above the atmosphere interface and an integrator of the observed descent
     * rate below it, and only the model itself knows which sample is which.
     * Asking the rule first meant asking it of both at once, so an opt-out
     * true of one was necessarily taken for the other.
     *
     * `reckon` is documented as cheap ("it is asked whether a model exists and
     * what it covers"), and the deps are already resolved above, so running it
     * before the rules costs a selection rather than a solve.
     */
    const exempt = TimelineStore.exemptionsFor(definition, answer);
    const bounding = definition.deps.filter((dep) => {
      const depTopic = TimelineStore.depTopic(dep);
      return depTopic === undefined || exempt.horizon[depTopic] === undefined;
    });
    const outOfReach = this.inputPastItsHorizon(
      topic,
      bounding,
      token,
      reckonUt - viewUt,
    );
    if (outOfReach) return { declined: outOfReach };
    return {
      owner: elected.owner,
      model: this.bandFlooredByInputs(
        topic,
        answer,
        definition.deps.filter((dep) => {
          const depTopic = TimelineStore.depTopic(dep);
          return depTopic === undefined || exempt.band[depTopic] === undefined;
        }),
        token,
      ),
    };
  }

  /**
   * The opt-outs in force for the model this registration just returned:
   * whatever it declared registration-wide, plus whatever it declared for the
   * basis this particular model was produced on.
   *
   * A registration-wide opt-out still means every model it returns, which is
   * right where a registration really is one model. `perBasis` is what lets a
   * registration that returns two say which of them the reason is true of.
   */
  private static exemptionsFor(
    definition: AnyReckonerDefinition,
    model: TopicModel<unknown, unknown>,
  ): {
    horizon: Record<string, string | undefined>;
    band: Record<string, string | undefined>;
  } {
    const exempt = definition.exempt;
    if (!exempt) return { horizon: {}, band: {} };
    const basis = model.modelled[0]?.basis;
    const byBasis = basis === undefined ? undefined : exempt.perBasis?.[basis];
    /*
     * A registration-wide opt-out still means every input of every model this
     * registration returns, which is what it has always meant. The per-basis
     * form narrows it twice: to the models produced on one basis, and to the
     * inputs the reason is actually about.
     */
    const everyInput = (reason: string | undefined) =>
      reason === undefined
        ? {}
        : Object.fromEntries(
            definition.deps
              .map((dep) => TimelineStore.depTopic(dep))
              .filter((depTopic): depTopic is string => depTopic !== undefined)
              .map((depTopic) => [depTopic, reason]),
          );
    return {
      horizon: { ...everyInput(exempt.horizon), ...(byBasis?.horizon ?? {}) },
      band: { ...everyInput(exempt.band), ...(byBasis?.band ?? {}) },
    };
  }

  /**
   * The decline for a model whose declared input cannot itself be carried to
   * the instant asked about, or `undefined` when every input still reaches.
   *
   * `shift` is how far that instant sits from the frame's view time, zero for a
   * point read. A tail asks about every instant between the last observation
   * and the view time, and an input that runs out partway through ends the tail
   * there rather than refusing every instant of it.
   *
   * This is the horizon rule, and it is spelled as a withdrawal because a
   * horizon has no other spelling here: there is no horizon field on a
   * `TopicModel` to clamp, and `Reading`'s own doc is explicit that a model
   * withdraws by not being offered on the next frame. So the composition rule
   * "no further than the shortest of my inputs" becomes "not offered on a frame
   * where an input has run out", which is the same statement made in the
   * vocabulary the type already has.
   *
   * Only an input that has a model can have run out. An input nobody models is
   * held-last and makes no claim about how far it reaches, so declining on one
   * would refuse every model in the tree: `trackingStation.bodies` changes once a session
   * and is permanently held, and a hold-last is exactly the right reading of
   * it.
   *
   * Asked after the deps resolve, so an input that never arrived is reported as
   * absent rather than as out of reach. The two are different facts and the
   * absent one is the more basic.
   */
  private inputPastItsHorizon(
    topic: string,
    deps: readonly Dep[],
    token: FrameToken,
    shift: number,
  ): ReckoningDecline | undefined {
    return this.whileEnforcing(topic, () => {
      for (const dep of deps) {
        const depTopic = TimelineStore.depTopic(dep);
        if (depTopic === undefined) continue;
        const answer = this.inputReckoning(depTopic, token, shift);
        if (
          answer &&
          "declined" in answer &&
          answer.declined.reason === "beyond-horizon"
        ) {
          return {
            reason: "beyond-horizon",
            input: TimelineStore.inputSpelling(topic, dep),
            note: `${depTopic} cannot itself be carried this far, and nothing modelled from it reaches further than it does`,
          };
        }
      }
      return undefined;
    });
  }

  /**
   * Run `walk` with `topic` marked as under enforcement, and unmark it only if
   * this call is what marked it.
   *
   * The bookkeeping is here rather than inlined at both call sites because
   * getting it wrong is invisible: an inner call that unmarked a topic its
   * caller had marked would reopen the cycle the mark exists to close, and every
   * test would still pass right up to the frame two models named each other.
   */
  private whileEnforcing<Result>(topic: string, walk: () => Result): Result {
    const marked = !this.enforcingInputRules.has(topic);
    if (marked) this.enforcingInputRules.add(topic);
    try {
      return walk();
    } finally {
      if (marked) this.enforcingInputRules.delete(topic);
    }
  }

  /**
   * One declared input's own registered model for this frame, resolved exactly
   * as a read of that topic would resolve it.
   *
   * Resolved by topic rather than off the dep the model was handed, which is
   * the whole reason the rules apply without an author writing anything. Only a
   * `ReadingDep` resolves to a `Reading` carrying currency and bands, every
   * shipped reckoner declares bare Topic ids, and reading enforcement off the
   * handed dep would have made both rules opt-in through a spelling choice.
   *
   * At the input's own delay lane's view time, not the dependent's, moved by
   * `shift` seconds. The input's uncertainty is the uncertainty of the value
   * that actually fed the model, and that value is the one its own frame
   * carries.
   */
  private inputReckoning(
    depTopic: string,
    token: FrameToken,
    shift: number,
  ):
    | { readonly owner: string; readonly model: TopicModel<unknown, unknown> }
    | { readonly declined: ReckoningDecline }
    | undefined {
    if (this.enforcingInputRules.has(depTopic)) return undefined;
    if (!getReckoner(depTopic)) return undefined;
    const status = this.sampleStatus(depTopic, token);
    if (status === "resyncing" || status === "absent") return undefined;
    return this.whileEnforcing(depTopic, () =>
      this.registeredReckoning<unknown>(
        depTopic,
        token,
        this.sample<unknown>(depTopic, token),
        status === "live" ? undefined : (status as HeldGrade),
        this.viewUtFor(token, this.laneForTopic(depTopic)) + shift,
      ),
    );
  }

  /**
   * The model, with its bands held to what its inputs' own bands support.
   *
   * The band rule, and it wraps `bandAt` rather than running it, because a
   * reckoning is a pull: the store decides which arm to build without running
   * the model, and forcing every input's band on a frame nobody asked for one
   * would undo that. A model offering no band at all is handed back untouched,
   * which is the honest majority and costs nothing.
   *
   * Two claims are policed and neither needs to know the model's mathematics: a
   * `bound` over a `sigma1` input (a capped error derived from an uncapped one)
   * and a zero-width band over an input with width (exactness derived from
   * uncertainty). The first is downgraded, keeping the model's own numbers and
   * softening only what they claim; the second is dropped, because widening it
   * would mean inventing a width, and `ReckonedBands` already says a fabricated
   * band is worse than none. See {@link ReckonerInputRule} for why widths are
   * deliberately not compared.
   */
  private bandFlooredByInputs<Payload, Projection>(
    topic: string,
    model: TopicModel<Payload, Projection>,
    deps: readonly Dep[],
    token: FrameToken,
  ): TopicModel<Payload, Projection> {
    const inner = model.bandAt;
    if (!inner) return model;
    return {
      modelled: model.modelled,
      ...(model.gaps ? { gaps: model.gaps } : {}),
      reckon: (viewUt) => model.reckon(viewUt),
      bandAt: (viewUt) => {
        const own = inner.call(model, viewUt);
        if (!own) return own;
        const floor = this.inputBandFloor(topic, deps, token);
        if (!floor.softest && !floor.inexact) return own;
        const held: { [path: string]: UncertaintyBand | undefined } = {};
        for (const [path, band] of Object.entries(own)) {
          held[path] = band && TimelineStore.holdBand(band, floor);
        }
        return held;
      },
    };
  }

  /** One band held to the floor its model's inputs set, or dropped where it cannot be. */
  private static holdBand(
    band: UncertaintyBand,
    floor: { softest: boolean; inexact: boolean },
  ): UncertaintyBand | undefined {
    if (floor.inexact && band.lo.equals(band.hi)) return undefined;
    if (floor.softest && band.kind === "bound") {
      return { ...band, kind: "sigma1" };
    }
    return band;
  }

  /**
   * What the declared inputs' own bands warrant, across every input that offers
   * one: whether any is a `sigma1` and whether any has width.
   *
   * Memoised per frame because a plotted tail asks for a band at every instant
   * it draws, and the inputs' claims do not move between two instants of one
   * frame: the floor is a statement about the input readings, which are frozen
   * for the frame, not about the view time being asked for.
   *
   * Marked as under enforcement for the walk, like the horizon half, because
   * asking an input for its band runs that input's own floored model, which asks
   * its inputs. Two models naming each other's topics would otherwise bounce
   * between the two `bandAt` wrappers forever.
   */
  private inputBandFloor(
    topic: string,
    deps: readonly Dep[],
    token: FrameToken,
  ): { softest: boolean; inexact: boolean } {
    const topics = deps
      .map((dep) => TimelineStore.depTopic(dep))
      .filter((dep): dep is string => dep !== undefined);
    return this.memoize(
      token,
      `reckon-band-floor:${topic}\0${topics.join("\0")}`,
      () =>
        this.whileEnforcing(topic, () => {
          let softest = false;
          let inexact = false;
          for (const depTopic of topics) {
            const answer = this.inputReckoning(depTopic, token, 0);
            if (!answer || !("model" in answer)) continue;
            const at = this.viewUtFor(token, this.laneForTopic(depTopic));
            for (const band of Object.values(answer.model.bandAt?.(at) ?? {})) {
              if (!band) continue;
              if (band.kind === "sigma1") softest = true;
              if (!band.lo.equals(band.hi)) inexact = true;
            }
          }
          return { softest, inexact };
        }),
    );
  }

  /**
   * The decline the store raises on a reckoner's behalf when its own topic
   * carried fewer samples than the model said it needed.
   *
   * No `input`: the topic being read is not one of the model's declared inputs,
   * and naming it there would put a topic id where every other decline puts the
   * contract's spelling of a declared input. The note carries the numbers
   * instead, which is what an operator can act on.
   */
  private static tooLittleHistory(
    window: ResolvedWindow<unknown>,
    needed: number,
  ): ReckoningDecline {
    const because = window.truncatedAtBreak
      ? ", the rest of the window being on the far side of a break in the record"
      : "";
    return {
      reason: "insufficient-history",
      note: `the model needs ${needed} samples of its own topic and the window holds ${window.points.length}${because}`,
    };
  }

  /**
   * One topic's own record across a declared window, gap-truncated and thinned,
   * memoised for the frame.
   *
   * Anchored on `anchor`, the newest point at-or-before the frame's view time,
   * and not on the view time itself. A reckoner physically cannot see past its
   * confirmed edge, which is what makes reckoning honest, and a window measured
   * back from the view time would empty out during exactly the blackout a model
   * exists to carry a value across: the last minute of contact is the minute a
   * rate estimate wants.
   *
   * With no window declared the answer is `[anchor]`. The single point a
   * reckoner used to get is a one-sample window, so it is served by the same
   * path rather than by a branch that skips all of this.
   *
   * Memoised per `(topic, span, cap, token)` because the reckoned tail re-asks
   * the model at every instant it draws, and a range read per instant would put
   * the whole buffer through a filter dozens of times for one unchanging answer.
   */
  private windowedHistory<Payload>(
    topic: string,
    token: FrameToken,
    anchor: TimelinePoint<Payload> | undefined,
    window: ReckonerWindow | DepWindow | undefined,
  ): ResolvedWindow<Payload> {
    if (!anchor || anchor.payload === null) {
      return { points: [], truncatedAtBreak: false };
    }
    if (!window) return { points: [anchor], truncatedAtBreak: false };
    // A point built from the catalog has no history of its own in the topic: what the timeline holds in its span is the craft left behind, or the withdrawal of it.
    if (this.catalogFallbackPoints.has(anchor)) {
      return { points: [anchor], truncatedAtBreak: false };
    }
    const key = `reckon-window:${topic}:${anchor.validAt}:${window.spanUt}:${window.maxSamples}`;
    return this.memoize(token, key, () => {
      const raw = this.sampleRange<Payload>(
        topic,
        anchor.validAt - window.spanUt,
        anchor.validAt,
      );
      // A published processor has no stored history to range over (`sampleRange` answers `undefined` for one), so its window is the point it computed.
      if (!raw || raw.length === 0) {
        return { points: [anchor], truncatedAtBreak: false };
      }
      const contiguous = contiguousTail(raw);
      return {
        points: thinTo(contiguous, window.maxSamples),
        truncatedAtBreak: contiguous.length < raw.length,
      };
    });
  }

  /**
   * The elected registration as a plain `ReckonerFor`, for the two paths that
   * want a model and have no use for the reason it was withheld: a field read
   * borrowing its record's model, and a plotted tail re-asking at every instant.
   * `sampleReading` calls {@link registeredReckoning} directly, because the
   * reason and the owner are exactly what a reading carries.
   */
  private registeredReckonerFn<Payload>(
    topic: string,
    token: FrameToken,
  ): ReckonerFor<Payload> | undefined {
    if (!getReckoner(topic)) return undefined;
    return (point, grade, reckonUt) => {
      const answer = this.registeredReckoning<Payload>(
        topic,
        token,
        point,
        grade,
        reckonUt,
      );
      return answer && "model" in answer
        ? (answer.model as TopicModel<Payload>)
        : undefined;
    };
  }

  /**
   * The first declared input `topic` is missing this frame, spelled the way the
   * contract spells it, or `undefined` when every one of them is here (and when
   * the contract declares nothing about the topic at all).
   *
   * Walks every marked value's inputs rather than only the one a caller asked
   * about, because a reading is whole-topic: the projection carries every marked
   * field, so a model that cannot produce one of them cannot fill the arm.
   */
  private missingDeclaredInput(
    topic: string,
    token: FrameToken,
  ): ReckoningDecline | undefined {
    const declared = TimelineStore.declaredFor(topic);
    if (declared.length === 0) return undefined;
    const own = this.sample<unknown>(topic, token);
    for (const declaredValue of declared) {
      const perEntry = declaredValue.field.split(".").includes("*");
      for (const input of declaredValue.inputs) {
        /*
         * A value inside a list reads its own inputs off its own entry, and an
         * entry missing one is simply an entry the model leaves alone. Only an
         * input on another Topic can withhold the whole reading.
         */
        if (perEntry && input.topic === "") continue;
        const payload =
          input.topic === ""
            ? own?.payload
            : this.sample<unknown>(input.topic, token)?.payload;
        const reached =
          payload === undefined || payload === null
            ? undefined
            : input.path === ""
              ? payload
              : TimelineStore.walkPath(payload, input.path);
        if (reached === undefined || reached === null) {
          return {
            reason: "input-absent",
            input: reckonableInputSpelling(input),
          };
        }
      }
    }
    return undefined;
  }

  /**
   * The marks a decline on `topic` is explained from: the elected model's
   * owner's, so a refusal never blames an input that belongs to a model that was
   * not chosen, or every owner's where no model is elected.
   */
  private static declaredFor(topic: string): readonly OwnedReckonableValue[] {
    const elected = getReckoner(topic)?.owner;
    const own = elected === undefined ? [] : reckonableValuesOf(topic, elected);
    return own.length > 0 ? own : reckonableValuesOf(topic);
  }

  /**
   * Why the declared model did not answer for `topic` this frame, or `undefined`
   * when the contract declares nothing about it.
   *
   * Only asked when no model was on offer, which for a declared topic is a
   * specific refusal rather than the honest default it is elsewhere: the mark is
   * a promise that the wire carries the model's inputs, so if nothing answered,
   * either an input did not arrive, two owners are contesting the topic, or no
   * model is registered to run at all. Naming which beats a silent absence, and
   * the name is the contract's own spelling of the input so the string a widget
   * renders is the string the contract carries.
   */
  private declineFor(
    topic: string,
    token: FrameToken,
  ): ReckoningDecline | undefined {
    if (reckonableValuesOf(topic).length === 0) return undefined;

    if (getReckonerConflicts().some((conflict) => conflict.topic === topic)) {
      return {
        reason: "contested",
        note: "two owners registered a model for this topic, so neither is served",
      };
    }

    const missing = this.missingDeclaredInput(topic, token);
    if (missing) return missing;

    // Every declared input is here and nothing ran. Core registers a vanilla for
    // every marked Topic, so reaching this means core's reckoner module was
    // never imported: a build that dropped it, or a test that cleared the
    // registry. Saying so beats presenting as a missing input, which would send
    // a reader looking at the wire.
    return {
      reason: "model-inapplicable",
      note: "no model is registered for this topic",
    };
  }

  /**
   * Whether `point` is a delayed payload whose own meta names a vessel other than the
   * one `ksp.activeVessel` names. That topic is read with no delay and needs no
   * link, so it can name a craft whose own telemetry has not arrived: until it
   * does, the figures still held are the previous craft's and are not shown.
   * Nothing is withheld while no active vessel is known.
   */
  private isReportedByOtherVessel(
    topic: string,
    point: TimelinePoint<unknown>,
    token: FrameToken,
  ): boolean {
    // A true-now topic is the game's own statement and never carries a craft's delayed figures.
    if (this.laneForTopic(topic) === "true-now") return false;
    // The craft a payload describes is named by the payload's own meta; the envelope's source is the node it was observed from.
    const source = payloadMetaSource(point.payload);
    if (source === undefined || !source.startsWith("vessel:")) return false;
    const activeId = this.activeVesselId(token);
    if (activeId === undefined) return false;
    return (
      source.slice("vessel:".length).toLowerCase() !== activeId.toLowerCase()
    );
  }

  /**
   * Whether `point` is active-craft telemetry that names no craft and was made
   * before the operator switched to the craft now active, which makes it the
   * craft left behind's. A reading made at the switch itself is the new craft's,
   * so with no signal delay nothing is withheld. The mod's withdrawal, a null,
   * is left to read as it does.
   */
  private predatesCraftSwitch(
    topic: string,
    point: TimelinePoint<unknown>,
    token: FrameToken,
  ): boolean {
    if (point.payload === null) return false;
    if (point.validAt >= this.craftSwitchedAtUt) return false;
    const wireTopic = this.resolveRawFieldSubtopic(topic)?.rawTopic ?? topic;
    if (!UNNAMED_CRAFT_TELEMETRY.has(wireTopic)) return false;
    if (this.holdsWholeFlight()) return false;
    const subject = craftOfPoint(point);
    return subject === undefined || subject !== this.activeCraftSourceAt(token);
  }

  /**
   * Decides whether the newest change of the active craft's id was a switch,
   * once the game's list of other craft covers the moment of it. The list never
   * holds the craft being flown. In a docking that leaves the craft with the
   * other's id, that id was on the list and the old one does not join it. In an
   * undocking or a stage that gives the part flown on a new id, that id was
   * never on the list and the old one joins it. Anything else is a switch, and
   * so is a change the list has not spoken for.
   */
  private settleCraftChange(): void {
    const change = this.unsettledCraftChange;
    if (change === undefined) return;
    const lists = this.timelineFor<unknown>(SWITCHABLE_VESSELS_TOPIC);
    const after = lists.latest();
    if (after === undefined || after.validAt < change.ut) return;
    this.unsettledCraftChange = undefined;
    const before = lists.lastMatchingAt(
      change.ut,
      (point) => point.validAt < change.ut,
    );
    const newWasOffered = offersCraft(before?.payload, change.to);
    const oldIsOffered = offersCraft(after.payload, change.from);
    if (newWasOffered === undefined || oldIsOffered === undefined) return;
    if (newWasOffered !== oldIsOffered) {
      this.craftSwitchedAtUt = change.priorSwitchUt;
    }
  }

  /**
   * The topic's value and its currency as one `TopicReading<Payload>`, at a frame token's
   * frozen `viewUt`: `sample()` and `sampleStatus()` folded into the union a
   * widget cannot read incuriously. See `Reading`'s own doc for the mechanism.
   *
   * **Identity tracks the data, not the frame**, and that is load-bearing
   * rather than an optimisation. `useTelemetry` hands the result straight to
   * `useSyncExternalStore`, which compares snapshots with `Object.is`. The
   * per-frame `memoize` cache alone is not enough here: `beginFrame()` mints a
   * new `FrameToken` on every ingest tick, so a token-keyed entry is a fresh
   * object per frame by construction, and every widget reading telemetry would
   * re-render at frame cadence forever whether or not anything arrived. It
   * would also hand a fresh `reckon` thunk identity to every consumer's
   * dependency arrays on every frame.
   *
   * `sample()` and `sampleStatus()` do not need this because a payload's
   * identity is its own and a status is a string; a union is a wrapper, so it
   * has to be told. The last reading per topic is therefore kept and returned
   * again while the sampled point's identity, the status and the epoch are all
   * unchanged. Frame memoization still sits on top, so repeat reads within one
   * frame never re-derive.
   *
   * `reading-identity.test.ts` is the guard.
   */
  sampleReading<Payload>(
    topic: string,
    token: FrameToken = this.currentToken,
    laneOverride?: DelayLane,
  ): TopicReading<Payload> {
    const effectiveToken =
      token.generation === this.generation ? token : this.currentToken;
    // Epoch-folded like every sibling read: a reading memoized before a mid-frame epoch bump (quickload rewind) must not survive it.
    const epoch = this.clock.getEpoch();
    if (laneOverride === undefined) {
      const reads = this.frameReadsFor(effectiveToken, epoch);
      const known = reads.readings.get(topic);
      if (known !== undefined) return known as TopicReading<Payload>;
      const reading = this.computeReading<Payload>(
        topic,
        effectiveToken,
        epoch,
        undefined,
      );
      reads.readings.set(topic, reading);
      return reading;
    }
    return this.computeReading<Payload>(
      topic,
      effectiveToken,
      epoch,
      laneOverride,
    );
  }

  /** The reading of `topic` for `effectiveToken`, worked out once per frame, epoch and lane. */
  private computeReading<Payload>(
    topic: string,
    effectiveToken: FrameToken,
    epoch: number,
    laneOverride: DelayLane | undefined,
  ): TopicReading<Payload> {
    const lane = laneOverride ?? this.laneForTopic(topic);
    // Only a read in the topic's own lane is the reading a widget holds, so only that one may take part in its identity.
    const ownLane = lane === this.laneForTopic(topic);
    return this.memoize(
      effectiveToken,
      `\0reading\0${topic}\0epoch\0${epoch}${ownLane ? "" : `\0lane\0${lane}`}`,
      () => {
        const point = this.sampleInLane<Payload>(
          topic,
          effectiveToken,
          laneOverride,
          true,
        );
        // A point built from the catalog is a held fact about where the craft was last known, whatever the topic's own wire status.
        const status =
          point && this.catalogFallbackPoints.has(point)
            ? "held"
            : this.sampleStatus(topic, effectiveToken);
        const silent =
          status === "held" &&
          point !== undefined &&
          this.isSilence(topic, point);
        const viewedUt = this.viewUtFor(effectiveToken, lane);
        /*
         * While the signal delay to the craft is not known the view has no
         * instant to stand at, and nothing could be solved. A reading built from
         * the catalog is about where the craft is now, which the client knows
         * without any delay, so it is carried to that.
         */
        const fromCatalog =
          point !== undefined && this.catalogFallbackPoints.has(point);
        const receivedUt =
          fromCatalog && !Number.isFinite(viewedUt)
            ? this.clock.utNowEstimate()
            : viewedUt;
        // A true-now lane can sit a fraction of a second past a sub-second SCET, and a model is never asked for an instant behind its own observation.
        const reckonUt = Math.max(effectiveToken.scetUt, receivedUt);
        /*
         * The registered model is asked FIRST and its answer is final, decline
         * included. Falling through to the record's model after a registered
         * model declined would serve a second model for one topic and hand two
         * answers to one widget.
         */
        const worked =
          this.options.mode && point
            ? this.options.mode.bands?.(topic, point.validAt, point.payload)
            : undefined;
        const statedBands = this.options.mode
          ? modeBands(point?.payload, point?.meta, worked)
          : undefined;
        // The bands worked out for this Topic alone, so a batch of runs that moves another Topic's bands leaves this reading as it was.
        const bandsKey = worked ? JSON.stringify(worked) : undefined;
        const from = this.options.mode
          ? {
              mode: this.options.mode.id,
              modelled: this.options.mode.modelled,
              ...(statedBands ? { bands: statedBands } : {}),
            }
          : undefined;
        const registered =
          // The arms `readingFrom` builds without ever consulting a model:
          // nothing to carry (resyncing), and a confirmed absence, which outranks
          // every staleness grade. Asking anyway would run a solve per frame
          // through a resync and throw the answer away.
          status === "resyncing" || status === "absent"
            ? undefined
            : this.registeredReckoning<Payload>(
                topic,
                effectiveToken,
                point,
                status === "live" ? undefined : (status as HeldGrade),
                reckonUt,
              );
        const reckonedModel =
          registered && "model" in registered ? registered.model : undefined;
        const reckoner: ReckonerFor<Payload> | undefined = reckonedModel
          ? () => reckonedModel as TopicModel<Payload>
          : registered
            ? undefined
            : this.fieldScopedReckoner<Payload>(topic, effectiveToken);
        const owner =
          registered && "owner" in registered
            ? registered.owner
            : CORE_RECKONER_OWNER;
        const unowned = this.unownedTopics.has(topic);
        // Built only where a contract declared a value reckonable, which is
        // every Topic a model is registered for: registration is refused
        // without a mark, so a model's refusal always has an arm to land in.
        // An undeclared Topic has nothing to explain.
        const declined =
          reckonableValuesOf(topic).length === 0
            ? undefined
            : registered && "declined" in registered
              ? registered.declined
              : reckoner
                ? undefined
                : this.declineFor(topic, effectiveToken);
        const declineKey = declined
          ? `${declined.reason}\0${declined.input ?? ""}`
          : undefined;
        const previous = ownLane ? this.readings.get(topic) : undefined;
        const sameInputs =
          previous !== undefined &&
          previous.point === point &&
          previous.bandsKey === bandsKey &&
          previous.liveRun === liveRunGeneration() &&
          previous.status === status &&
          previous.epoch === epoch &&
          previous.unowned === unowned &&
          previous.silent === silent &&
          // A decline names a published input that did not arrive, so it moves
          // when a DIFFERENT topic's data does. Folding it into the identity
          // check is what stops a reading freezing on "no orbit yet" through the
          // frame the orbit lands on.
          previous.declineKey === declineKey;
        if (
          sameInputs &&
          // A reading depends on the frame's instants ONLY through a
          // reckoning, so a topic nobody models keeps its identity across a
          // frame exactly as before. Where a model is on offer now, an
          // advancing SCET is a real input change: the modelled value is for a
          // different moment. Where one was on offer for the FROZEN reading and
          // is not now, the withdrawal is itself the change, and reusing that
          // reading is what made `Reading`'s "it withdraws by not being offered
          // on the next frame" untrue.
          ((reckoner === undefined &&
            previous.reading.reckoning.status !== "available") ||
            (previous.reckonUt === reckonUt &&
              previous.receivedUt === receivedUt))
        ) {
          return previous.reading as TopicReading<Payload>;
        }
        const reading = declined
          ? readingFrom(
              point,
              status,
              { reckonUt, receivedUt },
              reckoner,
              unowned,
              declined,
              owner,
              from,
            )
          : readingFrom(
              point,
              status,
              { reckonUt, receivedUt },
              reckoner,
              unowned,
              undefined,
              owner,
              from,
            );
        /*
         * A model on offer that answered nothing, before or now, leaves the
         * reading exactly what it was: a pending read has no point to carry,
         * and a model that declines or does not cover the field reckons
         * nothing. Only view time moved, and nothing in the reading depends
         * on it.
         */
        if (
          sameInputs &&
          previous.reading.reckoning.status !== "available" &&
          reading.reckoning.status !== "available"
        ) {
          return previous.reading as TopicReading<Payload>;
        }
        if (silent) markHeldBySilence(reading);
        if (!ownLane) return reading as TopicReading<Payload>;
        this.readings.set(topic, {
          point,
          status,
          epoch,
          reckonUt,
          receivedUt,
          unowned,
          silent,
          declineKey,
          bandsKey,
          liveRun: liveRunGeneration(),
          reading: reading as TopicReading<unknown>,
        });
        return reading as TopicReading<Payload>;
      },
    );
  }

  /**
   * The topic's `StreamStatusValue` at a frame token's frozen `viewUt`,
   * the staleness/absence surface, read alongside
   * `sample()` never inside it. Mirrors `sample()`'s stale-token fallback
   * and frame-coherent memoization exactly (same generation check, the same
   * per-`(token, key)` cache) so a status read and a value read for the
   * same topic in the same frame always agree about which frame they
   * describe. Field subtopics (`"<topic>.<field>"`) share their parent
   * published processor's status outright: a field is just one slice of the
   * one memoized record, staleness applies to the whole record.
   */
  sampleStatus(
    topic: string,
    token: FrameToken = this.currentToken,
  ): StreamStatusValue {
    const effectiveToken =
      token.generation === this.generation ? token : this.currentToken;
    const reads = this.frameReadsFor(effectiveToken, this.clock.getEpoch());
    const known = reads.statuses.get(topic);
    if (known !== undefined) return known;
    const status = this.computeStatus(topic, effectiveToken);
    reads.statuses.set(topic, status);
    return status;
  }

  /** The answers already given for `token` in `epoch`, started empty when either has moved on. */
  private frameReadsFor(token: FrameToken, epoch: number) {
    let reads = this.frameReads;
    if (reads?.token !== token || reads.epoch !== epoch) {
      reads = { token, epoch, readings: new Map(), statuses: new Map() };
      this.frameReads = reads;
    }
    return reads;
  }

  /** The status of `topic` for `effectiveToken`, by the precedence {@link sampleStatus} documents. */
  private computeStatus(
    topic: string,
    effectiveToken: FrameToken,
  ): StreamStatusValue {
    const resolved = this.resolvePublishedTopic(topic);
    if (resolved) {
      const parentTopic = resolved.def.topic;
      // Fold epoch into the key exactly like the derived-VALUE path in
      // sample(). A published processor's status must NOT survive a mid-frame epoch bump
      // (quickload rewind) for the rest of the frame, or a status read and a
      // value read for the same topic in the same frame could disagree about
      // which epoch they describe.
      const epoch = this.clock.getEpoch();
      return this.memoize(
        effectiveToken,
        `\0status\0${parentTopic}\0epoch\0${epoch}`,
        () => this.samplePublishedStatus(resolved.def, effectiveToken),
      );
    }

    /*
     * A raw field subtopic with no literal point of its own takes its parent's
     * status outright, by recursing on the parent, which lands in the ordinary
     * raw branch and memoizes there. A topic that genuinely IS its own literal
     * raw topic, even a 3+-segment one fed directly, keeps its own status.
     *
     * Asked BEFORE the literal read, because that read goes through
     * `sample()`, which already walks the field out of the parent: it finds a
     * point, and the heartbeat tracker is then asked about a topic string no
     * frame ever carried and answers "not overdue", so the field would read
     * `live` off a parent that is held.
     */
    const rawFieldParent = this.resolveRawFieldSubtopic(topic);
    if (rawFieldParent && !this.hasLiteralPoint(topic, effectiveToken)) {
      return this.sampleStatus(rawFieldParent.rawTopic, effectiveToken);
    }

    // Fold epoch into the raw-status key too. A status memoized before a
    // mid-frame epoch bump must not survive it, or it would disagree with the
    // (epoch-folded) value read for the same topic and could report the dead
    // timeline's status for the rest of the frame.
    const epoch = this.clock.getEpoch();
    return this.memoize(
      effectiveToken,
      `\0status\0${topic}\0epoch\0${epoch}`,
      () => this.sampleRawStatus(topic, effectiveToken),
    );
  }

  /** Whether `topic` has a point recorded under its own literal string, in this epoch, by the frame's view time. */
  private hasLiteralPoint(topic: string, token: FrameToken): boolean {
    this.noteRead(topic);
    const timeline = this.timelines.get(topic);
    if (
      !timeline ||
      (timeline.epoch < this.clock.getEpoch() && !timeline.bridging)
    ) {
      return false;
    }
    return (
      timeline.at(this.viewUtFor(token, this.laneForTopic(topic))) !== undefined
    );
  }

  /**
   * Precedence, most to least authoritative (folding in
   * the transport-down short-circuit):
   *
   * 1. No point at all in the current epoch -> `"resyncing"`. Unaffected by
   *    transport status: a topic we've never heard from is "cold", not
   *    "disconnected"; there's no confirmed subject to report link-down
   *    against yet (mirrors `HeartbeatTracker.isOverdue`'s own "no arrival
   *    is not overdue" precedent).
   * 2. A tombstone (`payload: null`) -> `"absent"`, unconditionally, a
   *    confirmed subject-absence is a fact about the subject, never masked
   *    by transport-down (a fact about the link). The two axes are
   *    orthogonal: the client already confirmedly knows there
   *    is no value, and that doesn't stop being true just because the
   *    transport dropped a moment later.
   * 3. The game's own `"loading"` state outranks every stamp below it: the
   *    scene is being replaced, so no stamped grade describes the link.
   * 3b. Server-stamped `meta.staleness` wins outright when present (a
   *    catch-up/late-joiner mark is authoritative, no client inference
   *    needed for it, and it out-ranks a live transport-down reading too:
   *    it's a stronger, already-settled claim about this specific point).
   *    A blackout mark stands until `comms.link` reports the link up at a
   *    later game time than the point; a recorded mark always stands.
   * 4. Transport-down short-circuit: when
   *    `setTransportConnected(false)` is in effect, every topic with
   *    confirmed, non-tombstoned, non-server-stamped data reads
   *    `"disconnected"` immediately: not each independently waiting out its
   *    own heartbeat margin to notice the same one dead pipe.
   * 5. Otherwise the `HeartbeatTracker` (missed-keyframe inference, never
   *    `validAt` age) decides live vs. held.
   *
   * `isOverdue` is keyed off `clock.certaintyHorizonUt()`, never the frame's
   * SCET: overdue is a gap in confirmed arrivals, and SCET runs ahead of
   * anything confirmed on wall time alone. The horizon only advances when a
   * delivered sample, on any topic, confirms elapsed UT.
   */
  /**
   * The craft that is the active one for a read, and when it became so.
   *
   * On the live game that is what ingest last heard: within a timeline time
   * only runs forward, so the newest statement is the one in force, and a new
   * timeline forgets when the craft became active. A store that holds a whole
   * flight and is moved about on it, as a mode's store is, has heard every
   * change of craft the flight made, and the newest is the one in force only
   * at the flight's end. Read anywhere earlier, it would call every sample of
   * the craft actually flying then "another craft's" and show nothing. So
   * there the active craft is the one named at the moment on screen: by the
   * game's own statement where the flight holds one, else by whose delay was
   * being reported.
   */
  private activeCraftAt(
    token: FrameToken,
    topic: string,
  ): {
    source: string | undefined;
    sinceUt: number;
  } {
    if (this.options.mode === undefined) {
      return {
        source: this.activeCraftSource,
        sinceUt: this.activeCraftSinceUt,
      };
    }
    // The moment the Topic being read is shown at, so the craft is the one in force for that reading.
    const viewUt = this.viewUtFor(token, this.laneForTopic(topic));
    const stated = statedVesselId(
      this.timelineFor(ACTIVE_VESSEL_TOPIC).at(viewUt)?.payload,
    );
    const source =
      stated !== undefined
        ? `${CRAFT_SOURCE_PREFIX}${stated}`
        : craftSourceOf(
            this.timelineFor(ACTIVE_CRAFT_TOPIC).at(viewUt)?.payload,
          );
    // When this craft took over within the flight is not worked out here: a figure that names no craft is shown from the sample in force.
    return { source, sinceUt: Number.NEGATIVE_INFINITY };
  }

  private sampleRawStatus(topic: string, token: FrameToken): StreamStatusValue {
    const point = this.sample(topic, token);
    if (!point) return "resyncing";
    if (point.payload === null) return "absent";
    if (this.timelineFor(topic).bridging) return "loading";
    /*
     * A reading about a craft that is no longer the active one is not a
     * reading of the active craft, whatever its age: it waits for the new
     * craft's own report, as a topic never heard from does. Judged only once
     * the active craft is known, and only for a payload that names a craft.
     */
    const subject = craftSourceOf(point.payload);
    const active = this.activeCraftAt(token, topic);
    if (
      subject !== undefined &&
      active.source !== undefined &&
      subject !== active.source
    ) {
      return "resyncing";
    }
    /* A figure that names no craft and was recorded before the craft switched to became active is the craft left behind's. One recorded at the switch itself is the new craft's. */
    if (
      subject === undefined &&
      UNNAMED_ACTIVE_CRAFT_FIGURES.has(topic) &&
      point.validAt < active.sinceUt
    ) {
      return "resyncing";
    }
    /*
     * A scene load replaces every reading, so a grade the mod stamped on the
     * old scene's samples says nothing about the link while it runs: the load
     * is why the reading is held, and it outranks the stamp.
     */
    if (this.gameShown.state === "loading") return "loading";
    if (point.meta.staleness === Staleness.Recorded) return "recorded";
    if (!this.linkReportedBackSince(point.validAt, token)) {
      if (point.meta.staleness === Staleness.LastBeforeBlackout) {
        return "last-before-blackout";
      }
      if (point.meta.staleness === Staleness.Held) return "held";
    }
    if (!this.transportConnected) return "disconnected";
    if (this.gameShown.state === "no-game") return "no-game";
    if (this.predatesLossOfLink(topic, point.validAt, token)) {
      return "last-before-blackout";
    }
    /* Nothing need follow a report that the link is down, so it stands however long the silence lasts. */
    if (
      topic === "comms.link" &&
      (point.payload as { connected?: boolean }).connected === false
    ) {
      return "live";
    }
    /*
     * A mode's store is filled whole and read at a cursor, so a Topic is
     * overdue only where the cursor is past that Topic's own last frame. The
     * clock's edge there is the newest sample of any Topic, and measuring
     * against it would read a Topic whose frames end sooner as held at every
     * cursor position. A Topic whose last frame states an unbounded reach, as
     * an analytic orbit does, is still true past that frame.
     */
    if (this.options.mode !== undefined) {
      const horizon = (point.payload as { horizon?: { kind?: unknown } })
        ?.horizon;
      if (horizon?.kind === 1) return "live";
      return this.heartbeats.isOverdue(
        topic,
        this.viewUtFor(token, this.laneForTopic(topic)),
        this.clock.confidence(),
        this.keyframeFloorGapUt(token),
      )
        ? "held"
        : "live";
    }
    return this.heartbeats.isOverdue(
      topic,
      this.clock.certaintyHorizonUt(),
      this.clock.confidence(),
      this.keyframeFloorGapUt(token),
    )
      ? "held"
      : "live";
  }

  /**
   * Whether a Topic read as held is one whose reports stopped while the game
   * ran on. False wherever something else can account for the gap: the mod's
   * own stamp, a leap of the game clock or a change of craft since the last
   * report, or a mode's store, which is filled whole and not as it was played.
   */
  private isSilence(topic: string, point: TimelinePoint<unknown>): boolean {
    if (this.options.mode !== undefined) return false;
    if (point.meta.staleness !== Staleness.Fresh) return false;
    const wireTopic = this.resolveRawFieldSubtopic(topic)?.rawTopic ?? topic;
    const arrivedUt = this.newestArrivalUt.get(wireTopic);
    return (
      arrivedUt !== undefined &&
      arrivedUt >= this.craftSwitchedAtUt &&
      !this.clockLeaps.leaptSince(arrivedUt)
    );
  }

  /**
   * Whether the mod withholds `topic` while the active craft has no link home:
   * a delayed Topic the core declares, or any `vessel.*` Topic. The three link
   * reports are exempt because they are how the loss is told. A runtime-built
   * namespace other than `vessel.*` is keyed by a craft of its own and freezes on
   * that craft's link, so it is not judged here.
   */
  private freezesWithActiveCraftLink(topic: string): boolean {
    const wireTopic = this.resolveRawFieldSubtopic(topic)?.rawTopic ?? topic;
    if (LINK_REPORT_TOPICS.has(wireTopic)) return false;
    if (!wireTopic.startsWith("vessel.") && !CORE_TOPIC_IDS.has(wireTopic)) {
      return false;
    }
    return this.laneForTopic(topic) === "delayed";
  }

  /**
   * Whether `topic` is a reading of the active vessel that was taken before the
   * vessel's link home was lost. The ground's view of a craft freezes at the last
   * thing it heard, and a craft with no route is sent nothing at all, so nothing
   * arrives to say the readings are old: the loss itself, on `comms.link`, which
   * keeps arriving through a blackout, is the only word. A reading taken after
   * the loss means frames are still reaching the ground and is current.
   */
  private predatesLossOfLink(
    topic: string,
    validAt: number,
    token: FrameToken,
  ): boolean {
    if (!this.freezesWithActiveCraftLink(topic)) return false;
    const link = this.sample<{ connected?: boolean | null }>(
      "comms.link",
      token,
    );
    return link?.payload?.connected === false && validAt < link.validAt;
  }

  /**
   * Whether the active vessel's link home has been reported up at a game time
   * after `validAt`. The mark the mod puts on a value it sends to a screen that
   * subscribes during a blackout describes that blackout, and a Topic that sends
   * only on change may send nothing more for a long while after the link
   * returns, so the mark stands only until the link is reported back. Judged by
   * the game time of the report, since a report can arrive in any order beside
   * the values recorded during the blackout.
   */
  private linkReportedBackSince(validAt: number, token: FrameToken): boolean {
    const link = this.sample<{ connected?: boolean | null }>(
      "comms.link",
      token,
    );
    return link?.payload?.connected === true && link.validAt > validAt;
  }

  /**
   * The least UT the mod leaves between two keyframes right now: its
   * real-time keyframe floor times the warp rate, both off the latest
   * `time.warp` sample so the two are from the same instant. Zero without
   * one, which widens nothing and is right at 1x.
   */
  private keyframeFloorGapUt(token: FrameToken): number {
    return keyframeFloorGapOf(this.sample(WARP_TOPIC, token)?.payload);
  }

  /** A published processor's own status: the worst of every input's. */
  private samplePublishedStatus(
    def: AnyProcessorDefinition,
    token: FrameToken,
  ): StreamStatusValue {
    return worstStatus(
      [...processorInputTopics(def)].map((input) =>
        this.sampleStatus(input, token),
      ),
    );
  }

  /**
   * `topic` is either a published processor's own topic, or (when that processor
   * opted into `fields: true`) a `"<topic>.<field>"` subtopic of one. Anything
   * else (including a raw topic that happens to contain a dot, e.g.
   * `"vessel.orbit"` itself) resolves to `undefined` here and falls through to the
   * raw-timeline path in `sample()`.
   */
  private resolvePublishedTopic(
    topic: string,
  ): { def: PublishedProcessorDefinition; field?: string } | undefined {
    const exact = this.publishedProcessors.get(topic);
    if (exact) return { def: exact };

    const dot = topic.lastIndexOf(".");
    if (dot === -1) return undefined;
    const parentTopic = topic.slice(0, dot);
    const field = topic.slice(dot + 1);
    const parent = this.publishedProcessors.get(parentTopic);
    if (!parent?.fields) return undefined;
    return { def: parent, field };
  }

  /**
   * Splits a dotted topic into the real raw wire topic and the remaining
   * segments as a nested field path into that record's payload (see this
   * file's own doc comment on the `sample()` branch that calls this, and
   * `timeline-store-raw-fields.test.ts`). A 3-segment key
   * (`"vessel.orbit.sma"`) yields a 1-element field path;
   * `"vessel.thermal.hottestPart.skinTemp"` yields a 2-element path, walked in
   * one nested lookup rather than a second round of topic resolution.
   *
   * The split lands at the longest known topic id the key starts with
   * (`splitRawFieldSubtopic`), so a genuinely-3-segment topic is its own wire
   * topic and can carry a field path of its own:
   * `"alarm.scet.fired.firedAtUt"` is `alarm.scet.fired` plus `firedAtUt`,
   * where splitting after the second segment made it a `fired.firedAtUt` path
   * into `alarm.activeList`, which is an array and has no such field. `undefined`
   * when the key is a whole topic: fewer than 3 segments (`"vessel.orbit"`
   * itself is the raw topic), or a known topic id at full length; both are
   * left to the ordinary raw-literal path in `sample()`.
   *
   * The dynamic-namespace prefixes are checked first and are not subsumed by
   * that lookup: a per-(body,type) or per-CPU topic is computed at runtime and
   * so has no member in any generated list to match against.
   *
   * Never consulted for a topic `resolveDerivedTopic` already matched
   * (checked first at every call site): a registered published processor's own
   * `fields: true` subtopics keep using that mechanism unchanged.
   */
  private resolveRawFieldSubtopic(
    topic: string,
  ): { rawTopic: string; fieldPath: string[] } | undefined {
    const known = this.rawFieldSplits.get(topic);
    if (known !== undefined) return known ?? undefined;
    const split = this.splitRawField(topic);
    this.rawFieldSplits.set(topic, split ?? null);
    return split;
  }

  private splitRawField(
    topic: string,
  ): { rawTopic: string; fieldPath: string[] } | undefined {
    /* A topic under an injected `dynamicWholeTopicPrefixes` entry IS its own
       raw wire topic, not a `<topic>.<fieldPath>` split: resolving it as a
       field subtopic would subscribe/sample a parent no channel publishes. */
    if (
      this.options.dynamicWholeTopicPrefixes?.some((p) => topic.startsWith(p))
    ) {
      return undefined;
    }
    return splitRawFieldSubtopic(topic);
  }

  /**
   * Reads `parsed.rawTopic` (a real raw topic, recurses through the ordinary
   * `sample()` path, including its own published-processor/epoch/frame-coherence
   * handling) and walks `parsed.fieldPath` into its payload.
   *
   * Mirrors `samplePublished`'s two "nothing" cases (never conflated):
   * no point on the parent at all yet -> `undefined` ("not whole
   * yet": the raw topic's own not-arrived-yet case, propagated as-is,
   * intentionally not re-classified). A tombstoned parent (`payload: null`)
   * -> a real point with `payload: null` (a confirmed absence, the whole
   * record is gone, so every field of it is too). A field name not present
   * on an otherwise-whole, non-null record -> `undefined` (the phantom-
   * mapping case `TimelineStore.isUnresolvableField`'s doc describes for the
   * published-processor analog; not extended to this raw path, every raw-field
   * key that vocabulary shipped was checked against the real wire fixture
   * before it was retired, so there is no known-dead mapping this needs to
   * catch yet).
   *
   * Reuses the parent point's own `meta`/`validAt`/`epoch` verbatim, unlike
   * a published processor (which fabricates its own `processorMeta`), a raw field
   * subtopic isn't a new computation, it's the same measured/received record
   * narrowed to one field, so its staleness/quality/provenance genuinely are
   * the whole record's.
   */
  private sampleRawFieldSubtopic<Payload>(
    parsed: { rawTopic: string; fieldPath: string[] },
    token: FrameToken,
    laneOverride: DelayLane | undefined,
  ): TimelinePoint<Payload> | undefined {
    const parentPoint = this.sampleInLane<Record<string, unknown>>(
      parsed.rawTopic,
      token,
      laneOverride,
    );
    if (!parentPoint) return undefined; // not whole yet
    if (parentPoint.payload === null) {
      return this.rawFieldPoint<Payload>(parentPoint, parsed.fieldPath, null);
    }

    let cursor: unknown = parentPoint.payload;
    for (const segment of parsed.fieldPath) {
      if (
        cursor === null ||
        typeof cursor !== "object" ||
        !(segment in (cursor as object))
      ) {
        return undefined; // unknown field: nothing to serve
      }
      cursor = (cursor as Record<string, unknown>)[segment];
    }

    return this.rawFieldPoint<Payload>(parentPoint, parsed.fieldPath, cursor);
  }

  private rawFieldPoint<Payload>(
    parentPoint: TimelinePoint<unknown>,
    fieldPath: string[],
    payload: unknown,
  ): TimelinePoint<Payload> {
    let fields = this.rawFieldPoints.get(parentPoint);
    if (!fields) {
      fields = new Map();
      this.rawFieldPoints.set(parentPoint, fields);
    }
    const key = fieldPath.join("\0");
    const existing = fields.get(key);
    if (existing && existing.payload === payload) {
      return existing as TimelinePoint<Payload>;
    }
    const point: TimelinePoint<Payload> = {
      validAt: parentPoint.validAt,
      payload: payload as Payload,
      meta: parentPoint.meta,
      epoch: parentPoint.epoch,
    };
    fields.set(key, point as TimelinePoint<unknown>);
    return point;
  }

  /**
   * One processor's dependencies resolved against `source` and its `compute`
   * run. Reading deps and processor deps carry their own instant into `oldest`:
   * a published processor's age is the oldest input it was handed, so a value
   * twenty minutes into a blackout does not look as fresh as one reporting now.
   */
  private runProcessor(
    def: AnyProcessorDefinition,
    source: ProcessorDepSource,
  ): ProcessorRun {
    let oldest = Number.POSITIVE_INFINITY;
    const values = def.deps.map((dep) => {
      if (isProcessorDep(dep)) {
        const nested = source.processor(dep.id);
        oldest = Math.min(oldest, nested.oldest);
        return nested.result;
      }
      if (isReadingDep(dep)) {
        const reading = source.reading(dep.reading);
        const point = source.point(dep.reading);
        if (point) oldest = Math.min(oldest, point.validAt);
        return reading;
      }
      if (isSubjectDep(dep)) {
        throw new Error(
          "A processor cannot declare a per-subject dep: the subject is read from " +
            "a reckoner's point, and a processor has none. Resolve the subject in " +
            "the reckoner that owns it and declare the resulting topic here.",
        );
      }
      const point = source.point(dep);
      if (point) oldest = Math.min(oldest, point.validAt);
      return point ? point.payload : undefined;
    });
    const run = runProcessorCompute(def, values, source.viewUt);
    if (source.live) recordPublishedEvaluation();
    return { ...run, oldest };
  }

  private runNestedProcessor(
    id: string,
    source: ProcessorDepSource,
  ): ProcessorRun {
    const def = getProcessor(id);
    if (!def) {
      return {
        computed: undefined,
        result: undefined,
        oldest: Number.POSITIVE_INFINITY,
      };
    }
    return this.runProcessor(def, source);
  }

  /**
   * One evaluation of a published processor for the frame, the same `memoize`
   * seam raw `sample()` reads use, so N field-subtopic reads
   * (`system.state.bodyCount`, ...) and a `useProcessor` read in one frame still
   * call `compute` exactly once. Inputs are resolved through this same token in
   * the processor's own lane, the structural single-view-time invariant: a
   * `compute` has no other way to read a UT, and one value is never assembled
   * from two instants a signal delay apart. The lane is true-now only when every
   * input is, and delayed the moment one is not, so a record is never stamped
   * more current than the most delayed thing it read.
   *
   * Keyed by id, with a `\0`-prefix so it can never collide with a topic's own
   * outer memo in `sample()`. The epoch is folded in so a mid-frame epoch bump
   * recomputes rather than serving pre-reset output.
   */
  evaluateProcessor(
    def: AnyProcessorDefinition,
    token: FrameToken,
  ): { value: unknown; result: unknown; observedAt: number } {
    const lane = processorLane(def, this.declaredLane);
    const epoch = this.clock.getEpoch();
    return this.memoize(
      token,
      `\0processor\0${def.id}\0epoch\0${epoch}\0lane\0${lane}`,
      () => {
        const viewUt = this.viewUtFor(token, lane);
        const source: ProcessorDepSource = {
          viewUt,
          point: (topic) => this.sampleInLane(topic, token, lane),
          reading: (topic) => this.sampleReading(topic, token, lane),
          processor: (id) =>
            this.memoize(
              token,
              `\0nested\0${id}\0epoch\0${epoch}\0lane\0${lane}`,
              () => this.runNestedProcessor(id, source),
            ),
          live: true,
        };
        const { computed, result, oldest } = this.runProcessor(def, source);
        const carry = this.carryFor(def);
        carry.value = shareEqual(carry.value, computed);
        return {
          value: carry.value,
          result,
          // A processor that read nothing is as current as the frame; nothing can be older than the moment being asked about.
          observedAt: Number.isFinite(oldest)
            ? Math.min(oldest, viewUt)
            : viewUt,
        };
      },
    );
  }

  /** A published processor's value as a point on its Topic or one of its field Topics. */
  private samplePublished<Payload>(
    resolved: { def: PublishedProcessorDefinition; field?: string },
    token: FrameToken,
    epoch: number,
  ): TimelinePoint<Payload> | undefined {
    const { def, field } = resolved;
    const { value, observedAt: at } = this.evaluateProcessor(def, token);

    if (value === undefined) {
      // Not whole yet: an input has no point at-or-before the view time in the
      // current epoch (cold start, or resynchronizing after an epoch reset).
      // There is no point to serve at all here, NOT a tombstone: propagates
      // through field subtopics too, since there's nothing to extract a field
      // from yet.
      return undefined;
    }

    if (value === null) {
      // Confirmed absence, a required input tombstoned or the processor itself returning null: a real point carrying `payload: null`, per the tombstone model.
      return this.carryPoint(def, field, null as Payload, at, epoch);
    }

    if (field && !(field in (value as object))) return undefined; // unknown field name, nothing to serve

    const payload = field
      ? (Reflect.get(value as object, field) as Payload)
      : (value as Payload);

    return this.carryPoint(def, field, payload, at, epoch);
  }

  private carryFor(def: AnyProcessorDefinition): {
    value: unknown;
    points: Map<string, TimelinePoint<unknown>>;
  } {
    let carry = this.publishedCarry.get(def);
    if (!carry) {
      carry = { value: undefined, points: new Map() };
      this.publishedCarry.set(def, carry);
    }
    return carry;
  }

  /** The point last served for this field when it describes the same thing, else a new one. */
  private carryPoint<Payload>(
    def: AnyProcessorDefinition,
    field: string | undefined,
    payload: Payload,
    observedAt: number,
    epoch: number,
  ): TimelinePoint<Payload> {
    const points = this.carryFor(def).points;
    const key = field ?? "";
    const previous = points.get(key) as TimelinePoint<Payload> | undefined;
    if (
      previous !== undefined &&
      previous.payload === payload &&
      previous.validAt === observedAt &&
      previous.epoch === epoch
    ) {
      return previous;
    }
    const point: TimelinePoint<Payload> = {
      validAt: observedAt,
      payload,
      meta: processorMeta(observedAt, epoch),
      epoch,
    };
    points.set(key, point as TimelinePoint<unknown>);
    return point;
  }

  /**
   * Frame-coherent memoized read: the first `compute()` for a given
   * `(token, key)` pair wins for that token's lifetime; subsequent calls
   * return the cached result even if the underlying data changes in
   * between. Private for now, exposed indirectly via `sample()`, but
   * deliberately generic so published processors can reuse the same
   * per-frame cache instead of building their own.
   */
  private memoize<Memoized>(
    token: FrameToken,
    key: string,
    compute: () => Memoized,
  ): Memoized {
    let cache = this.frameCache.get(token);
    if (!cache) {
      cache = new Map();
      this.frameCache.set(token, cache);
    }
    if (cache.has(key)) {
      return cache.get(key) as Memoized;
    }
    const value = compute();
    cache.set(key, value);
    return value;
  }

  /**
   * Record that nothing will ever publish `topic`, so its reading is `unowned`
   * rather than a `pending` that will never resolve.
   *
   * Notifies frame listeners directly rather than waiting for the next
   * `beginFrame()`: the verdict arrives on a timer, not on a sample, and a
   * dashboard with no live data has no reason to be minting frames. Without
   * this the widget that most needs telling would be the last to hear.
   */
  markTopicUnowned(topic: string): void {
    if (this.unownedTopics.has(topic)) return;
    this.unownedTopics.add(topic);
    // The reading's other inputs are unchanged, so the identity cache would hand back the `pending` arm it built before the verdict.
    this.readings.delete(topic);
    for (const listener of this.frameListeners) listener();
  }

  /** Take back an `unowned` verdict for `topic`: the mod has acknowledged it, so its reading is `pending` until a sample arrives. */
  markTopicOwned(topic: string): void {
    if (!this.unownedTopics.delete(topic)) return;
    this.readings.delete(topic);
    for (const listener of this.frameListeners) listener();
  }

  /**
   * Forget every ownership verdict. The link dropped, so nothing is decided any
   * more: the next connection is a new mod session and has to answer again.
   */
  clearTopicOwnership(): void {
    if (this.unownedTopics.size === 0) return;
    for (const topic of this.unownedTopics) this.readings.delete(topic);
    this.unownedTopics.clear();
    for (const listener of this.frameListeners) listener();
  }

  /** The keyframe interval (UT seconds) the mod declared for `topic` on its `subscribed` ack; an absent or invalid value changes nothing. */
  declareKeyframeInterval(topic: string, intervalUt: unknown): void {
    this.heartbeats.declareKeyframeInterval(topic, intervalUt);
  }

  /** Whether the mod answered a subscribe for `topic` with nothing. */
  isTopicUnowned(topic: string): boolean {
    return this.unownedTopics.has(topic);
  }

  /** Notified once per `beginFrame()` call: backs the reactive tier's `useSyncExternalStore` subscription. */
  subscribeFrame(cb: () => void): () => void {
    this.frameListeners.add(cb);
    return () => this.frameListeners.delete(cb);
  }

  /**
   * The client's last subscriber for `topic` went. Its timeline is dropped
   * once the Topic has had none for {@link IDLE_TIMELINE_GRACE_MS}, unless a
   * reader still holds a window of it. Called by the client, never by a reader.
   */
  private noteTopicReleased(topic: string): void {
    this.noteTopicSubscribed(topic);
    this.idleTimers.set(
      topic,
      setTimeout(() => {
        this.idleTimers.delete(topic);
        const readAt = this.idleReads.get(topic);
        this.idleReads.delete(topic);
        if (
          this.heldWindows.get(topic)?.size ||
          (readAt !== undefined && Date.now() - readAt < IDLE_TIMELINE_GRACE_MS)
        ) {
          this.noteTopicReleased(topic);
          return;
        }
        const timeline = this.timelines.get(topic);
        if (!timeline) return;
        this.droppedRevision += timeline.revision;
        this.timelines.delete(topic);
        this.askedFrom.delete(topic);
        this.heldWindows.delete(topic);
      }, IDLE_TIMELINE_GRACE_MS),
    );
  }

  /** A subscriber for `topic` exists again, so its timeline stays. */
  private noteTopicSubscribed(topic: string): void {
    const timer = this.idleTimers.get(topic);
    if (timer === undefined) return;
    clearTimeout(timer);
    this.idleTimers.delete(topic);
    this.idleReads.delete(topic);
  }

  /** Marks `topic` as in use by a reader that does not subscribe, so its idle timeline is kept. */
  private noteRead(topic: string): void {
    if (this.idleTimers.has(topic)) this.idleReads.set(topic, Date.now());
  }

  private timelineFor<Payload>(topic: string): ClientTimeline<Payload> {
    this.noteRead(topic);
    let timeline = this.timelines.get(topic);
    if (!timeline) {
      timeline = new ClientTimeline<Payload>(this.options.timelineOptions);
      timeline.scaleMaxPoints(this.topicRates.get(topic) ?? 1);
      setWindowFloor(timeline, (latestUt) =>
        this.heldWindowFloor(topic, latestUt),
      );
      this.timelines.set(topic, timeline as ClientTimeline<unknown>);
    }
    return timeline as ClientTimeline<Payload>;
  }

  /** Re-bound every timeline whose Topic's rate `report` changes, so each keeps the same span of game time. */
  private applyDataRates(report: DataRateReport | null): void {
    if (!report) return;
    const base = tierSamplesPerSecondOf(report, "base");
    const next = new Map<string, number>();
    for (const row of report.topics) {
      const rate = samplesPerSecondOf(report, row.topic);
      if (rate > base) next.set(row.topic, rate / base);
    }
    const changed = new Set([...this.topicRates.keys(), ...next.keys()]);
    this.topicRates.clear();
    for (const [topic, scale] of next) this.topicRates.set(topic, scale);
    for (const topic of changed) {
      this.timelines
        .get(topic)
        ?.scaleMaxPoints(this.topicRates.get(topic) ?? 1);
    }
  }
}

/**
 * Whether `topic` is about the game's world or the home command and not about
 * a craft, by the roles the mod has stated to `store` when it has stated any.
 * See {@link isWorldTopic}.
 */
export function isWorldTopicFor(store: TimelineStore, topic: string): boolean {
  /* A function beside the class and not a member of it: a member added to a published class is one more thing every stand-in for it must carry. */
  // biome-ignore lint/complexity/useLiteralKeys: reads the class's own private state from its own module
  return isWorldTopic(topic, store["declaredRoles"]);
}

/**
 * Whether the running mod says `topic` is kept at home once delivered, as a
 * map a craft has scanned and downlinked is. See {@link isKeptAtHomeTopic}.
 */
export function isKeptAtHomeTopicFor(
  store: TimelineStore,
  topic: string,
): boolean {
  // biome-ignore lint/complexity/useLiteralKeys: reads the class's own private state from its own module
  return isKeptAtHomeTopic(topic, store["declaredRoles"]);
}
