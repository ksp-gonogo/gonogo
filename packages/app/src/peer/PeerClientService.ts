import {
  applyPlanningShareDelta,
  isRunHead,
  isRunTail,
  joinRun,
  type PlanningInput,
  type PlanningShared,
  partRun,
  planningShareDeltaFromWire,
  planningToWire,
  type RelayedRun,
  type RunHead,
  type RunTail,
  runFromRelay,
  safeRandomUuid,
} from "@ksp-gonogo/core";
import type { FlightRecord } from "@ksp-gonogo/data";
import { debugPeer, logger } from "@ksp-gonogo/logger";
import {
  applyLayerDelta,
  getRelayedModeLayer,
  setRelayedModeLayer,
} from "@ksp-gonogo/sitrep-client";
import { type DataRateTier, FaultCode } from "@ksp-gonogo/sitrep-sdk";
import {
  type CommandSeen,
  joinRuns,
  setLiveRun,
} from "@ksp-gonogo/sitrep-sdk/spine";
import type { ConnectProgress } from "@ksp-gonogo/ui";
import Peer, { type DataConnection } from "peerjs";
import { localDeadline } from "../goNoGo/countdownClock";
import type { RunningUplink } from "../uplinks/loaderState";
import type { HostUplinkFailure } from "../uplinks/loadFailures";
import { DeliveryMeter, deliveryChannel } from "./DeliveryMeter";
import { EndpointHostLink } from "./endpointHostLink";
import { joinMetadata, readJoin } from "./endpointJoin";
import { deriveHostPeerIds } from "./hostPeerId";
import { attachIceDiagnostics, traceIceFromStart } from "./iceDiagnostics";
import { MessageDispatcher } from "./MessageDispatcher";
import { PeerConnectionLostError } from "./PeerConnectionLostError";
import { unpackHistory } from "./packedHistory";
import { unpackPaths } from "./packedPaths";
import { joined, unpack } from "./packLayer";
import { peerBrokerOptions } from "./peerOptions";
import type {
  FlightRpcOp,
  HostSeat,
  PeerMessage,
  PeerSchemaSource,
} from "./protocol";
import { asPeerMessage, HOST_SILENCE_MS } from "./protocol";
import { RequestTracker } from "./RequestTracker";
import { RetryPolicy } from "./RetryPolicy";
import { STUN_SERVERS } from "./relayAddress";
import { applyRunPatch, isRunPatch, type RunPatch } from "./runPatch";
import type { StationLink } from "./stationLink";
import { ArrivalBacklog, PaceMonitor } from "./stationPace";
import {
  getStationCredential,
  getStationKey,
  getStationPeerId,
} from "./stationPeerId";
import { TypedListeners } from "./typedListeners";
import { decodeWideNumbers } from "./wideNumbers";

export type ConnStatus =
  | "idle"
  | "connecting"
  | "connected"
  | "reconnecting"
  | "disconnected";

/**
 * Where the main screen's approval of this station stands. A station that is
 * not approved reads, and has every command refused.
 */
/** How many bytes of an Uplink bundle have arrived from the main screen, of how many it said to expect. */
export type BundleProgressListener = (received: number, total: number) => void;

export type StationApproval = "unknown" | "pending" | "approved" | "refused";

const DEFAULT_RETRY_INTERVAL_MS = 2_000;
const DEFAULT_RETRY_TIMEOUT_MS = 5 * 60 * 1000;

/**
 * How long one attempt may run with no connection, error or close before it is
 * torn down and the next is scheduled. The public broker never answers an offer
 * to an id it does not hold, so silence is the normal result of reaching for a
 * main screen that is not up yet. Long enough for a join through the endpoint to open.
 */
const DEFAULT_ATTEMPT_DEADLINE_MS = 10_000;

/**
 * Consecutive attempts that reached the broker but never opened the host's
 * data channel before the station stops retrying and says so. The broker
 * answering while the channel stays shut means the two devices have no
 * direct path, which a further identical attempt does not change.
 */
const MAX_HOST_CHANNEL_ATTEMPTS = 4;

/** PeerJS error shape: `.type` is the discriminator. */
interface PeerJsError extends Error {
  type?: string;
}

function isPeerJsError(e: unknown): e is PeerJsError {
  return e instanceof Error && typeof (e as PeerJsError).type === "string";
}

/**
 * peer-unavailable carries the missing peer id in the message
 * (`Could not connect to peer XYZ`; see peerjs `bundler.mjs:1575`).
 * Match exactly so an auxiliary connect on the same Peer doesn't
 * masquerade as a host outage, and so a host id that's a substring of
 * some other peer id can't false-positive either.
 */
/** Why a run ends where it does on a station that has been sent its first pieces and not yet its last. */
const RUN_STILL_ARRIVING = "loading from host";

const PEER_UNAVAILABLE_PREFIX = "Could not connect to peer ";

/**
 * PeerJS error types that mean "this browser never reached the broker",
 * as opposed to "the broker answered and the host isn't there".
 *
 * The distinction is the whole diagnosis on the connect screen. Both ends
 * meet by name on a PeerJS broker that lives on the internet, so a station
 * on an offline LAN, a guest network with no outbound, or a captive portal
 * fails here and not at the host, and the advice ("check the code, check
 * the main screen") for the other case is wrong for this one.
 */
const BROKER_ERROR_TYPES = new Set([
  "network",
  "server-error",
  "socket-error",
  "socket-closed",
  "ssl-unavailable",
]);

/** The slot of the host ring a `peer-unavailable` error names, or -1 when it names some other peer. */
function missingHostSlot(err: PeerJsError, hostPeerIds: string[]): number {
  if (!err.message.startsWith(PEER_UNAVAILABLE_PREFIX)) return -1;
  return hostPeerIds.indexOf(err.message.slice(PEER_UNAVAILABLE_PREFIX.length));
}

/** One broker id of the host ring this station is trying, with the links it may reach it by. */
interface HostCandidate {
  slot: number;
  id: string;
  /** The PeerJS data connection, once it is made. */
  conn: (StationLink & { peerConnection?: RTCPeerConnection }) | null;
  /** The endpoint link this station offered that host, until it opens or the host serves the data connection instead. */
  endpoint: { id: string; link: EndpointHostLink } | null;
}

/** The main screen's flight plans and applied map, as it told this screen. */
export interface HostFlightPlans {
  plans: import("@ksp-gonogo/components").FlightPlan[];
  applied: Record<string, string>;
  applies: import("@ksp-gonogo/components").FlightPlanSet["applies"];
  fired: import("@ksp-gonogo/components").FlightPlanSet["fired"];
  latches?: import("@ksp-gonogo/components").FlightPlanSet["latches"];
  unsent?: import("@ksp-gonogo/components").FlightPlanSet["unsent"];
  editorCraft?: import("@ksp-gonogo/components").FlightPlanSet["editorCraft"];
}

/** Re-exported at its historical home so existing importers keep working. */
export { attachIceDiagnostics };

/** What a join page's look-up learns about the game on a code. */
export interface GameFacts {
  hostSeat: HostSeat;
  /** Approved stations connected, or undefined from a host that does not say. */
  stations?: number;
  /** Pilots aboard, the host screen included when it sits as a pilot. */
  pilots?: number;
}

export interface PeerClientOptions {
  retryIntervalMs?: number;
  retryTimeoutMs?: number;
  /** Per-attempt deadline, see `DEFAULT_ATTEMPT_DEADLINE_MS`. */
  attemptDeadlineMs?: number;
  /**
   * Explicit PeerJS id for this station. Defaults to the persistent
   * localStorage-backed id from `getStationPeerId()`. Override for tests.
   */
  peerId?: string;
  /** The seat this page sits at; each seat in one browser has its own station identity. */
  seat?: string;
  /**
   * Ask the host what its join cards show and nothing else: the link sends
   * `game-lookup` in place of the station's credential, so the host never
   * raises it for approval and serves it nothing.
   */
  lookupOnly?: boolean;
  /**
   * This page flies the live run from its own readings, so it reads none of
   * the runs the host sends. The host flies its run from what its own command
   * centre has heard, which is older than what a page aboard the craft reads.
   */
  fliesOwnRun?: boolean;
}

/** Whether what a packed run unpacked to is a run the host sent: its span, its samples and its measured spread, or `null` for none. */
function isRelayedRun(run: unknown): run is RelayedRun | null {
  if (run === null) return true;
  if (typeof run !== "object") return false;
  return (
    "startUt" in run &&
    typeof run.startUt === "number" &&
    "endUt" in run &&
    typeof run.endUt === "number" &&
    "columns" in run &&
    typeof run.columns === "object" &&
    run.columns !== null &&
    "t" in run.columns &&
    Array.isArray(run.columns.t) &&
    "steps" in run &&
    typeof run.steps === "object"
  );
}

/** Whether what a packed layer unpacked to is the `mode-layer` message it should be: a layer, or `null` for none. */
function isLayerMessage(
  message: unknown,
): message is Extract<PeerMessage, { type: "mode-layer" }> {
  if (typeof message !== "object" || message === null) return false;
  if (!("type" in message) || message.type !== "mode-layer") return false;
  return (
    "layer" in message &&
    (message.layer === null || typeof message.layer === "object")
  );
}

/**
 * Argument-tuple map for the station's `TypedListeners` registry, the
 * client-side analog of `HostEventMap`. Each key mirrors what the former
 * per-field `ListenerSet<[...]>` fired; the dispatcher handlers still derive
 * these args, so swapping `.fire`/`.add` for `emit`/`on` is behaviour-
 * preserving. Several keys (`connStatus`, `hostRestart`, `flightChange`,
 * `hostUnavailable`, ...) aren't wire messages.
 */
type ClientEventMap = {
  planningShare: [share: PlanningShared | undefined];
  gameFacts: [facts: GameFacts];
  hostSeat: [seat: HostSeat];
  data: [sourceId: string, key: string, value: unknown];
  sourceStatus: [sourceId: string, status: string];
  connStatus: [status: ConnStatus];
  connectProgress: [progress: ConnectProgress];
  schema: [sources: PeerSchemaSource[]];
  hostHello: [info: { version: string; buildTime: string }];
  hostRestart: [];
  gonogoCountdownStart: [t0Ms: number];
  gonogoCountdownCancel: [
    reason: string | undefined,
    hold: import("../goNoGo/notice").CountdownHold | undefined,
  ];
  gonogoOutcome: [
    action: string | null,
    sent: boolean,
    why: string | undefined,
  ];
  gonogoOnGo: [label: string | null];
  gonogoReset: [reopened: boolean];
  alarmSnapshot: [snap: import("../alarms/types").AlarmSnapshot];
  alarmFired: [fire: { id: string; name: string; ut: number }];
  triggerSnapshot: [snap: import("@ksp-gonogo/components").TriggerSnapshot];
  notesSnapshot: [snap: import("../notes/types").NotesSnapshot];
  noteResult: [result: Extract<PeerMessage, { type: "note-result" }>];
  gonogoAbortNotify: [stationName: string, t: number];
  analyticsConsent: [enabled: boolean, runId: string | undefined];
  flightChange: [flight: FlightRecord | null];
  hostCommandCentre: [centreId: string | null];
  planners: [];
  hostUplinks: [uplinks: RunningUplink[] | null];
  flightPlans: [set: HostFlightPlans];
  hostUplinkFailures: [failures: HostUplinkFailure[]];
  flightListChange: [];
  hostUnavailable: [shareCode: string];
  superseded: [superseded: boolean];
  approval: [approval: StationApproval];
  writeRefused: [refused: string];
  brokerReachable: [reachable: boolean];
  brokerClosed: [closed: boolean];
  hostChannelFailed: [failed: boolean];
  // Sitrep telemetry-stream forwarding: see protocol.ts's `sitrep-frame`/
  // `sitrep-command-*` doc comment. `sitrepFrame` carries the host-relayed
  // `ServerMessage` verbatim (unwrapped from its `sitrep-frame` envelope);
  // the command-response/error pair is kept split (not pre-synthesized into
  // a `ServerMessage` here) because that synthesis is `PeerTransport`'s job,
  // this service only forwards the wire fields it received.
  sitrepFrame: [
    message: import("@ksp-gonogo/sitrep-sdk").ServerMessage,
    replayed: boolean,
  ];
  sitrepHistory: [
    id: string,
    frames: import("@ksp-gonogo/sitrep-sdk").StreamData<unknown>[],
  ];
  sitrepReset: [];
  sitrepLink: [connected: boolean];
  sitrepCommandResponse: [
    requestId: string,
    result: unknown,
    meta: import("@ksp-gonogo/sitrep-sdk").Meta,
  ];
  sitrepCommandError: [requestId: string, code: string, message: string];
  sitrepCommandAccepted: [
    accepted: Extract<PeerMessage, { type: "sitrep-command-accepted" }>,
  ];
};

export class PeerClientService {
  private readonly deliveryMeter = new DeliveryMeter("station");
  private peer: Peer | null = null;
  private conn: (StationLink & { peerConnection?: RTCPeerConnection }) | null =
    null;
  private lastHostMessageAt = 0;
  /** The ring of host ids tried this attempt, one candidate each. */
  private readonly candidates = new Map<number, HostCandidate>();
  /** Slots the broker reported no such peer for this attempt. */
  private readonly unavailableSlots = new Set<number>();
  /** The generation the host this station is joined to said in its hello, or -1 before it has. */
  private hostGeneration = -1;
  private silenceTimer: ReturnType<typeof setInterval> | null = null;
  /** This station's own pace while connected, reported to the host every other silence check. */
  private readonly pace = new PaceMonitor();
  private readonly arrivalBacklog = new ArrivalBacklog();
  private silenceChecks = 0;
  private attemptTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly attemptDeadlineMs: number;
  /** The broker ids a host under the operator-typed share code may hold
   *  (`gonogo-host-<CODE>-<slot>`), derived in `connect()`. Stable across
   *  the session and read by `openPeer()` as the reconnect targets, a host
   *  that refreshed or was replaced is reconnected to transparently. */
  private hostPeerIds: string[] = [];
  /** The broker id of the host this station is joined to, null before it has chosen one. */
  private hostPeerId: string | null = null;
  /** Fresh per `openPeer()` call. Reusing the same id across retries
   *  collides with the broker's id-hold (~30–60 s) when a previous
   *  connection didn't shut down gracefully: e.g. a mid-session WS
   *  drop. Regenerating dodges that entirely. */
  private stationPeerId: string;
  private readonly stationKey: string;
  private readonly seat: string | undefined;
  private readonly lookupOnly: boolean;
  private readonly fliesOwnRun: boolean;
  /** The host screen's seat, from its `host-seat`; mission control until it says. */
  private hostSeat: HostSeat = "main";
  /** Override id supplied via constructor opts, used by tests. When set,
   *  every `openPeer()` reuses it; when null we re-roll on each call. */
  private readonly fixedPeerIdOverride: string | null;
  private readonly retryPolicy: RetryPolicy;

  /** Single typed event registry replacing the former ~24 hand-rolled
   *  `ListenerSet` fields. The `onX` methods wrap `events.on("x", cb)` and
   *  the dispatcher fires via `events.emit("x", ...)`, preserving the public
   *  API and listener-invocation order. */
  private readonly events = new TypedListeners<ClientEventMap>();

  // Current connection status, tracked alongside the `connStatus` event so
  // a caller that constructs a listener AFTER the last transition (e.g.
  // `PeerTransport`, built once the station is already `connected`) can
  // read a synchronous snapshot instead of waiting for the next event.
  private connStatus: ConnStatus = "idle";
  private connectProgress: ConnectProgress = {
    startedAt: 0,
    attempt: 0,
    entered: {},
  };
  /** Last broker-reachability verdict; `null` until the first attempt resolves. */
  private brokerReachable: boolean | null = null;
  /** Set when the broker closed this station's socket after answering it, until the station connects. */
  private brokerClosed = false;
  /** Attempts in a row that reached the host stage and never opened the data channel. */
  private hostChannelStalls = 0;
  /** Set when the last attempt ended because the broker had no such host, which is a wait for the main rather than a stalled channel. */
  private hostMissingOnLastAttempt = false;
  private hostChannelFailed = false;
  private hostVersion: { version: string; buildTime: string } | null = null;
  private hostSessionToken: string | null = null;
  /** The share code last passed to `connect`, kept so the station can be taken back. */
  private shareCode: string | null = null;
  /** True once the host has handed this station to another page with the same stationKey. */
  private superseded = false;
  private approval: StationApproval = "unknown";
  // Host's technical-analytics consent. Stations follow the host, they
  // never read a local value. Cached so a late subscriber gets the current
  // state on subscribe. Privacy-first default: disabled until the first
  // `analytics-consent` message lands.
  private analyticsConsent = false;
  private analyticsRunId: string | undefined;
  // The command centre the host's main screen stands at, as it last said.
  // Kept through a lost link: a pilot cut off from mission control still
  // knows where mission control was.
  private hostCommandCentre: string | null = null;
  private planners: { id: string; name: string }[] = [];
  /** The name this station plans under, kept to say again on a new link. */
  private planningAs: string | null = null;
  private hostUplinks: RunningUplink[] | null = null;
  private flightPlans: HostFlightPlans | null = null;
  private hostUplinkFailures: HostUplinkFailure[] = [];

  private pendingQueries = new RequestTracker<{
    t: number[];
    v: unknown[];
  }>();
  private pendingFlightRpc = new RequestTracker<unknown>();
  private pendingUplinkRelay = new RequestTracker<unknown>();
  // D6: the Uplink bundle-byte conduit. Tracked separately (its own typed
  // map) because the resolved value shape (raw bytes) differs from every
  // other RequestTracker on this class: see sendBundleFetch.
  private pendingBundleFetch = new RequestTracker<Uint8Array | ArrayBuffer>();
  private bundleProgressListeners = new Map<string, BundleProgressListener>();
  /** The bundle whose pieces are arriving now, named by the `uplink-bundle-size` the main screen sent ahead of it. */
  private arrivingBundle: {
    requestId: string;
    total: number;
    received: number;
  } | null = null;
  private pendingManifestFetch = new RequestTracker<unknown>();

  // Cached current flight pushed by the host. Updated on every `flight-change`
  // message, including the initial snapshot the host sends on connect open.
  // Stations read this synchronously through `getCurrentFlight()`; the modal
  // useFlight hook subscribes via `onFlightChange`.
  private currentFlight: FlightRecord | null = null;

  // Sticky cache for the running countdown. `gonogo-countdown-start` is a
  // fire-and-forget broadcast: a GoNoGo widget that subscribes after the
  // message landed (page still mounting, layout switch, widget remount)
  // would otherwise miss the countdown entirely and show nothing until T-0
  // flipped the launch state via telemetry, which is what an operator seeing
  // only T-0 is reporting. Replayed to late subscribers while t0 is still in
  // the future; cleared on cancel.
  private lastCountdownT0Ms: number | null = null;
  private lastNotesSnapshot: import("../notes/types").NotesSnapshot | null =
    null;

  // Whether the host has reopened the poll after launch, kept so a widget that mounts after the message landed (a reloaded station) still offers its vote beside ABORT.
  private lastPollReopened = false;

  // The host's T-0 action, kept for the same reason: the message is sent once, on join or change, and a widget that mounts afterwards still shows it. `undefined` until the host has said.
  private lastOnGoLabel: string | null | undefined;

  constructor({
    retryIntervalMs = DEFAULT_RETRY_INTERVAL_MS,
    retryTimeoutMs = DEFAULT_RETRY_TIMEOUT_MS,
    attemptDeadlineMs = DEFAULT_ATTEMPT_DEADLINE_MS,
    peerId,
    seat,
    lookupOnly = false,
    fliesOwnRun = false,
  }: PeerClientOptions = {}) {
    this.lookupOnly = lookupOnly;
    this.fliesOwnRun = fliesOwnRun;
    this.attemptDeadlineMs = attemptDeadlineMs;
    this.fixedPeerIdOverride = peerId ?? null;
    this.seat = seat;
    this.stationPeerId = peerId ?? getStationPeerId(undefined, seat);
    this.stationKey = getStationKey(undefined, seat);
    // Tag every log entry on this station with the persistent stationKey
    // and the per-session broker id so a remote query can filter all
    // logs from a single device or a single tab session.
    logger.setIdentity({
      role: "station",
      id: this.stationKey,
      peerId: this.stationPeerId,
    });
    this.retryPolicy = new RetryPolicy({
      retryIntervalMs,
      retryTimeoutMs,
      // Always read the *current* peer id, a closure capture of the initial value would log a stale id after the first regeneration.
      stationPeerId: () => this.stationPeerId,
      hostPeerId: () => this.hostPeerId ?? this.hostPeerIds[0] ?? null,
      tearDown: () => this.tearDownPeer(),
      rejectPending: (reason) => this.rejectPendingQueries(reason),
      emitStatus: (status) => this.emitConnStatus(status),
      // Re-open the Peer on each reconnect. The host's derived id is
      // re-derived from the (unchanged) share code inside the Peer's `open`
      // handler, so a host that refreshed and re-claimed the same id is
      // reconnected to transparently.
      reopen: () => this.openPeer(),
    });
  }

  /*
   * A page that unloads without closing its RTCPeerConnections leaves the
   * other end holding the session until ICE gives up on it. Closing the Peer on
   * pagehide ends it straight away.
   */
  private readonly onPageHide = () => this.tearDownPeer();

  /*
   * A page restored from the back/forward cache keeps its JS state but has had
   * its Peer torn down by pagehide, so it would look connected and be dead.
   * A station that was stopped on purpose (taken over, refused, host channel
   * never opened, retries ended) stays stopped.
   */
  private readonly onPageShow = (event: PageTransitionEvent) => {
    if (
      !event.persisted ||
      this.hostPeerIds.length === 0 ||
      this.shareCode === null
    )
      return;
    if (this.connStatus === "idle" || this.connStatus === "disconnected")
      return;
    this.connect(this.shareCode);
  };

  connect(code: string) {
    this.deliveryMeter.start();
    if (typeof window !== "undefined") {
      window.removeEventListener("pagehide", this.onPageHide);
      window.addEventListener("pagehide", this.onPageHide);
      window.removeEventListener("pageshow", this.onPageShow);
      window.addEventListener("pageshow", this.onPageShow);
    }
    // `code` is the operator-typed share code. Derive the host's ring of
    // broker peer ids once and hold them as the reconnect targets.
    this.shareCode = code;
    this.setSuperseded(false);
    this.setApproval("unknown");
    this.hostPeerIds = deriveHostPeerIds(code);
    this.hostPeerId = null;
    this.retryPolicy.beginConnect();
    this.tearDownPeer();
    this.hostChannelStalls = 0;
    this.setHostChannelFailed(false);
    this.setBrokerClosed(false);
    this.connectProgress = { startedAt: Date.now(), attempt: 0, entered: {} };
    this.openPeer();
  }

  /**
   * Open this station's Peer, then connect straight to every id of the host's
   * ring once the broker handshake completes (inside `peer.on("open")`).
   * There's no resolve hop: the targets are `gonogo-host-<shareCode>-<slot>`,
   * known synchronously from the typed code.
   */
  private openPeer() {
    if (this.hostPeerIds.length === 0) return;
    const { entered } = this.connectProgress;
    const hostMissing = this.hostMissingOnLastAttempt;
    this.hostMissingOnLastAttempt = false;
    if (
      !hostMissing &&
      entered.host !== undefined &&
      entered.data === undefined
    ) {
      this.hostChannelStalls += 1;
      if (this.hostChannelStalls >= MAX_HOST_CHANNEL_ATTEMPTS) {
        logger.warn(
          `[PeerClient] host channel never opened in ${this.hostChannelStalls} attempts: stopping`,
        );
        this.retryPolicy.cancel();
        this.setHostChannelFailed(true);
        this.emitConnStatus("disconnected");
        return;
      }
    }
    // Re-roll the per-session id so retries can't collide with a broker
    // hold from a previous attempt that dropped without sending a
    // graceful leave (mid-session WS drop, screen lock, tab background).
    if (!this.fixedPeerIdOverride) {
      this.stationPeerId = getStationPeerId(undefined, this.seat);
      logger.setIdentity({ peerId: this.stationPeerId });
    }
    logger.info(
      `[PeerClient] opening peer as ${this.stationPeerId} (host=${this.hostPeerIds[0]?.replace(/-\d+$/, "")})`,
    );
    this.unavailableSlots.clear();
    this.hostPeerId = null;
    this.hostGeneration = -1;
    this.emitConnStatus("connecting");
    this.connectProgress = {
      ...this.connectProgress,
      attempt: this.connectProgress.attempt + 1,
      entered: { broker: Date.now() },
    };
    this.events.emit("connectProgress", this.connectProgress);
    const peer = new Peer(this.stationPeerId, {
      ...peerBrokerOptions(),
      config: { iceServers: STUN_SERVERS },
    });
    this.peer = peer;
    this.armAttemptDeadline(peer);
    let answered = false;
    peer.on("open", () => {
      if (this.peer !== peer) return;
      answered = true;
      // Reaching `open` means the broker answered and holds our id, so any earlier "can't reach the broker" verdict is stale.
      this.setBrokerReachable(true);
      this.enterStage("host");
      this.joinHost(peer);
    });
    peer.on("connection", (conn) => this.takeEndpointAnswer(peer, conn));
    peer.on("error", (err) => {
      if (this.peer !== peer) return;
      /* Classify BEFORE the peer-unavailable branches below: a broker we
         never reached is a different fault from a host that isn't there,
         and only this branch can tell the operator which one they have. */
      if (isPeerJsError(err) && BROKER_ERROR_TYPES.has(err.type ?? "")) {
        /* PeerJS reports a socket the broker closed the same way as one that
           never opened, and only the second means this device is offline. */
        if (answered) this.setBrokerClosed(true);
        else this.setBrokerReachable(false);
      }
      /*
       * PeerJS emits `peer-unavailable` on the *Peer* (not the conn) when any
       * outgoing peer.connect() targets a missing id, so the error is matched
       * to its slot. An id of the ring with no host on it is expected: the
       * host holds one slot of four. A failed auxiliary connect on this Peer
       * would otherwise tear down a live host conn here.
       */
      if (isPeerJsError(err) && err.type === "peer-unavailable") {
        const slot = missingHostSlot(err, this.hostPeerIds);
        if (slot < 0) {
          debugPeer("ignoring auxiliary peer-unavailable", {
            message: err.message,
          });
          return;
        }
        this.dropCandidate(slot);
        this.unavailableSlots.add(slot);
        if (this.hostPeerId !== null) return;
        if (this.unavailableSlots.size < this.hostPeerIds.length) {
          this.afterCandidateLost();
          return;
        }
        // Surface the "host not on broker" case explicitly so the connect
        // screen can show a specific "couldn't find that code" message
        // instead of the generic reconnecting spinner. Fires every retry
        // while the host stays missing: listeners debounce as they like.
        this.hostMissingOnLastAttempt = true;
        this.events.emit("hostUnavailable", this.shareCode ?? "");
      }
      this.retryPolicy.handlePeerError(err);
    });
  }

  /**
   * Join the host under the share code: one candidate per id of the ring, each
   * offering the relay's endpoint as well. The data connection carries this
   * station's offer for the endpoint, and a main screen running one answers
   * with a connection of its own back to this station, which then joins
   * through the endpoint. A main screen without one serves the data
   * connection. A browser that cannot make an offer connects directly only.
   *
   * Only one host holds the role at a time, but an earlier one may still
   * answer, so every candidate is watched: see {@link considerLink}.
   */
  private joinHost(peer: Peer): void {
    this.hostPeerIds.forEach((id, slot) => {
      const candidate: HostCandidate = {
        slot,
        id,
        conn: null,
        endpoint: null,
      };
      this.candidates.set(slot, candidate);
      if (typeof RTCPeerConnection === "undefined") {
        this.connectToHost(candidate);
        return;
      }
      const link = new EndpointHostLink(id);
      const offerId = `gne-${Math.random().toString(36).slice(2, 10)}`;
      candidate.endpoint = { id: offerId, link };
      link.createOffer().then(
        (sdp) => {
          if (this.peer !== peer || this.candidates.get(slot) !== candidate) {
            return;
          }
          this.connectToHost(
            candidate,
            joinMetadata({ kind: "join", id: offerId, sdp }),
          );
        },
        () => {
          if (this.peer !== peer || this.candidates.get(slot) !== candidate) {
            return;
          }
          this.dropEndpoint(candidate);
          this.connectToHost(candidate);
        },
      );
    });
  }

  /** Open the data channel to one slot of the host's ring. Requires the Peer to be open. */
  private connectToHost(
    candidate: HostCandidate,
    metadata?: Record<string, unknown>,
  ): void {
    if (!this.peer) return;
    logger.info(`[PeerClient] connecting to host=${candidate.id}`);
    /*
     * `reliable: true` is what makes PeerJS open the channel ordered; without
     * it the channel is reliable but unordered. Every class on this link is
     * order-sensitive: a retransmitted `data` sample landing after its
     * successor overwrites the newer value, a subscribe swapped with its
     * unsubscribe leaves the wrong refcount on the host, a swapped GO/NO-GO
     * vote or countdown start/cancel reverses the operator's last word, and
     * radio chunks play in arrival order. Delivery is unchanged either way, so
     * the only cost is head-of-line waiting behind a lost packet's retransmit.
     */
    const conn = this.peer.connect(candidate.id, {
      reliable: true,
      metadata,
    });
    candidate.conn = conn;
    traceIceFromStart(conn);
    /* A main screen running the endpoint holds the data connection of a
       station that offered to join through it, unserved, so for that
       connection the first message, not its opening, says this is the path
       the station stays on. */
    this.watchLink(candidate, conn, { held: candidate.endpoint !== null });
    /* A large message such as an Uplink bundle arrives in many pieces and
       raises `data` only once the last one is in. On a slow link that takes
       longer than the silence limit, and each piece shows the host is there. */
    conn.on("open", () => {
      conn.dataChannel?.addEventListener("message", (event) => {
        if (this.conn !== conn) return;
        this.lastHostMessageAt = Date.now();
        const data = (event as MessageEvent).data;
        this.countBundlePiece(
          data instanceof ArrayBuffer
            ? data.byteLength
            : data instanceof Blob
              ? data.size
              : 0,
        );
      });
    });
  }

  /**
   * Watch one link to a candidate host until it becomes the station's link.
   * `held` is for a link that carries nothing until the host serves it, so
   * only a message, not the link opening, shows the host is there.
   */
  private watchLink(
    candidate: HostCandidate,
    link: StationLink & { peerConnection?: RTCPeerConnection },
    { held }: { held: boolean },
  ): void {
    if (!held) {
      link.on("open", () => this.considerLink(candidate, link, null));
    }
    link.on("data", (raw) => this.considerLink(candidate, link, raw));
    link.on("close", () => {
      if (
        this.conn === link ||
        this.candidates.get(candidate.slot) !== candidate
      )
        return;
      if (candidate.conn === link) candidate.conn = null;
      /* The main screen closes the data connection it holds once the endpoint
         reports this station open, which can reach the station before its own
         link does: that candidate is still waiting on the link. */
      if (candidate.conn === null && candidate.endpoint === null) {
        this.candidates.delete(candidate.slot);
        this.afterCandidateLost();
      }
    });
  }

  /**
   * The last link this attempt was waiting on closed without a host being
   * chosen, so the attempt retries at once instead of waiting out its deadline.
   * Every slot reported missing is the broker's verdict instead, handled where
   * it arrives.
   */
  private afterCandidateLost(): void {
    if (this.hostPeerId !== null || this.candidates.size > 0) return;
    if (this.unavailableSlots.size >= this.hostPeerIds.length) return;
    this.retryPolicy.handleUnexpectedClose();
  }

  /**
   * A candidate's link opened or carried its first word. With no host chosen
   * yet it becomes the station's link. With one chosen, a host that says hello
   * with a higher generation than it replaces it, since the host that took the
   * role last is the one the mod will keep; any other is let go. That covers
   * an earlier host that resumes after a hang and still answers until its next
   * heartbeat tells it to stop.
   */
  private considerLink(
    candidate: HostCandidate,
    link: StationLink & { peerConnection?: RTCPeerConnection },
    raw: unknown,
  ): void {
    if (this.conn === link || this.candidates.get(candidate.slot) !== candidate)
      return;
    const msg = raw === null ? null : asPeerMessage(raw);
    const generation = msg?.type === "hello" ? msg.generation : null;
    if (this.conn !== null) {
      if (generation === null) return;
      if (generation <= this.hostGeneration) {
        this.dropCandidate(candidate.slot);
        return;
      }
      logger.info(
        `[PeerClient] a newer host answered (generation ${generation}): switching to host=${candidate.id}`,
      );
      this.leaveHost();
    }
    this.chooseLink(candidate, link, raw, generation);
  }

  private chooseLink(
    candidate: HostCandidate,
    link: StationLink & { peerConnection?: RTCPeerConnection },
    raw: unknown,
    generation: number | null,
  ): void {
    this.hostPeerId = candidate.id;
    this.hostGeneration = generation ?? -1;
    this.wholeRun = null;
    // Approval belongs to one link: the host just chosen has not yet answered for this station, and its hello is handled after this.
    this.setApproval("unknown");
    logger.setIdentity({ hostPeerId: candidate.id });
    const viaEndpoint = candidate.endpoint?.link === link;
    if (viaEndpoint) {
      const direct = candidate.conn;
      candidate.conn = null;
      try {
        direct?.close();
      } catch {
        /* already closed */
      }
    } else {
      this.dropEndpoint(candidate);
    }
    if (viaEndpoint) {
      logger.info(
        `[PeerClient] joining host=${candidate.id} through the endpoint`,
      );
    }
    this.wireHostLink(link, { open: true });
    if (raw !== null) this.onHostData(raw);
  }

  /** Let go of the host this station is joined to, closing no more than its link. */
  private leaveHost(): void {
    const hostId = this.hostPeerId;
    const link = this.conn;
    this.silenceCleanup();
    this.conn = null;
    this.hostPeerId = null;
    this.hostGeneration = -1;
    for (const candidate of this.candidates.values()) {
      if (candidate.id === hostId) {
        this.candidates.delete(candidate.slot);
        this.dropEndpoint(candidate);
      }
    }
    try {
      link?.close();
    } catch {
      /* already closed */
    }
  }

  /** Stop the checks that run only while joined to a host. */
  private silenceCleanup(): void {
    if (this.silenceTimer !== null) {
      clearInterval(this.silenceTimer);
      this.silenceTimer = null;
    }
    this.pace.stop();
  }

  /**
   * A connection the main screen opened to this station. Its only use is to
   * carry the endpoint's answer to this station's offer, read from its
   * metadata, so it is closed once open. The data connection stays a
   * candidate's link until the endpoint link opens, since a station on
   * another network may never reach the endpoint and the main screen then
   * serves it on that connection.
   */
  private takeEndpointAnswer(peer: Peer, conn: DataConnection): void {
    const answer = readJoin(conn.metadata);
    /* Not closed at once: PeerJS is still applying the connection's offer,
       and closing under it fails that with an error on the whole peer. */
    conn.on("open", () => conn.close());
    if (this.peer !== peer || answer?.kind !== "answer") return;
    const candidate = [...this.candidates.values()].find(
      (c) => c.endpoint?.id === answer.id,
    );
    const endpoint = candidate?.endpoint;
    if (!candidate || !endpoint) return;
    const { link } = endpoint;
    link.onPiece = (bytes) => {
      if (this.conn !== link) return;
      this.lastHostMessageAt = Date.now();
      this.countBundlePiece(bytes);
    };
    this.watchLink(candidate, link, { held: true });
    link.accept(answer.sdp).catch((err: unknown) => {
      logger.warn("[PeerClient] the endpoint's answer did not apply", {
        error: err instanceof Error ? err.message : String(err),
      });
      if (candidate.endpoint === endpoint) this.dropEndpoint(candidate);
    });
  }

  /** Close the endpoint link offered to a host and not opened. */
  private dropEndpoint(candidate: HostCandidate): void {
    const endpoint = candidate.endpoint;
    candidate.endpoint = null;
    endpoint?.link.close();
  }

  /** Stop trying one slot: its data connection and endpoint offer are closed. */
  private dropCandidate(slot: number): void {
    const candidate = this.candidates.get(slot);
    if (!candidate) return;
    this.candidates.delete(slot);
    this.dropEndpoint(candidate);
    const conn = candidate.conn;
    candidate.conn = null;
    if (conn === null || conn === this.conn) return;
    try {
      conn.close();
    } catch {
      /* already closed */
    }
  }

  /** Close every candidate and the endpoint offers, for a new attempt or a stop. */
  private dropCandidates(): void {
    for (const slot of [...this.candidates.keys()]) this.dropCandidate(slot);
  }

  /**
   * Run the station's side of a link to the main screen, whichever path
   * carries it. `open` is for a link already open, which announces the
   * station at once rather than on an `open` event that has passed.
   */
  private wireHostLink(
    conn: StationLink & { peerConnection?: RTCPeerConnection },
    { open = false }: { open?: boolean } = {},
  ): void {
    this.conn = conn;
    /* Every handler below drops an event from a connection that is no longer
       the current one. Closing a connection emits its `close` synchronously,
       and a torn-down connection can still deliver events afterwards; either
       would otherwise be read as the live link failing. */
    const current = (): boolean => this.conn === conn;
    attachIceDiagnostics(conn, () => {
      if (!current()) return;
      // The host's peer can die without peerjs ever firing `close` (abrupt
      // pagehide on host refresh). This is the line that ships to Axiom to
      // mark the ICE/PC-driven reconnect. handleUnexpectedClose() is
      // idempotent, so racing the `conn.on("close")` path is harmless.
      logger.warn(
        "[PeerClient] host connection lost (ICE/PC dead): reconnecting",
      );
      this.retryPolicy.handleUnexpectedClose();
    });
    let announced = false;
    const announce = () => {
      if (announced) return;
      announced = true;
      this.hostLinkOpened(conn);
    };
    if (open) announce();
    if (!open)
      conn.on("open", () => {
        if (current()) announce();
      });
    conn.on("data", (raw) => {
      if (!current()) return;
      announce();
      this.onHostData(raw);
    });
    conn.on("close", () => {
      if (!current()) return;
      logger.info(`[PeerClient] connection closed`);
      this.retryPolicy.handleUnexpectedClose();
    });
    conn.on("error", (err) => {
      if (!current()) return;
      logger.error("[PeerClient] connection error", err);
    });
  }

  private onHostData(raw: unknown): void {
    this.lastHostMessageAt = Date.now();
    const msg = asPeerMessage(raw);
    if (msg) this.handleMessage(msg);
  }

  /** The station's link to the main screen is open: announce this station on it. */
  private hostLinkOpened(conn: StationLink): void {
    logger.info(`[PeerClient] connected to host=${this.hostPeerId}`);
    this.clearAttemptDeadline();
    this.retryPolicy.onConnected();
    this.hostChannelStalls = 0;
    this.setBrokerClosed(false);
    this.enterStage("data");
    if (this.lookupOnly) {
      conn.send({ type: "game-lookup" } satisfies PeerMessage);
      this.emitConnStatus("connected");
      return;
    }
    // First, so the host knows whether this station is approved before any request it sends.
    conn.send({
      type: "station-credential",
      credential: getStationCredential(),
    } satisfies PeerMessage);
    // Opt into selective broadcast immediately. The host's default
    // is broadcast-all so v1 stations still work; v2 stations switch
    // here. Following peer-data-subscribe messages from
    // PeerClientDataSource are then respected per peer.
    this.sendDataMode("selective");
    this.emitConnStatus("connected");
    this.pace.start();
    this.watchForSilence();
  }

  /**
   * Reports the link lost once the host has been silent for `HOST_SILENCE_MS`.
   * A path that dies without the browser noticing leaves the data channel
   * open and the figures frozen, so the host's heartbeat is the only sign the
   * link is alive.
   */
  private watchForSilence(): void {
    this.lastHostMessageAt = Date.now();
    if (this.silenceTimer !== null) clearInterval(this.silenceTimer);
    this.silenceTimer = setInterval(() => {
      this.silenceChecks += 1;
      if (this.silenceChecks % 2 === 0) this.reportPace();
      if (Date.now() - this.lastHostMessageAt < HOST_SILENCE_MS) return;
      logger.warn("[PeerClient] host went silent: reconnecting");
      this.retryPolicy.handleUnexpectedClose();
    }, 1_000);
  }

  private reportPace(): void {
    this.conn?.send({
      type: "station-pace",
      ...this.pace.reading(),
      backlogMs: this.arrivalBacklog.backlogMs(),
    } satisfies PeerMessage);
  }

  private armAttemptDeadline(peer: Peer): void {
    this.clearAttemptDeadline();
    this.attemptTimer = setTimeout(() => {
      this.attemptTimer = null;
      if (this.peer !== peer) return;
      logger.info("[PeerClient] attempt got no answer: retrying");
      /* A host that never answers an offer looks the same as a main screen
         that is not up. Only an ICE negotiation already under way marks the
         attempt as a real stall for the channel-failure count. */
      const negotiating = [...this.candidates.values()].some((c) => {
        const pc = c.conn?.peerConnection;
        return pc !== undefined && pc.iceConnectionState !== "new";
      });
      if (!negotiating) this.hostMissingOnLastAttempt = true;
      this.retryPolicy.handleAttemptTimeout();
    }, this.attemptDeadlineMs);
  }

  private clearAttemptDeadline(): void {
    if (this.attemptTimer !== null) {
      clearTimeout(this.attemptTimer);
      this.attemptTimer = null;
    }
  }

  private tearDownPeer() {
    this.clearAttemptDeadline();
    this.silenceCleanup();
    // Cleared before closing, so the events closing emits find no current connection to fail.
    const conn = this.conn;
    const peer = this.peer;
    this.peer = null;
    this.conn = null;
    this.hostPeerId = null;
    this.hostGeneration = -1;
    this.dropCandidates();
    try {
      conn?.close();
    } catch {
      /* already closed */
    }
    try {
      peer?.destroy();
    } catch {
      /* already destroyed */
    }
    /* Drop the cached hello so a reconnect to a freshly-deployed host on a
       different version doesn't briefly report the old version. The session
       token is kept: comparing the next hello's token with it is the only way
       to tell a restarted host from the same host reconnected. */
    this.hostVersion = null;
  }

  private enterStage(stage: keyof ConnectProgress["entered"]) {
    this.connectProgress = {
      ...this.connectProgress,
      entered: { ...this.connectProgress.entered, [stage]: Date.now() },
    };
    this.events.emit("connectProgress", this.connectProgress);
  }

  private emitConnStatus(status: ConnStatus) {
    /* A share is made against what the host sent on this link, and a new link starts with the whole. */
    if (status !== "connected" && this.heldShare) {
      this.heldShare = undefined;
      this.heldShareSeq = -1;
      this.events.emit("planningShare", undefined);
    }
    this.connStatus = status;
    this.events.emit("connStatus", status);
  }

  sendStationInfo(
    name: string,
    info?: {
      version?: string;
      buildTime?: string;
      seat?: import("@ksp-gonogo/sitrep-sdk/spine").Seat;
      centre?: string;
    },
  ) {
    this.conn?.send({
      type: "station-info",
      name,
      stationKey: this.stationKey,
      ...(info?.version ? { version: info.version } : {}),
      ...(info?.buildTime ? { buildTime: info.buildTime } : {}),
      /*
       * Omitted rather than sent as the default, matching this message's
       * existing back-compat posture: absence already means mission control,
       * so a client that predates the pilot seat needs no change.
       */
      ...(info?.seat && info.seat !== "mission-control"
        ? { seat: info.seat }
        : {}),
      ...(info?.centre ? { centre: info.centre } : {}),
    } satisfies PeerMessage);
    /* A station is introduced again on each new link, and says again that it is planning with it. */
    if (this.planningAs !== null)
      this.conn?.send({
        type: "station-planning",
        name: this.planningAs,
      } satisfies PeerMessage);
  }

  /**
   * Switch the host's data-broadcast mode for this peer. v2 stations
   * call this immediately after connect to opt into selective
   * subscription; without it the host stays on broadcast-all (default).
   */
  sendDataMode(mode: "selective" | "broadcast-all") {
    this.conn?.send({
      type: "peer-data-mode",
      mode,
    } satisfies PeerMessage);
  }

  sendDataSubscribe(sourceId: string, keys: readonly string[]) {
    if (keys.length === 0) return;
    this.conn?.send({
      type: "peer-data-subscribe",
      sourceId,
      keys: [...keys],
    } satisfies PeerMessage);
  }

  sendDataUnsubscribe(sourceId: string, keys: readonly string[]) {
    if (keys.length === 0) return;
    this.conn?.send({
      type: "peer-data-unsubscribe",
      sourceId,
      keys: [...keys],
    } satisfies PeerMessage);
  }

  /** `epoch` is the timeline epoch this screen showed when the vote was cast. */
  sendGonogoVote(status: "go" | "no-go" | null, epoch?: number) {
    this.conn?.send({
      type: "gonogo-vote",
      status,
      epoch,
    } satisfies PeerMessage);
  }

  /** `epoch` is the timeline epoch this screen showed when the abort was pressed. */
  sendGonogoAbort(epoch?: number) {
    this.conn?.send({ type: "gonogo-abort", epoch } satisfies PeerMessage);
  }

  sendWidgetPush(msg: {
    widgetInstanceId: string;
    componentId: string;
    config: Record<string, unknown>;
    width: number;
    height: number;
  }) {
    this.conn?.send({ type: "widget-push", ...msg } satisfies PeerMessage);
  }

  sendWidgetRecall(widgetInstanceId: string) {
    this.conn?.send({
      type: "widget-recall",
      widgetInstanceId,
    } satisfies PeerMessage);
  }

  sendAlarmAdd(input: {
    name: string;
    notes?: string;
    trigger: import("../alarms/types").AlarmTrigger;
    requestedBy?: import("../alarms/types").AlarmRequestedBy;
    eventKey?: string;
    onFire?: import("../alarms/types").AlarmFireAction[];
  }) {
    this.conn?.send({ type: "alarm-add", ...input } satisfies PeerMessage);
  }

  sendFlightPlanSave(plan: HostFlightPlans["plans"][number]) {
    this.conn?.send({ type: "flight-plan-save", plan } satisfies PeerMessage);
  }

  sendFlightPlanRemove(id: string) {
    this.conn?.send({ type: "flight-plan-remove", id } satisfies PeerMessage);
  }

  sendFlightPlanApply(
    target: import("@ksp-gonogo/components").PlanCraft,
    planId: string | undefined,
    unsent?: true,
  ) {
    this.conn?.send({
      type: "flight-plan-apply",
      save: target.save,
      craft: target.craft,
      ...(planId === undefined ? {} : { planId }),
      ...(unsent ? { unsent } : {}),
    } satisfies PeerMessage);
  }

  sendFlightPlanLaunch(launch: {
    save: string;
    craft: string;
    planId?: string;
    ut?: number;
  }) {
    this.conn?.send({
      type: "flight-plan-launch",
      ...launch,
    } satisfies PeerMessage);
  }

  sendFlightPlanSend(target: import("@ksp-gonogo/components").PlanCraft) {
    this.conn?.send({
      type: "flight-plan-send",
      save: target.save,
      craft: target.craft,
    } satisfies PeerMessage);
  }

  sendFlightPlanCarry(craft: import("@ksp-gonogo/components").LaunchedCraft) {
    this.conn?.send({ type: "flight-plan-carry", craft } satisfies PeerMessage);
  }

  sendAlarmUpdate(
    id: string,
    patch: {
      name?: string;
      notes?: string;
      trigger?: import("../alarms/types").AlarmTrigger;
      onFire?: import("../alarms/types").AlarmFireAction[];
    },
  ) {
    this.conn?.send({
      type: "alarm-update",
      id,
      patch,
    } satisfies PeerMessage);
  }

  sendAlarmDelete(id: string) {
    this.conn?.send({ type: "alarm-delete", id } satisfies PeerMessage);
  }

  sendAlarmAcknowledge(id: string) {
    this.conn?.send({ type: "alarm-acknowledge", id } satisfies PeerMessage);
  }

  sendAlarmAckUnscheduledWarp() {
    this.conn?.send({
      type: "alarm-ack-unscheduled-warp",
    } satisfies PeerMessage);
  }

  /**
   * The note mutations return whether the message left this device: false
   * when there is no open connection, so the caller can say so rather than
   * let the edit vanish. The host's verdict arrives as a `note-result` for the
   * same `ref`.
   */
  sendNoteAdd(ref: string, body: string): boolean {
    return this.sendNote({ type: "note-add", ref, body });
  }
  sendNoteUpdate(
    ref: string,
    id: string,
    body: string,
    baseVersion: number,
  ): boolean {
    return this.sendNote({ type: "note-update", ref, id, body, baseVersion });
  }
  sendNoteDelete(ref: string, id: string, baseVersion: number): boolean {
    return this.sendNote({ type: "note-delete", ref, id, baseVersion });
  }
  sendNoteReorder(
    ref: string,
    id: string,
    afterId: string | null,
    baseVersion: number,
  ): boolean {
    return this.sendNote({
      type: "note-reorder",
      ref,
      id,
      afterId,
      baseVersion,
    });
  }
  private sendNote(msg: PeerMessage): boolean {
    if (!this.conn || this.connStatus !== "connected") return false;
    try {
      this.conn.send(msg);
      return true;
    } catch {
      return false;
    }
  }

  sendAlarmWarpIntent(index: number) {
    this.conn?.send({
      type: "alarm-warp-intent",
      index,
    } satisfies PeerMessage);
  }

  sendAlarmControl(
    action: Extract<PeerMessage, { type: "alarm-control" }>["action"],
    seconds?: number,
  ) {
    this.conn?.send({
      type: "alarm-control",
      action,
      seconds,
    } satisfies PeerMessage);
  }

  sendTriggerArm(input: {
    dataKey: string;
    op: import("@ksp-gonogo/components").ThresholdOp;
    value: number;
    inputs: import("@ksp-gonogo/components").FrozenPlanInputs;
  }) {
    this.conn?.send({ type: "trigger-arm", ...input } satisfies PeerMessage);
  }

  sendTriggerCancel(id: string) {
    this.conn?.send({ type: "trigger-cancel", id } satisfies PeerMessage);
  }

  /**
   * Query a range of historical samples from the host's buffered store.
   * Resolves with columnar `{ t, v }` arrays; rejects with a short error
   * string if the host reports one or the connection drops first.
   */
  sendQueryRange(
    sourceId: string,
    key: string,
    tStart: number,
    tEnd: number,
    flightId?: string,
    timeoutMs = 10_000,
  ): Promise<{ t: number[]; v: unknown[] }> {
    if (!this.conn) {
      return Promise.reject(new Error("not connected"));
    }
    const requestId = safeRandomUuid();
    const pending = this.pendingQueries.track(
      requestId,
      timeoutMs,
      "queryRange timeout",
    );
    this.conn.send({
      type: "query-range-request",
      requestId,
      sourceId,
      key,
      tStart,
      tEnd,
      flightId,
    } satisfies PeerMessage);
    return pending;
  }

  /**
   * Ask the host to relay a single call through to whatever handle an
   * Uplink registered for `uplinkId` (via `registerUplinkHandle` on the
   * host: see `@ksp-gonogo/core`). One generic send serves every Uplink
   * rather than a hardcoded method each; each Uplink's own client code owns
   * the shape of `method`/`args`/the resolved result.
   */
  sendUplinkRelay(
    uplinkId: string,
    method: string,
    args: unknown,
    timeoutMs = 15_000,
  ): Promise<unknown> {
    if (!this.conn) {
      return Promise.reject(new Error("not connected"));
    }
    const requestId = safeRandomUuid();
    const pending = this.pendingUplinkRelay.track(
      requestId,
      timeoutMs,
      `uplink relay timeout (${uplinkId}.${method})`,
    );
    this.conn.send({
      type: "uplink-relay-request",
      requestId,
      uplinkId,
      method,
      args,
    } satisfies PeerMessage);
    return pending;
  }

  /**
   * D6: ask the host to fetch+verify an Uplink bundle's bytes and relay
   * them back over the data channel: the station-side half of the
   * "main screen downloads once, stations pull from it" split (see
   * protocol.ts's `uplink-bundle-request`/`-response` doc comment). Never
   * fetches `bundleUrl` itself; a station has no route to an author host.
   *
   * Resolves with the verified `ArrayBuffer` (the wire delivers an
   * `ArrayBuffer`, or a `Uint8Array` that is copied out) so this method is a
   * drop-in for the loader's `LoaderContext.fetchBytes` seam once wrapped
   * by `../uplinks/peerBundleFetch.ts`'s `createPeerBundleFetcher`.
   * Rejects on a hash mismatch, a host-side fetch failure, a timeout, or
   * the connection dropping mid-request: same shape as `sendUplinkRelay`.
   *
   * 30s default timeout: a bundle download can be materially larger than a
   * single RPC round-trip (the host fetches the whole file before
   * replying), so this gets a longer budget than `sendUplinkRelay`'s 15s.
   */
  sendBundleFetch(
    bundleUrl: string,
    expectedHash: string,
    {
      timeoutMs = 30_000,
      appBase = import.meta.env.BASE_URL,
      onProgress,
    }: {
      timeoutMs?: number;
      appBase?: string;
      /** Called as the bytes arrive, once the main screen has said how many to expect. */
      onProgress?: BundleProgressListener;
    } = {},
  ): Promise<ArrayBuffer> {
    if (!this.conn) {
      return Promise.reject(new PeerConnectionLostError("not connected"));
    }
    const requestId = safeRandomUuid();
    const tracked = this.pendingBundleFetch.track(
      requestId,
      timeoutMs,
      `bundle fetch timeout (${bundleUrl})`,
    );
    if (onProgress) this.bundleProgressListeners.set(requestId, onProgress);
    const pending = tracked.finally(() => {
      this.bundleProgressListeners.delete(requestId);
      if (this.arrivingBundle?.requestId === requestId) {
        this.arrivingBundle = null;
      }
    });
    this.conn.send({
      type: "uplink-bundle-request",
      requestId,
      bundleUrl,
      expectedHash,
      appBase,
    } satisfies PeerMessage);
    return pending.then((bytes) => {
      /*
       * BinaryPack unpacks a sent Uint8Array as a plain ArrayBuffer, so the
       * station never sees a view; a Uint8Array can still arrive from a
       * transport that keeps it. The loader's re-hash needs an exactly-sized
       * ArrayBuffer either way, and a view may sit inside a larger buffer.
       */
      if (bytes instanceof ArrayBuffer) return bytes;
      return bytes.slice().buffer as ArrayBuffer;
    });
  }

  /**
   * Ask the main screen for the manifest beside a third-party client bundle:
   * the main screen fetches it where the author serves it, which for a
   * development address is a network this station may not be on. Rejects with
   * the main screen's reason when it cannot, and with a timeout otherwise.
   */
  sendManifestFetch(
    manifestUrl: string,
    timeoutMs = 30_000,
    appBase: string = import.meta.env.BASE_URL,
  ): Promise<unknown> {
    if (!this.conn) {
      return Promise.reject(new PeerConnectionLostError("not connected"));
    }
    const requestId = safeRandomUuid();
    const pending = this.pendingManifestFetch.track(
      requestId,
      timeoutMs,
      `manifest fetch timeout (${manifestUrl})`,
    );
    this.conn.send({
      type: "uplink-manifest-request",
      requestId,
      manifestUrl,
      appBase,
    } satisfies PeerMessage);
    return pending;
  }

  // ── Sitrep telemetry-stream forwarding ───────────────────────────────────
  //
  // `PeerTransport` (packages/app/src/telemetry/PeerTransport.ts) is the sole
  // consumer of these three: it wraps them into the `Transport` interface
  // `@ksp-gonogo/sitrep-client` expects. No `RequestTracker` is needed for
  // the command round trip: `TelemetryClient.dispatch` already keeps its own
  // `requestId -> pending` map, so this service just needs to forward the
  // wire fields verbatim and let `PeerTransport` re-synthesize a bare
  // `ServerMessage` for `TelemetryClient.handleMessage` to correlate.

  /** Every `sitrep-frame` the host relays, unwrapped to the raw `ServerMessage` it carries. */
  onSitrepFrame(
    cb: (
      message: import("@ksp-gonogo/sitrep-sdk").ServerMessage,
      replayed: boolean,
    ) => void,
  ): () => void {
    return this.events.on("sitrepFrame", cb);
  }

  /** The host's answer to a {@link sendSitrepHistoryRequest}, keyed by the id it was sent under. */
  onSitrepHistory(
    cb: (
      id: string,
      frames: import("@ksp-gonogo/sitrep-sdk").StreamData<unknown>[],
    ) => void,
  ): () => void {
    return this.events.on("sitrepHistory", cb);
  }

  /** Whether the host's own stream to the mod is open, each time the host says. */
  onSitrepLink(cb: (connected: boolean) => void): () => void {
    return this.events.on("sitrepLink", cb);
  }

  /** The host's stream restarted from a new game process. */
  onSitrepReset(cb: () => void): () => void {
    return this.events.on("sitrepReset", cb);
  }

  /** A `sitrep-command-response` for a command this station dispatched. */
  onSitrepCommandResponse(
    cb: (
      requestId: string,
      result: unknown,
      meta: import("@ksp-gonogo/sitrep-sdk").Meta,
    ) => void,
  ): () => void {
    return this.events.on("sitrepCommandResponse", cb);
  }

  /** A `sitrep-command-accepted` for a command this station dispatched. */
  onSitrepCommandAccepted(
    cb: (
      accepted: Extract<PeerMessage, { type: "sitrep-command-accepted" }>,
    ) => void,
  ): () => void {
    return this.events.on("sitrepCommandAccepted", cb);
  }

  /** A `sitrep-command-error` for a command this station dispatched. */
  onSitrepCommandError(
    cb: (requestId: string, code: string, message: string) => void,
  ): () => void {
    return this.events.on("sitrepCommandError", cb);
  }

  /**
   * Forward a `TelemetryClient.dispatch()` command-request to the host over
   * PeerJS. `requestId` is the station's own `TelemetryClient`-minted id
   * (the `cN` counter): reused as-is for the PeerJS correlation key rather
   * than minting a second one; see protocol.ts's `sitrep-command-request`
   * doc comment for why that's safe (the host always replies per-connection,
   * never broadcast). Fire-and-forget on the wire: `TelemetryClient` itself
   * owns the pending-promise bookkeeping and any loss-inference timeout, not
   * this service.
   */
  sendSitrepCommand(
    requestId: string,
    command: string,
    args: unknown,
    label: string,
    topic: string,
    vantage: string | undefined,
    seen: CommandSeen,
  ): void {
    this.conn?.send({
      type: "sitrep-command-request",
      requestId,
      command,
      label,
      topic,
      vantage,
      ...seen,
      args,
    } satisfies PeerMessage);
  }

  /**
   * Ask the host for the answer to each of these commands, which this station
   * sent before its link dropped or its page reloaded. The host replays what it
   * holds under each id and answers an id it holds nothing for with a
   * `replyNotReceived` error. Silently does nothing with no live connection: the
   * client claims again on every connect.
   */
  sendSitrepClaim(requestIds: string[]): void {
    this.conn?.send({
      type: "sitrep-claim",
      requestIds,
    } satisfies PeerMessage);
  }

  /**
   * Forward a `TelemetryClient.dispatchGroup()` frame to the host as one peer
   * message, so the host sends the members to the mod as one group. Each member
   * carries the station's own request id, as in {@link sendSitrepCommand}.
   */
  sendSitrepCommandGroup(
    groupId: string,
    members: {
      requestId: string;
      command: string;
      label: string;
      topic: string;
      seenBootId: string;
      seenEpoch: number;
      seenVesselId?: string;
      args: unknown;
    }[],
    vantage?: string,
  ): void {
    this.conn?.send({
      type: "sitrep-command-group",
      groupId,
      vantage,
      members,
    } satisfies PeerMessage);
  }

  /**
   * Tell the host this station is reading `topic`, so it holds a matching
   * subscription on its own client. Silently does nothing with no live
   * connection: `PeerTransport` re-sends its whole live set on every fresh
   * connection, so an intent formed while the link was down is not lost.
   */
  sendSitrepSubscribe(topic: string): void {
    this.conn?.send({
      type: "sitrep-subscribe",
      topic,
    } satisfies PeerMessage);
  }

  /** Ask the host for the frames of `topic` in `[fromUt, toUt]`, answered through {@link onSitrepHistory} under `id`. Returns false with no live connection. */
  sendSitrepHistoryRequest(
    id: string,
    topic: string,
    fromUt: number,
    toUt: number,
  ): boolean {
    if (!this.conn) return false;
    this.conn.send({
      type: "sitrep-history-request",
      id,
      topic,
      fromUt,
      toUt,
    } satisfies PeerMessage);
    return true;
  }

  /**
   * Ask the host to serve this connection from `vantage` instead of its own.
   * `null` hands it back to the host's session.
   */
  sendSitrepSetVantage(vantage: string | null): void {
    this.conn?.send({
      type: "sitrep-set-vantage",
      vantage,
    } satisfies PeerMessage);
  }

  /** Ask the host for `topic` at `tier` on this station's behalf. Does nothing with no live connection, for the reason {@link sendSitrepSubscribe} gives. */
  sendSitrepSetRate(topic: string, tier: DataRateTier): void {
    this.conn?.send({
      type: "sitrep-set-rate",
      topic,
      tier,
    } satisfies PeerMessage);
  }

  /** The release half of {@link sendSitrepSubscribe}. */
  sendSitrepUnsubscribe(topic: string): void {
    this.conn?.send({
      type: "sitrep-unsubscribe",
      topic,
    } satisfies PeerMessage);
  }

  private rejectPendingQueries(reason: string) {
    this.pendingQueries.rejectAll(reason);
    this.pendingFlightRpc.rejectAll(reason);
    this.pendingUplinkRelay.rejectAll(reason);
    this.pendingBundleFetch.rejectAll(reason);
    this.pendingManifestFetch.rejectAll(reason);
  }

  /**
   * Send a flight-history RPC to the host. Resolves with the typed result
   * the corresponding BufferedDataSource method returns; rejects with the
   * host's error string on failure or `flight-rpc timeout` after 15s.
   *
   * The 15s budget is generous because `op: "export"` packs every sample
   * for a flight into the response and a 30-minute Mun mission can be
   * several MB on the wire.
   *
   * Unlike `sendQueryRange`, waits up to 5s for the broker handshake to
   * complete before failing. FlightsManager often mounts a tick before
   * the PeerJS connection opens; without the wait, the very first
   * `listFlights()` after a station boot races the handshake and surfaces
   * an uncaught "not connected" rejection in the console.
   */
  async sendFlightRpc<Reply = unknown>(
    op: FlightRpcOp,
    timeoutMs = 15_000,
  ): Promise<Reply> {
    if (!this.conn) {
      try {
        await this.whenConnected(5_000);
      } catch {
        throw new Error("not connected");
      }
    }
    if (!this.conn) {
      throw new Error("not connected");
    }
    const requestId = safeRandomUuid();
    const pending = this.pendingFlightRpc.track(
      requestId,
      timeoutMs,
      "flight-rpc timeout",
    );
    this.conn.send({
      type: "flight-rpc-request",
      requestId,
      op,
    } satisfies PeerMessage);
    return pending as Promise<Reply>;
  }

  /**
   * Resolve when the next `connected` status fires, or reject after
   * `timeoutMs`. Returns immediately if already connected. Internal, most
   * callers should fail loudly rather than wait.
   */
  private whenConnected(timeoutMs: number): Promise<void> {
    if (this.conn) return Promise.resolve();
    return new Promise<void>((resolve, reject) => {
      let remove: (() => unknown) | null = null;
      const timer = setTimeout(() => {
        remove?.();
        reject(new Error("connection timeout"));
      }, timeoutMs);
      remove = this.events.on("connStatus", (status) => {
        if (status === "connected") {
          clearTimeout(timer);
          remove?.();
          resolve();
        }
      });
    });
  }

  /** The command centre the host's main screen stands at, or `null` before it has said. */
  /** Every other screen planning by itself, by name, as the host last said. */
  getOtherPlanners(): string[] {
    return this.planners
      .filter((p) => p.id !== this.stationKey)
      .map((p) => p.name);
  }

  /** Notified whenever a screen starts or stops planning by itself. */
  onPlannersChange(cb: () => void): () => void {
    return this.events.on("planners", cb);
  }

  /** Tells the host this station is planning by itself under `name`, or `null` once it is not. */
  setPlanning(name: string | null): void {
    this.planningAs = name;
    this.conn?.send({ type: "station-planning", name } satisfies PeerMessage);
  }

  getHostCommandCentre(): string | null {
    return this.hostCommandCentre;
  }

  /**
   * Notified whenever the host's command centre moves. Fires immediately with
   * the cached value so a late subscriber does not wait for the next move.
   */
  onHostCommandCentreChange(cb: (centreId: string | null) => void): () => void {
    const remove = this.events.on("hostCommandCentre", cb);
    cb(this.hostCommandCentre);
    return remove;
  }

  /**
   * Notified whenever the set of Uplinks the main screen runs changes. Fires
   * immediately with the cached set, `null` before the main screen has said.
   */
  onHostUplinksChange(
    cb: (uplinks: RunningUplink[] | null) => void,
  ): () => void {
    const remove = this.events.on("hostUplinks", cb);
    cb(this.hostUplinks);
    return remove;
  }

  /**
   * Notified whenever the main screen's flight plans or which is applied to
   * which craft changes. Fires at once with the set last told, if any; nothing
   * before the main screen has said, and nothing at all from one that has not
   * approved this screen.
   */
  onFlightPlansChange(cb: (set: HostFlightPlans) => void): () => void {
    const remove = this.events.on("flightPlans", cb);
    if (this.flightPlans) cb(this.flightPlans);
    return remove;
  }

  /**
   * Notified whenever the set of Uplinks that failed to load on the main
   * screen changes. Fires immediately with the cached set, empty before the
   * main screen has said or while it runs normally.
   */
  onHostUplinkFailuresChange(
    cb: (failures: HostUplinkFailure[]) => void,
  ): () => void {
    const remove = this.events.on("hostUplinkFailures", cb);
    cb(this.hostUplinkFailures);
    return remove;
  }

  /** Latest flight snapshot pushed by the host. Synchronous. */
  getCurrentFlight(): FlightRecord | null {
    return this.currentFlight;
  }

  /**
   * Notified on every host-side `flight-change` push. Fires immediately
   * after subscribe with the cached snapshot so subscribers don't have to
   * wait for the next transition.
   */
  onFlightChange(cb: (flight: FlightRecord | null) => void): () => void {
    const remove = this.events.on("flightChange", cb);
    cb(this.currentFlight);
    return remove;
  }

  /**
   * Notified whenever the host's persisted flight list could have changed
   * shape. Empty payload: subscribers re-query `listFlights()`. Mirrors
   * the local `BufferedDataSource.onFlightListChange` so FlightsManager
   * can subscribe identically on both screens.
   */
  onFlightListChange(cb: () => void): () => void {
    return this.events.on("flightListChange", cb);
  }

  onData(cb: (sourceId: string, key: string, value: unknown) => void) {
    return this.events.on("data", cb);
  }

  onSourceStatus(cb: (sourceId: string, status: string) => void) {
    return this.events.on("sourceStatus", cb);
  }

  onConnectionStatus(cb: (status: ConnStatus) => void) {
    return this.events.on("connStatus", cb);
  }

  onConnectProgress(cb: (progress: ConnectProgress) => void) {
    return this.events.on("connectProgress", cb);
  }

  onSchema(cb: (sources: PeerSchemaSource[]) => void) {
    return this.events.on("schema", cb);
  }

  private setSuperseded(value: boolean) {
    if (this.superseded === value) return;
    this.superseded = value;
    this.events.emit("superseded", value);
  }

  /** Whether another page with this station's identity has taken the station over. */
  isSuperseded(): boolean {
    return this.superseded;
  }

  /** Fires when this station is taken over by another page, and when it is taken back. */
  onSuperseded(cb: (superseded: boolean) => void) {
    return this.events.on("superseded", cb);
  }

  private setApproval(value: StationApproval) {
    if (this.approval === value) return;
    this.approval = value;
    this.events.emit("approval", value);
  }

  /**
   * Where the main screen's approval of this station stands. "unknown" until
   * the host first says, which it does once it has this station's name.
   */
  getApproval(): StationApproval {
    return this.approval;
  }

  /** Fires with the host's answer to a look-up client's `game-lookup`. */
  onGameFacts(cb: (facts: GameFacts) => void) {
    return this.events.on("gameFacts", cb);
  }

  /** The seat the host screen sits at; `"main"` until the host has said. */
  getHostSeat(): HostSeat {
    return this.hostSeat;
  }

  onHostSeatChange(cb: (seat: HostSeat) => void) {
    return this.events.on("hostSeat", cb);
  }

  onApprovalChange(cb: (approval: StationApproval) => void) {
    return this.events.on("approval", cb);
  }

  /**
   * Fires when the host refuses a write that has no reply of its own (a vote,
   * an abort, an alarm change, a widget push) because the main screen has not
   * approved this station. Carries the refused message's type.
   */
  onWriteRefused(cb: (refused: string) => void) {
    return this.events.on("writeRefused", cb);
  }

  /** Connect again after the main screen refused this station, asking it again. Does nothing unless refused. */
  askAgain(): void {
    if (this.approval !== "refused" || !this.shareCode) return;
    this.connect(this.shareCode);
  }

  /**
   * Connect again after another page took this station over. That page is
   * then the one told it has been superseded. Does nothing unless superseded.
   */
  takeBack(): void {
    if (!this.superseded || !this.shareCode) return;
    this.connect(this.shareCode);
  }

  /**
   * Fires when the broker reports the configured host id as
   * `peer-unavailable` (i.e. nobody on the broker is registered with
   * that id right now). The connect screen uses this to swap the
   * generic "reconnecting..." copy for a specific "couldn't find that
   * code" message: the operator's most likely problem is a typo or a
   * stale main-screen tab.
   */
  onHostUnavailable(cb: (hostPeerId: string) => void) {
    return this.events.on("hostUnavailable", cb);
  }

  /**
   * Fires with `false` when this browser cannot reach the PeerJS broker at
   * all, and with `true` once it does. Distinct from `onHostUnavailable`:
   * that one means the broker answered and nobody holds the host's id.
   *
   * Replays the last verdict on subscribe, so a listener that mounts after
   * the first failed attempt still sees it.
   */
  onBrokerReachable(cb: (reachable: boolean) => void) {
    const unsub = this.events.on("brokerReachable", cb);
    if (this.brokerReachable !== null) cb(this.brokerReachable);
    return unsub;
  }

  /** Emit only on a change, so a retry loop doesn't re-notify every 2s. */
  private setBrokerReachable(reachable: boolean): void {
    if (this.brokerReachable === reachable) return;
    this.brokerReachable = reachable;
    if (!reachable) {
      logger.warn(
        "[PeerClient] cannot reach the PeerJS broker: this device needs internet access to join a session",
      );
    }
    this.events.emit("brokerReachable", reachable);
  }

  /**
   * Fires `true` when the broker closed this station's socket after
   * answering it, and `false` once the station connects or a new connect
   * begins. Replays the current verdict on subscribe.
   */
  onBrokerClosed(cb: (closed: boolean) => void) {
    const unsub = this.events.on("brokerClosed", cb);
    cb(this.brokerClosed);
    return unsub;
  }

  private setBrokerClosed(closed: boolean): void {
    if (this.brokerClosed === closed) return;
    this.brokerClosed = closed;
    if (closed) {
      logger.warn(
        "[PeerClient] the PeerJS broker closed this station's socket after answering it",
      );
    }
    this.events.emit("brokerClosed", closed);
  }

  /**
   * Fires `true` when the station stops retrying because the broker answered
   * but the host's data channel never opened, and `false` when a new connect
   * begins. Replays the current verdict on subscribe.
   */
  onHostChannelFailed(cb: (failed: boolean) => void) {
    const unsub = this.events.on("hostChannelFailed", cb);
    cb(this.hostChannelFailed);
    return unsub;
  }

  private setHostChannelFailed(failed: boolean): void {
    if (this.hostChannelFailed === failed) return;
    this.hostChannelFailed = failed;
    this.events.emit("hostChannelFailed", failed);
  }

  onGonogoCountdownStart(cb: (t0Ms: number) => void) {
    const unsub = this.events.on("gonogoCountdownStart", cb);
    // Replay a countdown that's already running to late subscribers, a
    // widget that mounts mid-countdown would otherwise show nothing until
    // T-0. Stale entries (t0 already passed) are not replayed; the launch
    // state takes over from telemetry at that point.
    const t0Ms = this.lastCountdownT0Ms;
    if (t0Ms !== null && t0Ms > Date.now()) {
      queueMicrotask(() => cb(t0Ms));
    }
    return unsub;
  }

  onGonogoOnGo(cb: (label: string | null) => void) {
    const unsub = this.events.on("gonogoOnGo", cb);
    const label = this.lastOnGoLabel;
    if (label !== undefined) queueMicrotask(() => cb(label));
    return unsub;
  }

  onGonogoReset(cb: (reopened: boolean) => void) {
    const unsub = this.events.on("gonogoReset", cb);
    if (this.lastPollReopened) queueMicrotask(() => cb(true));
    return unsub;
  }

  onGonogoCountdownCancel(
    cb: (
      reason: string | undefined,
      hold: import("../goNoGo/notice").CountdownHold | undefined,
    ) => void,
  ) {
    return this.events.on("gonogoCountdownCancel", cb);
  }

  onGonogoOutcome(
    cb: (action: string | null, sent: boolean, why?: string) => void,
  ) {
    return this.events.on("gonogoOutcome", cb);
  }

  onGonogoAbortNotify(cb: (stationName: string, t: number) => void) {
    return this.events.on("gonogoAbortNotify", cb);
  }

  onAlarmSnapshot(cb: (snap: import("../alarms/types").AlarmSnapshot) => void) {
    return this.events.on("alarmSnapshot", cb);
  }

  /** Subscribes to the notes list for this station's centre, and hands the newest one already received to `cb` at once. */
  onNotesSnapshot(cb: (snap: import("../notes/types").NotesSnapshot) => void) {
    if (this.lastNotesSnapshot) cb(this.lastNotesSnapshot);
    return this.events.on("notesSnapshot", cb);
  }

  onNoteResult(
    cb: (result: Extract<PeerMessage, { type: "note-result" }>) => void,
  ) {
    return this.events.on("noteResult", cb);
  }

  onAlarmFired(cb: (fire: { id: string; name: string; ut: number }) => void) {
    return this.events.on("alarmFired", cb);
  }

  onTriggerSnapshot(
    cb: (snap: import("@ksp-gonogo/components").TriggerSnapshot) => void,
  ) {
    return this.events.on("triggerSnapshot", cb);
  }

  /** For tests and diagnostics: exposes listener Set sizes. */
  _listenerCounts() {
    return {
      data: this.events.size("data"),
      sourceStatus: this.events.size("sourceStatus"),
      connStatus: this.events.size("connStatus"),
      schema: this.events.size("schema"),
    };
  }

  private readonly dispatcher = new MessageDispatcher<void>({
    hello: (msg) => {
      this.hostVersion = { version: msg.version, buildTime: msg.buildTime };
      this.hostGeneration = msg.generation;
      const prevToken = this.hostSessionToken;
      this.hostSessionToken = msg.sessionToken;
      logger.info(
        `[PeerClient] host hello: v${msg.version} (build ${msg.buildTime}) session=${msg.sessionToken.slice(0, 8)}`,
      );
      // Fire restart BEFORE hello so subscribers can clear state (and any refs the hello handler reads) before the hello-driven resend path runs.
      if (prevToken !== null && prevToken !== msg.sessionToken) {
        logger.info("[PeerClient] host session changed: restart detected");
        this.events.emit("hostRestart");
      }
      this.events.emit("hostHello", this.hostVersion);
    },
    data: (msg) => {
      debugPeer("client handleMessage data", {
        sourceId: msg.sourceId,
        key: msg.key,
        dataListenerCount: this.events.size("data"),
      });
      this.events.emit("data", msg.sourceId, msg.key, msg.value);
    },
    "query-range-response": (msg) => {
      if (msg.error) {
        this.pendingQueries.reject(msg.requestId, new Error(msg.error));
      } else {
        this.pendingQueries.resolve(msg.requestId, { t: msg.t, v: msg.v });
      }
    },
    "uplink-relay-response": (msg) => {
      if (msg.error) {
        // Attach errorMeta (e.g. a script-author-fault flag) as a plain
        // `.meta` property so the calling Uplink's own client code can read
        // it back without the peer layer having to know its shape.
        this.pendingUplinkRelay.reject(
          msg.requestId,
          Object.assign(new Error(msg.error), { meta: msg.errorMeta }),
        );
      } else {
        this.pendingUplinkRelay.resolve(msg.requestId, msg.result);
      }
    },
    "uplink-bundle-size": (msg) => {
      this.arrivingBundle = {
        requestId: msg.requestId,
        total: msg.byteLength,
        received: 0,
      };
      this.bundleProgressListeners.get(msg.requestId)?.(0, msg.byteLength);
    },
    "uplink-bundle-response": (msg) => {
      if (msg.error) {
        this.pendingBundleFetch.reject(msg.requestId, new Error(msg.error));
        return;
      }
      if (msg.bytes) {
        this.pendingBundleFetch.resolve(msg.requestId, msg.bytes);
        return;
      }
      // Neither `bytes` nor `error`: a malformed response the host
      // should never actually send (handleUplinkBundleRequest always
      // sets one or the other), but rejecting with a clear reason beats
      // leaving the request pending until it times out.
      this.pendingBundleFetch.reject(
        msg.requestId,
        new Error("uplink-bundle-response carried neither bytes nor error"),
      );
    },
    "uplink-manifest-response": (msg) => {
      if (msg.error) {
        this.pendingManifestFetch.reject(msg.requestId, new Error(msg.error));
        return;
      }
      this.pendingManifestFetch.resolve(msg.requestId, msg.manifest);
    },
    "flight-rpc-response": (msg) => {
      if (msg.error) {
        this.pendingFlightRpc.reject(msg.requestId, new Error(msg.error));
      } else {
        this.pendingFlightRpc.resolve(msg.requestId, msg.result);
      }
    },
    "flight-change": (msg) => {
      this.currentFlight = msg.flight;
      this.events.emit("flightChange", msg.flight);
    },
    "flight-list-changed": () => {
      this.events.emit("flightListChange");
    },
    status: (msg) => {
      this.events.emit("sourceStatus", msg.sourceId, msg.status);
    },
    schema: (msg) => {
      logger.info(
        `[PeerClient] schema received: ${msg.sources.length} sources`,
      );
      this.events.emit("schema", msg.sources);
    },
    "host-heartbeat": () => {},
    "game-facts": (msg) => {
      this.events.emit("gameFacts", {
        hostSeat: msg.hostSeat,
        stations: msg.stations,
        pilots: msg.pilots,
      });
    },
    "host-seat": (msg) => {
      this.hostSeat = msg.seat;
      this.events.emit("hostSeat", msg.seat);
    },
    "station-superseded": () => {
      logger.info("[PeerClient] station taken over by another page");
      // No retry: reconnecting would take the station straight back from the page that now holds it.
      this.retryPolicy.cancel();
      this.tearDownPeer();
      this.rejectPendingQueries("station taken over by another page");
      this.emitConnStatus("disconnected");
      this.setSuperseded(true);
    },
    "station-approval": (msg) => {
      if (msg.state === "refused") {
        logger.info("[PeerClient] the host refused this screen");
        // No retry: reconnecting would ask the main screen again unbidden.
        this.retryPolicy.cancel();
        this.tearDownPeer();
        this.rejectPendingQueries("the host refused this screen");
        this.emitConnStatus("disconnected");
      }
      this.setApproval(msg.state);
    },
    "station-write-refused": (msg) => {
      logger.info(`[PeerClient] ${msg.refused} refused: ${msg.reason}`);
      this.events.emit("writeRefused", msg.refused);
    },
    "gonogo-countdown-start": (msg) => {
      const t0Ms = localDeadline(msg.remainingMs, Date.now());
      this.lastCountdownT0Ms = t0Ms;
      this.events.emit("gonogoCountdownStart", t0Ms);
    },
    "gonogo-on-go": (msg) => {
      this.lastOnGoLabel = msg.label;
      this.events.emit("gonogoOnGo", msg.label);
    },
    "gonogo-reset": (msg) => {
      this.lastCountdownT0Ms = null;
      this.lastPollReopened = msg.reopened;
      this.events.emit("gonogoReset", msg.reopened);
    },
    "gonogo-countdown-cancel": (msg) => {
      this.lastCountdownT0Ms = null;
      this.events.emit("gonogoCountdownCancel", msg.reason, msg.hold);
    },
    "gonogo-outcome": (msg) => {
      this.events.emit("gonogoOutcome", msg.action, msg.sent, msg.why);
    },
    "gonogo-abort-notify": (msg) => {
      this.events.emit("gonogoAbortNotify", msg.stationName, msg.t);
    },
    "alarm-snapshot": (msg) => {
      this.events.emit("alarmSnapshot", msg.snapshot);
    },
    "notes-snapshot": (msg) => {
      this.lastNotesSnapshot = msg.snapshot;
      this.events.emit("notesSnapshot", msg.snapshot);
    },
    "note-result": (msg) => {
      this.events.emit("noteResult", msg);
    },
    "alarm-fired": (msg) => {
      this.events.emit("alarmFired", {
        id: msg.id,
        name: msg.name,
        ut: msg.ut,
      });
    },
    "trigger-snapshot": (msg) => {
      this.events.emit("triggerSnapshot", msg.snapshot);
    },
    "host-uplink-failures": (msg) => {
      this.hostUplinkFailures = msg.failures;
      this.events.emit("hostUplinkFailures", msg.failures);
    },
    "flight-plans": (msg) => {
      this.flightPlans = {
        plans: msg.plans,
        applied: msg.applied,
        applies: msg.applies,
        fired: msg.fired,
        latches: msg.latches,
        ...(msg.unsent ? { unsent: msg.unsent } : {}),
        ...(msg.editorCraft ? { editorCraft: msg.editorCraft } : {}),
      };
      this.events.emit("flightPlans", this.flightPlans);
    },
    "host-uplinks": (msg) => {
      this.hostUplinks = msg.uplinks;
      this.events.emit("hostUplinks", msg.uplinks);
    },
    planners: (msg) => {
      this.planners = msg.planners;
      this.events.emit("planners");
    },
    "host-command-centre": (msg) => {
      this.hostCommandCentre = msg.centreId;
      this.events.emit("hostCommandCentre", msg.centreId);
    },
    "mode-layer": (msg) => {
      this.layerQueue = this.layerQueue.then(() => this.takeLayer(msg));
    },
    "mode-layer-packed": (msg) => {
      this.layerQueue = this.layerQueue.then(async () => {
        /* A layer sent in pieces is unpacked once the last has arrived. Until then the station shows what it held. */
        if (msg.part) {
          if (msg.part.index === 0) this.layerPieces = [];
          this.layerPieces.push(msg.gz);
          if (msg.part.index < msg.part.of - 1) return;
        }
        const gz = msg.part ? joined(this.layerPieces) : msg.gz;
        this.layerPieces = [];
        try {
          const whole = await unpack(gz);
          if (!isLayerMessage(whole)) {
            logger.warn("A mode's packed layer held something else");
            return;
          }
          this.takeLayer(whole);
        } catch (error) {
          logger.warn("A mode's layer could not be unpacked", {
            error: error instanceof Error ? error.message : String(error),
          });
        }
      });
    },
    "live-run": (msg) => {
      this.runQueue = this.runQueue.then(() => this.takeRun(msg.run));
    },
    "live-run-patch": (msg) => {
      this.runQueue = this.runQueue.then(() => this.takeRunPatch(msg.patch));
    },
    "planning-share": (msg) => {
      this.shareQueue = this.shareQueue.then(() => this.takeShare(msg));
    },
    "planning-share-packed": (msg) => {
      this.shareQueue = this.shareQueue.then(async () => {
        /* A share sent in pieces is unpacked once the last has arrived. Until then the screen shows the share it held. */
        if (msg.part) {
          if (msg.part.index === 0) this.sharePieces = [];
          if (msg.part.index !== this.sharePieces.length) return;
          this.sharePieces.push(msg.gz);
          if (msg.part.index < msg.part.of - 1) return;
        }
        const gz = msg.part ? joined(this.sharePieces) : msg.gz;
        this.sharePieces = [];
        try {
          const whole = asPeerMessage(await unpack(gz));
          if (whole?.type !== "planning-share") {
            logger.warn("The host's packed planning run held something else");
            return;
          }
          this.takeShare(whole);
        } catch (error) {
          logger.warn("The host's planning run could not be unpacked", {
            error: error instanceof Error ? error.message : String(error),
          });
        }
      });
    },
    "live-run-packed": (msg) => {
      this.runQueue = this.runQueue.then(async () => {
        /* A run sent in pieces is unpacked once the last has arrived. Until then the station reads the run it held. */
        if (msg.part) {
          if (msg.part.index === 0) this.runPieces = [];
          /* A station that joined part way through a run has no start for these pieces, and is sent the whole after them. */
          if (msg.part.index !== this.runPieces.length) return;
          this.runPieces.push(msg.gz);
          if (msg.part.index < msg.part.of - 1) return;
        }
        const gz = msg.part ? joined(this.runPieces) : msg.gz;
        this.runPieces = [];
        try {
          const run = await unpack(gz);
          if (isRunPatch(run)) {
            this.takeRunPatch(run);
            return;
          }
          if (isRunHead(run)) {
            this.takeRunHead(run);
            return;
          }
          if (isRunTail(run)) {
            this.takeRunTail(run);
            return;
          }
          if (!isRelayedRun(run)) {
            logger.warn("The host's packed live run held something else");
            return;
          }
          this.takeRun(run);
        } catch (error) {
          logger.warn("The host's live run could not be unpacked", {
            error: error instanceof Error ? error.message : String(error),
          });
        }
      });
    },
    "analytics-consent": (msg) => {
      this.analyticsConsent = msg.enabled;
      this.analyticsRunId = msg.enabled ? msg.runId : undefined;
      logger.info(
        `[PeerClient] host analytics consent: ${msg.enabled ? "enabled" : "disabled"}`,
      );
      this.events.emit("analyticsConsent", msg.enabled, this.analyticsRunId);
    },
    "sitrep-frame": (msg) => {
      if (msg.sentAt !== undefined) {
        this.arrivalBacklog.note(msg.sentAt, Date.now());
      }
      this.events.emit(
        "sitrepFrame",
        msg.wide ? decodeWideNumbers(msg.message) : msg.message,
        msg.replay === true,
      );
    },
    "sitrep-history-response": (msg) => {
      /* An answer that cannot be read is left unanswered, which the asker waits out and then draws what it holds. */
      const { json, frames } = msg;
      if (json === undefined) {
        if (frames)
          this.events.emit(
            "sitrepHistory",
            msg.id,
            msg.wide ? decodeWideNumbers(frames) : frames,
          );
        return;
      }
      unpackHistory({ ...msg, json }).then(
        (frames) => this.events.emit("sitrepHistory", msg.id, frames),
        (error) =>
          logger.warn("A history answer could not be unpacked", {
            error: error instanceof Error ? error.message : String(error),
          }),
      );
    },
    "sitrep-reset": () => {
      this.events.emit("sitrepReset");
    },
    "sitrep-link": (msg) => {
      this.events.emit("sitrepLink", msg.connected);
    },
    "sitrep-command-response": (msg) => {
      let result = msg.result;
      if (msg.points !== undefined) {
        try {
          result = unpackPaths(msg.result, msg.points);
        } catch (error) {
          this.events.emit(
            "sitrepCommandError",
            msg.requestId,
            FaultCode.Unclassified,
            error instanceof Error ? error.message : String(error),
          );
          return;
        }
      }
      this.events.emit(
        "sitrepCommandResponse",
        msg.requestId,
        result,
        msg.meta,
      );
    },
    "sitrep-command-accepted": (msg) => {
      this.events.emit("sitrepCommandAccepted", msg);
    },
    "sitrep-command-error": (msg) => {
      this.events.emit(
        "sitrepCommandError",
        msg.requestId,
        msg.code,
        msg.message,
      );
    },
  });

  /*
   * Every piece that lands between an `uplink-bundle-size` and its response is
   * part of that bundle: PeerJS queues a large message's pieces together, so
   * nothing the main screen sends after it can land in between. The pieces
   * carry a few bytes of framing each, so the count stops short of the total
   * until the response itself arrives.
   */
  private countBundlePiece(size: number): void {
    const arriving = this.arrivingBundle;
    if (!arriving) return;
    arriving.received = Math.min(arriving.received + size, arriving.total);
    this.bundleProgressListeners.get(arriving.requestId)?.(
      arriving.received,
      arriving.total,
    );
  }

  /* Layers are taken in the order they arrived, since unpacking one takes a moment and a later layer must not overtake it. */
  private layerQueue: Promise<void> = Promise.resolve();
  private layerPieces: (ArrayBuffer | Uint8Array)[] = [];

  /* Shares are taken in the order they arrived, since unpacking one takes a moment and a later share must not overtake it. */
  private shareQueue: Promise<void> = Promise.resolve();
  private sharePieces: (ArrayBuffer | Uint8Array)[] = [];
  /* The host's planning run as this screen holds it, and the number of the share it is. */
  private heldShare: PlanningShared | undefined;
  private heldShareSeq = -1;

  private takeShare(
    msg: Extract<PeerMessage, { type: "planning-share" }>,
  ): void {
    if (msg.delta === null) {
      this.heldShare = undefined;
      this.heldShareSeq = msg.seq;
      this.events.emit("planningShare", undefined);
      return;
    }
    const delta = planningShareDeltaFromWire(msg.delta);
    const next = !delta
      ? undefined
      : delta.whole || msg.base === this.heldShareSeq
        ? applyPlanningShareDelta(this.heldShare, delta)
        : undefined;
    if (!next) {
      /* A change to a share this screen does not hold: the whole is asked for, unless it is already on its way to a screen that has just joined. */
      if (this.heldShareSeq !== -1 || this.heldShare)
        this.conn?.send({ type: "planning-share-ask" } satisfies PeerMessage);
      return;
    }
    this.heldShare = next;
    this.heldShareSeq = msg.seq;
    this.events.emit("planningShare", next);
  }

  /** The planning run the host flies as this screen holds it, or `undefined` while it holds none. */
  getPlanningShare(): PlanningShared | undefined {
    return this.heldShare;
  }

  /** Notified with the host's planning run each time it changes, and with `undefined` once this screen holds none. */
  onPlanningShare(cb: (share: PlanningShared | undefined) => void): () => void {
    return this.events.on("planningShare", cb);
  }

  /** Sends the host a change to the planning run it flies. */
  sendPlanningInput(input: PlanningInput): void {
    this.conn?.send({
      type: "planning-input",
      input: planningToWire(input),
    } satisfies PeerMessage);
  }

  /* Runs are taken in the order they arrived, since unpacking one takes a moment and a later run must not overtake it. */
  private runQueue: Promise<void> = Promise.resolve();
  private runPieces: (ArrayBuffer | Uint8Array)[] = [];

  /* The host's run as this station holds it, which the host's later changes are made to. */
  private heldRun: RelayedRun | null = null;

  /* The last run of this host's that arrived whole, read past the pieces of a newer one that have landed. */
  private wholeRun: RelayedRun | null = null;

  /** The station reads the host's run as if it had flown it, or reads none once the host has none. */
  private takeRun(run: RelayedRun | null): void {
    this.arrivingRun = null;
    this.heldRun = run;
    this.wholeRun = run;
    if (this.fliesOwnRun) return;
    setLiveRun(run ? runFromRelay(run) : undefined);
  }

  /* A run whose later pieces are still to come: the pieces held so far, how far they reach, and which piece is next. */
  private arrivingRun: {
    run: RelayedRun;
    generation: number;
    until: number;
    next: number;
    of: number;
  } | null = null;

  /**
   * Reads the pieces held so far, and past where they end the run before, so
   * a figure further ahead than the first piece reaches stays while the rest
   * arrives. With no run before, the run ends where the pieces do.
   */
  private readArriving(): void {
    const arriving = this.arrivingRun;
    if (!arriving) return;
    if (arriving.next >= arriving.of) {
      this.takeRun(arriving.run);
      return;
    }
    this.heldRun = arriving.run;
    if (this.fliesOwnRun) return;
    const { after: _after, ...near } = arriving.run;
    const part = runFromRelay(
      partRun(near, arriving.until, RUN_STILL_ARRIVING),
    );
    const before = this.wholeRun ? runFromRelay(this.wholeRun) : undefined;
    setLiveRun(
      before && before.endUt > part.endUt
        ? { ...joinRuns(part, before), events: part.events }
        : part,
    );
  }

  private takeRunHead(piece: RunHead): void {
    if (!isRelayedRun(piece.head)) {
      logger.warn("The host's packed live run held something else");
      return;
    }
    this.arrivingRun = {
      run: piece.head,
      generation: piece.head.generation,
      until: piece.until,
      next: 1,
      of: piece.of,
    };
    this.readArriving();
  }

  /** A piece that does not follow the pieces held is left: it belongs to a run this station was not sent the start of, or to one a newer run has taken the place of. */
  private takeRunTail(piece: RunTail): void {
    const arriving = this.arrivingRun;
    if (
      !arriving ||
      arriving.generation !== piece.tail ||
      arriving.next !== piece.index
    )
      return;
    this.arrivingRun = {
      run: joinRun(arriving.run, piece),
      generation: arriving.generation,
      until: piece.until,
      next: arriving.next + 1,
      of: arriving.of,
    };
    this.readArriving();
  }

  /** A change to a run this station does not hold is left: the whole run is on its way to a station that has just joined. */
  private takeRunPatch(patch: RunPatch): void {
    const run = applyRunPatch(this.heldRun, patch);
    if (!run) return;
    if (!this.arrivingRun) {
      this.takeRun(run);
      return;
    }
    this.arrivingRun = { ...this.arrivingRun, run };
    this.readArriving();
  }

  private takeLayer(msg: Extract<PeerMessage, { type: "mode-layer" }>): void {
    if (!msg.layer || !msg.reuse) {
      setRelayedModeLayer(msg.layer ?? undefined);
      return;
    }
    const whole = applyLayerDelta(getRelayedModeLayer(), msg.layer, msg.reuse);
    if (!whole) {
      logger.warn("A part of the mode's layer arrived without the rest", {
        mode: msg.layer.mode,
        entry: msg.layer.entry,
      });
      return;
    }
    setRelayedModeLayer(whole);
  }

  private handleMessage(msg: PeerMessage) {
    const channel = deliveryChannel(msg);
    if (channel) this.deliveryMeter.record(channel);
    this.dispatcher.dispatch(msg, undefined);
  }

  /**
   * Latest host version snapshot from the `hello` handshake. Null until the
   * first hello arrives (or if the host is on a pre-versioned bundle).
   */
  getHostVersion(): { version: string; buildTime: string } | null {
    return this.hostVersion;
  }

  /**
   * Synchronous snapshot of the current connection status, for a caller
   * constructed after the last `connStatus` transition (e.g. `PeerTransport`,
   * built once `StationScreen` has already reached its `connected` branch)
   * and that therefore can't rely on `onConnectionStatus` alone to learn the
   * current state.
   */
  getConnStatus(): ConnStatus {
    return this.connStatus;
  }

  /** Notified whenever a fresh `hello` arrives from the host. */
  onHostHello(
    cb: (info: { version: string; buildTime: string }) => void,
  ): () => void {
    return this.events.on("hostHello", cb);
  }

  /**
   * Notified when the host's session token changes, i.e. the host process
   * restarted between two connections. Used to clear station-local state
   * that would otherwise re-broadcast stale values on reconnect (e.g. a
   * `GO` vote that the operator left set before refreshing the main screen).
   * Does not fire on the first hello of a session, only when the token
   * actually changes.
   */
  onHostRestart(cb: () => void): () => void {
    return this.events.on("hostRestart", cb);
  }

  /** Latest analytics consent the host has broadcast (false until one
   *  arrives). Stations gate their Axiom transport on this. */
  getAnalyticsConsent(): boolean {
    return this.analyticsConsent;
  }

  /**
   * Notified whenever the host broadcasts its analytics consent (on connect
   * and on every change). Fires immediately with the cached value so a late
   * subscriber gates correctly without waiting for the next change. `runId`
   * is the host's analytics run, undefined while analytics is off.
   */
  onAnalyticsConsent(
    cb: (enabled: boolean, runId: string | undefined) => void,
  ): () => void {
    const remove = this.events.on("analyticsConsent", cb);
    cb(this.analyticsConsent, this.analyticsRunId);
    return remove;
  }

  /**
   * Resolves with the station's own Peer instance once the broker handshake
   * completes.
   */
  waitForPeer(): Promise<Peer> {
    if (this.peer?.open) return Promise.resolve(this.peer);
    return new Promise<Peer>((resolve) => {
      const tick = () => {
        if (this.peer?.open) {
          resolve(this.peer);
        } else {
          setTimeout(tick, 50);
        }
      };
      tick();
    });
  }

  disconnect() {
    this.deliveryMeter.stop();
    if (typeof window !== "undefined") {
      window.removeEventListener("pagehide", this.onPageHide);
      window.removeEventListener("pageshow", this.onPageShow);
    }
    this.retryPolicy.cancel();
    this.tearDownPeer();
    this.rejectPendingQueries("peer client disconnected");
    this.hostPeerIds = [];
    this.hostPeerId = null;
    logger.info("[PeerClient] disconnected");
  }
}
