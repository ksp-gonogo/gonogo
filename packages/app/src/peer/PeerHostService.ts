import type { DataKey, RelayedRun } from "@ksp-gonogo/core";
import {
  cutRun,
  getModes,
  modeOnSeat,
  PerfBudget,
  type PlanningInput,
  type PlanningShareDelta,
  type PlanningShared,
  planningInputFromWire,
  planningShareDelta,
  planningToWire,
  safeRandomUuid,
} from "@ksp-gonogo/core";
import type {
  ContractFinish,
  DataKeyMeta,
  FlightChapterRecord,
  FlightRecord,
} from "@ksp-gonogo/data";
import { debugPeer, logger } from "@ksp-gonogo/logger";
import {
  getActiveTelemetryClient,
  layerDelta,
  type ModeLayer,
  type TelemetryClient,
} from "@ksp-gonogo/sitrep-client";
import type {
  DataRateTier,
  RelayCaller,
  SampleKind,
  StreamData,
} from "@ksp-gonogo/sitrep-sdk";
import {
  CommandErrorCode,
  classifyCommandRejection,
  FaultCode,
  Quality,
  Staleness,
  samplesPerSecondOf,
  tierSamplesPerSecondOf,
} from "@ksp-gonogo/sitrep-sdk";
import type { CommandSeen, Seat } from "@ksp-gonogo/sitrep-sdk/spine";
import Peer, { type DataConnection } from "peerjs";
import type { HostJobs } from "../hosting/HostJobs";
import type { RunningUplink } from "../uplinks/loaderState";
import type { HostUplinkFailure } from "../uplinks/loadFailures";
import { BUILD_TIME, VERSION } from "../version";
import type { ApprovalBook, ApprovalLookup } from "./approvalBook";
import {
  BundleFetchCache,
  fetchWithDeadline,
  rebaseBundleUrl,
} from "./BundleFetchCache";
import { type ConnectionPath, readConnectionPath } from "./connectionPath";
import { DeliveryMeter, deliveryChannel } from "./DeliveryMeter";
import { joinMetadata, readJoin } from "./endpointJoin";
import { EndpointConnection, EndpointStations } from "./endpointStations";
import { WINDOW_OPENING_COMMANDS, windowsSentTo } from "./gameWindowRouting";
import { defaultApprovals, defaultShareCode } from "./hostDefaults";
import {
  deriveHostPeerId,
  HOST_PEER_SLOTS,
  HOST_RETRY_INTERVAL_MS,
} from "./hostPeerId";
import { attachIceDiagnostics, traceIceFromStart } from "./iceDiagnostics";
import { MessageDispatcher } from "./MessageDispatcher";
import { packHistory } from "./packedHistory";
import { packPaths } from "./packedPaths";
import {
  canPack,
  LAYER_CEILING_BYTES,
  LAYER_LONGEST_WAIT_MS,
  LAYER_PIECE_BYTES,
  LIVE_RUN_CEILING_BYTES,
  PACING_LOOK_MS,
  PLANNING_CEILING_BYTES,
  pack,
  pieces,
  SentWindow,
} from "./packLayer";
import { peerBrokerOptions } from "./peerOptions";
import { traceBrokerSocket } from "./peerSocketTrace";
import type { HostSeat, PeerMessage } from "./protocol";
import { asPeerMessage, HOST_HEARTBEAT_MS } from "./protocol";
import { RelayRegistration } from "./RelayRegistration";
import {
  relayHasStationEndpoint,
  STUN_SERVERS,
  stationsSocketUrl,
} from "./relayAddress";
import { type RunPatch, runPatch } from "./runPatch";
import { ShareMeter, shareFailed } from "./ShareMeter";
import { SentOnChange } from "./sentOnChange";
import type { StationLink } from "./stationLink";
import { QUEUE_CLEAR_BYTES, StationPacer } from "./stationPace";
import { TypedListeners } from "./typedListeners";
import { weightOf } from "./weightOf";
import { encodeWideNumbers } from "./wideNumbers";

/** How long the connection carrying the endpoint's answer to a station is kept, for a station that never reads it. */
const NO_PRESSES: ReadonlySet<string> = new Set();

const ANSWER_CARRIER_MS = 15_000;

/**
 * How long a station has to open its link through the endpoint before it is
 * served on its data connection instead. Under the station's silence window,
 * so a station waiting on that connection does not give up on it first.
 */
export const ENDPOINT_OPEN_MS = 4_000;

/**
 * Host-side counterpart of a station's `uplink-relay-request`: an object
 * registered under an Uplink's id (via `@ksp-gonogo/core`'s
 * `registerUplinkHandle`) that knows how to dispatch its own named methods.
 * Defined locally rather than in core: the peer layer is the only thing
 * that needs to call `.relay()`, and the narrow registry itself stays
 * handle-shape-agnostic.
 */
export interface UplinkRelayHandle {
  relay(method: string, args: unknown, caller?: RelayCaller): Promise<unknown>;
}

/**
 * The host's own live stream, as much of it as station subscription
 * multiplexing needs. Supplied by `SitrepPeerRelay`, which owns the host's
 * `TelemetryClient` and the last-frame cache, so this service never reaches for
 * a client of its own.
 */
/**
 * The vantage key for the host's own mod session: what every connection reads
 * from until it asks for one of its own.
 *
 * Deliberately not a `commandCentre.roster` id. Those are always
 * `"ground:<name>"` or `"vessel:<guid>"`, so this can never collide with a
 * vantage a connection actually asks for.
 */
export const HOST_SESSION = "host";

/**
 * The vantage key for a session of the host's own at the home command centre:
 * what a connection that chose no vantage reads from when the hosting screen
 * does not stand at a command centre. Never a roster id, for the reason
 * {@link HOST_SESSION} is not.
 */
export const HOME_SESSION = "home";

/**
 * The part of a mod session a command is dispatched through. A session that
 * follows the active craft carries its own, because the mod resolves where its
 * commands leave from.
 */
export type CommandRoute = Pick<
  TelemetryClient,
  "dispatch" | "dispatchGroup" | "onRawMessage"
>;

/**
 * The vantage a pilot's connection holds while it follows the active craft.
 * It is a request to the mod and names no command centre, so it can select a
 * session but never stand as the vantage a command is sent from.
 */
const FOLLOW_ACTIVE_CRAFT = "active-craft";

const QUICKLOAD_COMMAND = "ksp.quickload";

const UNSENDABLE_VANTAGE =
  "this connection's vantage is not a command centre a command can leave from";

/** Whether `vantage` is a command centre's id in the `commandCentre.roster` vocabulary. */
/**
 * What a station's command says the station had last received from the mod. A
 * station that sends none reads as an empty run, which the mod refuses for the
 * commands a game load can undo, rather than borrowing this host's.
 */
function stationSeen(sent: {
  seenBootId?: string;
  seenEpoch?: number;
  seenVesselId?: string;
}): CommandSeen {
  return {
    seenBootId: sent.seenBootId ?? "",
    seenEpoch: sent.seenEpoch ?? 0,
    ...(sent.seenVesselId ? { seenVesselId: sent.seenVesselId } : {}),
  };
}

function isCentreId(vantage: string): boolean {
  return vantage.startsWith("ground:") || vantage.startsWith("vessel:");
}

export interface SitrepSubscriptionSink {
  /** Hold an upstream subscription for `topic`. Returns its release. */
  subscribe(topic: string): () => void;
  /** Hold an upstream request for `topic` at `tier`. Returns its release. */
  requestRate(topic: string, tier: DataRateTier): () => void;
  /**
   * The frames seen for `topic`, oldest first, empty when there are none. A
   * station subscribing a topic the host already holds gets no new frame until
   * the next one arrives, which on a low-rate topic can be never, so what the
   * host has seen is replayed to it alone: the newest frame answers a quiet
   * topic, and the run before it is what a chart on that topic has plotted.
   */
  cachedFrames(topic: string): PeerMessage[];
  /**
   * The frames of `topic` with `validAt` in `[fromUt, toUt]`, oldest first: the
   * full run a station asks for when a chart draws further back than it keeps.
   * Absent on a sink that holds no run, which answers every request empty.
   */
  history?(topic: string, fromUt: number, toUt: number): StreamData<unknown>[];
  /** The latest `system.dataRates` report this stream carries, or undefined before one arrives. */
  dataRates?(): unknown;
  /**
   * How the samples of `topic` relate in time, as its channel declares:
   * `"continuous"` and `"discrete"` are readings, where a newer sample replaces
   * the one before it, and each `"event"` sample is something that happened
   * once. Absent on a sink that cannot say, which is read as every sample
   * mattering.
   */
  sampleKind?(topic: string): SampleKind | undefined;
  /** Where a command from a connection reading this session is dispatched, when the session is the one it must leave from. */
  command?: CommandRoute;
}

function isRelayHandle(handle: unknown): handle is UplinkRelayHandle {
  return (
    !!handle &&
    typeof (handle as Partial<UplinkRelayHandle>).relay === "function"
  );
}

/** One schema key as the richer form a wrapped source answers with, and the
 *  bare key when it does not. */
function asKeyMeta(key: DataKey): DataKeyMeta {
  return key as DataKeyMeta;
}

/**
 * Pull whatever extra, uplink-defined classification a thrown error carries
 * (e.g. a script-author-fault flag) into the wire's `errorMeta` bag. The
 * peer layer never interprets these fields: it just forwards whatever
 * enumerable extra properties the Error instance carries beyond the
 * standard `name`/`message`/`stack`, so a relay handle's own client code can
 * read them back out on the other side.
 */
function extractErrorMeta(error: Error): Record<string, unknown> | undefined {
  const extra: Record<string, unknown> = {};
  for (const key of Object.keys(error)) {
    extra[key] = Reflect.get(error, key);
  }
  return Object.keys(extra).length > 0 ? extra : undefined;
}

/**
 * Soft cap on the bandwidth a single host pours into the PeerJS data
 * channel each second (summed across all connected peers). At ~150
 * keys × 4 Hz × 2 peers, the wire format averages ~50 bytes
 * per sample, which is roughly 60 KB/s. We set the budget at 200 KB/s,
 * well above steady state, low enough to catch a regression that
 * adds an unexpected broadcast loop.
 *
 * The long-term fix is selective subscription, but this budget gives us an early warning
 * if anything else (a new feature, a subscription leak) starts firing
 * extra messages.
 */
const PEER_BROADCAST_BYTES_BUDGET = new PerfBudget({
  name: "PeerHostService.broadcast bytes/sec",
  threshold: 200_000,
  windowMs: 1000,
  unit: "bytes",
});

/**
 * What the host sends its stations of the live run, per second, summed across
 * stations. A run is some tens of kilobytes packed, sent whole to a station as
 * it joins and as each new flight is flown, and only its changed parts in
 * between, paced under {@link LIVE_RUN_CEILING_BYTES}.
 */
const LIVE_RUN_BYTES_BUDGET = new PerfBudget({
  name: "PeerHostService.liveRun bytes/sec",
  threshold: 60_000,
  windowMs: 1000,
  unit: "bytes",
});

/** Whether a change to a run a station holds changes any of its samples, which a station is sent nearest first. */
const changesSamples = ({ set }: RunPatch): boolean =>
  "columns" in set ||
  "target" in set ||
  "stores" in set ||
  (set.delay !== undefined && "t" in set.delay);

/** Who a run is sent to: how to send, how many receive it, and whether `send` counts what it sends itself, as the broadcast does. */
interface RunRecipients {
  send: (msg: PeerMessage) => void;
  recipients: () => number;
  counted: boolean;
}

/** The longest a run's later pieces are spread over, in milliseconds. */
const LONGEST_RUN_SPREAD_MS = 48_000;

/**
 * How long to spread the later pieces of a run over: four fifths of the
 * shortest time between the last few runs, so the last piece lands before the
 * next run is due however unevenly they come. A first run, with nothing to go
 * by, is not spread.
 */
class RunSpread {
  private last: number | undefined;
  private readonly apart: number[] = [];

  next(now: number): number {
    if (this.last !== undefined) {
      this.apart.push(now - this.last);
      if (this.apart.length > 3) this.apart.shift();
    }
    this.last = now;
    if (this.apart.length === 0) return 0;
    return Math.min(LONGEST_RUN_SPREAD_MS, 0.8 * Math.min(...this.apart));
  }
}

/**
 * What the host sends its stations of the planning run it flies, per second,
 * summed across stations. A prediction is sent whole to a station as it joins
 * and only its changed parts after, a batch of runs at a time, paced under
 * {@link PLANNING_CEILING_BYTES}.
 */
const PLANNING_BYTES_BUDGET = new PerfBudget({
  name: "PeerHostService.planning bytes/sec",
  threshold: 120_000,
  windowMs: 1000,
  unit: "bytes",
});

/**
 * Cap on the *count* of broadcast messages per second. With ~150 keys
 * × 4 Hz × 1 peer, baseline is ~600/sec. Threshold at 1500 catches
 * doubled-up sends or an extra peer (currently expected use is 1–3
 * stations).
 */
const PEER_BROADCAST_COUNT_BUDGET = new PerfBudget({
  name: "PeerHostService.broadcast count/sec",
  threshold: 1500,
  windowMs: 1000,
  unit: "messages",
});

/** Hand `lookup`'s answer to `then`, at once when it is already known. */
function whenLooked(
  lookup: ApprovalLookup | Promise<ApprovalLookup>,
  then: (answer: ApprovalLookup) => void,
): void {
  if (lookup instanceof Promise) {
    void lookup.then(then, () => then({ approved: false }));
    return;
  }
  then(lookup);
}

/**
 * The subset of `MissionHistorySource`'s flight-history surface the peer
 * RPC dispatch actually touches: kept local (rather than importing the
 * concrete class) so this file doesn't need a runtime dependency on
 * `@ksp-gonogo/data`'s implementation, only its `FlightRecord`/
 * `FlightChapterRecord` types. Deliberately excludes `getCurrentFlight`/
 * `onFlightChange`: Missions have no live "currently recording" flight
 * concept (see `dispatchFlightRpc`'s `"getCurrent"` case).
 */
interface MissionHistoryFlightApi {
  listFlights(): Promise<FlightRecord[]>;
  listContractFinishes(): Promise<ContractFinish[]>;
  getFlight(id: string): Promise<FlightRecord | null>;
  exportFlight(id: string): Promise<unknown>;
  deleteFlight(id: string): Promise<void>;
  clearAllFlights(): Promise<void>;
  setFlightStarred(id: string, starred: boolean): Promise<void>;
  pruneFlightsKeepLatest(opts: { keepCount: number }): Promise<string[]>;
  addChapter(
    missionId: string,
    chapter: Omit<FlightChapterRecord, "id"> & { id?: string },
  ): Promise<FlightRecord | null>;
  updateChapter(
    missionId: string,
    chapterId: string,
    patch: Partial<Omit<FlightChapterRecord, "id">>,
  ): Promise<FlightRecord | null>;
  removeChapter(
    missionId: string,
    chapterId: string,
  ): Promise<FlightRecord | null>;
  onFlightListChange(cb: () => void): () => void;
}

type StationInfoListener = (
  peerId: string,
  info: {
    name: string;
    version?: string;
    buildTime?: string;
    /**
     * Stable per-device identity. Forwarded to subscribers, not only kept
     * for ghost eviction: a shared thread attributes a message to the device
     * rather than to a peer id that is fresh on every page load, so the
     * author of something said an hour ago is still the same person after
     * they refresh.
     */
    stationKey?: string;
    /** Which seat this peer is at. Absent means mission control. */
    seat?: Seat;
    /** The command centre a screen with its own connection to the game stands at. */
    centre?: string;
  },
) => void;
/** `epoch` is the timeline epoch the station's screen showed when the vote was cast, absent when it did not say. */
type GonogoVoteListener = (
  peerId: string,
  status: "go" | "no-go" | null,
  epoch?: number,
) => void;
/** `epoch` is the timeline epoch the station's screen showed when the abort was pressed, absent when it did not say. */
type GonogoAbortListener = (peerId: string, epoch?: number) => void;
type PeerLifecycleListener = (peerId: string) => void;
type WidgetPushListener = (
  peerId: string,
  msg: Extract<PeerMessage, { type: "widget-push" }>,
) => void;
type WidgetRecallListener = (peerId: string, widgetInstanceId: string) => void;
type AlarmAddListener = (
  peerId: string,
  msg: Extract<PeerMessage, { type: "alarm-add" }>,
) => void;
type FlightPlanWriteListener = (
  peerId: string,
  msg: Extract<
    PeerMessage,
    {
      type:
        | "flight-plan-save"
        | "flight-plan-remove"
        | "flight-plan-apply"
        | "flight-plan-launch"
        | "flight-plan-send"
        | "flight-plan-carry";
    }
  >,
) => void;
type AlarmUpdateListener = (
  peerId: string,
  msg: Extract<PeerMessage, { type: "alarm-update" }>,
) => void;
type AlarmDeleteListener = (peerId: string, id: string) => void;
type AlarmAcknowledgeListener = (peerId: string, id: string) => void;
type AlarmAckListener = (peerId: string) => void;
type AlarmWarpIntentListener = (peerId: string, index: number) => void;
type AlarmControlListener = (
  peerId: string,
  msg: Extract<PeerMessage, { type: "alarm-control" }>,
) => void;
type TriggerArmListener = (
  peerId: string,
  msg: Extract<PeerMessage, { type: "trigger-arm" }>,
) => void;
type TriggerCancelListener = (peerId: string, id: string) => void;
type NoteAddListener = (
  peerId: string,
  msg: Extract<PeerMessage, { type: "note-add" }>,
) => void;
type NoteUpdateListener = (
  peerId: string,
  msg: Extract<PeerMessage, { type: "note-update" }>,
) => void;
type NoteDeleteListener = (
  peerId: string,
  msg: Extract<PeerMessage, { type: "note-delete" }>,
) => void;
type NoteReorderListener = (
  peerId: string,
  msg: Extract<PeerMessage, { type: "note-reorder" }>,
) => void;

const APPROVED_SEATS_KEY = "gonogo.host.approvedSeats";

function readApprovedSeats(): Map<string, "station" | "pilot"> {
  const seats = new Map<string, "station" | "pilot">();
  try {
    const raw = globalThis.localStorage?.getItem(APPROVED_SEATS_KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : null;
    if (typeof parsed === "object" && parsed !== null) {
      for (const [id, seat] of Object.entries(parsed)) {
        if (seat === "station" || seat === "pilot") seats.set(id, seat);
      }
    }
  } catch {
    /* unreadable or no storage: seats are learned again as screens join */
  }
  return seats;
}

function writeApprovedSeats(seats: Map<string, "station" | "pilot">): void {
  try {
    globalThis.localStorage?.setItem(
      APPROVED_SEATS_KEY,
      JSON.stringify(Object.fromEntries(seats)),
    );
  } catch {
    /* storage refused: the seats last this page load */
  }
}

/** A screen that has joined and is waiting for the host to approve it. */
export interface PendingStation {
  peerId: string;
  /** The name the screen reported. */
  name: string;
  /** Set when the screen joins as a pilot; absent for a station. */
  seat?: "pilot";
}

/**
 * What a station that is not approved is told when it acts: a command, a
 * flight request, an Uplink call, a vote, an alarm, a note or a pushed widget.
 */
export const AWAITING_APPROVAL = "waiting for the host to approve this screen";

/**
 * Every message by which a station acts rather than reads. A station the main
 * screen has not approved has each of these refused, on the reply channel the
 * message has where it has one.
 */
/** The most answered station commands the host keeps for a station to claim. */
const STATION_RELAY_SETTLED_CAP = 512;

/** The most the answers kept for a claim come to between them, as JSON, beyond the newest one. */
export const STATION_RELAY_ANSWERS_MOST = 4_000_000;

/** How many commands called lost are still watched for a late answer to relay. */
const LATE_OUTCOME_RELAY_CAP = 64;

/** What the host holds of one station command dispatched on its behalf. */
interface StationRelay {
  /** The approved station that sent it, the only one that may claim it. */
  readonly stationId: string | undefined;
  /** The station's link now, moved to the claiming connection. */
  link: StationLink;
  accepted: PeerMessage | undefined;
  final: PeerMessage | undefined;
  /** What `final` writes as JSON, 0 until there is one. */
  finalSize: number;
}

const STATION_WRITES: ReadonlySet<PeerMessage["type"]> = new Set([
  "sitrep-command-request",
  "sitrep-command-group",
  "flight-rpc-request",
  "uplink-relay-request",
  "trigger-arm",
  "trigger-cancel",
  "gonogo-vote",
  "gonogo-abort",
  "widget-push",
  "widget-recall",
  "alarm-add",
  "flight-plan-save",
  "flight-plan-remove",
  "flight-plan-apply",
  "flight-plan-launch",
  "flight-plan-send",
  "flight-plan-carry",
  "alarm-update",
  "alarm-delete",
  "alarm-acknowledge",
  "alarm-ack-unscheduled-warp",
  "alarm-warp-intent",
  "alarm-control",
  "note-add",
  "note-update",
  "note-delete",
  "note-reorder",
]);

/**
 * Everything a station that is not approved may send: the two messages by
 * which it introduces itself, which is how the main screen comes to approve
 * it. Anything else it sends is refused.
 */
const WAITING_STATION_MAY_SEND: ReadonlySet<PeerMessage["type"]> = new Set([
  "station-info",
  "station-credential",
  "game-lookup",
]);

/**
 * What a station not yet approved has said about what it reads, kept for the
 * moment it is. A reconnecting station replays these as soon as its link
 * opens, and the game's answer on its approval takes a round trip, so they
 * arrive while it waits.
 */
interface HeldReads {
  vantage?: PeerMessage;
  topics: Map<string, PeerMessage>;
  rates: Map<string, PeerMessage>;
}

/** `meta` for a command reply the host writes itself rather than relays. */
const HOST_REPLY_META = {
  source: "sitrep-command-rpc",
  validAt: 0,
  seq: 0,
  deliveredAt: 0,
  vantage: "peer-relay",
  quality: Quality.OnRails,
  active: false,
  staleness: Staleness.Fresh,
  timelineEpoch: 0,
};

/**
 * Argument-tuple map for the host's `TypedListeners` registry. Each key's tuple
 * is the argument list its dispatcher handler derives and fires
 * (`gonogoVote` → `(peerId, status)`), so the tuple is the subscriber contract
 * and not the wire shape. Lifecycle keys (`id`, `peerConnect`, `shareCode`,
 * `reclaiming`) aren't wire messages at all; they live here so every host-side
 * event has one subscription mechanism rather than a hand-rolled field each.
 */
type HostEventMap = {
  id: [string | null];
  shareCode: [string];
  reclaiming: [boolean];
  stationInfo: Parameters<StationInfoListener>;
  stationPaths: [];
  gonogoVote: Parameters<GonogoVoteListener>;
  gonogoAbort: Parameters<GonogoAbortListener>;
  peerConnect: Parameters<PeerLifecycleListener>;
  requestedVantages: [readonly string[]];
  peerDisconnect: Parameters<PeerLifecycleListener>;
  widgetPush: Parameters<WidgetPushListener>;
  widgetRecall: Parameters<WidgetRecallListener>;
  alarmAdd: Parameters<AlarmAddListener>;
  flightPlanWrite: Parameters<FlightPlanWriteListener>;
  planningInput: [peerId: string, input: PlanningInput];
  alarmUpdate: Parameters<AlarmUpdateListener>;
  alarmDelete: Parameters<AlarmDeleteListener>;
  alarmAcknowledge: Parameters<AlarmAcknowledgeListener>;
  alarmAck: Parameters<AlarmAckListener>;
  alarmWarpIntent: Parameters<AlarmWarpIntentListener>;
  alarmControl: Parameters<AlarmControlListener>;
  triggerArm: Parameters<TriggerArmListener>;
  triggerCancel: Parameters<TriggerCancelListener>;
  noteAdd: Parameters<NoteAddListener>;
  noteUpdate: Parameters<NoteUpdateListener>;
  noteDelete: Parameters<NoteDeleteListener>;
  noteReorder: Parameters<NoteReorderListener>;
  centresChanged: [];
  planners: [];
  pendingStations: [readonly PendingStation[]];
  pendingStationLeft: [PendingStation];
};

const paceLogger = logger.tag("peer:pace");

/** The most main-thread time one slice of a subscribe replay takes before the next waits for a macrotask. */
const REPLAY_SLICE_MS = 8;

/** How often a host retries the broker id after it was taken, so the new host lands soon after the broker lets the old one go. */
export const HOST_RECLAIM_INTERVAL_MS = HOST_RETRY_INTERVAL_MS;
/** A subscribe replay waits while a station's send queue holds this much, well under the 256 KiB the pacer reads as falling behind. */
const REPLAY_QUEUE_BYTES = 64 * 1024;

/**
 * The bytes waiting to go out to a station, or null when they cannot be read: a
 * direct station's data channel says so itself, and a station through the
 * relay's endpoint by the endpoint's own report.
 */
function queuedBytes(conn: StationLink): number | null {
  if (conn instanceof EndpointConnection) return conn.queuedBytes;
  const channel: unknown = Reflect.get(conn, "dataChannel");
  if (typeof channel !== "object" || channel === null) return null;
  const amount: unknown = Reflect.get(channel, "bufferedAmount");
  return typeof amount === "number" ? amount : null;
}

export class PeerHostService {
  private peer: Peer | null = null;
  /** Open connections of approved stations: everything the host sends goes to these. */
  private connections: Set<StationLink> = new Set();
  /**
   * Open connections whose station the main screen has not approved. Each is
   * told only where its approval stands and why its requests are refused,
   * until `admit` moves it into `connections`.
   */
  private waiting: Set<StationLink> = new Set();
  private approvalBook: ApprovalBook | undefined;
  /** The seat the hosting screen sits at, told to every peer and to a join page's look-up. */
  private hostSeat: HostSeat = "main";
  /** The seat each connection reported in its `station-info`; absent is mission control. */
  private readonly connSeat = new WeakMap<StationLink, Seat>();
  private readonly seatListeners = new Set<() => void>();
  /** The seat each approved screen last joined at, by the id the game names it with, kept in this browser. */
  private readonly approvedSeats = readApprovedSeats();
  private approvalsUnsub: (() => void) | null = null;
  /** Each connection's approved station id, once its credential was found approved. */
  private readonly connStationId = new Map<StationLink, string>();
  /**
   * Each station command this host dispatched, by the station's request id, with
   * the link its answer goes to and the frames it has produced. A station that
   * lost its link or reloaded claims an answer by id on its new link, so the
   * record outlives the connection it was sent on.
   */
  private readonly stationRelays = new Map<string, StationRelay>();
  /** The sum of every held relay's `finalSize`. */
  private stationRelayAnswers = 0;
  /** Stops for the taps waiting on the answer to a command called lost, by request id, oldest first. */
  private readonly lateOutcomeRelays = new Map<string, () => void>();
  /** Single typed event registry replacing the former ~22 hand-rolled
   *  `ListenerSet` fields. The `onX` methods are thin wrappers over
   *  `events.on("x", cb)` and the dispatcher fires via `events.emit("x", ...)`,
   *  preserving the public API and listener-invocation order. */
  private readonly events = new TypedListeners<HostEventMap>();
  // Fresh per page-load. Stations compare against the last-seen value to
  // distinguish a transient broker reconnect (same token) from a genuine
  // host restart (new token), so widgets like GO/NO-GO can clear state
  // that would otherwise be re-broadcast from station memory and look
  // like persistence across a fresh launch.
  private readonly sessionToken = safeRandomUuid();
  // Direct map of host-owned data sources for backfillLatest. The global
  // registry isn't a safe lookup here: under tests the same JS process
  // hosts both host + station, and StationScreen overwrites the "data"
  // entry with a PCDS that has no cached values. PBDS registers itself
  // here on construction so the host always finds the wrapper that
  // forwards to the real source's cache.
  private readonly backfillSources = new Map<
    string,
    {
      getLatestValue?: (key: string) => unknown;
      schema?: () => Array<{ key: string }>;
      subscribe?: (key: string, cb: (value: unknown) => void) => () => void;
    }
  >();
  // Refcounted upstream subscribes for demand-only keys (`v.topology`,
  // `v.topologySeq`, `v.partState[...]`, `b.name[...]`, etc.): keys that
  // aren't in a source's static schema, so PeerBroadcastingDataSource
  // never subscribes to them at construction. Without this, a station's
  // `peer-data-subscribe` would only ever get a single back-fill of the
  // last cached value (which is whatever a host-side widget happened to
  // pull most recently), then go silent on subsequent updates.
  //
  // Map<sourceId, Map<key, { refCount, unsub }>>: refCount is the
  // number of peer connections that have asked for this (sourceId, key)
  // pair. When it hits zero we tear the upstream sub down.
  private readonly peerDrivenSubs = new Map<
    string,
    Map<string, { refCount: number; unsub: () => void }>
  >();
  // Operator's technical-analytics consent. Retained (not just broadcast
  // transiently) so it can be sent to each station on connect and
  // re-asserted to the relay on every heartbeat. Privacy-first default:
  // disabled until the host's consent service drives it via
  // setAnalyticsConsent.
  private analyticsConsent = false;
  private analyticsRunId: string | undefined;
  /** Where this screen is standing, retained so a peer that joins later is told on connect. */
  private commandCentre: string | null = null;
  /** Every screen planning by itself: the host as `"host"`, each station by its stationKey. */
  private readonly planners = new Map<string, string>();
  /** The planner id each station's connection reported under. */
  private readonly connPlanner = new Map<string, string>();
  private runningUplinks: RunningUplink[] | null = null;
  /** The main screen's flight plans and applied map, told to every approved peer. Absent until the screen has said. */
  private flightPlans: import("./PeerClientService").HostFlightPlans | null =
    null;
  private uplinkFailures: HostUplinkFailure[] = [];
  // peerId → stationKey, populated from incoming station-info. Used to
  // evict the ghost connection when a refreshed station rejoins with a
  // fresh peerId: without this the GO/NO-GO list shows the same station
  // twice for ~60 s while the broker times out the old conn.
  private peerIdToStationKey = new Map<string, string>();
  /** Each connection's credential, from its `station-info`. */
  private readonly connCredential = new Map<StationLink, string>();
  /** Stations waiting on the main screen, in the order they asked. */
  private pending: readonly PendingStation[] = [];

  // Download-once cache for Uplink bundle bytes, keyed by bundleUrl.
  // See handleUplinkBundleRequest and BundleFetchCache's own doc comment.
  private readonly bundleFetchCache = new BundleFetchCache();

  // Selective subscription state. Maps each connected StationLink to:
  //   - mode: "broadcast-all" (default) or "selective"
  //   - subs:  Map<sourceId, Set<key>> for selective mode
  // A peer in broadcast-all mode receives every data message; a peer in
  // selective mode receives only messages whose (sourceId, key) is in
  // its subs. Cleared on disconnect so a reconnecting station gets a
  // fresh broadcast-all baseline.
  private peerMode = new WeakMap<StationLink, "broadcast-all" | "selective">();
  /** Per station, what it was last sent of each field the mod sends only on change. */
  private readonly sentOnChange = new WeakMap<StationLink, SentOnChange>();
  /** Per station, the rate it is sent the fast Topics at. */
  private readonly pacers = new WeakMap<StationLink, StationPacer>();
  /** The replay of each Topic each station is being sent, so a newer one replaces it. */
  private readonly replays = new WeakMap<StationLink, Map<string, object>>();
  private paceTimer: ReturnType<typeof setInterval> | null = null;
  private paceLooks = 0;
  /** The newest live sample of each Topic that waits for a station's queue to clear, the Topic that has waited longest first. */
  private readonly heldSamples = new WeakMap<
    StationLink,
    Map<string, PeerMessage>
  >();
  /** The samples each station was not sent since its last pace line, because a newer one of the same Topic took their place. */
  private readonly shedSamples = new WeakMap<StationLink, number>();
  /** The bytes each station was sent since its last pace line, by Topic or message type. */
  private readonly sentBytes = new WeakMap<StationLink, Map<string, number>>();
  private readonly messageSizes = new WeakMap<PeerMessage, number>();
  private peerSubs = new WeakMap<StationLink, Map<string, Set<string>>>();

  /**
   * Which sitrep topics each station has told us it is reading. Per connection
   * because a claim dies with the `StationLink` that made it, and because
   * releasing on disconnect needs to know exactly which claims were that
   * station's rather than another's.
   *
   * A `Map` rather than a `WeakMap` so `reconcileSitrepSubs` can walk it: the
   * refcounts below are only as correct as the release events that feed them,
   * and reconstructing them from the live connections is what makes a missed
   * event recoverable. `dropConnection` and the reconcile both delete the
   * entry, so a connection is not held past its own teardown.
   */
  private readonly sitrepSubs = new Map<StationLink, Set<string>>();

  /*
   * The request ids of the window-opening presses each station sent. The mod
   * sends every window to the host's session, because a station's commands go
   * out through it, so this is what decides which station is shown which window.
   */
  private readonly windowPresses = new Map<StationLink, Set<string>>();

  /** Every id in `windowPresses`, for the host's own screen to tell a station's window from its own. */
  private readonly stationWindowPresses = new Set<string>();
  /**
   * Which upstream session each connection reads from, absent until it asks
   * for one. A pilot wants the craft's own vantage so its instruments run at
   * the craft's signal delay rather than the host's; a station that never asks
   * reads the host's, which is what every connection did before this existed.
   */
  private readonly connVantage = new Map<StationLink, string>();
  private readonly heldReads = new WeakMap<StationLink, HeldReads>();
  /** The rate tier each connection asks for on its topics, base ones left out. */
  private readonly connRates = new Map<
    StationLink,
    Map<string, DataRateTier>
  >();
  /**
   * The upstream rate requests held for each connection, by topic. Held only
   * while the connection reads the topic and its vantage has a sink, and
   * re-made whenever either changes, so a request always sits on the session
   * the connection reads from.
   */
  private readonly rateHolds = new Map<StationLink, Map<string, () => void>>();
  /**
   * How each open station connection is carried, read from `getStats()` once
   * it opens. `path` is null until the browser reports a selected pair.
   */
  private readonly stationPaths = new Map<
    string,
    { name: string | null; path: ConnectionPath | null }
  >();
  /** Connections already torn down, so a `close` after an ICE death is a no-op. */
  private readonly droppedConnections = new WeakSet<StationLink>();
  /**
   * One entry per topic any station is reading, refcounted across connections,
   * holding the host's own upstream subscription. Two stations reading the same
   * topic pull it from the mod once, and the last one leaving is what drops it.
   */
  private readonly sitrepTopicRefs = new Map<
    string,
    Map<string, { refCount: number; unsub: (() => void) | null }>
  >();
  /**
   * One upstream session per vantage anything is reading from, keyed the same
   * way as {@link connVantage}. `HOST_SESSION` is the host's own, supplied by
   * `SitrepPeerRelay`; it is absent before that mounts.
   *
   * Sessions are separate because the mod applies delay per subscriber keyed
   * on vantage, so two sessions at two vantages are the only way to get two
   * correctly-delayed streams out of one game. Merging them would mean
   * re-deriving one stream's delay from the other's, which nothing on the wire
   * carries enough information to do.
   */
  private readonly sitrepSinks = new Map<string, SitrepSubscriptionSink>();
  private hostJobs: HostJobs | undefined;
  /** The session a connection that chose no vantage reads from. */
  private plainSession: string = HOST_SESSION;

  /** The host's broker peer id: the *derived* `gonogo-host-<shareCode>-<slot>`
   *  form (not the operator-facing share code). Null until the broker
   *  confirms it with an `open`. Stations connect to this directly; the
   *  operator never sees it (they see `shareCode`). */
  peerId: string | null = null;
  /**
   * The join code stations enter, from the game's host record, so it is the
   * same whichever screen hosts. Both ends derive the broker peer id from it.
   * Empty until {@link adoptShareCode} is given one.
   */
  shareCode = defaultShareCode();
  /**
   * The mod's grant count when this screen took the host role, carried in
   * every `hello` so a station that hears from two hosts stays with the
   * newer, and used to pick the first broker slot to try.
   */
  private generation = 0;
  /** The slot of the share code's id ring the next Peer is opened under. */
  private slot = 0;
  /** Slots refused in a row since the last `open`, so a full ring falls back to the reclaim loop. */
  private slotsRefused = 0;
  /** The relay's station endpoint, which carries every station that joins while it is up. */
  readonly endpoint = new EndpointStations(
    stationsSocketUrl,
    HOST_RETRY_INTERVAL_MS,
    undefined,
    relayHasStationEndpoint,
  );
  private flightListChangeUnsub: (() => void) | null = null;
  /** True while we're retry-reclaiming the derived peer id after an
   *  `unavailable-id` (broker still holds a stale slot from an unclean
   *  prior tab). Drives the main-screen "Reclaiming your share code..."
   *  status. Cleared on the next successful `open`. */
  private reclaiming = false;
  /** Attempt count for the reclaim loop. Separate from the
   *  broker-reconnect backoff (which keeps the *same* id over a transient
   *  WS blip): reclaim destroys the dead Peer and walks the ring again
   *  until the broker frees a stale id (~30–60s). */
  private reclaimAttempt = 0;
  private reclaimTimer: ReturnType<typeof setTimeout> | null = null;
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  // Best-effort relay bookkeeping: the analytics-consent POST and the
  // periodic heartbeat that re-asserts it. The heartbeat starts on the first
  // PeerJS open and stops in stop().
  private analyticsPosted = false;
  private readonly deliveryMeter = new DeliveryMeter("host");
  private readonly shareMeter = new ShareMeter(
    () => this.planningShare !== null,
  );
  private readonly relayRegistration = new RelayRegistration({
    getHostId: () => this.shareCode,
    getConsent: () => this.analyticsConsent,
    getRunId: () => this.analyticsRunId,
  });
  // Exponential-backoff state for the broker-reconnect path. PeerJS's
  // `disconnected` event fires synchronously from the WS's `onclose`
  // handler: if the broker is unreachable or rate-limiting us, the
  // earlier "always reconnect immediately" handler turned that into a
  // ~10 reconnect/sec loop that kept us blocked indefinitely. Backoff
  // breaks the tight loop and lets a transient broker hiccup or rate
  // limit recover without operator intervention. Resets on every
  // successful `open`; cleared on stop().
  private brokerReconnectAttempt = 0;
  private brokerReconnectTimer: ReturnType<typeof setTimeout> | null = null;
  // Page-lifecycle listeners registered once in `start()` and removed in
  // `stop()`. Held as bound refs so they're REMOVABLE: an anonymous closure
  // per registration leaks across a StrictMode start→stop→start and
  // double-registers the pagehide/freeze/resume handlers on each remount.
  private lifecycleListenersAttached = false;
  private readonly onPageHide = () => this.destroyPeer();
  private readonly onBeforeUnload = () => this.destroyPeer();
  private readonly onFreeze = () => this.suspendBroker();
  private readonly onResume = () => this.resumeBroker();
  /** True between `start()` and `stop()`, which is while this screen holds the host role. */
  private running = false;

  async start() {
    this.running = true;
    if (this.shareCode === "") this.shareCode = defaultShareCode();
    this.slot = this.generation % HOST_PEER_SLOTS;
    this.slotsRefused = 0;
    this.deliveryMeter.start();
    this.shareMeter.start();
    // Stamp the log identity before anything that can fail, errors fired
    // pre-`open` (unavailable-id, a broker that never answers) otherwise
    // ship to Axiom with role "unknown" and no device id. `open` re-stamps
    // with the broker-confirmed peerId.
    logger.setIdentity({ role: "host", id: this.shareCode });
    this.endpoint.start();
    // Page-lifecycle listeners are registered ONCE per service lifetime
    // (idempotent guard) so a StrictMode start→stop→start cycle, or a
    // reclaim that re-opens the Peer: doesn't stack duplicate handlers.
    this.attachLifecycleListeners();
    this.startHeartbeat();
    this.approvalsUnsub ??=
      this.approvals().onChange?.(() => {
        for (const conn of [...this.waiting]) this.serveIfApproved(conn);
      }) ?? null;
    this.openPeer();
  }

  /**
   * Construct the PeerJS Peer claiming the *derived* `gonogo-host-<code>`
   * id and wire all of its events. Separate from `start()` so the reclaim
   * loop can re-open a fresh Peer (after the broker frees a stale slot)
   * without re-fetching ice config or re-registering page-lifecycle
   * listeners. The derived id is deterministic, so every open, first
   * launch, refresh, reclaim: targets the same broker slot.
   */
  private openPeer(): void {
    // A second Peer under the same derived id would leak the first and trip a permanent unavailable-id reclaim loop; the reclaim and regenerate paths null `this.peer` first.
    if (this.peer || this.shareCode === "") return;
    const peerId = deriveHostPeerId(this.shareCode, this.slot);
    const peer = new Peer(peerId, {
      ...peerBrokerOptions(),
      config: { iceServers: STUN_SERVERS },
    });
    this.peer = peer;
    traceBrokerSocket(peer, `host ${this.shareCode}`);

    this.peer.on("open", (id) => {
      this.peerId = id;
      // A successful open means the broker accepted our (derived) id, clear any in-flight reclaim and reset its backoff.
      if (this.reclaiming || this.reclaimTimer !== null) {
        if (this.reclaimTimer !== null) {
          clearTimeout(this.reclaimTimer);
          this.reclaimTimer = null;
        }
        this.reclaimAttempt = 0;
        this.setReclaiming(false);
      }
      this.slotsRefused = 0;
      // Reset the broker-reconnect backoff: a successful open means
      // whatever was wrong with the broker WS has cleared, and the next
      // disconnect should retry quickly. Without this reset, a long-
      // lived session that survives one bad-broker stretch would carry
      // a stale 30s backoff forever.
      this.brokerReconnectAttempt = 0;
      if (this.brokerReconnectTimer !== null) {
        clearTimeout(this.brokerReconnectTimer);
        this.brokerReconnectTimer = null;
      }
      // Tag every subsequent log entry with this device's identity. The
      // human-facing device id is the SHARE CODE (what the operator
      // shares); the broker peer id is the derived `gonogo-host-<code>`.
      logger.setIdentity({ role: "host", id: this.shareCode, peerId: id });
      logger.info(`[PeerHost] open: id=${id} (shareCode=${this.shareCode})`);
      this.events.emit("id", id);
      this.relayRegistration.startHeartbeat();
    });

    this.peer.on("connection", (conn) => this.takeStation(peer, conn));

    // PeerJS quirk: when the broker WebSocket drops, PeerJS sets
    // `peer.disconnected = true` and emits "disconnected", but it does
    // NOT reset that flag automatically when the WS comes back. As a
    // result `peer.connect()` keeps returning undefined forever even
    // though incoming connections still flow through (separate path).
    // Outgoing connects burn retries against this stuck flag. Calling `peer.reconnect()` here resets the flag and
    // re-handshakes with the broker.
    //
    // Backoff: PeerJS fires `disconnected` synchronously from the WS's
    // own `onclose`, so an immediate `peer.reconnect()` reopens a WS
    // that may immediately fail again, closing the door on a ~10/sec
    // tight loop that hammers the broker and keeps us blocked when
    // peerjs.com is rate-limiting or temporarily unreachable.
    // Exponential 500ms → 30s with a single in-flight timer; resets on
    // the next successful `open`.
    this.peer.on("disconnected", () => {
      if (this.peer !== peer) return;
      if (this.brokerReconnectTimer !== null) return; // already scheduled
      const attempt = ++this.brokerReconnectAttempt;
      const delayMs = Math.min(500 * 2 ** (attempt - 1), 30_000);
      logger.warn(
        `[PeerHost] broker disconnected: scheduling peer.reconnect() in ${delayMs}ms (attempt ${attempt})`,
      );
      this.brokerReconnectTimer = setTimeout(() => {
        this.brokerReconnectTimer = null;
        // A refusal before the first `open` destroys the Peer, which cannot reconnect: a new one takes its place.
        if (this.peer?.destroyed) {
          this.peer = null;
          this.openPeer();
          return;
        }
        try {
          this.peer?.reconnect();
        } catch (err) {
          logger.error(
            "[PeerHost] peer.reconnect() threw",
            err instanceof Error ? err : undefined,
          );
        }
      }, delayMs);
    });

    this.peer.on("error", (err) => {
      const peerErr = err as { type?: string };
      // `network` accompanies every broker drop (the `disconnected` handler
      // above owns the backed-off reconnect) and `unavailable-id` is owned
      // by the reclaim loop below: both are recovered automatically, so
      // they log at warn and the error stream stays meaningful.
      // `peer-unavailable` is a station that left before the endpoint's answer to it was sent.
      if (
        peerErr.type === "network" ||
        peerErr.type === "unavailable-id" ||
        peerErr.type === "peer-unavailable"
      ) {
        logger.warn(`[PeerHost] peer error (recovering): type=${peerErr.type}`);
      } else {
        logger.error("[PeerHost] peer error", err);
      }
      if (peerErr.type !== "unavailable-id") return;
      /*
       * The broker still holds this slot's id, almost always a prior tab or
       * process that didn't send a clean leave (a hung tab keeps it as long
       * as it hangs, a closed lid until the broker's own timeout). The code
       * owns a ring of ids and a station tries every one, so the next slot
       * is taken at once. Only a ring with every slot held waits, retrying
       * on the reclaim interval until the broker lets one go.
       */
      if (this.peer !== peer) return;
      this.slotsRefused += 1;
      this.slot = (this.slot + 1) % HOST_PEER_SLOTS;
      if (this.slotsRefused < HOST_PEER_SLOTS) {
        logger.warn(
          `[PeerHost] broker slot held: trying slot ${this.slot} of ${HOST_PEER_SLOTS}`,
        );
        this.destroyPeer();
        this.openPeer();
        return;
      }
      this.slotsRefused = 0;
      this.scheduleReclaim();
    });
  }

  /**
   * Serve one station's connection, whichever path it joined by: a PeerJS
   * data connection from the broker, or a link through the endpoint.
   * `earlier` is what the station sent while the connection was held
   * unserved, handled once it is served.
   */
  private acceptStation(conn: StationLink, earlier: unknown[] = []): void {
    logger.info(`[PeerHost] incoming connection from ${conn.peer}`);
    traceIceFromStart(conn);
    let served = false;
    const serve = () => {
      if (served) return;
      served = true;
      this.waiting.add(conn);
      // PeerJS can lose an open data connection without ever firing
      // `close`: the RTCPeerConnection goes silent and the events stop. A
      // station already watches for that on its own side and reconnects;
      // the host did not, so a departed station's claims stayed on the
      // sitrep refcount for the rest of the session and its reconnect added
      // a second set. Same detector the station uses, same grace window,
      // pointed at the same teardown `close` runs. Attached here rather than
      // on the `connection` event because the underlying peer connection is
      // only reliably readable once the connection is open.
      this.trackStationPath(conn);
      attachIceDiagnostics(conn, () => {
        /*
         * A station that closed its tab ends the data channel before ICE
         * reports anything, so a connection no longer open left cleanly.
         */
        this.dropConnection(conn, conn.open ? "ICE dead" : "closed");
        // Closed as well as forgotten: a link whose ICE recovers would otherwise keep delivering messages from a station the host has already let go.
        try {
          conn.close();
        } catch {
          /* already closed */
        }
      });
      logger.info(
        `[PeerHost] connection open: peer=${conn.peer}, waiting for approval`,
      );
      // Hello first: stations parse it before anything else so a major mismatch banner can appear without waiting for the schema round.
      conn.send({
        type: "hello",
        version: VERSION,
        buildTime: BUILD_TIME,
        sessionToken: this.sessionToken,
        generation: this.generation,
      } satisfies PeerMessage);
      // Sent before approval, so a station still waiting, or refused, can ship the logs that say why it never joined.
      conn.send(this.analyticsConsentMessage());
    };
    const receive = (raw: unknown) => {
      if (this.droppedConnections.has(conn)) return;
      const msg = asPeerMessage(raw);
      if (msg) this.handleIncoming(msg, conn);
    };
    conn.on("open", serve);
    conn.on("data", receive);
    conn.on("close", () => this.dropConnection(conn, "closed"));
    conn.on("error", (err) => {
      logger.error(`[PeerHost] connection error: peer=${conn.peer}`, err);
    });
    if (conn.open) serve();
    for (const raw of earlier) receive(raw);
  }

  /**
   * A station's data connection. One that carries an offer for the endpoint
   * joins through the endpoint while it is up, and the data connection is
   * held unserved in case the endpoint will not take the station, or the
   * station cannot reach it within `ENDPOINT_OPEN_MS`.
   */
  private takeStation(peer: Peer, conn: DataConnection): void {
    const join = readJoin(conn.metadata);
    if (join?.kind !== "join" || !this.endpoint.available) {
      this.acceptStation(conn);
      return;
    }
    const { conn: link, answer } = this.endpoint.join(conn.peer, join.sdp);
    this.acceptStation(link);
    let held: unknown[] | null = [];
    conn.on("data", (raw) => held?.push(raw));
    /* A station on another network reaches the endpoint only through a
       forwarded port. Without one its link never opens, and the data
       connection, which crosses the two networks' routers, is the path that
       carries it. */
    const fallback = setTimeout(() => {
      if (held === null) return;
      logger.info(
        `[PeerHost] ${conn.peer} did not reach the endpoint, serving it here directly`,
      );
      const earlier = held;
      held = null;
      link.close();
      if (this.peer === peer) this.acceptStation(conn, earlier);
    }, ENDPOINT_OPEN_MS);
    conn.on("close", () => clearTimeout(fallback));
    link.on("open", () => {
      if (held === null) return;
      clearTimeout(fallback);
      held = null;
      conn.close();
    });
    answer.then(
      (sdp) => {
        if (this.peer !== peer) return;
        /* The broker carries nothing to a station but PeerJS's own offers,
           so the answer rides one. The station closes it once read; closing
           it here as well covers a station that left first. */
        const carrier = peer.connect(conn.peer, {
          metadata: joinMetadata({ kind: "answer", id: join.id, sdp }),
        });
        setTimeout(() => carrier?.close(), ANSWER_CARRIER_MS);
      },
      (err: unknown) => {
        logger.warn(
          `[PeerHost] endpoint did not take ${conn.peer}, serving it here directly: ${err instanceof Error ? err.message : String(err)}`,
        );
        clearTimeout(fallback);
        if (held === null) return;
        const earlier = held;
        held = null;
        if (this.peer === peer) this.acceptStation(conn, earlier);
      },
    );
  }

  /**
   * Retry-reclaim the code's id ring once every slot answered
   * `unavailable-id`. Destroys the dead Peer, surfaces the "reclaiming"
   * status, and schedules a walk of the ring from the same slot after a fixed
   * interval. A screen only hosts while it holds the role, so it retries at a
   * steady pace until the broker's stale-slot timer (~30–60s) frees an id and
   * `open` clears it.
   */
  private scheduleReclaim(): void {
    this.setReclaiming(true);
    // Tear the dead Peer down so the next openPeer() starts clean. destroyPeer is idempotent, so a concurrent pagehide is harmless.
    this.destroyPeer();
    if (this.reclaimTimer !== null) return; // already scheduled
    const attempt = ++this.reclaimAttempt;
    const delayMs = HOST_RECLAIM_INTERVAL_MS;
    logger.warn(
      `[PeerHost] unavailable-id: reclaiming derived id in ${delayMs}ms (attempt ${attempt})`,
    );
    this.reclaimTimer = setTimeout(() => {
      this.reclaimTimer = null;
      this.openPeer();
    }, delayMs);
  }

  private setReclaiming(next: boolean): void {
    if (this.reclaiming === next) return;
    this.reclaiming = next;
    this.events.emit("reclaiming", next);
  }

  /**
   * Subscribe to reclaim status. Fires the current value immediately (so a
   * late subscriber: e.g. the Add Station modal opening mid-reclaim, sees
   * the right state) and on every change. The main screen surfaces a
   * "Reclaiming your share code..." status while true.
   */
  onReclaimingChange(cb: (reclaiming: boolean) => void): () => void {
    const unsub = this.events.on("reclaiming", cb);
    const value = this.reclaiming;
    queueMicrotask(() => cb(value));
    return unsub;
  }

  /** Whether the host is currently retry-reclaiming its derived id. */
  isReclaiming(): boolean {
    return this.reclaiming;
  }

  /**
   * Destroy the current Peer and null it out. Idempotent, safe to call
   * from a `pagehide`+`beforeunload` double-fire or after `stop()` has
   * already torn it down. Frees the broker slot immediately so a normal
   * refresh reclaims the derived id instantly.
   */
  private destroyPeer(): void {
    const peer = this.peer;
    if (!peer) return;
    this.peer = null;
    try {
      peer.destroy();
    } catch (err) {
      logger.error(
        "[PeerHost] peer.destroy() threw",
        err instanceof Error ? err : undefined,
      );
    }
  }

  /**
   * Register the page-lifecycle listeners exactly once. `pagehide` +
   * `beforeunload` both `destroyPeer()` so the broker frees the derived id
   * the instant the page goes away: letting a quick refresh re-claim it
   * without hitting `unavailable-id`. `freeze`/`resume` keep live data
   * channels up across laptop sleep. All handlers are bound refs so
   * `stop()` can remove them cleanly (StrictMode start→stop→start would
   * otherwise leak a fresh set each remount).
   */
  private attachLifecycleListeners(): void {
    if (this.lifecycleListenersAttached) return;
    this.lifecycleListenersAttached = true;
    if (typeof window !== "undefined") {
      window.addEventListener("pagehide", this.onPageHide);
      window.addEventListener("beforeunload", this.onBeforeUnload);
      window.addEventListener("pageshow", this.onResume);
    }
    if (typeof document !== "undefined") {
      document.addEventListener("freeze", this.onFreeze);
      document.addEventListener("resume", this.onResume);
    }
  }

  private detachLifecycleListeners(): void {
    if (!this.lifecycleListenersAttached) return;
    this.lifecycleListenersAttached = false;
    if (typeof window !== "undefined") {
      window.removeEventListener("pagehide", this.onPageHide);
      window.removeEventListener("beforeunload", this.onBeforeUnload);
      window.removeEventListener("pageshow", this.onResume);
    }
    if (typeof document !== "undefined") {
      document.removeEventListener("freeze", this.onFreeze);
      document.removeEventListener("resume", this.onResume);
    }
  }

  /**
   * Pre-emptive cleanup on tab freeze (Chrome Page Lifecycle API; fires
   * before the OS suspends the page on laptop sleep). `peer.disconnect()`
   * is the surgical move, not `destroy()`: it sends a clean leave to the
   * broker so the slot is released (avoiding the post-wake "ID is taken"
   * ghost) while keeping the underlying RTCPeerConnections + data channels
   * open so connected stations aren't torn down by the suspend cycle.
   */
  private suspendBroker(): void {
    // The endpoint holds one main screen at a time, so a frozen page lets go of it as well as the broker id.
    this.endpoint.stop();
    if (!this.peer) return;
    const p = this.peer as Peer & { disconnected?: boolean };
    if (p.disconnected) return;
    logger.info(
      "[PeerHost] page freezing: disconnecting broker (keeping live channels)",
    );
    try {
      this.peer.disconnect();
    } catch (err) {
      logger.error(
        "[PeerHost] peer.disconnect() threw on freeze",
        err instanceof Error ? err : undefined,
      );
    }
  }

  /**
   * On `resume`/`pageshow`, re-register with the broker against the same
   * (derived) id. Covers laptop wake and the bfcache-restore path.
   */
  private resumeBroker(): void {
    if (this.running) this.endpoint.start();
    if (!this.peer) return;
    const p = this.peer as Peer & {
      disconnected?: boolean;
      reconnect?: () => void;
    };
    // A destroyed Peer is replaced by the retry that its disconnect scheduled.
    if (!p.disconnected || p.destroyed) return;
    logger.info(
      "[PeerHost] page resuming: peer.reconnect() to re-register on broker",
    );
    try {
      p.reconnect?.();
    } catch (err) {
      logger.error(
        "[PeerHost] peer.reconnect() threw on resume",
        err instanceof Error ? err : undefined,
      );
    }
  }

  private findConnByPeerId(peerId: string): StationLink | null {
    for (const c of this.connections) if (c.peer === peerId) return c;
    return null;
  }

  /** The open connection for `peerId`, approved or still waiting. */
  private findOpenConn(peerId: string): StationLink | null {
    for (const c of this.waiting) if (c.peer === peerId) return c;
    return this.findConnByPeerId(peerId);
  }

  /**
   * Serve a waiting station whose credential the main screen has approved,
   * telling it so. Does nothing for one not approved or already served.
   */
  private serveIfApproved(conn: StationLink): void {
    if (!this.waiting.has(conn)) return;
    const credential = this.connCredential.get(conn);
    if (credential === undefined) return;
    whenLooked(this.approvals().lookup(credential), (answer) => {
      if (!answer.approved || !this.waiting.has(conn)) return;
      this.serveApproved(conn, answer.stationId);
    });
  }

  /** Tell a waiting station it is approved, and serve it. */
  private serveApproved(conn: StationLink, stationId: string): void {
    this.connStationId.set(conn, stationId);
    this.noteApprovedSeat(conn);
    this.setPending(this.pending.filter((p) => p.peerId !== conn.peer));
    conn.send({
      type: "station-approval",
      state: "approved",
    } satisfies PeerMessage);
    this.admit(conn);
  }

  /** The approvals in force: the game's once attached. */
  private approvals(): ApprovalBook {
    return this.approvalBook ?? defaultApprovals();
  }

  /**
   * Read and keep approvals through `book`, the game's record of them. Returns
   * the release.
   */
  attachApprovals(book: ApprovalBook): () => void {
    this.approvalBook = book;
    for (const conn of [...this.waiting]) this.serveIfApproved(conn);
    return () => {
      if (this.approvalBook === book) this.approvalBook = undefined;
    };
  }

  /**
   * Serve an approved station: move its connection into `connections` and
   * send it what a station needs on joining. Runs once per connection.
   */
  private admit(conn: StationLink): void {
    if (!this.waiting.delete(conn)) return;
    this.connections.add(conn);
    logger.info(
      `[PeerHost] station approved: peer=${conn.peer}, total=${this.connections.size}`,
    );
    this.sendSchema(conn);
    conn.send({
      type: "host-command-centre",
      centreId: this.commandCentre,
    } satisfies PeerMessage);
    conn.send({ type: "host-seat", seat: this.hostSeat } satisfies PeerMessage);
    conn.send({
      type: "planners",
      planners: this.getPlanners(),
    } satisfies PeerMessage);
    this.sendHeldLayer(conn);
    conn.send({
      type: "host-uplinks",
      uplinks: this.runningUplinks,
    } satisfies PeerMessage);
    conn.send({
      type: "host-uplink-failures",
      failures: this.uplinkFailures,
    } satisfies PeerMessage);
    if (this.flightPlans) {
      conn.send({
        type: "flight-plans",
        ...this.flightPlans,
      } satisfies PeerMessage);
    }
    this.sendHeldRun(conn);
    this.sendHeldShare(conn, "joined");
    // Missions have no live "currently recording" concept: a mission only
    // exists once StreamRecorder finishes and saveMission is called, so
    // there is never an in-progress flight to report. Send a
    // permanently-null snapshot for wire back-compat with stations that
    // listen for it (useFlight()'s live-current-flight badge simply never
    // lights up), and nudge the station to
    // (re)fetch its flight list so an open FlightsManager modal doesn't
    // sit on a stale "no flights" view.
    conn.send({
      type: "flight-change",
      flight: null,
    } satisfies PeerMessage);
    conn.send({ type: "flight-list-changed" } satisfies PeerMessage);
    // Lazy: wire the host's MissionHistorySource list-change broadcaster
    // on the first served station. The source isn't registered
    // synchronously: it imports the Uplink client modules first, so
    // doing this in start() races. Per-connection is too eager (we'd
    // subscribe every time), so we gate on a single attach.
    void this.attachFlightListChangeBroadcaster();
    this.events.emit("peerConnect", conn.peer);
    this.emitSeats();
    this.applyHeldReads(conn);
    this.announceRequestedVantages();
  }

  /** Remember what a waiting station says about what it reads, to apply when it is admitted. */
  private holdRead(msg: PeerMessage, conn: StationLink): void {
    let held = this.heldReads.get(conn);
    if (!held) {
      held = { topics: new Map(), rates: new Map() };
      this.heldReads.set(conn, held);
    }
    switch (msg.type) {
      case "sitrep-set-vantage":
        held.vantage = msg;
        return;
      case "sitrep-subscribe":
        held.topics.set(msg.topic, msg);
        return;
      case "sitrep-unsubscribe":
        held.topics.delete(msg.topic);
        return;
      case "sitrep-set-rate":
        held.rates.set(msg.topic, msg);
        return;
    }
  }

  /**
   * Act on what a station said while it waited, in the order a live one says
   * it: the vantage it reads from, the topics, their rate tiers.
   */
  private applyHeldReads(conn: StationLink): void {
    const held = this.heldReads.get(conn);
    if (!held) return;
    this.heldReads.delete(conn);
    const replay = [
      held.vantage,
      ...held.topics.values(),
      ...held.rates.values(),
    ];
    for (const msg of replay) {
      if (msg) this.dispatcher.dispatch(msg, conn);
    }
  }

  /**
   * Register a host-owned data source for back-fill on peer-data-subscribe.
   * Called by PeerBroadcastingDataSource on construction; the wrapper
   * forwards getLatestValue to the real source's cache. Using this map
   * instead of the global registry avoids a same-process race in tests
   * where StationScreen overwrites the "data" entry with a PCDS.
   */
  registerSourceForBackfill(
    sourceId: string,
    source: {
      getLatestValue?: (key: string) => unknown;
      schema?: () => Array<{ key: string }>;
      subscribe?: (key: string, cb: (value: unknown) => void) => () => void;
    },
  ): void {
    this.backfillSources.set(sourceId, source);
  }

  /**
   * Ensure an upstream subscribe is active for a demand-only key on
   * behalf of one or more peer connections. Schema keys are skipped,
   * `PeerBroadcastingDataSource` already broadcasts them from its
   * constructor-time subscribe loop, and adding a second subscriber
   * would double every broadcast (one PBDS-driven, one peer-driven).
   *
   * Refcount tracks how many peer connections have asked. The actual
   * upstream subscribe lives on the wrapped source; the broadcast
   * callback fires `this.broadcast` so the per-peer `peerSubs` filter
   * inside `broadcastData` delivers the sample only to peers that
   * subscribed.
   */
  private retainPeerDrivenSub(sourceId: string, key: string): void {
    const source = this.backfillSources.get(sourceId);
    if (!source?.subscribe) return;
    const schemaKeys = source.schema?.() ?? [];
    if (schemaKeys.some((k) => k.key === key)) return;
    let perSource = this.peerDrivenSubs.get(sourceId);
    if (!perSource) {
      perSource = new Map();
      this.peerDrivenSubs.set(sourceId, perSource);
    }
    const existing = perSource.get(key);
    if (existing) {
      existing.refCount += 1;
      return;
    }
    const unsub = source.subscribe(key, (value) => {
      this.broadcast({ type: "data", sourceId, key, value });
    });
    perSource.set(key, { refCount: 1, unsub });
  }

  /**
   * Forget a connection and everything held on its behalf. Called both from
   * PeerJS's own `close` and from the ICE liveness detector, which is why it
   * guards against running twice: a connection that goes silent and is later
   * closed must release its claims once, not twice.
   */
  private dropConnection(conn: StationLink, why: string): void {
    if (this.droppedConnections.has(conn)) return;
    this.droppedConnections.add(conn);
    const wasServed = this.connections.delete(conn);
    this.awaitingLayer.delete(conn);
    this.waiting.delete(conn);
    this.heldReads.delete(conn);
    for (const id of this.windowPresses.get(conn) ?? NO_PRESSES) {
      this.stationWindowPresses.delete(id);
    }
    this.windowPresses.delete(conn);
    if (this.stationPaths.delete(conn.peer)) this.events.emit("stationPaths");
    this.dropPlanner(conn.peer);
    this.peerIdToStationKey.delete(conn.peer);
    this.connCredential.delete(conn);
    this.connStationId.delete(conn);
    const leftPending = this.pending.find((p) => p.peerId === conn.peer);
    this.setPending(this.pending.filter((p) => p.peerId !== conn.peer));
    if (leftPending) this.events.emit("pendingStationLeft", leftPending);
    // Release any demand-only upstream subscribes held on behalf
    // of this peer. WeakMap-keyed by `conn`, so we must read it
    // before the conn drops out of scope. Without this, leaving
    // stations leak the per-key refCount and the upstream
    // subscribe stays pinned forever.
    const subs = this.peerSubs.get(conn);
    if (subs) {
      for (const [sourceId, keys] of subs) {
        for (const key of keys) {
          this.releasePeerDrivenSub(sourceId, key);
        }
      }
    }
    // Same rule for this station's sitrep topics: read the set before the
    // conn goes out of scope, or the refcount pins the upstream
    // subscription for the rest of the session.
    this.connRates.delete(conn);
    const claimed = this.sitrepSubs.get(conn);
    if (claimed) {
      for (const topic of [...claimed]) {
        this.releaseSitrepSub(conn, topic);
      }
    }
    this.sitrepSubs.delete(conn);
    // After the releases above, which read it to find the right refcount table.
    const hadVantage = this.connVantage.delete(conn);
    logger.info(
      `[PeerHost] connection ${why}: peer=${conn.peer}, total=${this.connections.size}`,
    );
    if (hadVantage || wasServed) this.announceRequestedVantages();
    if (wasServed) this.emitSeats();
    if (wasServed) this.events.emit("peerDisconnect", conn.peer);
  }

  /**
   * Rebuild the sitrep refcounts from the connections that are actually live,
   * dropping every claim held by one that is not. The refcounts decide what the
   * host pulls from the mod, and they are fed by events (`sitrep-unsubscribe`,
   * a connection dying) that can be missed: `stop()` clears the connection set
   * without releasing anything, and a connection can be dropped by a path that
   * never reaches `dropConnection`. Without this the count can only ever climb,
   * so the host keeps pulling topics for stations that are gone.
   *
   * Runs where the upstream subscriptions are rebuilt anyway, so the corrected
   * set is what gets re-established.
   */
  private reconcileSitrepSubs(): void {
    for (const [conn, claimed] of [...this.sitrepSubs]) {
      if (this.connections.has(conn)) continue;
      this.connRates.delete(conn);
      for (const topic of [...claimed]) {
        this.releaseSitrepSub(conn, topic);
      }
      this.sitrepSubs.delete(conn);
      this.connVantage.delete(conn);
    }
  }

  /**
   * Relay stations' commands through the host's own jobs connection, which sits
   * at the home command centre whatever the screen's picker says. Until one is
   * attached the commands go through whichever client is mounted, as on a
   * screen that holds no jobs connection of its own. Returns the release.
   */
  attachHostJobs(jobs: HostJobs): () => void {
    this.hostJobs = jobs;
    return () => {
      if (this.hostJobs === jobs) this.hostJobs = undefined;
    };
  }

  /**
   * The client a station's command is dispatched through. With a jobs
   * connection attached this never falls back to the mounted client, since that
   * one follows the screen's picker and would send the command from a centre
   * its sender was not told it is reading.
   */
  private commandClient(): TelemetryClient | undefined {
    return this.hostJobs ? this.hostJobs.client : getActiveTelemetryClient();
  }

  /**
   * What a command from `conn` is dispatched through: the host's client, except
   * for a connection following the active craft, whose own session sends it so
   * the mod picks the centre it leaves from. Undefined when that session is not
   * open.
   */
  private commandRouteFor(conn: StationLink): CommandRoute | undefined {
    const vantage = this.vantageOf(conn);
    if (vantage === FOLLOW_ACTIVE_CRAFT) {
      return this.sitrepSinks.get(vantage)?.command;
    }
    return this.commandClient();
  }

  /**
   * What a press that opens a game window from `conn` is dispatched through: the
   * session that reads for that connection, so the mod ties the window it opens
   * to the session the station's frames come from. A connection whose session
   * has no route of its own falls back to the usual one.
   */
  private windowCommandRouteFor(conn: StationLink): CommandRoute | undefined {
    return (
      this.sitrepSinks.get(this.vantageOf(conn))?.command ??
      this.commandRouteFor(conn)
    );
  }

  /**
   * Where a command from `conn` leaves from when the sender names no centre: the
   * centre its own session reads, and for a station on the host's session, the
   * centre the host's screen is showing it. Empty when the dispatching session
   * is already at the right centre, which is the case for a connection
   * following the active craft. Undefined when the connection's vantage is none
   * a command can be sent from.
   */
  private commandVantageFor(
    conn: StationLink,
    override?: string,
  ): string | undefined {
    if (override) return override;
    const connVantage = this.vantageOf(conn);
    if (connVantage === HOME_SESSION) return "";
    if (connVantage === FOLLOW_ACTIVE_CRAFT) return "";
    if (connVantage === HOST_SESSION) {
      return this.hostJobs?.plainStationVantage() ?? "";
    }
    return isCentreId(connVantage) ? connVantage : undefined;
  }

  /**
   * Point station subscription multiplexing at the host's live stream. Any
   * topic still claimed by a live connection is subscribed now, so a station
   * that connects before the relay mounts is not left unserved. The returned
   * detach drops every upstream subscription while keeping the refcounts, so a
   * remount re-establishes exactly what the stations still want.
   */
  attachSitrepSink(sink: SitrepSubscriptionSink): () => void {
    return this.attachSitrepSinkFor(HOST_SESSION, sink);
  }

  /**
   * The same, for one named vantage: the upstream session a connection reads
   * from when it has asked to observe from somewhere other than the host.
   *
   * A session per vantage rather than one session re-pointed, because the mod
   * keeps the chosen vantage per client session and applies each subscriber's
   * delay from it. Re-pointing the host's own session would move every station
   * with it, and the delay on a frame already in flight cannot be recomputed
   * at this end: nothing on the wire carries the delay it was sent under.
   */
  attachSitrepSinkFor(
    vantage: string,
    sink: SitrepSubscriptionSink,
  ): () => void {
    this.reconcileSitrepSubs();
    this.sitrepSinks.set(vantage, sink);
    for (const [topic, entry] of this.topicRefsFor(vantage)) {
      entry.unsub ??= sink.subscribe(topic);
    }
    this.syncRateHoldsAt(vantage);
    return () => {
      if (this.sitrepSinks.get(vantage) !== sink) return;
      for (const entry of this.topicRefsFor(vantage).values()) {
        entry.unsub?.();
        entry.unsub = null;
      }
      this.sitrepSinks.delete(vantage);
      this.syncRateHoldsAt(vantage);
    };
  }

  /**
   * Send `msg` only to the connections reading from `vantage`, and a relayed
   * frame of a Topic only to those of them that subscribe it.
   *
   * Broadcasting `msg` to every connection would be a lie, and an expensive
   * one: a station at the ground would be handed a pilot's live frames for
   * the same topic and could not tell them apart, since a frame does not say
   * what delay it travelled under.
   */
  broadcastToVantage(vantage: string, msg: PeerMessage): void {
    const topic =
      msg.type === "sitrep-frame" && "topic" in msg.message
        ? msg.message.topic
        : undefined;
    for (const conn of this.connections) {
      if (this.vantageOf(conn) !== vantage) continue;
      if (topic !== undefined && !this.sitrepSubs.get(conn)?.has(topic)) {
        continue;
      }
      this.transmit(conn, msg);
    }
  }

  /** Sends `msg` to every connection reading `topic` from `vantage`, and to no other. */
  broadcastToReaders(vantage: string, topic: string, msg: PeerMessage): void {
    for (const conn of this.connections) {
      if (this.vantageOf(conn) !== vantage) continue;
      if (!this.sitrepSubs.get(conn)?.has(topic)) continue;
      this.transmit(conn, msg);
    }
  }

  /** Every vantage some live connection is reading from, the host's own excluded. */
  requestedVantages(): string[] {
    const wanted = new Set<string>();
    for (const conn of this.connections) {
      const vantage = this.vantageOf(conn);
      if (vantage !== HOST_SESSION) wanted.add(vantage);
    }
    return [...wanted];
  }

  /**
   * Move `conn` to `vantage`, carrying whatever it is already reading across.
   *
   * The claims have to move rather than be re-asked for. A connection's topics
   * are refcounted per vantage, so leaving them behind would pin the old
   * session's subscriptions for the rest of the session and leave the new one
   * pulling nothing, and the peer has no reason to re-send a subscribe list it
   * has not changed. Re-claiming against the new vantage also subscribes them
   * upstream there, which is what makes the switch deliver anything at all.
   *
   * The cached frame each re-claim replays is the new session's, so the peer
   * sees that vantage's view of every topic it holds as soon as it arrives
   * rather than keeping the old one's until the next emission.
   */
  private setConnVantage(conn: StationLink, vantage: string | undefined): void {
    if (this.vantageOf(conn) === (vantage ?? this.plainSession)) return;
    const claimed = [...(this.sitrepSubs.get(conn) ?? [])];
    for (const topic of claimed) this.releaseSitrepSub(conn, topic);
    if (vantage === undefined) this.connVantage.delete(conn);
    else this.connVantage.set(conn, vantage);
    for (const topic of claimed) this.retainSitrepSub(conn, topic);
    this.announceRequestedVantages();
    this.events.emit("centresChanged");
  }

  /** Tell whoever owns the upstream sessions which vantages are wanted now. */
  private announceRequestedVantages(): void {
    this.events.emit("requestedVantages", this.requestedVantages());
  }

  /** Which upstream session `conn` reads from: the plain-station session until it asks otherwise. */
  private vantageOf(conn: StationLink): string {
    return this.connVantage.get(conn) ?? this.plainSession;
  }

  /**
   * Serve every connection that chose no vantage from a session at the home
   * command centre rather than from the hosting screen's own, for a host whose
   * screen stands aboard a craft. Set before any station connects. Returns the
   * release.
   */
  servePlainStationsAtHome(): () => void {
    this.plainSession = HOME_SESSION;
    this.announceRequestedVantages();
    this.events.emit("centresChanged");
    return () => {
      this.plainSession = HOST_SESSION;
      this.announceRequestedVantages();
      this.events.emit("centresChanged");
    };
  }

  /**
   * The refcount table for one vantage, created on demand. Per vantage because
   * two sessions holding the same topic are two real upstream subscriptions:
   * collapsing them to one count would drop both the moment either side let go.
   */
  private topicRefsFor(
    vantage: string,
  ): Map<string, { refCount: number; unsub: (() => void) | null }> {
    let refs = this.sitrepTopicRefs.get(vantage);
    if (!refs) {
      refs = new Map();
      this.sitrepTopicRefs.set(vantage, refs);
    }
    return refs;
  }

  /**
   * Record that `conn`'s station is reading `topic` and make sure the host is
   * subscribed to it. Idempotent per connection: a station re-sending its live
   * set after a reconnect must not inflate the refcount, and
   * `PeerTransport` replays that set on every fresh connection.
   */
  private retainSitrepSub(conn: StationLink, topic: string): void {
    let claimed = this.sitrepSubs.get(conn);
    if (!claimed) {
      claimed = new Set();
      this.sitrepSubs.set(conn, claimed);
    }
    if (claimed.has(topic)) return;
    claimed.add(topic);

    const vantage = this.vantageOf(conn);
    const refs = this.topicRefsFor(vantage);
    const existing = refs.get(topic);
    if (existing) {
      existing.refCount += 1;
    } else {
      refs.set(topic, {
        refCount: 1,
        unsub: this.sitrepSinks.get(vantage)?.subscribe(topic) ?? null,
      });
    }

    this.syncRateHold(conn, topic);

    // The host may have been subscribed to this for a while, in which case the
    // next frame is the only thing this station would otherwise see. Replay the
    // current one to it alone.
    this.replay(
      conn,
      topic,
      (this.sitrepSinks.get(vantage)?.cachedFrames(topic) ?? []).map(
        (cached) =>
          cached.type === "sitrep-frame" ? { ...cached, replay: true } : cached,
      ),
    );
  }

  /**
   * Send `frames`, a Topic's cached run oldest first, to the station that has
   * just subscribed it. The first frame (the subscribe ack when there is one)
   * and the newest go at once, so the station reads the Topic's current value
   * straight away; the rest of the run follows in slices of at most
   * `REPLAY_SLICE_MS` of work, each waiting until the station's send queue is
   * below `REPLAY_QUEUE_BYTES`. A run can be minutes of a fast Topic, and sent
   * in one go it stalls the main screen and fills the queue past what the
   * pacer reads as a station falling behind. The rest stops if the station
   * lets the Topic go, subscribes it again, or leaves.
   */
  private replay(
    conn: StationLink,
    topic: string,
    frames: readonly PeerMessage[],
  ): void {
    let replays = this.replays.get(conn);
    if (!replays) {
      replays = new Map();
      this.replays.set(conn, replays);
    }
    const run = {};
    replays.set(topic, run);
    const live = () =>
      this.replays.get(conn)?.get(topic) === run &&
      this.connections.has(conn) &&
      this.sitrepSubs.get(conn)?.has(topic) === true;

    const head = frames.slice(0, 1);
    const newest = frames.length > 1 ? frames.slice(-1) : [];
    for (const frame of [...head, ...newest]) this.transmit(conn, frame);
    const rest = frames.slice(1, -1);
    let next = 0;
    const slice = () => {
      if (!live()) return;
      const started = performance.now();
      while (
        next < rest.length &&
        performance.now() - started < REPLAY_SLICE_MS &&
        (queuedBytes(conn) ?? 0) < REPLAY_QUEUE_BYTES
      ) {
        this.transmit(conn, rest[next++]);
      }
      if (next < rest.length) {
        setTimeout(slice, 0);
        return;
      }
      if (replays.get(topic) === run) replays.delete(topic);
    };
    slice();
  }

  /**
   * Make the upstream rate request held for `conn` on `topic` match what it
   * asks for now: released, and made again on the session it reads from while
   * it reads the topic and that session has a sink.
   */
  private syncRateHold(conn: StationLink, topic: string): void {
    const holds = this.rateHolds.get(conn);
    holds?.get(topic)?.();
    holds?.delete(topic);
    if (holds?.size === 0) this.rateHolds.delete(conn);

    const tier = this.connRates.get(conn)?.get(topic);
    if (tier === undefined || !this.sitrepSubs.get(conn)?.has(topic)) return;
    const sink = this.sitrepSinks.get(this.vantageOf(conn));
    if (!sink) return;
    let held = this.rateHolds.get(conn);
    if (!held) {
      held = new Map();
      this.rateHolds.set(conn, held);
    }
    held.set(topic, sink.requestRate(topic, tier));
  }

  /** {@link syncRateHold} for every topic of every connection reading from `vantage`. */
  private syncRateHoldsAt(vantage: string): void {
    for (const [conn, rates] of this.connRates) {
      if (this.vantageOf(conn) !== vantage) continue;
      for (const topic of rates.keys()) this.syncRateHold(conn, topic);
    }
  }

  private releaseSitrepSub(conn: StationLink, topic: string): void {
    const claimed = this.sitrepSubs.get(conn);
    if (!claimed?.delete(topic)) return;
    this.heldSamples.get(conn)?.delete(topic);
    if (claimed.size === 0) this.sitrepSubs.delete(conn);
    this.syncRateHold(conn, topic);
    const vantage = this.vantageOf(conn);
    const refs = this.sitrepTopicRefs.get(vantage);
    const entry = refs?.get(topic);
    if (!refs || !entry) return;
    entry.refCount -= 1;
    if (entry.refCount <= 0) {
      entry.unsub?.();
      refs.delete(topic);
      // The host's own table is kept even when empty: it is re-populated by
      // every station and `attachSitrepSink` walks it on remount. A vantage
      // nobody reads from any more is a session to be closed, so its table
      // goes with it.
      if (refs.size === 0 && vantage !== HOST_SESSION) {
        this.sitrepTopicRefs.delete(vantage);
      }
    }
  }

  private releasePeerDrivenSub(sourceId: string, key: string): void {
    const perSource = this.peerDrivenSubs.get(sourceId);
    const entry = perSource?.get(key);
    if (!entry || !perSource) return;
    entry.refCount -= 1;
    if (entry.refCount <= 0) {
      entry.unsub();
      perSource.delete(key);
      if (perSource.size === 0) this.peerDrivenSubs.delete(sourceId);
    }
  }

  /**
   * Push the latest cached value of each `keys` entry down a single conn.
   * Called from the `peer-data-subscribe` handler so a freshly-mounted
   * widget gets the current value immediately rather than waiting for
   * the next change. Without this back-fill, low-rate keys like
   * `v.situationString`, `v.body`, `sci.*`, `career.*` look broken on
   * any station that mounts a widget after the value last changed.
   *
   * Silent no-op if the source doesn't expose `getLatestValue` (e.g. a
   * stream source) or the value hasn't been cached yet (key has never
   * been emitted on the host side).
   */
  private backfillLatest(
    conn: StationLink,
    sourceId: string,
    keys: readonly string[],
  ): void {
    if (keys.length === 0) return;
    const source = this.backfillSources.get(sourceId);
    const getLatest = source?.getLatestValue;
    if (typeof getLatest !== "function") return;
    for (const key of keys) {
      const value = getLatest.call(source, key);
      if (value === undefined) continue;
      conn.send({ type: "data", sourceId, key, value } satisfies PeerMessage);
    }
  }

  /**
   * Set the operator's technical-analytics consent and the run it belongs
   * to. Retains both,
   * broadcasts it to every connected station, and POSTs it to the relay
   * config broker so the relay learns the new state. Idempotent on
   * no-change: a repeat call does not re-POST, the heartbeat does that, so a
   * relay that restarted re-learns the current value within one beat.
   * Called by the main screen's AnalyticsConsentHost on mount + change.
   */
  setAnalyticsConsent(enabled: boolean, runId?: string): void {
    const changed =
      this.analyticsConsent !== enabled || this.analyticsRunId !== runId;
    this.analyticsConsent = enabled;
    this.analyticsRunId = runId;
    if (changed) {
      this.broadcast(this.analyticsConsentMessage());
    }
    if (changed || !this.analyticsPosted) {
      this.analyticsPosted = true;
      void this.relayRegistration.postAnalyticsConfig();
    }
  }

  private analyticsConsentMessage(): PeerMessage {
    return this.analyticsRunId === undefined
      ? { type: "analytics-consent", enabled: this.analyticsConsent }
      : {
          type: "analytics-consent",
          enabled: this.analyticsConsent,
          runId: this.analyticsRunId,
        };
  }

  private modeLayer: ModeLayer | null = null;
  private liveRun: RelayedRun | null = null;

  /**
   * Record the live run the main screen flies and send every station it, so a
   * station reads the same modelled figures with no simulation of its own.
   * Called with `null` when the host has none.
   */
  setLiveRun(run: RelayedRun | null): void {
    this.liveRun = run;
    if (!run) this.runTakenAway = true;
    /* One send waits at a time and takes whatever is latest when its turn comes, so runs set faster than they can go out are merged. */
    if (this.runDue) return;
    this.runDue = true;
    this.runQueue = this.runQueue.then(() => this.sendLatestRun());
  }

  /* The run every station holds, or is being sent ahead of anything sent after it. */
  private sentRun: RelayedRun | null = null;
  private runDue = false;
  /* The message of the run being sent. A station joins pieces in the order they land, so one message's pieces all go before the next message's first. */
  private runMessage: Promise<unknown> = Promise.resolve();
  /* Whether the host has had no run since the last send. A station reads on in the run before while the next arrives, so it is told of this even where a run has followed. */
  private runTakenAway = false;
  private runQueue: Promise<void> = Promise.resolve();
  private readonly runsSentLately = new SentWindow();

  private async sendLatestRun(): Promise<void> {
    this.runDue = false;
    const run = this.liveRun;
    const takenAway = this.runTakenAway && this.sentRun !== null;
    this.runTakenAway = false;
    const held = takenAway ? null : this.sentRun;
    this.sentRun = run;
    if (this.connections.size === 0) return;
    const patch = held && run ? runPatch(held, run) : undefined;
    if (held && run && !patch) return;
    const everyone = {
      send: (msg: PeerMessage) => this.broadcast(msg),
      recipients: () => this.connections.size,
      counted: true,
    };
    if (takenAway && run)
      await this.sendRunMessage(
        null,
        { type: "live-run", run: null },
        everyone,
      );
    if (run && (!patch || changesSamples(patch))) {
      const now = this.layerNow();
      const spread = this.runSpread.next(now);
      await this.streamRun(run, everyone, spread, false);
      return;
    }
    if (!run) this.runStream = null;
    await this.sendRunMessage(
      patch ?? run,
      patch ? { type: "live-run-patch", patch } : { type: "live-run", run },
      everyone,
    );
  }

  /** The whole run, to a station that has just joined, in its turn among the runs going out. */
  private sendHeldRun(conn: StationLink): void {
    this.runQueue = this.runQueue.then(async () => {
      const run = this.sentRun;
      const to = {
        send: (msg: PeerMessage) => conn.send(msg),
        recipients: () => 1,
        counted: false,
      };
      /* A station that joins may hold a run from a host it was joined to before, which is not this host's. */
      if (!run) {
        await this.sendRunMessage(null, { type: "live-run", run: null }, to);
        return;
      }
      await this.streamRun(run, to, 0, true);
    });
  }

  /* The run whose later pieces are going out to every station, which a newer run takes the place of. */
  private runStream: RelayedRun | null = null;
  private readonly runSpread = new RunSpread();

  /**
   * Sends `run` nearest first: the piece that holds the samples just ahead of
   * the craft at once, and each later piece in its turn across `spreadMs`, so
   * a station reads the near part as soon as the first piece lands and what it
   * is sent of a run is level between one run and the next. The later pieces
   * of a run sent to every station go out beside whatever is sent after it,
   * and stop when a newer run starts.
   */
  private async streamRun(
    run: RelayedRun,
    to: RunRecipients,
    spreadMs: number,
    inTurn: boolean,
  ): Promise<void> {
    const whole: PeerMessage = { type: "live-run", run };
    const { head, tails } = cutRun(run);
    if (!inTurn) this.runStream = tails.length > 0 && canPack() ? run : null;
    if (tails.length === 0 || !canPack()) {
      await this.sendRunMessage(run, whole, to);
      return;
    }
    if (!(await this.sendRunMessage(head, whole, to))) return;
    const rest = async () => {
      const started = this.layerNow();
      for (const [k, tail] of tails.entries()) {
        const due = started + (spreadMs * (k + 1)) / tails.length;
        while (this.layerNow() < due && (inTurn || this.runStream === run))
          await this.layerPause(PACING_LOOK_MS);
        const stillHeld = () => inTurn || this.runStream === run;
        if (!(await this.sendRunMessage(tail, whole, to, stillHeld))) return;
      }
      if (this.runStream === run) this.runStream = null;
    };
    if (inTurn) {
      await rest();
      return;
    }
    void rest().catch((error) => {
      logger.warn("The rest of a live run could not be sent", {
        error: error instanceof Error ? error.message : String(error),
      });
    });
  }

  /**
   * Sends `content` once the message of the run ahead of it has gone whole, and
   * not at all if `wanted` says by then that a newer run has taken its place.
   * True when what was sent was `content`.
   */
  private sendRunMessage(
    content: unknown,
    plain: PeerMessage,
    to: RunRecipients,
    wanted: () => boolean = () => true,
  ): Promise<boolean> {
    const sent = this.runMessage.then(() =>
      wanted() ? this.sendRunPieces(content, plain, to) : false,
    );
    this.runMessage = sent.catch(() => undefined);
    return sent;
  }

  /**
   * Sends `content` packed where this browser can, as `plain` where it cannot,
   * each piece once the run's own budget has room for it. True when what was
   * sent was `content`, false when it was `plain` or there was nobody to send to.
   */
  private async sendRunPieces(
    content: unknown,
    plain: PeerMessage,
    { send, recipients, counted }: RunRecipients,
  ): Promise<boolean> {
    let gz: Uint8Array | undefined;
    if (content !== null && canPack()) {
      try {
        gz = await pack(content);
      } catch {
        gz = undefined;
      }
    }
    const to = recipients();
    if (to === 0) return false;
    if (!gz) {
      LIVE_RUN_BYTES_BUDGET.record(weightOf(plain) * to);
      send(plain);
      return false;
    }
    const cut = pieces(gz, Math.floor(LAYER_PIECE_BYTES / to));
    for (const [index, piece] of cut.entries()) {
      const bytes = piece.byteLength * to;
      let waited = 0;
      while (
        this.runsSentLately.total(this.layerNow()) + bytes >
          LIVE_RUN_CEILING_BYTES ||
        (this.sentInTheWindow() + bytes > LAYER_CEILING_BYTES &&
          waited < LAYER_LONGEST_WAIT_MS)
      ) {
        await this.layerPause(PACING_LOOK_MS);
        waited += PACING_LOOK_MS;
      }
      LIVE_RUN_BYTES_BUDGET.record(bytes);
      this.runsSentLately.note(bytes, this.layerNow());
      send(
        cut.length === 1
          ? { type: "live-run-packed", gz: piece }
          : {
              type: "live-run-packed",
              gz: piece,
              part: { index, of: cut.length },
            },
      );
      if (!counted) this.noteSent(bytes);
    }
    return true;
  }

  private planningShare: PlanningShared | null = null;
  /* The share every station holds, or is being sent ahead of anything sent after it, and its number. */
  private sentShare: PlanningShared | null = null;
  private shareSeq = 0;
  private shareDue = false;
  private shareQueue: Promise<void> = Promise.resolve();
  private readonly sharesSentLately = new SentWindow();

  /**
   * Record the planning run this screen flies for every screen and send every
   * station what of it they do not hold yet. Called with `null` when it flies
   * none.
   */
  setPlanningShare(share: PlanningShared | null): void {
    this.planningShare = share;
    /* One send waits at a time and takes whatever is latest when its turn comes, so changes made faster than they can go out are merged. */
    if (this.shareDue) return;
    this.shareDue = true;
    this.shareQueue = this.shareQueue.then(() => this.sendLatestShare());
  }

  /** Notified with each change a station asks of the planning run, from a seat planning is on for. */
  onPlanningInput(
    cb: (peerId: string, input: PlanningInput) => void,
  ): () => void {
    return this.events.on("planningInput", cb);
  }

  private async sendLatestShare(): Promise<void> {
    this.shareDue = false;
    const held = this.sentShare;
    const share = this.planningShare;
    if (held === share) return;
    const delta = share ? planningShareDelta(held ?? undefined, share) : null;
    this.sentShare = share;
    if (share && !delta) return;
    try {
      await this.sendShareDelta(delta);
    } catch (error) {
      /* What the stations hold is no longer known, so the next share goes whole. */
      this.sentShare = null;
      shareFailed({ via: "sendLatestShare" }, delta, error);
    }
  }

  private async sendShareDelta(
    delta: PlanningShareDelta | null | undefined,
  ): Promise<void> {
    const base = this.shareSeq;
    this.shareSeq += 1;
    if (this.connections.size === 0) return;
    const seq = this.shareSeq;
    const broadcast = (msg: PeerMessage) => this.broadcast(msg);
    const everyone = () => this.connections.size;
    /* The output's frames, most of a new result's size, follow the rest of the change, so a station has the Timeline and the runs while they are on their way. */
    const { frames, ...rest } = delta?.output?.set ?? {};
    const split =
      delta?.output && frames !== undefined && Object.keys(rest).length > 0;
    let bytes = await this.sendShareMessage(
      {
        type: "planning-share",
        seq,
        base,
        delta:
          delta &&
          planningToWire(
            split && delta.output
              ? { ...delta, output: { ...delta.output, set: rest } }
              : delta,
          ),
      },
      broadcast,
      everyone,
      true,
    );
    if (split && everyone() > 0)
      bytes += await this.sendShareMessage(
        {
          type: "planning-share",
          seq,
          base: seq,
          delta: planningToWire({ output: { set: { frames } } }),
        },
        broadcast,
        everyone,
        true,
      );
    if (bytes > 0)
      this.shareMeter.record({ via: "sendLatestShare" }, delta ?? null, bytes);
  }

  /**
   * The whole share, to a station that has just joined or asked, in its turn
   * among the shares going out. The output's frames, most of its size, follow
   * the rest, so the station has the Timeline and the predicted paths while
   * they are still on their way.
   */
  private sendHeldShare(conn: StationLink, why: "joined" | "asked"): void {
    this.shareQueue = this.shareQueue.then(async () => {
      const share = this.sentShare;
      if (!share || !this.connections.has(conn)) return;
      const whole = planningShareDelta(undefined, share);
      try {
        await this.sendWholeShare(conn, why, whole);
      } catch (error) {
        shareFailed({ via: "sendHeldShare", why }, whole, error);
      }
    });
  }

  private async sendWholeShare(
    conn: StationLink,
    why: "joined" | "asked",
    whole: PlanningShareDelta | undefined,
  ): Promise<void> {
    const seq = this.shareSeq;
    const set = whole?.output ? whole.output.set : undefined;
    const { frames, ...rest } = set ?? {};
    const send = (msg: PeerMessage) => conn.send(msg);
    const held = () => (this.connections.has(conn) ? 1 : 0);
    let bytes = await this.sendShareMessage(
      {
        type: "planning-share",
        seq,
        delta: planningToWire(
          frames && whole ? { ...whole, output: { set: rest } } : whole,
        ),
      },
      send,
      held,
      false,
    );
    if (frames && this.connections.has(conn))
      bytes += await this.sendShareMessage(
        {
          type: "planning-share",
          seq,
          base: seq,
          delta: planningToWire({ output: { set: { frames } } }),
        },
        send,
        held,
        false,
      );
    if (bytes > 0)
      this.shareMeter.record(
        { via: "sendHeldShare", why },
        whole ?? null,
        bytes,
      );
  }

  /** Sends `plain` packed where this browser can, as itself where it cannot, each piece once the planning run's own budget has room for it. Resolves with the bytes sent, over every recipient. */
  private async sendShareMessage(
    plain: Extract<PeerMessage, { type: "planning-share" }>,
    send: (msg: PeerMessage) => void,
    recipients: () => number,
    /** True when `send` is the broadcast, which counts what it sends itself. */
    counted: boolean,
  ): Promise<number> {
    let gz: Uint8Array | undefined;
    if (plain.delta !== null && canPack()) {
      try {
        gz = await pack(plain);
      } catch {
        gz = undefined;
      }
    }
    const to = recipients();
    if (to === 0) return 0;
    if (!gz) {
      const bytes = weightOf(plain) * to;
      PLANNING_BYTES_BUDGET.record(bytes);
      send(plain);
      return bytes;
    }
    let sent = 0;
    const cut = pieces(gz, Math.floor(LAYER_PIECE_BYTES / to));
    for (const [index, piece] of cut.entries()) {
      const bytes = piece.byteLength * to;
      let waited = 0;
      while (
        recipients() > 0 &&
        (this.sharesSentLately.total(this.layerNow()) + bytes >
          PLANNING_CEILING_BYTES ||
          (this.sentInTheWindow() + bytes > LAYER_CEILING_BYTES &&
            waited < LAYER_LONGEST_WAIT_MS))
      ) {
        await this.layerPause(PACING_LOOK_MS);
        waited += PACING_LOOK_MS;
      }
      /* A station that left, or a host that stopped, while the pieces before this one went is sent no more of it. */
      if (recipients() === 0) return sent;
      sent += bytes;
      PLANNING_BYTES_BUDGET.record(bytes);
      this.sharesSentLately.note(bytes, this.layerNow());
      send(
        cut.length === 1
          ? { type: "planning-share-packed", gz: piece }
          : {
              type: "planning-share-packed",
              gz: piece,
              part: { index, of: cut.length },
            },
      );
      if (!counted) this.noteSent(bytes);
    }
    return sent;
  }

  /* The layer every station not in `awaitingLayer` holds, which the next one sent is a change to. */
  private sentLayer: ModeLayer | null = null;
  /* The stations that have joined and not been sent a whole layer yet. They are left out of the layers going to all, since they hold nothing for a change to be made to and have not had the pieces already gone. */
  private readonly awaitingLayer = new Set<StationLink>();
  private layerDue = false;

  /**
   * Record what the dashboard's mode shows and send every station what of it they do not hold yet.
   * Called by the main screen whenever its mode's source supplies it again,
   * and with `null` when the dashboard returns to live.
   */
  setModeLayer(layer: ModeLayer | null): void {
    if (this.modeLayer === layer) return;
    this.modeLayer = layer;
    /* One send waits at a time and takes whatever is latest when its turn comes, so layers set faster than they can go out are merged. */
    if (this.layerDue) return;
    this.layerDue = true;
    this.layerQueue = this.layerQueue.then(() => this.sendLatestLayer());
  }

  private async sendLatestLayer(): Promise<void> {
    this.layerDue = false;
    const held = this.sentLayer;
    const layer = this.modeLayer;
    if (held === layer) return;
    /* Every station holds the layer sent last, so only what has changed since goes out: a batch of a prediction's runs is sent as those runs alone. A station that joins later is sent the whole layer. */
    const delta = layer ? layerDelta(held, layer) : undefined;
    const sent = await this.sendLayer(
      delta
        ? {
            type: "mode-layer",
            layer: delta.layer,
            ...(delta.reuse ? { reuse: delta.reuse } : {}),
          }
        : { type: "mode-layer", layer: null },
      layer,
      (msg) => this.broadcast(msg, this.holdingLayer()),
      () => this.holdingLayer().size,
      true,
    );
    if (sent) this.sentLayer = layer;
  }

  private holdingLayer(): ReadonlySet<StationLink> {
    return new Set(
      [...this.connections].filter((conn) => !this.awaitingLayer.has(conn)),
    );
  }

  /** The whole layer, to a station that has just joined, in its turn among the layers going out. */
  private sendHeldLayer(conn: StationLink): void {
    this.awaitingLayer.add(conn);
    this.layerQueue = this.layerQueue.then(async () => {
      if (!this.connections.has(conn)) return;
      const layer = this.sentLayer;
      const sent = await this.sendLayer(
        { type: "mode-layer", layer },
        layer,
        (msg) => conn.send(msg),
        () => 1,
        false,
      );
      /* A layer dropped part way is followed by the one that overtook it, which this goes again after. */
      if (!sent) this.sendHeldLayer(conn);
      else this.awaitingLayer.delete(conn);
    });
  }

  /* Whether the mode has left the entry `layer` is of, which no station has a use for from then on. */
  private isOvertaken(layer: ModeLayer): boolean {
    const now = this.modeLayer;
    return !now || now.mode !== layer.mode || now.entry !== layer.entry;
  }

  /*
   * Layers go out one after another in the order they were set, since packing
   * takes a moment and a later layer must not overtake an earlier one. Each is
   * gzipped where this browser can and sent in small pieces, each piece only
   * once everything this host has sent in the last second, the live Topics it
   * relays included, leaves room for it under LAYER_CEILING_BYTES. A layer of
   * an entry the mode has left is dropped between two pieces, so the new
   * entry's layer is not kept waiting behind it; a station starts again at the
   * next first piece.
   */
  private layerQueue: Promise<void> = Promise.resolve();

  /** Waits between two looks at whether a piece of a layer can go. Replaced in a test, which does not wait. */
  layerPause: (ms: number) => Promise<void> = (ms) =>
    new Promise((resolve) => setTimeout(resolve, ms));

  /** The clock the pacing reads, in milliseconds. Replaced in a test. */
  layerNow: () => number = () => performance.now();

  /* What this host sent its stations lately, for the pacing to add up. */
  private readonly sentLately = new SentWindow();

  private noteSent(bytes: number): void {
    this.sentLately.note(bytes, this.layerNow());
  }

  private sentInTheWindow(): number {
    return this.sentLately.total(this.layerNow());
  }

  /** Resolves to false when the layer was dropped before a station had all of it. */
  private async sendLayer(
    message: Extract<PeerMessage, { type: "mode-layer" }>,
    /** The whole layer `message` is, or is a change to. */
    layer: ModeLayer | null,
    send: (msg: PeerMessage) => void,
    recipients: () => number,
    /** True when `send` is the broadcast, which counts what it sends itself. */
    counted: boolean,
  ): Promise<boolean> {
    const to = recipients();
    if (!message.layer || to === 0 || !canPack()) {
      send(message);
      return true;
    }
    let gz: Uint8Array;
    try {
      gz = await pack(message);
    } catch {
      send(message);
      return true;
    }
    const cut = pieces(gz, Math.floor(LAYER_PIECE_BYTES / to));
    for (const [index, piece] of cut.entries()) {
      const bytes = piece.byteLength * to;
      /* A host whose other sending never leaves room still sends the layer, late, not never. */
      let waited = 0;
      while (
        !(layer && this.isOvertaken(layer)) &&
        this.sentInTheWindow() + bytes > LAYER_CEILING_BYTES &&
        waited < LAYER_LONGEST_WAIT_MS
      ) {
        await this.layerPause(PACING_LOOK_MS);
        waited += PACING_LOOK_MS;
      }
      if (layer && this.isOvertaken(layer)) return false;
      send(
        cut.length === 1
          ? { type: "mode-layer-packed", gz: piece }
          : {
              type: "mode-layer-packed",
              gz: piece,
              part: { index, of: cut.length },
            },
      );
      if (!counted) this.noteSent(bytes);
    }
    return true;
  }

  /** Every screen planning by itself, the host as `"host"` and each station by its stationKey. */
  getPlanners(): { id: string; name: string }[] {
    return [...this.planners].map(([id, name]) => ({ id, name }));
  }

  /** Notified whenever a screen starts or stops planning by itself. */
  onPlannersChange(cb: () => void): () => void {
    return this.events.on("planners", cb);
  }

  /** Record that this screen is planning by itself under `name`, or `null` once it is not, and tell every station. */
  setHostPlanning(name: string | null): void {
    if (
      name === null
        ? !this.planners.has("host")
        : this.planners.get("host") === name
    )
      return;
    if (name === null) this.planners.delete("host");
    else this.planners.set("host", name);
    this.sayPlanners();
  }

  private dropPlanner(peerId: string): void {
    const id = this.connPlanner.get(peerId);
    this.connPlanner.delete(peerId);
    if (id !== undefined && this.planners.delete(id)) this.sayPlanners();
  }

  private sayPlanners(): void {
    this.broadcast({ type: "planners", planners: this.getPlanners() });
    this.events.emit("planners");
  }

  /**
   * Record the command centre this screen stands at and tell every peer when
   * it moves. Called by the main screen whenever its selection or, before it
   * has chosen, the centre its frames arrive from changes.
   */
  setCommandCentre(centreId: string | null): void {
    if (this.commandCentre === centreId) return;
    this.commandCentre = centreId;
    this.broadcast({ type: "host-command-centre", centreId });
    this.events.emit("centresChanged");
  }

  /**
   * Record the Uplinks this screen runs and tell every peer when the set
   * changes. `null` until this screen's loader has settled.
   */
  setRunningUplinks(uplinks: RunningUplink[] | null): void {
    if (JSON.stringify(this.runningUplinks) === JSON.stringify(uplinks)) return;
    this.runningUplinks = uplinks;
    this.broadcast({ type: "host-uplinks", uplinks });
  }

  /**
   * Record the main screen's flight plans and which is applied to which craft,
   * and tell every approved peer when either changes. A peer waiting for
   * approval is told nothing, as it is of the alarms.
   */
  setFlightPlans(set: import("@ksp-gonogo/components").FlightPlanSet): void {
    const next = {
      plans: [...set.plans],
      applied: { ...set.applied },
      applies: { ...set.applies },
      fired: { ...set.fired },
      latches: { ...set.latches },
      unsent: { ...set.unsent },
      editorCraft: { ...set.editorCraft },
    };
    if (JSON.stringify(this.flightPlans) === JSON.stringify(next)) return;
    this.flightPlans = next;
    this.broadcast({ type: "flight-plans", ...next });
  }

  /**
   * Record the installed Uplinks that failed to load on this screen and tell
   * every peer when the set changes. Empty while the screen runs normally.
   */
  setUplinkFailures(failures: HostUplinkFailure[]): void {
    if (JSON.stringify(this.uplinkFailures) === JSON.stringify(failures))
      return;
    this.uplinkFailures = failures;
    this.broadcast({ type: "host-uplink-failures", failures });
  }

  /** The command centre this screen stands at, or null before one is known. */
  /** Record the seat the hosting screen sits at and tell every peer when it changes. */
  setHostSeat(seat: HostSeat): void {
    if (this.hostSeat === seat) return;
    this.hostSeat = seat;
    this.broadcast({ type: "host-seat", seat });
    this.emitSeats();
  }

  getHostSeat(): HostSeat {
    return this.hostSeat;
  }

  /**
   * How many approved peers sit at each seat. `pilots` counts the host screen
   * when it sits as a pilot, since it is aboard too.
   */
  seatCounts(): { stations: number; pilots: number } {
    let stations = 0;
    let pilots = this.hostSeat === "pilot" ? 1 : 0;
    for (const conn of this.connections) {
      if (this.connSeat.get(conn) === "pilot") pilots += 1;
      else stations += 1;
    }
    return { stations, pilots };
  }

  /** Called when the host's seat or the seats of its approved peers change. */
  onSeatsChange(cb: () => void): () => void {
    this.seatListeners.add(cb);
    return () => {
      this.seatListeners.delete(cb);
    };
  }

  /**
   * The seat an approved screen joined at, "station" or "pilot", or undefined
   * for one this browser has not seen join since it was approved.
   */
  approvedSeat(stationId: string): "station" | "pilot" | undefined {
    return this.approvedSeats.get(stationId);
  }

  private noteApprovedSeat(conn: StationLink): void {
    const stationId = this.connStationId.get(conn);
    if (!stationId) return;
    const seat = this.connSeat.get(conn) === "pilot" ? "pilot" : "station";
    if (this.approvedSeats.get(stationId) === seat) return;
    this.approvedSeats.set(stationId, seat);
    writeApprovedSeats(this.approvedSeats);
    this.emitSeats();
  }

  private emitSeats(): void {
    for (const cb of [...this.seatListeners]) cb();
  }

  getCommandCentre(): string | null {
    return this.commandCentre;
  }

  /**
   * The command centre the connection `peerId` stands at: the vantage it asked
   * for, else the host's own centre. Null when neither is known yet, or when
   * the peer is not connected.
   */
  centreOf(peerId: string): string | null {
    const conn = this.findConnByPeerId(peerId);
    if (!conn) return null;
    const vantage = this.vantageOf(conn);
    return vantage === HOST_SESSION || vantage === HOME_SESSION
      ? this.commandCentre
      : vantage;
  }

  /** Every connected peer id, for whatever fans a message out by centre. */
  connectedPeerIds(): string[] {
    return [...this.connections].map((c) => c.peer);
  }

  /**
   * Fires when the centre of the host, or of any connection, may have changed:
   * a station chose a vantage, or the host moved and its followers moved with
   * it.
   */
  onCentresChanged(cb: () => void): () => void {
    return this.events.on("centresChanged", cb);
  }

  /** Current retained consent: exposed for the heartbeat re-assert and
   *  for tests. */
  getAnalyticsConsent(): boolean {
    return this.analyticsConsent;
  }

  /**
   * Send a message to a single connected peer. Used by services that
   * fire on `onPeerConnect` and need to target the new peer specifically
   * (e.g. coverage snapshot, where broadcasting would re-deliver large mask
   * payloads to every existing station). Silently no-ops if the peer
   * isn't connected.
   */
  sendToPeer(peerId: string, msg: PeerMessage): void {
    const conn = this.findConnByPeerId(peerId);
    if (!conn) return;
    this.transmit(conn, msg);
  }

  /**
   * Send one message, repairing a relayed Sitrep frame the packer refuses.
   *
   * A number the packer cannot write would otherwise throw out of whatever
   * listener was relaying, and the frame would never reach a station. The
   * frame is retried with those numbers tagged (`wideNumbers.ts`) and the
   * station restores them. A frame that still cannot be sent is logged with its
   * topic rather than dropped silently; any other message keeps throwing.
   */
  private transmit(conn: StationLink, original: PeerMessage): void {
    const msg =
      windowsSentTo(original, this.windowPresses.get(conn) ?? NO_PRESSES) ??
      original;
    if (msg.type === "sitrep-frame") {
      if (!this.paces(conn, msg) || this.waits(conn, msg)) return;
    }
    if (msg.type === "sitrep-reset") this.heldSamples.delete(conn);
    this.deliver(conn, msg);
  }

  /** Send `msg` to `conn` now, past every hold. */
  private deliver(conn: StationLink, msg: PeerMessage): void {
    let sentOnChange = this.sentOnChange.get(conn);
    if (!sentOnChange) {
      sentOnChange = new SentOnChange();
      this.sentOnChange.set(conn, sentOnChange);
    }
    if (msg.type === "sitrep-reset") sentOnChange.forget();
    const prepared = sentOnChange.prepare(msg);
    const { sent } = prepared;
    const outgoing =
      prepared.outgoing.type === "sitrep-frame"
        ? { ...prepared.outgoing, sentAt: Date.now() }
        : prepared.outgoing;
    try {
      conn.send(outgoing);
      sent();
      this.countSent(conn, msg);
      return;
    } catch (err) {
      if (outgoing.type !== "sitrep-frame") throw err;
      try {
        conn.send({
          ...outgoing,
          message: encodeWideNumbers(outgoing.message),
          wide: true,
        } satisfies PeerMessage);
        sent();
        this.countSent(conn, msg);
      } catch (retryErr) {
        const topic =
          "topic" in outgoing.message ? outgoing.message.topic : undefined;
        logger.error(
          `[PeerHost] sitrep frame could not be sent to ${conn.peer}: topic=${topic ?? outgoing.message.type}`,
          retryErr instanceof Error ? retryErr : new Error(String(retryErr)),
        );
      }
    }
  }

  /**
   * Whether a relayed frame goes to `conn` at the rate it is held to. Only a live
   * sample of a Topic the mod sends above the base rate is ever held back: a
   * replay, an event and every other Topic always go.
   */
  private paces(
    conn: StationLink,
    msg: Extract<PeerMessage, { type: "sitrep-frame" }>,
  ): boolean {
    const frame = msg.message;
    if (msg.replay || frame.type !== "stream-data") return true;
    const pacer = this.pacers.get(conn);
    if (!pacer) return true;
    const report = this.hostDataRates();
    if (
      samplesPerSecondOf(report, frame.topic) <=
      tierSamplesPerSecondOf(report, "base")
    ) {
      return true;
    }
    return pacer.forwards(frame.topic, frame.meta.validAt);
  }

  /**
   * Whether a relayed frame waits instead of going to `conn` now. Only a live
   * reading waits, and only for a station sent the newest sample of each Topic
   * alone (see {@link StationPacer.newestOnly}) whose queue is not clear: a
   * newer sample of the Topic then takes its place, and what waits goes once
   * the queue is clear. A replay, an event and a sample of a Topic whose kind
   * is not known always go.
   */
  private waits(
    conn: StationLink,
    msg: Extract<PeerMessage, { type: "sitrep-frame" }>,
  ): boolean {
    const frame = msg.message;
    if (msg.replay || frame.type !== "stream-data") return false;
    const held = this.heldSamples.get(conn);
    const pacer = this.pacers.get(conn);
    if (!pacer?.newestOnly()) {
      if (held) this.sendWaiting(conn);
      return false;
    }
    const kind = this.sitrepSinks.get(HOST_SESSION)?.sampleKind?.(frame.topic);
    if (kind !== "continuous" && kind !== "discrete") return false;
    const queued = queuedBytes(conn);
    if (queued !== null && queued < QUEUE_CLEAR_BYTES) {
      /* This sample is newer than the one of its Topic that waits. */
      held?.delete(frame.topic);
      if (held) this.sendWaiting(conn);
      return false;
    }
    if (held?.has(frame.topic)) {
      this.shedSamples.set(conn, (this.shedSamples.get(conn) ?? 0) + 1);
      pacer.replaced(performance.now());
    }
    if (held) held.set(frame.topic, msg);
    else this.heldSamples.set(conn, new Map([[frame.topic, msg]]));
    return true;
  }

  /** Send every sample that waits for `conn`, the Topic that has waited longest first. */
  private sendWaiting(conn: StationLink): void {
    const held = this.heldSamples.get(conn);
    if (!held) return;
    this.heldSamples.delete(conn);
    for (const msg of held.values()) this.deliver(conn, msg);
  }

  /** Add `msg` to what `conn` has been sent since its last pace line, under its Topic, or its message type when it has none. */
  private countSent(conn: StationLink, msg: PeerMessage): void {
    const topic =
      msg.type === "sitrep-frame" && "topic" in msg.message
        ? msg.message.topic
        : undefined;
    const name = topic ?? msg.type;
    let sent = this.sentBytes.get(conn);
    if (!sent) {
      sent = new Map();
      this.sentBytes.set(conn, sent);
    }
    sent.set(name, (sent.get(name) ?? 0) + this.sizeOf(msg));
  }

  /**
   * The size of `msg` as JSON text, or as the bytes of what it carries packed:
   * a measure of what each kind of message costs a station's link against the
   * others, taken once however many stations it goes to.
   */
  private sizeOf(msg: PeerMessage): number {
    const known = this.messageSizes.get(msg);
    if (known !== undefined) return known;
    const size =
      "gz" in msg
        ? msg.gz.byteLength
        : msg.type === "uplink-bundle-response"
          ? (msg.bytes?.byteLength ?? 0)
          : weightOf(msg);
    this.messageSizes.set(msg, size);
    return size;
  }

  /** What `conn` was sent since its last pace line, largest first, as `name:bytes` for the five largest and the rest in one figure. */
  private takeSentBytes(conn: StationLink): string {
    const sent = [...(this.sentBytes.get(conn) ?? [])].sort(
      (a, b) => b[1] - a[1],
    );
    this.sentBytes.delete(conn);
    if (sent.length === 0) return "none";
    const top = sent.slice(0, 5).map(([name, bytes]) => `${name}:${bytes}`);
    const rest = sent.slice(5).reduce((sum, [, bytes]) => sum + bytes, 0);
    return rest > 0 ? `${top.join(",")},others:${rest}` : top.join(",");
  }

  /** The rate report on the host's own stream, which says how fast the mod sends each Topic. */
  private hostDataRates(): unknown {
    return this.sitrepSinks.get(HOST_SESSION)?.dataRates?.();
  }

  /** Look at every station's pace once, lowering or raising the rate it is sent the fast Topics at. */
  private lookAtPaces(): void {
    const modRate = tierSamplesPerSecondOf(this.hostDataRates(), "fast");
    const now = performance.now();
    this.paceLooks += 1;
    for (const conn of this.connections) {
      let pacer = this.pacers.get(conn);
      if (!pacer) {
        pacer = new StationPacer();
        this.pacers.set(conn, pacer);
      }
      const queued = queuedBytes(conn);
      const step = pacer.look(queued, modRate, now);
      /* A queue that cannot be read gives nothing to wait on, so what waits goes once a look. */
      if (
        !pacer.newestOnly() ||
        queued === null ||
        queued < QUEUE_CLEAR_BYTES
      ) {
        this.sendWaiting(conn);
      }
      if (step === "hold" && this.paceLooks % 10 !== 0) continue;
      const note = pacer.note;
      const shed = this.shedSamples.get(conn) ?? 0;
      this.shedSamples.delete(conn);
      paceLogger.info(
        `station ${conn.peer} ${step} rate=${pacer.heldRate() ?? modRate}/${modRate} queued=${queued ?? "?"} backlog=${note?.backlogMs.toFixed(0) ?? "?"}ms lag=${note?.loopLagMs.toFixed(0) ?? "?"}ms frame=${note?.frameMs.toFixed(0) ?? "?"}ms newestOnly=${pacer.newestOnly() ? "yes" : "no"} shed=${shed} sent=${this.takeSentBytes(conn)}`,
      );
    }
  }

  private startPacing(): void {
    if (this.paceTimer) return;
    this.paceTimer = setInterval(() => this.lookAtPaces(), 1_000);
  }

  private stopPacing(): void {
    if (!this.paceTimer) return;
    clearInterval(this.paceTimer);
    this.paceTimer = null;
  }

  broadcast(
    msg: PeerMessage,
    /** The stations it goes to, a `data` message aside, which goes by what each subscribed to. */
    to: ReadonlySet<StationLink> = this.connections,
  ) {
    if (to.size > 0) {
      const channel = deliveryChannel(msg);
      if (channel) this.deliveryMeter.record(channel);
    }
    // No per-broadcast trace here: at telemetry rates a connected station
    // drives ~700 broadcasts/sec (mostly `sitrep-frame`), which fills the
    // 5000-entry persistent ring buffer in seconds and buries every other
    // signal. Broadcast rate/volume is already tracked by the
    // PEER_BROADCAST_COUNT/BYTES budgets below, and genuinely interesting
    // broadcasts (connect/disconnect, alarms, gonogo state) are logged at
    // their own call sites: so the generic per-message trace was pure noise.

    // Data messages run through `broadcastData` so they can be filtered
    // per peer. Everything else (status, alarm, gonogo, etc.) goes to
    // every connection unconditionally: the volume is low and stations
    // need full visibility into operational events.
    if (msg.type === "data") {
      this.broadcastData(msg);
      return;
    }

    if (to.size > 0) {
      // A packed layer is counted by the bytes it is sent as.
      const bytes =
        msg.type === "mode-layer-packed" ||
        msg.type === "live-run-packed" ||
        msg.type === "planning-share-packed"
          ? msg.gz.byteLength
          : weightOf(msg);
      PEER_BROADCAST_COUNT_BUDGET.record(to.size);
      PEER_BROADCAST_BYTES_BUDGET.record(bytes * to.size);
      this.noteSent(bytes * to.size);
    }
    for (const conn of to) {
      this.transmit(conn, msg);
    }
  }

  /**
   * Per-peer-filtered data broadcast. Internal helper; called by the
   * generic `broadcast()` whenever the message type is "data". Splits
   * the budget recording per peer so the count + bytes reflect actual
   * wire traffic, not the broadcast-all upper bound.
   */
  private broadcastData(msg: Extract<PeerMessage, { type: "data" }>): void {
    if (this.connections.size === 0) return;
    const bytes = weightOf(msg);
    let recipients = 0;
    for (const conn of this.connections) {
      const mode = this.peerMode.get(conn) ?? "broadcast-all";
      if (mode === "selective") {
        const subs = this.peerSubs.get(conn);
        const keysForSource = subs?.get(msg.sourceId);
        if (!keysForSource?.has(msg.key)) continue;
      }
      conn.send(msg);
      recipients++;
    }
    if (recipients > 0) {
      PEER_BROADCAST_COUNT_BUDGET.record(recipients);
      PEER_BROADCAST_BYTES_BUDGET.record(bytes * recipients);
      this.noteSent(bytes * recipients);
    }
  }

  onPeerIdChange(cb: (id: string | null) => void) {
    const unsub = this.events.on("id", cb);
    // Replay the current id so a late subscriber doesn't miss an
    // already-fired "open" event. Necessary now that start() is async:
    // the Peer's open microtask can fire before the caller's await
    // continuation registers its listener, leaving it stuck waiting on
    // an event that already happened. Defer to a microtask so the
    // caller's `unsub = onPeerIdChange(...)` assignment lands before
    // the cb runs (callers typically `unsub()` from inside the cb).
    if (this.peerId !== null) {
      const id = this.peerId;
      queueMicrotask(() => cb(id));
    }
    return unsub;
  }

  // Schema is sent once per station connect. Stations cache what arrives here
  // and don't poll. If a data source registers keys dynamically after the
  // initial handshake (e.g. a future dynamically-registered data source),
  // this will need to broadcast a new schema message to already-connected
  // stations.
  private sendSchema(conn: StationLink) {
    import("@ksp-gonogo/core").then(({ getDataSources }) => {
      const sources = getDataSources().map((s) => ({
        id: s.id,
        name: s.name,
        // The DataSource interface declares `schema(): DataKey[]` while the
        // BufferedDataSource wrappers that front every live source answer with
        // the richer `DataKeyMeta[]`. Read per key so a station-side picker
        // gets label / unit / group where the source supplies them.
        keys: s.schema().map(asKeyMeta),
      }));
      const msg: PeerMessage = { type: "schema", sources };
      conn.send(msg);
      logger.info(
        `[PeerHost] schema sent to ${conn.peer}: ${sources.length} sources`,
      );
    });
  }

  private readonly dispatcher = new MessageDispatcher<StationLink>({
    "query-range-request": (msg, conn) => {
      void this.handleQueryRangeRequest(msg, conn);
    },
    "uplink-relay-request": (msg, conn) => {
      void this.handleUplinkRelay(msg, conn);
    },
    "flight-rpc-request": (msg, conn) => {
      void this.handleFlightRpcRequest(msg, conn);
    },
    "sitrep-command-request": (msg, conn) => {
      void this.handleSitrepCommand(msg, conn);
    },
    "sitrep-command-group": (msg, conn) => {
      void this.handleSitrepCommandGroup(msg, conn);
    },
    "sitrep-claim": (msg, conn) => {
      this.handleSitrepClaim(msg, conn);
    },
    "sitrep-subscribe": (msg, conn) => {
      this.retainSitrepSub(conn, msg.topic);
    },
    "sitrep-unsubscribe": (msg, conn) => {
      this.releaseSitrepSub(conn, msg.topic);
    },
    "station-pace": (msg, conn) => {
      let pacer = this.pacers.get(conn);
      if (!pacer) {
        pacer = new StationPacer();
        this.pacers.set(conn, pacer);
      }
      pacer.note = {
        loopLagMs: msg.loopLagMs,
        frameMs: msg.frameMs,
        backlogMs: msg.backlogMs,
      };
    },
    "sitrep-set-rate": (msg, conn) => {
      let rates = this.connRates.get(conn);
      if (msg.tier === "base") {
        rates?.delete(msg.topic);
      } else {
        if (!rates) {
          rates = new Map();
          this.connRates.set(conn, rates);
        }
        rates.set(msg.topic, msg.tier);
      }
      this.syncRateHold(conn, msg.topic);
    },
    "sitrep-history-request": (msg, conn) => {
      const sink = this.sitrepSinks.get(this.vantageOf(conn));
      const frames = sink?.history?.(msg.topic, msg.fromUt, msg.toUt) ?? [];
      /* As bytes, since the link's packer holds the page for the length of a long run written as objects. */
      void packHistory(frames)
        .catch(() => undefined)
        .then((packed) => {
          if (!this.connections.has(conn)) return;
          if (packed) {
            conn.send({
              type: "sitrep-history-response",
              id: msg.id,
              ...packed,
            } satisfies PeerMessage);
            return;
          }
          try {
            conn.send({
              type: "sitrep-history-response",
              id: msg.id,
              frames,
            } satisfies PeerMessage);
          } catch {
            conn.send({
              type: "sitrep-history-response",
              id: msg.id,
              frames: frames.map(
                (frame) => encodeWideNumbers(frame) as StreamData<unknown>,
              ),
              wide: true,
            } satisfies PeerMessage);
          }
        })
        .catch((error: unknown) => {
          logger.warn("A history answer could not be sent", {
            error: error instanceof Error ? error.message : String(error),
          });
        });
    },
    "sitrep-set-vantage": (msg, conn) => {
      this.setConnVantage(conn, msg.vantage ?? undefined);
    },
    "uplink-bundle-request": (msg, conn) => {
      void this.handleUplinkBundleRequest(msg, conn);
    },
    "uplink-manifest-request": (msg, conn) => {
      void this.handleUplinkManifestRequest(msg, conn);
    },
    "station-info": (msg, conn) => {
      if (msg.stationKey) {
        /* One station identity holds one live connection. Another connection
           with this stationKey is the same browser's other page: a previous
           load not yet reaped, or a second tab. The newest takes the station
           over; the older one is told why before it is closed, so a page that
           is still open stops reconnecting and says so, where a silent close
           would have the two evicting each other in turn. The current conn is
           skipped so a rename's repeated station-info does not close it. */
        for (const [peerId, key] of this.peerIdToStationKey) {
          if (key === msg.stationKey && peerId !== conn.peer) {
            const older = this.findOpenConn(peerId);
            try {
              older?.send({ type: "station-superseded" } satisfies PeerMessage);
            } catch {
              /* a page that is already gone cannot be told */
            }
            older?.close({ flush: true });
            this.peerIdToStationKey.delete(peerId);
          }
        }
        this.peerIdToStationKey.set(conn.peer, msg.stationKey);
      }
      const seatChanged = this.connSeat.get(conn) !== msg.seat;
      if (msg.seat) this.connSeat.set(conn, msg.seat);
      else this.connSeat.delete(conn);
      this.raiseIfUnapproved(conn, msg.name);
      if (seatChanged) {
        this.noteApprovedSeat(conn);
        this.emitSeats();
      }
      const tracked = this.stationPaths.get(conn.peer);
      if (tracked && tracked.name !== msg.name) {
        tracked.name = msg.name;
        this.events.emit("stationPaths");
      }
      this.events.emit("stationInfo", conn.peer, {
        name: msg.name,
        version: msg.version,
        buildTime: msg.buildTime,
        stationKey: msg.stationKey,
        seat: msg.seat,
        centre: msg.centre,
      });
    },
    "planning-share-ask": (_msg, conn) => this.sendHeldShare(conn, "asked"),
    "planning-input": (msg, conn) => {
      const seat: Seat = this.connSeat.get(conn) ?? "mission-control";
      if (
        !modeOnSeat(
          getModes().find((m) => m.id === "planning"),
          seat,
        )
      ) {
        logger.warn(
          "[PeerHost] a planning change from a seat planning opts out of is refused",
          { peer: conn.peer },
        );
        return;
      }
      const input = planningInputFromWire(msg.input);
      if (!input) {
        logger.warn("[PeerHost] a planning change that is not one is refused", {
          peer: conn.peer,
        });
        return;
      }
      this.events.emit("planningInput", conn.peer, input);
    },
    "station-planning": (msg, conn) => {
      const id = this.peerIdToStationKey.get(conn.peer) ?? conn.peer;
      this.connPlanner.set(conn.peer, id);
      if (msg.name === null) {
        if (!this.planners.delete(id)) return;
      } else {
        if (this.planners.get(id) === msg.name) return;
        this.planners.set(id, msg.name);
      }
      this.sayPlanners();
    },
    "game-lookup": (_msg, conn) => {
      const { stations, pilots } = this.seatCounts();
      conn.send({
        type: "game-facts",
        hostSeat: this.hostSeat,
        stations,
        pilots,
      } satisfies PeerMessage);
    },
    "station-credential": (msg, conn) => {
      if (this.connCredential.has(conn)) return;
      this.connCredential.set(conn, msg.credential);
      this.serveIfApproved(conn);
    },
    "gonogo-vote": (msg, conn) => {
      this.events.emit("gonogoVote", conn.peer, msg.status, msg.epoch);
    },
    "gonogo-abort": (msg, conn) => {
      this.events.emit("gonogoAbort", conn.peer, msg.epoch);
    },
    "widget-push": (msg, conn) => {
      this.events.emit("widgetPush", conn.peer, msg);
    },
    "widget-recall": (msg, conn) => {
      this.events.emit("widgetRecall", conn.peer, msg.widgetInstanceId);
    },
    "alarm-add": (msg, conn) => {
      this.events.emit("alarmAdd", conn.peer, msg);
    },
    "flight-plan-save": (msg, conn) => this.flightPlanWrite(msg, conn),
    "flight-plan-remove": (msg, conn) => this.flightPlanWrite(msg, conn),
    "flight-plan-apply": (msg, conn) => this.flightPlanWrite(msg, conn),
    "flight-plan-launch": (msg, conn) => this.flightPlanWrite(msg, conn),
    "flight-plan-send": (msg, conn) => this.flightPlanWrite(msg, conn),
    "flight-plan-carry": (msg, conn) => this.flightPlanWrite(msg, conn),
    "alarm-update": (msg, conn) => {
      this.events.emit("alarmUpdate", conn.peer, msg);
    },
    "alarm-delete": (msg, conn) => {
      this.events.emit("alarmDelete", conn.peer, msg.id);
    },
    "alarm-acknowledge": (msg, conn) => {
      this.events.emit("alarmAcknowledge", conn.peer, msg.id);
    },
    "alarm-ack-unscheduled-warp": (_msg, conn) => {
      this.events.emit("alarmAck", conn.peer);
    },
    "alarm-warp-intent": (msg, conn) => {
      this.events.emit("alarmWarpIntent", conn.peer, msg.index);
    },
    "alarm-control": (msg, conn) => {
      this.events.emit("alarmControl", conn.peer, msg);
    },
    "trigger-arm": (msg, conn) => {
      this.events.emit("triggerArm", conn.peer, msg);
    },
    "trigger-cancel": (msg, conn) => {
      this.events.emit("triggerCancel", conn.peer, msg.id);
    },
    "note-add": (msg, conn) => {
      this.events.emit("noteAdd", conn.peer, msg);
    },
    "note-update": (msg, conn) => {
      this.events.emit("noteUpdate", conn.peer, msg);
    },
    "note-delete": (msg, conn) => {
      this.events.emit("noteDelete", conn.peer, msg);
    },
    "note-reorder": (msg, conn) => {
      this.events.emit("noteReorder", conn.peer, msg);
    },
    "peer-data-mode": (msg, conn) => {
      this.peerMode.set(conn, msg.mode);
      // When switching to selective with no subs yet, the peer will get
      // nothing until it subscribes. That's intentional: the new mode
      // is opt-in for v2 stations and they always send subscriptions
      // immediately after the mode switch.
      if (msg.mode === "selective" && !this.peerSubs.has(conn)) {
        this.peerSubs.set(conn, new Map());
      }
    },
    "peer-data-subscribe": (msg, conn) => {
      let subs = this.peerSubs.get(conn);
      if (!subs) {
        subs = new Map();
        this.peerSubs.set(conn, subs);
      }
      let bucket = subs.get(msg.sourceId);
      if (!bucket) {
        bucket = new Set();
        subs.set(msg.sourceId, bucket);
      }
      // Track which keys are *new* in this subscribe so we only back-fill
      // for them: a station re-asserting an existing subscription
      // shouldn't trigger a flood of cached re-sends.
      const fresh: string[] = [];
      for (const k of msg.keys) {
        if (!bucket.has(k)) fresh.push(k);
        bucket.add(k);
      }
      // Back-fill the latest cached value for each fresh key. Without
      // this, a station that mounts a widget mid-flight gets nothing for
      // any key whose value last changed before it subscribed, fatal
      // for low-rate keys like v.situationString, v.body, sci.* / career.*
      // which may not change again for the rest of the mission. We push
      // directly to this conn instead of going through `broadcast` so
      // other peers don't receive a duplicate sample.
      this.backfillLatest(conn, msg.sourceId, fresh);
      // For demand-only keys (not in the source's static schema, so
      // PBDS hasn't subscribed to them), bring up a peer-driven upstream
      // subscribe so subsequent samples actually flow. Schema keys are
      // already handled by PBDS; retainPeerDrivenSub is a no-op for them.
      for (const k of fresh) {
        this.retainPeerDrivenSub(msg.sourceId, k);
      }
    },
    "peer-data-unsubscribe": (msg, conn) => {
      const subs = this.peerSubs.get(conn);
      const bucket = subs?.get(msg.sourceId);
      if (!bucket) return;
      for (const k of msg.keys) {
        if (bucket.delete(k)) {
          this.releasePeerDrivenSub(msg.sourceId, k);
        }
      }
    },
  });

  private readonly incomingTypesLogged = new WeakMap<
    StationLink,
    Set<PeerMessage["type"]>
  >();

  private handleIncoming(msg: PeerMessage, conn: StationLink) {
    /*
     * Once per message type per connection: the stream of a live station is
     * thousands of identical lines and every one of them ships.
     */
    let seen = this.incomingTypesLogged.get(conn);
    if (!seen) {
      seen = new Set();
      this.incomingTypesLogged.set(conn, seen);
    }
    if (!seen.has(msg.type)) {
      seen.add(msg.type);
      debugPeer("host handleIncoming", {
        type: msg.type,
        peer: conn.peer,
        sessionId: "sessionId" in msg ? msg.sessionId : undefined,
      });
    }
    if (
      !this.connections.has(conn) &&
      !WAITING_STATION_MAY_SEND.has(msg.type)
    ) {
      if (this.waiting.has(conn)) this.holdRead(msg, conn);
      this.refuseWaiting(msg, conn);
      return;
    }
    this.dispatcher.dispatch(msg, conn);
  }

  // GO/NO-GO + peer lifecycle subscriptions. Kept as plain pub/sub so the
  // GoNoGoHostService can aggregate without this class knowing the semantics.
  /**
   * Refused on the response channel, the one the mod refuses on, so the
   * station's command status shows the reason as it would a refusal from the
   * game.
   */
  private refuseCommand(conn: StationLink, requestId: string): void {
    conn.send({
      type: "sitrep-command-response",
      requestId,
      result: {
        success: false,
        errorCode: CommandErrorCode.NotClearToProceed,
        reason: AWAITING_APPROVAL,
      },
      meta: HOST_REPLY_META,
    } satisfies PeerMessage);
  }

  /**
   * Answer a request from a station that is not approved: a write is refused
   * on its reply channel or with `station-write-refused`, a read that has a
   * reply channel is answered with an error, and any other read is dropped.
   */
  private refuseWaiting(msg: PeerMessage, conn: StationLink): void {
    if (STATION_WRITES.has(msg.type)) {
      this.refuseWrite(msg, conn);
      return;
    }
    switch (msg.type) {
      case "query-range-request":
        conn.send({
          type: "query-range-response",
          requestId: msg.requestId,
          t: [],
          v: [],
          error: AWAITING_APPROVAL,
        } satisfies PeerMessage);
        return;
      case "uplink-bundle-request":
        conn.send({
          type: "uplink-bundle-response",
          requestId: msg.requestId,
          error: AWAITING_APPROVAL,
        } satisfies PeerMessage);
        return;
      case "uplink-manifest-request":
        conn.send({
          type: "uplink-manifest-response",
          requestId: msg.requestId,
          error: AWAITING_APPROVAL,
        } satisfies PeerMessage);
        return;
    }
  }

  private refuseWrite(msg: PeerMessage, conn: StationLink): void {
    switch (msg.type) {
      case "sitrep-command-request":
        this.refuseCommand(conn, msg.requestId);
        return;
      case "sitrep-command-group":
        for (const member of msg.members) {
          this.refuseCommand(conn, member.requestId);
        }
        return;
      case "flight-rpc-request":
        conn.send({
          type: "flight-rpc-response",
          requestId: msg.requestId,
          error: AWAITING_APPROVAL,
        } satisfies PeerMessage);
        return;
      case "uplink-relay-request":
        conn.send({
          type: "uplink-relay-response",
          requestId: msg.requestId,
          error: AWAITING_APPROVAL,
        } satisfies PeerMessage);
        return;
      case "note-add":
      case "note-update":
      case "note-delete":
      case "note-reorder":
        conn.send({
          type: "note-result",
          ref: msg.ref,
          ok: false,
          awaitingApproval: true,
        } satisfies PeerMessage);
        return;
      default:
        conn.send({
          type: "station-write-refused",
          refused: msg.type,
          reason: AWAITING_APPROVAL,
        } satisfies PeerMessage);
    }
  }

  /**
   * Tell a station where its approval stands, keeping an approved station's
   * remembered name current, and raise one not yet approved on the main
   * screen. A station that sent no credential is never approvable, so it is
   * told it is pending but not raised.
   */
  private raiseIfUnapproved(conn: StationLink, name: string): void {
    const credential = this.connCredential.get(conn);
    if (credential === undefined) {
      this.raisePending(conn, name, false);
      return;
    }
    whenLooked(this.approvals().lookup(credential), (answer) => {
      if (!this.waiting.has(conn) && !this.connections.has(conn)) return;
      if (!answer.approved) {
        this.raisePending(conn, name, true);
        return;
      }
      if (answer.name !== name) void this.approvals().approve(credential, name);
      this.serveApproved(conn, answer.stationId);
    });
  }

  /** Raise a station on the main screen, if it can be approved, and tell it it waits. */
  private raisePending(
    conn: StationLink,
    name: string,
    approvable: boolean,
  ): void {
    if (approvable) {
      const entry: PendingStation =
        this.connSeat.get(conn) === "pilot"
          ? { peerId: conn.peer, name, seat: "pilot" }
          : { peerId: conn.peer, name };
      const known = this.pending.some((p) => p.peerId === conn.peer);
      this.setPending(
        known
          ? this.pending.map((p) => (p.peerId === conn.peer ? entry : p))
          : [...this.pending, entry],
      );
    }
    conn.send({
      type: "station-approval",
      state: "pending",
    } satisfies PeerMessage);
  }

  private setPending(next: readonly PendingStation[]): void {
    if (
      next.length === this.pending.length &&
      next.every((p, i) => p === this.pending[i])
    ) {
      return;
    }
    this.pending = next;
    this.events.emit("pendingStations", next);
  }

  /** Stations waiting for the main screen to approve them, in the order they asked. */
  pendingStations(): readonly PendingStation[] {
    return this.pending;
  }

  onPendingStationsChange(cb: (pending: readonly PendingStation[]) => void) {
    return this.events.on("pendingStations", cb);
  }

  /** Called when a station closes its connection before the main screen approved or refused it. */
  onPendingStationLeft(cb: (station: PendingStation) => void) {
    return this.events.on("pendingStationLeft", cb);
  }

  /** Approve a waiting station and remember it, so it is served whenever it rejoins. */
  approveStation(peerId: string): void {
    const entry = this.pending.find((p) => p.peerId === peerId);
    const conn = this.findOpenConn(peerId);
    const credential = conn ? this.connCredential.get(conn) : undefined;
    this.setPending(this.pending.filter((p) => p.peerId !== peerId));
    if (!conn || !credential) return;
    const approved = this.approvals().approve(
      credential,
      entry?.name ?? peerId,
    );
    if (approved instanceof Promise) {
      void approved.then(() => this.serveIfApproved(conn));
      return;
    }
    this.serveIfApproved(conn);
  }

  /** Refuse a waiting station and disconnect it. Nothing is remembered. */
  refuseStation(peerId: string): void {
    this.setPending(this.pending.filter((p) => p.peerId !== peerId));
    const conn = this.findOpenConn(peerId);
    if (conn) this.disconnectRefused(conn);
  }

  /** Revoke an approved station, by the id the game names it with, and disconnect it if it is here. */
  removeApprovedStation(stationId: string): void {
    void this.approvals().revoke(stationId);
    for (const [conn, held] of [...this.connStationId]) {
      if (held === stationId) this.disconnectRefused(conn);
    }
  }

  private disconnectRefused(conn: StationLink): void {
    try {
      conn.send({
        type: "station-approval",
        state: "refused",
      } satisfies PeerMessage);
    } catch {
      /* a page that is already gone cannot be told */
    }
    conn.close({ flush: true });
    // Dropped here too, so a page that ignores the close is let go regardless.
    this.dropConnection(conn, "refused");
  }

  /** Every open station connection with the path it is carried over. */
  getStationPaths(): Array<{
    peerId: string;
    name: string | null;
    path: ConnectionPath | null;
  }> {
    return [...this.stationPaths].map(([peerId, v]) => ({ peerId, ...v }));
  }

  onStationPathsChange(cb: () => void): () => void {
    return this.events.on("stationPaths", cb);
  }

  private trackStationPath(conn: StationLink): void {
    const pc = (conn as StationLink & { peerConnection?: RTCPeerConnection })
      .peerConnection;
    this.stationPaths.set(conn.peer, {
      name: this.stationPaths.get(conn.peer)?.name ?? null,
      path: null,
    });
    this.events.emit("stationPaths");
    if (conn instanceof EndpointConnection) {
      const entry = this.stationPaths.get(conn.peer);
      if (entry && conn.path) {
        entry.path = conn.path;
        this.events.emit("stationPaths");
      }
      return;
    }
    if (!pc) return;
    void readConnectionPath(pc).then((path) => {
      const entry = this.stationPaths.get(conn.peer);
      if (!entry || path === null || this.droppedConnections.has(conn)) return;
      entry.path = path;
      this.events.emit("stationPaths");
    });
  }

  onStationInfo(cb: StationInfoListener): () => void {
    return this.events.on("stationInfo", cb);
  }

  onGonogoVote(cb: GonogoVoteListener): () => void {
    return this.events.on("gonogoVote", cb);
  }

  onGonogoAbort(cb: GonogoAbortListener): () => void {
    return this.events.on("gonogoAbort", cb);
  }

  onPeerConnect(cb: PeerLifecycleListener): () => void {
    return this.events.on("peerConnect", cb);
  }

  /**
   * Fires whenever the set of vantages live connections are reading from
   * changes, so whatever owns the upstream sessions can open one for a new
   * vantage and close the one nobody reads from any more.
   *
   * Replayed to a late subscriber on subscribe: the sessions are mounted by a
   * component, and a peer that asked for its vantage before that component
   * existed would otherwise be served by nothing until it happened to ask
   * again, which it has no reason to do.
   */
  onRequestedVantagesChanged(
    cb: (vantages: readonly string[]) => void,
  ): () => void {
    const off = this.events.on("requestedVantages", cb);
    cb(this.requestedVantages());
    return off;
  }

  onPeerDisconnect(cb: PeerLifecycleListener): () => void {
    return this.events.on("peerDisconnect", cb);
  }

  onAlarmAdd(cb: AlarmAddListener): () => void {
    return this.events.on("alarmAdd", cb);
  }

  onFlightPlanWrite(cb: FlightPlanWriteListener): () => void {
    return this.events.on("flightPlanWrite", cb);
  }

  /** A station's change to the flight plans, passed on for the main screen to store; a pilot seat's is refused. */
  private flightPlanWrite(
    msg: Parameters<FlightPlanWriteListener>[1],
    conn: StationLink,
  ): void {
    const seat: Seat = this.connSeat.get(conn) ?? "mission-control";
    if (
      !modeOnSeat(
        getModes().find((m) => m.id === "planning"),
        seat,
      )
    ) {
      logger.warn(
        "[PeerHost] a flight plan change from a seat planning opts out of is refused",
        {
          peer: conn.peer,
          type: msg.type,
        },
      );
      return;
    }
    this.events.emit("flightPlanWrite", conn.peer, msg);
  }

  onAlarmUpdate(cb: AlarmUpdateListener): () => void {
    return this.events.on("alarmUpdate", cb);
  }

  onAlarmDelete(cb: AlarmDeleteListener): () => void {
    return this.events.on("alarmDelete", cb);
  }

  onAlarmAcknowledge(cb: AlarmAcknowledgeListener): () => void {
    return this.events.on("alarmAcknowledge", cb);
  }

  onAlarmAckUnscheduledWarp(cb: AlarmAckListener): () => void {
    return this.events.on("alarmAck", cb);
  }

  onAlarmWarpIntent(cb: AlarmWarpIntentListener): () => void {
    return this.events.on("alarmWarpIntent", cb);
  }

  onAlarmControl(cb: AlarmControlListener): () => void {
    return this.events.on("alarmControl", cb);
  }

  onTriggerArm(cb: TriggerArmListener): () => void {
    return this.events.on("triggerArm", cb);
  }

  onTriggerCancel(cb: TriggerCancelListener): () => void {
    return this.events.on("triggerCancel", cb);
  }

  onNoteAdd(cb: NoteAddListener): () => void {
    return this.events.on("noteAdd", cb);
  }
  onNoteUpdate(cb: NoteUpdateListener): () => void {
    return this.events.on("noteUpdate", cb);
  }
  onNoteDelete(cb: NoteDeleteListener): () => void {
    return this.events.on("noteDelete", cb);
  }
  onNoteReorder(cb: NoteReorderListener): () => void {
    return this.events.on("noteReorder", cb);
  }

  onWidgetPush(cb: WidgetPushListener): () => void {
    return this.events.on("widgetPush", cb);
  }

  onWidgetRecall(cb: WidgetRecallListener): () => void {
    return this.events.on("widgetRecall", cb);
  }

  getConnectedPeerIds(): string[] {
    return Array.from(this.connections, (c) => c.peer);
  }

  private async handleQueryRangeRequest(
    msg: Extract<PeerMessage, { type: "query-range-request" }>,
    conn: StationLink,
  ) {
    const { getDataSource } = await import("@ksp-gonogo/core");
    const source = getDataSource(msg.sourceId) as
      | (ReturnType<typeof getDataSource> & {
          queryRange?: (
            key: string,
            tStart: number,
            tEnd: number,
            flightId?: string,
          ) => Promise<{ t: number[]; v: unknown[] }>;
        })
      | undefined;
    const respond = (t: number[], v: unknown[], error?: string) => {
      conn.send({
        type: "query-range-response",
        requestId: msg.requestId,
        t,
        v,
        error,
      } satisfies PeerMessage);
    };
    if (!source || typeof source.queryRange !== "function") {
      respond([], [], `source ${msg.sourceId} has no queryRange`);
      return;
    }
    try {
      const range = await source.queryRange(
        msg.key,
        msg.tStart,
        msg.tEnd,
        msg.flightId,
      );
      respond(range.t, range.v);
    } catch (err) {
      const error = err instanceof Error ? err : new Error(String(err));
      logger.error("[PeerHost] queryRange failed", error);
      respond([], [], error.message);
    }
  }

  // Generic station-broker: relay a single call through to whatever handle
  // an Uplink registered for `msg.uplinkId` via `registerUplinkHandle`. This
  // is the ONE handler every Uplink's peer-relayed calls route through, no
  // per-Uplink dispatcher entry, no `DataSource` involvement. See
  // `UplinkRelayHandle` above.
  private async handleUplinkRelay(
    msg: Extract<PeerMessage, { type: "uplink-relay-request" }>,
    conn: StationLink,
  ) {
    const { getUplinkHandle } = await import("@ksp-gonogo/core");
    const handle = getUplinkHandle(msg.uplinkId);
    const respond = (
      result?: unknown,
      error?: string,
      errorMeta?: Record<string, unknown>,
    ) => {
      conn.send({
        type: "uplink-relay-response",
        requestId: msg.requestId,
        result,
        error,
        errorMeta,
      } satisfies PeerMessage);
    };
    if (!isRelayHandle(handle)) {
      respond(
        undefined,
        `"${msg.uplinkId}" has no relay handle registered on the host`,
      );
      return;
    }
    const caller: RelayCaller = { station: conn.peer };
    if (conn instanceof EndpointConnection) {
      caller.bridgeMedia = (offer, upstream) =>
        this.endpoint.bridge(conn, offer, upstream);
    }
    try {
      const result = await handle.relay(msg.method, msg.args, caller);
      respond(result);
    } catch (err) {
      const error = err instanceof Error ? err : new Error(String(err));
      const meta = extractErrorMeta(error);
      logger.warn(
        `[PeerHost] uplink relay failed: ${msg.uplinkId}.${msg.method}: ${error.message}`,
      );
      respond(undefined, error.message, meta);
    }
  }

  /**
   * D6: the station conduit for Uplink bundle bytes. The host is the only
   * thing with a route to an Uplink's author host, so a station's loader
   * `fetchBytes` (see `../uplinks/peerBundleFetch.ts`) relays through here
   * instead of fetching `msg.bundleUrl` directly. `BundleFetchCache`
   * collapses concurrent/repeat requests for the same url onto a single
   * download; this handler's own job is just the per-request hash check
   * (against this request's `expectedHash`: a second requester could in
   * principle pass a different one, and each gets its own verdict) and
   * wiring the verified-or-error response back to the requesting station.
   * Verified bytes are never sent back on a hash mismatch, same "refuse,
   * never silently load" rule the loader itself enforces (design D3).
   */
  private async handleUplinkBundleRequest(
    msg: Extract<PeerMessage, { type: "uplink-bundle-request" }>,
    conn: StationLink,
  ): Promise<void> {
    const respond = (bytes?: Uint8Array, error?: string) => {
      conn.send({
        type: "uplink-bundle-response",
        requestId: msg.requestId,
        bytes,
        error,
      } satisfies PeerMessage);
    };
    try {
      const { bytes, digest } = await this.bundleFetchCache.fetchVerified(
        rebaseBundleUrl(msg.bundleUrl, msg.appBase, import.meta.env.BASE_URL),
        this.fetchBundleBytes,
        msg.expectedHash,
      );
      if (digest !== msg.expectedHash) {
        logger.warn(
          `[PeerHost] bundle hash mismatch for ${msg.bundleUrl}: got ${digest}, station expected ${msg.expectedHash}`,
        );
        respond(
          undefined,
          `bundle hash ${digest} != expected ${msg.expectedHash} (tampered or wrong URL)`,
        );
        return;
      }
      conn.send({
        type: "uplink-bundle-size",
        requestId: msg.requestId,
        byteLength: bytes.byteLength,
      } satisfies PeerMessage);
      respond(bytes);
    } catch (err) {
      const error = err instanceof Error ? err.message : String(err);
      logger.warn(
        `[PeerHost] bundle fetch failed for ${msg.bundleUrl}: ${error}`,
      );
      respond(undefined, `bundle fetch failed: ${error}`);
    }
  }

  /**
   * The station conduit for a third-party client's manifest: the main screen
   * fetches it from where the bundle's author serves it and relays the parsed
   * document. The station checks it against the hash the mod vouched for, as it
   * does for a manifest it fetched itself.
   */
  private async handleUplinkManifestRequest(
    msg: Extract<PeerMessage, { type: "uplink-manifest-request" }>,
    conn: StationLink,
  ): Promise<void> {
    const respond = (manifest?: unknown, error?: string) => {
      conn.send({
        type: "uplink-manifest-response",
        requestId: msg.requestId,
        manifest,
        error,
      } satisfies PeerMessage);
    };
    try {
      const url = rebaseBundleUrl(
        msg.manifestUrl,
        msg.appBase,
        import.meta.env.BASE_URL,
      );
      const res = await fetchWithDeadline(url, "manifest");
      if (!res.ok) {
        throw new Error(`manifest fetch failed: HTTP ${res.status} for ${url}`);
      }
      respond(await res.json());
    } catch (err) {
      const error = err instanceof Error ? err.message : String(err);
      logger.warn(
        `[PeerHost] manifest fetch failed for ${msg.manifestUrl}: ${error}`,
      );
      respond(undefined, error);
    }
  }

  /**
   * Real bundle-byte fetch: module-scope `fetch`, mirroring the loader's
   * own `defaultFetchBytes`. Kept as an instance property (not a free
   * function) so a test can substitute it without a global `fetch` stub if
   * it prefers to.
   */
  private readonly fetchBundleBytes = async (
    url: string,
  ): Promise<ArrayBuffer> => {
    const res = await fetchWithDeadline(url, "bundle");
    if (!res.ok) throw new Error(`bundle fetch failed: HTTP ${res.status}`);
    return res.arrayBuffer();
  };

  /**
   * Subscribe once to `MissionHistorySource.onFlightListChange` and
   * broadcast `flight-list-changed` to every connected station. Idempotent,
   * repeated calls after the first attach are no-ops.
   *
   * There is no `flight-change` (live in-progress flight) transition to
   * forward: Missions have no such concept, a mission only exists once
   * recording has finished ("press record", no always-on capture).
   */
  private async attachFlightListChangeBroadcaster(): Promise<void> {
    if (this.flightListChangeUnsub) return;
    const source = await this.getMissionHistorySource();
    if (!source) return;
    this.flightListChangeUnsub = source.onFlightListChange(() => {
      this.broadcast({
        type: "flight-list-changed",
      } satisfies PeerMessage);
    });
  }

  private async getMissionHistorySource(): Promise<MissionHistoryFlightApi | null> {
    const { getDataSource } = await import("@ksp-gonogo/core");
    // Duck-type: registered under "missionHistory", possibly wrapped in
    // PeerBroadcastingDataSource on the main screen. The wrapper forwards
    // every flight method we touch here (PeerBroadcastingDataSource.ts),
    // so the duck check covers both the raw and the peer-wrapped source.
    const candidate = getDataSource("missionHistory") as
      | (MissionHistoryFlightApi & { listFlights?: unknown })
      | undefined;
    if (!candidate || typeof candidate.listFlights !== "function") {
      return null;
    }
    return candidate;
  }

  private async handleFlightRpcRequest(
    msg: Extract<PeerMessage, { type: "flight-rpc-request" }>,
    conn: StationLink,
  ) {
    const respond = (result?: unknown, error?: string) => {
      conn.send({
        type: "flight-rpc-response",
        requestId: msg.requestId,
        result,
        error,
      } satisfies PeerMessage);
    };
    const source = await this.getMissionHistorySource();
    if (!source) {
      respond(undefined, "mission history source not registered");
      return;
    }
    try {
      const result = await this.dispatchFlightRpc(source, msg.op);
      respond(result);
    } catch (err) {
      const error = err instanceof Error ? err.message : String(err);
      logger.warn(`[PeerHost] flight RPC failed (${msg.op.op}): ${error}`);
      respond(undefined, error);
    }
  }

  /**
   * Sitrep command RPC: the correctness-required companion to
   * `SitrepPeerRelay`'s read-path forwarding. Once a station mounts a real
   * `TelemetryClient` off `PeerTransport`,
   * `useCommand` routes a widget's command through the stream; if this RPC
   * didn't exist, that command would silently no-op on a station.
   *
   * The command goes out through the host's own jobs connection (the mounted
   * client on a screen that holds none), a pass-through: a station never talks
   * to the mod server itself.
   *
   * `meta` on the response is a placeholder, not sourced from the mod's own
   * `command-response` frame: `TelemetryClient.dispatch()`'s result Promise
   * only resolves with `result` (see `handleCommandResponse` in
   * `@ksp-gonogo/sitrep-client`'s `client.ts`: it never threads `meta`
   * through), and nothing on the station side reads a dispatched command's
   * response `meta` either (`TelemetryClient.handleMessage`'s
   * `command-response` branch takes the same two args). The field only
   * exists because `CommandResponse<T>`'s wire shape requires it.
   */
  /** Whether a window that `pressId` opened was opened by a station's press, not the host's own. */
  isStationWindowPress(pressId: string): boolean {
    return this.stationWindowPresses.has(pressId);
  }

  private noteWindowPress(conn: StationLink, requestId: string): void {
    let ids = this.windowPresses.get(conn);
    if (!ids) {
      ids = new Set();
      this.windowPresses.set(conn, ids);
    }
    ids.add(requestId);
    this.stationWindowPresses.add(requestId);
  }

  private async handleSitrepCommand(
    msg: Extract<PeerMessage, { type: "sitrep-command-request" }>,
    conn: StationLink,
  ): Promise<void> {
    if (WINDOW_OPENING_COMMANDS.has(msg.command)) {
      this.noteWindowPress(conn, msg.requestId);
    }
    await this.relaySitrepCommand(msg, conn, (client) => {
      /*
       * The address the command is dispatched under, in priority order: the
       * sender's own per-call override, then the vantage that CONNECTION is
       * reading from, and only then the host's session.
       *
       * The middle term is the point: without it, an empty vantage would
       * resolve straight to the host's session and address the command from
       * the ground. A peer observing from its own vantage (a pilot aboard the
       * craft, a station at a centre of its own) dispatches through the
       * HOST's client, and its telemetry comes from a session at its own
       * vantage; its commands must be addressed the same way, or the two
       * disagree about where the peer is standing.
       *
       * The address decides the command's delay, so a pilot's input to the
       * craft they are sitting in is not held for the ground's light-time.
       *
       * A connection that never asked for a vantage reads the host's own
       * session, and `commandVantageFor` names the centre that session stands
       * at. The jobs connection carries no vantage of its own, so without that
       * name the command would leave from home while the station was shown the
       * centre the host's picker chose.
       */
      const vantage = this.commandVantageFor(conn, msg.vantage);
      if (vantage === undefined) {
        throw Object.assign(new Error(UNSENDABLE_VANTAGE), {
          code: FaultCode.UnknownVantage,
        });
      }
      /* A station cannot be trusted to name itself, and only the host knows which connection sent this. */
      const args =
        msg.command === QUICKLOAD_COMMAND &&
        typeof msg.args === "object" &&
        msg.args !== null
          ? {
              ...msg.args,
              requestedBy:
                this.stationPaths.get(conn.peer)?.name ?? "A station",
            }
          : msg.args;
      return client.dispatch(
        msg.command,
        args,
        msg.label ?? "",
        msg.topic ?? "",
        vantage,
        /*
         * The station's own id, not a fresh host one: the mod stamps it on the
         * pending queue, and the station's `useCommand` looks for its own id
         * there. Ids carry a per-client random prefix, so two stations do not
         * collide.
         */
        msg.requestId,
        stationSeen(msg),
      ).result;
    });
  }

  /**
   * A station's command group: dispatched as one `command-group` through the
   * host's client, so it stays one message to the mod, and each member's answer
   * is relayed under the station's own request id as a command sent alone is.
   */
  private async handleSitrepCommandGroup(
    msg: Extract<PeerMessage, { type: "sitrep-command-group" }>,
    conn: StationLink,
  ): Promise<void> {
    const client = this.commandRouteFor(conn);
    const refuseAll = (code: string, message: string) => {
      for (const member of msg.members) {
        conn.send({
          type: "sitrep-command-error",
          requestId: member.requestId,
          code,
          message,
        } satisfies PeerMessage);
      }
    };
    if (!client) {
      refuseAll(FaultCode.NoClient, "host has no live telemetry client");
      return;
    }
    const vantage = this.commandVantageFor(conn, msg.vantage);
    if (vantage === undefined) {
      refuseAll(FaultCode.UnknownVantage, UNSENDABLE_VANTAGE);
      return;
    }
    let dispatched: ReturnType<typeof client.dispatchGroup>;
    try {
      dispatched = client.dispatchGroup(
        msg.members.map((member) => ({
          command: member.command,
          args: member.args,
          label: member.label,
          topic: member.topic,
          requestId: member.requestId,
          seen: stationSeen(member),
        })),
        vantage,
        msg.groupId,
      );
    } catch (err) {
      refuseAll(
        FaultCode.Unclassified,
        err instanceof Error ? err.message : String(err),
      );
      return;
    }
    await Promise.all(
      dispatched.members.map((member, index) =>
        this.relaySitrepCommand(
          {
            requestId: member.requestId,
            command: msg.members[index]?.command ?? "",
          },
          conn,
          () => member.result,
        ),
      ),
    );
  }

  /** Starts the record a later claim for `requestId` is answered from. */
  private recordStationRelay(requestId: string, conn: StationLink): void {
    this.stationRelays.set(requestId, {
      stationId: this.connStationId.get(conn),
      link: conn,
      accepted: undefined,
      final: undefined,
      finalSize: 0,
    });
    let settled = 0;
    for (const relay of this.stationRelays.values()) {
      if (relay.final) settled += 1;
    }
    for (const [id, relay] of this.stationRelays) {
      if (settled <= STATION_RELAY_SETTLED_CAP) break;
      if (!relay.final) continue;
      this.dropStationRelay(id, relay);
      settled -= 1;
    }
  }

  private dropStationRelay(id: string, relay: StationRelay): void {
    this.stationRelayAnswers -= relay.finalSize;
    this.stationRelays.delete(id);
  }

  /** Sends a relayed frame on the link the command's station is on now, and keeps the answering ones for a claim. */
  private sendRelayed(requestId: string, frame: PeerMessage): void {
    const relay = this.stationRelays.get(requestId);
    if (!relay) return;
    if (frame.type === "sitrep-command-accepted") relay.accepted = frame;
    else {
      if (frame.type === "sitrep-command-response") {
        const packed = packPaths(frame.result);
        if (packed) frame = { ...frame, ...packed };
      }
      relay.final = frame;
      this.stationRelayAnswers -= relay.finalSize;
      relay.finalSize = weightOf(frame);
      this.stationRelayAnswers += relay.finalSize;
      for (const [id, older] of this.stationRelays) {
        if (this.stationRelayAnswers <= STATION_RELAY_ANSWERS_MOST) break;
        if (older !== relay && older.final) this.dropStationRelay(id, older);
      }
    }
    if (relay.link.open) relay.link.send(frame);
  }

  /**
   * Answers a station's claim for the commands it sent before its link dropped
   * or its page reloaded. An answer the host holds is sent now, one still
   * coming is sent when it arrives, and an id the host holds nothing for (never
   * seen, from another station, or past what it keeps) is answered as one the
   * game holds nothing for.
   */
  private handleSitrepClaim(
    msg: Extract<PeerMessage, { type: "sitrep-claim" }>,
    conn: StationLink,
  ): void {
    const stationId = this.connStationId.get(conn);
    for (const requestId of msg.requestIds) {
      const relay = this.stationRelays.get(requestId);
      if (!relay || stationId === undefined || relay.stationId !== stationId) {
        conn.send({
          type: "sitrep-command-error",
          requestId,
          code: FaultCode.ReplyNotReceived,
          message: "the host holds no answer for this command",
        } satisfies PeerMessage);
        continue;
      }
      relay.link = conn;
      const held = relay.final ?? relay.accepted;
      if (held) conn.send(held);
    }
  }

  /** Answers a station's command on `conn` with whatever `start` dispatches settles to. */
  private async relaySitrepCommand(
    msg: { requestId: string; command: string },
    conn: StationLink,
    start: (client: CommandRoute) => Promise<unknown>,
  ): Promise<void> {
    const client = WINDOW_OPENING_COMMANDS.has(msg.command)
      ? this.windowCommandRouteFor(conn)
      : this.commandRouteFor(conn);
    if (!client) {
      conn.send({
        type: "sitrep-command-error",
        requestId: msg.requestId,
        code: FaultCode.NoClient,
        message: "host has no live telemetry client",
      } satisfies PeerMessage);
      return;
    }
    this.recordStationRelay(msg.requestId, conn);
    // The mod's acceptance reaches only the connection that sent the command, which for a station is this host.
    const stopRelayingAcceptance = client.onRawMessage((message) => {
      if (message.type !== "command-accepted") return;
      if (message.requestId !== msg.requestId) return;
      this.sendRelayed(msg.requestId, {
        type: "sitrep-command-accepted",
        requestId: msg.requestId,
        oneWaySeconds: message.oneWaySeconds,
        predictedReplyUt: message.predictedReplyUt,
        expiresAtUt: message.expiresAtUt,
        warning: message.warning,
      } satisfies PeerMessage);
    });
    try {
      const value = await start(client);
      this.sendRelayed(msg.requestId, {
        type: "sitrep-command-response",
        requestId: msg.requestId,
        result: value,
        meta: HOST_REPLY_META,
      } satisfies PeerMessage);
    } catch (err) {
      const rejection = classifyCommandRejection(err);
      /*
       * The mod received the command and said no, with a typed reason and often
       * the numbers behind it. That answer reached this host on the RESPONSE
       * channel (a `CommandResult` with `success: false`) and was turned into a
       * rejection by the host's own `TelemetryClient`, so relaying it below
       * would keep `code` and `message` and drop `errorCode`, `breach` and
       * `detail`: a station operator saw a bare failure where the host operator
       * beside them saw "the VAB holds 140 t and this is 210 t".
       *
       * Re-encoded onto the response channel rather than smuggled through a
       * widened error message, because that is the channel the mod itself
       * refuses on. The station's own `TelemetryClient` then runs the same
       * refusal branch the host ran, reaching `refused` with the reason intact
       * and filling `command`/`args`/`label` from its own pending record, and a
       * refusal that arrives after the station already called the command lost
       * lands on `found`/`refused` without anyone writing that path twice.
       *
       * Not logged as a host failure: nothing on this machine broke, the game
       * declined. The station's command status carries the outcome.
       */
      if (rejection.kind === "refused") {
        this.sendRelayed(msg.requestId, {
          type: "sitrep-command-response",
          requestId: msg.requestId,
          result: {
            success: false,
            errorCode: rejection.errorCode,
            reason: rejection.reason,
            breach: rejection.breach,
            detail: rejection.detail,
          },
          meta: HOST_REPLY_META,
        } satisfies PeerMessage);
        return;
      }
      if (rejection.kind === "lost")
        this.relayLateOutcome(msg.requestId, client);
      /* A refusal may arrive as an `Error` or as a plain bag, and both carry
         the two fields this frame reports. */
      const failure: unknown = err;
      const named =
        typeof failure === "object" && failure !== null ? failure : {};
      const rawCode: unknown = Reflect.get(named, "code");
      const rawMessage: unknown = Reflect.get(named, "message");
      const code = typeof rawCode === "string" ? rawCode : undefined;
      const message = typeof rawMessage === "string" ? rawMessage : undefined;
      logger.warn(
        `[PeerHost] sitrep command RPC failed (${msg.command}): ${message ?? String(err)}`,
      );
      this.sendRelayed(msg.requestId, {
        type: "sitrep-command-error",
        requestId: msg.requestId,
        code: code ?? FaultCode.Unclassified,
        message: message ?? String(err),
      } satisfies PeerMessage);
    } finally {
      stopRelayingAcceptance();
    }
  }

  /**
   * Keeps a station told its command is unconfirmed in step with the game: the
   * mod's answer to a command this host called lost can still come, on this
   * connection or after the claim on a new one, and the station that pressed is
   * sent it as it arrives, so its record moves from lost to what the game said.
   * Held only for the commands most recently lost, since nothing else ends it
   * when the answer never comes.
   */
  private relayLateOutcome(requestId: string, client: CommandRoute): void {
    const earlier = this.lateOutcomeRelays.get(requestId);
    earlier?.();
    this.lateOutcomeRelays.delete(requestId);
    const answered = () => {
      stop();
      this.lateOutcomeRelays.delete(requestId);
    };
    const stop = client.onRawMessage((message) => {
      if (
        message.type === "command-response" &&
        message.requestId === requestId
      ) {
        this.sendRelayed(requestId, {
          type: "sitrep-command-response",
          requestId,
          result: message.result,
          meta: HOST_REPLY_META,
        } satisfies PeerMessage);
        answered();
        return;
      }
      if (message.type === "error" && message.requestId === requestId) {
        this.sendRelayed(requestId, {
          type: "sitrep-command-error",
          requestId,
          code: message.code,
          message: message.message,
        } satisfies PeerMessage);
        answered();
      }
    });
    this.lateOutcomeRelays.set(requestId, stop);
    if (this.lateOutcomeRelays.size > LATE_OUTCOME_RELAY_CAP) {
      const [oldest] = this.lateOutcomeRelays.keys();
      if (oldest !== undefined) {
        this.lateOutcomeRelays.get(oldest)?.();
        this.lateOutcomeRelays.delete(oldest);
      }
    }
  }

  private async dispatchFlightRpc(
    source: MissionHistoryFlightApi,
    op: Extract<PeerMessage, { type: "flight-rpc-request" }>["op"],
  ): Promise<unknown> {
    switch (op.op) {
      case "list":
        return source.listFlights();
      case "listContractFinishes":
        return source.listContractFinishes();
      case "get":
        return source.getFlight(op.id);
      case "getCurrent":
        // Missions have no live "currently recording" flight; always null.
        return null;
      case "export":
        return source.exportFlight(op.id);
      case "delete":
        await source.deleteFlight(op.id);
        return null;
      case "clearAll":
        await source.clearAllFlights();
        return null;
      case "setStarred":
        await source.setFlightStarred(op.id, op.starred);
        return null;
      case "pruneKeepLatest":
        return source.pruneFlightsKeepLatest({ keepCount: op.keepCount });
      case "addChapter":
        return source.addChapter(op.flightId, op.chapter);
      case "updateChapter":
        return source.updateChapter(op.flightId, op.chapterId, op.patch);
      case "removeChapter":
        return source.removeChapter(op.flightId, op.chapterId);
    }
  }

  /**
   * Close every live StationLink while keeping the Peer (and its
   * broker registration) alive. Each station's PeerClientService sees
   * a close event and runs its retry policy, if this host is still
   * reachable under the same id, the reconnect succeeds and the
   * station's banner clears. Used by the host-disconnect Playwright
   * recovery test; harmless in production but not wired to any UI.
   */
  closeAllConnections(): void {
    for (const conn of [...this.connections, ...this.waiting]) {
      conn.close();
    }
  }

  stop() {
    this.running = false;
    this.deliveryMeter.stop();
    this.shareMeter.stop();
    this.flightListChangeUnsub?.();
    this.flightListChangeUnsub = null;
    this.endpoint.stop();
    this.stopHeartbeat();
    this.relayRegistration.stopHeartbeat();
    this.detachLifecycleListeners();
    // Destroying the Peer emits "disconnected", which arms a reconnect timer, so it goes first and the timers are cleared after it.
    this.destroyPeer();
    if (this.brokerReconnectTimer !== null) {
      clearTimeout(this.brokerReconnectTimer);
      this.brokerReconnectTimer = null;
    }
    this.brokerReconnectAttempt = 0;
    if (this.reclaimTimer !== null) {
      clearTimeout(this.reclaimTimer);
      this.reclaimTimer = null;
    }
    this.reclaimAttempt = 0;
    this.setReclaiming(false);
    this.peerId = null;
    this.connections.clear();
    this.awaitingLayer.clear();
    this.waiting.clear();
    this.stationRelays.clear();
    this.stationRelayAnswers = 0;
    this.approvalsUnsub?.();
    this.approvalsUnsub = null;
    // Clearing the set is not the same as each connection closing, so nothing
    // released what those stations were reading. Reconcile against the (now
    // empty) live set so the host stops pulling their topics from the mod.
    this.reconcileSitrepSubs();
    this.events.emit("id", null);
    logger.info("[PeerHost] stopped");
  }

  /**
   * Subscribe to share-code changes. Fires with the current value at once and
   * on every change, which happens only when the game's join code changes; a
   * plain peer-id rotation leaves it alone.
   */
  onShareCodeChange(cb: (shareCode: string) => void): () => void {
    const unsub = this.events.on("shareCode", cb);
    const code = this.shareCode;
    queueMicrotask(() => cb(code));
    return unsub;
  }

  private startHeartbeat(): void {
    this.startPacing();
    if (this.heartbeatTimer) return;
    this.heartbeatTimer = setInterval(() => {
      for (const conn of [...this.connections, ...this.waiting]) {
        if (!conn.open) continue;
        const beat = { type: "host-heartbeat" } satisfies PeerMessage;
        // Ahead of what the endpoint holds, so a station on a full link still hears the main screen.
        if (conn instanceof EndpointConnection) conn.sendAhead(beat);
        else conn.send(beat);
      }
    }, HOST_HEARTBEAT_MS);
  }

  private stopHeartbeat(): void {
    this.stopPacing();
    if (!this.heartbeatTimer) return;
    clearInterval(this.heartbeatTimer);
    this.heartbeatTimer = null;
  }

  /** Carry `generation`, the mod's grant count for this screen's hold on the role, in every `hello` from now on. */
  adoptGeneration(generation: number): void {
    this.generation = generation;
  }

  /**
   * Host under `code`, the game's join code, re-claiming the broker id derived
   * from it. A running host with a different code tears its peer down and
   * comes back under the new one, so every station connection drops and the
   * stations that held the old code have to be given the new one.
   */
  async adoptShareCode(code: string): Promise<void> {
    if (code === this.shareCode) return;
    const running = this.peer !== null || this.reclaimTimer !== null;
    logger.info(`[PeerHost] hosting under share code ${code}`);
    if (running) this.stop();
    this.shareCode = code;
    this.events.emit("shareCode", code);
    if (running) await this.start();
  }
}

export const peerHostService = new PeerHostService();

// Expose on window so the Playwright multi-screen integration test can
// read `peerHostService.peerId` without depending on dashboard chrome
// (the FAB cluster sits below the grid layout in z-order; pointer
// interception makes the share-code modal unreliable for tests). Also
// useful for browser-console debugging without the dev-tools React
// component hierarchy walk. Harmless in production: only adds a single
// reference to an already-singleton service.
if (typeof window !== "undefined") {
  Reflect.set(window, "peerHostService", peerHostService);
}
