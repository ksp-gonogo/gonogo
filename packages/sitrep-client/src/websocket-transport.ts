import type {
  ClientMessage,
  ServerMessage,
  StreamBinaryMessage,
} from "@ksp-gonogo/sitrep-sdk";
import {
  decodeBinaryFrame,
  FaultCode,
  frameBytes,
  isBinaryFrame,
  PerfBudget,
  parseServerMessage,
  Staleness,
} from "@ksp-gonogo/sitrep-sdk";
import {
  FramePartJoiner,
  isFramePart,
  withFramePartsQuery,
} from "./frame-parts";
import {
  isPackedReply,
  readPackedReply,
  withPackedStatesQuery,
} from "./packed-reply";
import type {
  Transport,
  TransportStatus,
  UndeliveredCommand,
} from "./transport";

/**
 * Minimal structural view of the parts of the DOM `WebSocket` this transport
 * touches: enough to construct, listen, send, close, and read `readyState`.
 * Declared locally (rather than leaning on `lib.dom`'s global `WebSocket`) so
 * the class stays injectable: a test can hand in any conforming
 * constructor, and the default is the ambient global. MSW's `ws` interceptor
 * patches that same global, which is why the network-boundary tests need no
 * injection at all.
 */
export interface WebSocketLike {
  readonly readyState: number;
  /**
   * Frame delivery mode for binary messages. The mod server (Fleck) sends
   * stream frames as binary WebSocket frames; the DOM default `"blob"` would
   * deliver them as `Blob`s (async to read, which reorders the stream), so the
   * transport requests `"arraybuffer"` for synchronous decode. Optional/
   * writable so injected test sockets that don't model it are unaffected.
   */
  binaryType?: string;
  send(data: string): void;
  close(code?: number, reason?: string): void;
  addEventListener(type: "open", listener: () => void): void;
  /** The event a `close` or `error` listener gets is read as a {@link WebSocketCloseEventLike} or {@link WebSocketErrorEventLike}; a test socket may pass none. */
  addEventListener(type: "close", listener: (event?: unknown) => void): void;
  addEventListener(type: "error", listener: (event?: unknown) => void): void;
  addEventListener(
    type: "message",
    listener: (event: { data: unknown }) => void,
  ): void;
}

/** The fields of a DOM close event the transport records when a socket drops. */
export interface WebSocketCloseEventLike {
  readonly code?: number;
  readonly reason?: string;
  readonly wasClean?: boolean;
}

/** The fields of a socket `error` event the transport records. A browser's carries no detail beyond its type. */
export interface WebSocketErrorEventLike {
  readonly type?: string;
  readonly message?: string;
}

/** The close event's fields a `close` listener was given, each absent unless it has the DOM type. */
function closeEventOf(raw: unknown): WebSocketCloseEventLike {
  if (raw === null || typeof raw !== "object") return {};
  return {
    code: "code" in raw && typeof raw.code === "number" ? raw.code : undefined,
    reason:
      "reason" in raw && typeof raw.reason === "string"
        ? raw.reason
        : undefined,
    wasClean:
      "wasClean" in raw && typeof raw.wasClean === "boolean"
        ? raw.wasClean
        : undefined,
  };
}

/** The error event's fields an `error` listener was given, each absent unless it is a string. */
function errorEventOf(raw: unknown): WebSocketErrorEventLike {
  if (raw === null || typeof raw !== "object") return {};
  return {
    type: "type" in raw && typeof raw.type === "string" ? raw.type : undefined,
    message:
      "message" in raw && typeof raw.message === "string"
        ? raw.message
        : undefined,
  };
}

/**
 * Why a socket was dropped, as far as this end can tell. A `close` from the
 * browser carries the WebSocket close code (1006 for a connection lost without
 * a close frame), the reason the far end sent and whether the closing handshake
 * completed. `connect-timeout` and `probe-timeout` are drops this transport
 * made itself. The two ages are whole-socket figures, absent when nothing was
 * received or sent on that socket.
 */
export interface StreamDropInfo {
  cause: "close" | "error" | "connect-timeout" | "probe-timeout";
  code?: number;
  reason?: string;
  wasClean?: boolean;
  /** The `error` event's message, or its type when it has none. Set when an `error` fired on the socket. */
  error?: string;
  secondsSinceFrameReceived?: number;
  secondsSinceFrameSent?: number;
  /** True for a `close` that arrived after the socket was already dropped for an `error`: it adds the close code to that drop. */
  closeAfterError?: boolean;
}

export interface WebSocketCtor {
  new (url: string): WebSocketLike;
  readonly OPEN: number;
}

/** Reported to the caller for each delivered `stream-data` frame, the perf-budget seam (see `onStreamFrame`). */
export interface StreamFrameInfo {
  topic: string;
  /** Length of the raw wire text of this frame, in UTF-16 code units (cheap `string.length`, not a UTF-8 byte count). */
  byteLength: number;
  /** True for a recorded reading the mod hands a late subscriber from history, as opposed to live traffic. */
  replayed: boolean;
}

/** Reported to the caller for each delivered BINARY-LANE frame (see `onBinaryFrame`). */
export interface BinaryFrameInfo {
  topic: string;
  /** How many segments this frame batched. The lane exists so this is usually well above 1. */
  segments: number;
  /** Total payload bytes across every segment: a real byte count, unlike `StreamFrameInfo.byteLength`. */
  byteLength: number;
}

export interface WebSocketTransportOptions {
  /** Full `ws://host:port/...` URL to connect to. Mutually exclusive with `host`/`port`. */
  url?: string;
  /** Host to connect to (default `localhost`). Ignored when `url` is given. */
  host?: string;
  /** Port to connect to (default `8090`). Ignored when `url` is given. */
  port?: number;
  /** Delay before the first reconnect attempt, ms (default 1000). It doubles per consecutive failed attempt up to {@link maxRetryIntervalMs}. */
  retryIntervalMs?: number;
  /** Ceiling the doubling retry delay settles at, ms (default 5000). */
  maxRetryIntervalMs?: number;
  /**
   * How long a socket may take to open before the attempt is abandoned and
   * retried, ms (default 5000; 0 waits for as long as the browser does).
   *
   * A host that is asleep or behind a firewall drops the connection attempt in
   * silence, and the browser then waits out its own timeout, which can be
   * minutes, before it reports a failure.
   */
  connectTimeoutMs?: number;
  /**
   * How long a subscribed, open socket may deliver nothing before the transport
   * asks the server something it must answer, ms (default 3000; 0 turns the
   * watchdog off).
   *
   * A tunnel or proxy can keep the TCP leg to the browser open after the
   * server behind it has gone, so no `close` ever fires. Silence alone proves
   * nothing, since a quiet scene may publish nothing for longer than this: the
   * transport sends a `ping`, and the socket is dropped only if no `pong` (or
   * any other frame) arrives within {@link probeTimeoutMs}. The mod answers a
   * ping on the connection's own thread in every scene, so a quiet game costs
   * one small frame each way per window and a dead peer is dropped within
   * `silenceTimeoutMs + probeTimeoutMs` of its last frame.
   */
  silenceTimeoutMs?: number;
  /** How long the answer to a liveness probe may take before the socket is dropped, ms (default 2000). */
  probeTimeoutMs?: number;
  /**
   * Called once per delivered `stream-data` frame: the perf-budget seam.
   * `@ksp-gonogo/sitrep-client` deliberately does not depend on `@ksp-gonogo/core`
   * (that would be a cycle: core imports this package), so the `PerfBudget`
   * itself lives in the app layer and records from this callback.
   */
  onStreamFrame?: (info: StreamFrameInfo) => void;
  /**
   * Called once per delivered BINARY-LANE frame: that lane's own perf-budget
   * seam, deliberately not `onStreamFrame`.
   *
   * A media lane and a ~1 Hz state stream do not belong on one counter. Mixed,
   * the combined rate describes neither, and the media traffic spends headroom
   * that was sized for state. Same layering as `onStreamFrame`: the `PerfBudget`
   * lives in the app, because `@ksp-gonogo/sitrep-client` must not depend on
   * `@ksp-gonogo/core`.
   */
  onBinaryFrame?: (info: BinaryFrameInfo) => void;
  /** Inject a `WebSocket` constructor (default: the ambient global). Tests that don't use MSW can pass a fake. */
  WebSocketImpl?: WebSocketCtor;
  /** Wall-clock source for the command-hold budget (default `Date.now`). Injectable for deterministic tests. */
  now?: () => number;
}

/**
 * Bytes the app sends the mod per second, over every connection. Steady
 * state is small: subscriptions, heartbeats and a few commands, well under
 * 20 KB/s. A planning pilot sending every predicted tick once sent 2.4 MB/s
 * over Wi-Fi, starving the link it shares with telemetry; the threshold is
 * about ten times a busy steady state.
 */
export const SENT_BYTES_BUDGET = new PerfBudget({
  name: "Sitrep stream bytes sent/sec",
  threshold: 200_000,
  windowMs: 1000,
  unit: "bytes",
});

/** Shared UTF-8 decoder for binary stream frames (module scope, stateless, reused per frame). */
const FRAME_TEXT_DECODER = new TextDecoder();

/**
 * Which lane a frame arrived on, and what came off it.
 *
 * `unreadable` is the arm that keeps absence honest: it is not the same as a
 * frame the transport chose to ignore. It carries the reason so the drop can be
 * said out loud, because the failures it covers (an unknown lane, a truncated
 * frame) all look exactly like silence from a widget's point of view.
 */
type DecodedFrame =
  | { lane: "text"; text: string }
  | { lane: "packed"; message: ServerMessage }
  | { lane: "binary"; message: StreamBinaryMessage }
  | { lane: "unreadable"; reason: string };

/**
 * Split a WebSocket message onto its lane.
 *
 * Handles the string frames the test harnesses (MSW/stub) send and the binary
 * (`ArrayBuffer` / typed-array) frames the real mod server sends. Note both
 * lanes arrive as WebSocket binary frames in production: the discriminator is
 * the first byte, not the frame's own type, because the mod has always written
 * its JSON as binary (`Fleck.Send(byte[])`).
 *
 * A `Blob` (only reachable if an injected socket ignores `binaryType`) is
 * dropped rather than read asynchronously, which would reorder the stream.
 */
function decodeFrame(data: unknown): DecodedFrame | null {
  if (typeof data === "string") return { lane: "text", text: data };

  const resolveBytes = (): Uint8Array | null => {
    if (data instanceof ArrayBuffer) return frameBytes(data);
    if (ArrayBuffer.isView(data)) return frameBytes(data as ArrayBufferView);
    return null;
  };
  const bytes = resolveBytes();
  if (bytes === null) return null;

  if (!isBinaryFrame(bytes)) {
    return { lane: "text", text: FRAME_TEXT_DECODER.decode(bytes) };
  }

  if (isPackedReply(bytes)) {
    const reply = readPackedReply(bytes, FRAME_TEXT_DECODER);
    return reply.ok
      ? { lane: "packed", message: reply.message }
      : { lane: "unreadable", reason: reply.reason };
  }

  const decoded = decodeBinaryFrame(bytes);
  if (decoded.ok) return { lane: "binary", message: decoded.message };
  /* `not-binary` cannot reach here: `isBinaryFrame` just said otherwise. */
  return { lane: "unreadable", reason: decoded.reason };
}

const DEFAULT_PORT = 8090;
const DEFAULT_RETRY_INTERVAL_MS = 1_000;
const DEFAULT_MAX_RETRY_INTERVAL_MS = 5_000;
const DEFAULT_CONNECT_TIMEOUT_MS = 5_000;
const DEFAULT_SILENCE_TIMEOUT_MS = 3_000;
const DEFAULT_PROBE_TIMEOUT_MS = 2_000;

/** What a command refused for want of an open socket says: it never left this machine, so sending it again cannot do it twice. */
const NOT_SENT_MESSAGE =
  "not sent: there is no connection to the game. Nothing was sent, so send it again once the connection is back.";

/** The request ids a command frame answers for: a group's frame answers for each member. */
function requestIdsOf(
  message: Extract<
    ClientMessage,
    { type: "command-request" | "command-group" }
  >,
): string[] {
  return message.type === "command-group"
    ? message.members.map((member) => member.requestId)
    : [message.requestId];
}

/**
 * A live `Transport` over a Sitrep mod WebSocket (`ws://<host>:<port>`,
 * default port 8090: the `GonogoAddon`/Fleck server).
 *
 * Owns its own socket lifecycle (opens in the constructor, like
 * `ReplayTransport`) and is robust the same way the retired legacy WS
 * client was: capped-backoff reconnect that never gives up, clean
 * `connected`/`reconnecting`/`disconnected`/`error` status transitions, and
 * re-subscription of every still-active topic on every fresh connection.
 *
 * **Wire decode** reuses `parseServerMessage` (`@ksp-gonogo/sitrep-sdk`): the
 * exact decode path proven against real engine output by
 * `reference-wire-fixture.test.ts`; nothing is re-implemented here.
 */
export class WebSocketTransport implements Transport {
  /**
   * This is the connection that owns its own `ClientSession` with the mod, so
   * the `subscribed` acks it receives are answers to its own subscribes and a
   * missing one is real evidence that nothing will ever publish the topic.
   *
   * The only transport in the tree that opts in. See
   * `Transport.decidesTopicOwnership` for why the default is the other way.
   */
  readonly decidesTopicOwnership = true;

  /** This connection is the mod's own, so it can claim the answers to commands an earlier connection sent. */
  readonly claimsAnswers = true;
  private _status: TransportStatus = "reconnecting";

  private readonly url: string;
  private readonly retryIntervalMs: number;
  private readonly maxRetryIntervalMs: number;
  private readonly connectTimeoutMs: number;
  private readonly silenceTimeoutMs: number;
  private readonly probeTimeoutMs: number;
  private readonly onStreamFrame?: (info: StreamFrameInfo) => void;
  private readonly onBinaryFrame?: (info: BinaryFrameInfo) => void;
  private readonly WebSocketImpl: WebSocketCtor;
  private readonly now: () => number;

  private ws: WebSocketLike | null = null;
  private disposed = false;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private connectTimer: ReturnType<typeof setTimeout> | null = null;
  private failedAttempts = 0;
  private unwatchEnvironment: (() => void) | null = null;
  private silenceTimer: ReturnType<typeof setTimeout> | null = null;
  private probeTimer: ReturnType<typeof setTimeout> | null = null;
  private pingCount = 0;
  /** When the current socket last delivered or was handed a frame, by `now`; null until it has. */
  private lastReceivedAt: number | null = null;
  private lastSentAt: number | null = null;
  private _lastDrop: StreamDropInfo | null = null;
  private readonly dropListeners = new Set<(info: StreamDropInfo) => void>();

  private readonly messageListeners = new Set<
    (message: ServerMessage) => void
  >();
  private readonly statusListeners = new Set<
    (status: TransportStatus) => void
  >();
  private readonly undeliveredListeners = new Set<
    (command: UndeliveredCommand) => void
  >();

  /** Topics with a live `subscribe` (no matching `unsubscribe`), re-sent on every fresh open. */
  private readonly subscribedTopics = new Set<string>();
  /** The rate tier asked for on each subscribed topic, base ones left out, re-sent after the subscribes on every fresh open. */
  private readonly topicTiers = new Map<string, "fast">();
  /** The cap last asked for on each tier, re-sent on every connect since the mod drops it with the connection. */
  private readonly tierCaps = new Map<"base" | "fast", number>();
  /**
   * The vantage this connection has selected, replayed on every fresh open.
   *
   * State, which is why it is held through an outage: a selection supersedes
   * the one before it, so switching command centre repeatedly during an outage
   * can only ever leave one. It is replayed on every open rather than only when
   * one was missed:
   * a reconnect gets a new `ClientSession` on the mod, whose `SelectedVantage`
   * defaults back to `ksc`, and a client that did not re-assert its selection
   * would go on naming a command centre its data is not from.
   */
  private selectedVantage: string | null = null;

  constructor(options: WebSocketTransportOptions = {}) {
    this.url =
      options.url ??
      `ws://${options.host ?? "localhost"}:${options.port ?? DEFAULT_PORT}`;
    this.retryIntervalMs = options.retryIntervalMs ?? DEFAULT_RETRY_INTERVAL_MS;
    this.maxRetryIntervalMs =
      options.maxRetryIntervalMs ?? DEFAULT_MAX_RETRY_INTERVAL_MS;
    this.connectTimeoutMs =
      options.connectTimeoutMs ?? DEFAULT_CONNECT_TIMEOUT_MS;
    this.silenceTimeoutMs =
      options.silenceTimeoutMs ?? DEFAULT_SILENCE_TIMEOUT_MS;
    this.probeTimeoutMs = options.probeTimeoutMs ?? DEFAULT_PROBE_TIMEOUT_MS;
    this.onStreamFrame = options.onStreamFrame;
    this.onBinaryFrame = options.onBinaryFrame;
    /* The DOM's constructor and this transport's minimal one differ in the
       members neither side calls, so the platform's is adopted by shape. */
    this.WebSocketImpl =
      options.WebSocketImpl ?? (globalThis.WebSocket as WebSocketCtor);
    this.now = options.now ?? (() => Date.now());

    this.watchEnvironment();
    this.open();
  }

  get status(): TransportStatus {
    return this._status;
  }

  /** Why the most recent socket was dropped, set before the status change that reports the drop. Null until a socket has dropped. */
  get lastDrop(): StreamDropInfo | null {
    return this._lastDrop;
  }

  /**
   * Called each time a socket is dropped, before the status change, and once
   * more with `closeAfterError` when a `close` follows an `error` that had
   * already dropped the socket.
   */
  onDrop(listener: (info: StreamDropInfo) => void): () => void {
    this.dropListeners.add(listener);
    return () => this.dropListeners.delete(listener);
  }

  /**
   * Hand a message to the socket.
   *
   * Subscriptions and the vantage selection are state: the live set is replayed
   * on every open, so one sent into a dead socket costs nothing. A
   * command-request is an event, and a press with no open socket does nothing:
   * it is refused at once, never held and never sent when the link returns,
   * since a command that fires minutes after it was pressed does something the
   * operator no longer expects.
   */
  send(message: ClientMessage): void {
    if (message.type === "subscribe") {
      this.subscribedTopics.add(message.topic);
      this.sendRaw(message);
      this.armSilenceWatch();
      return;
    }
    if (message.type === "unsubscribe") {
      this.subscribedTopics.delete(message.topic);
      this.topicTiers.delete(message.topic);
      this.sendRaw(message);
      if (this.subscribedTopics.size === 0) this.stopSilenceWatch();
      return;
    }
    if (message.type === "set-vantage") {
      this.selectedVantage = message.centreId;
      this.sendRaw(message);
      return;
    }
    if (message.type === "set-rate") {
      if (message.tier === "base") this.topicTiers.delete(message.topic);
      else this.topicTiers.set(message.topic, message.tier);
      this.sendRaw(message);
      return;
    }
    if (message.type === "cap-rate") {
      if (message.samplesPerSecond === undefined) {
        this.tierCaps.delete(message.tier);
      } else {
        this.tierCaps.set(message.tier, message.samplesPerSecond);
      }
      this.sendRaw(message);
      return;
    }
    // A claim is made again on every connect, so one with no socket to take it is dropped rather than held.
    if (message.type === "claim") {
      this.sendRaw(message);
      return;
    }
    if (this.sendRaw(message)) return;
    // A ping is only worth sending to a live socket: one held for the next open would answer nothing.
    if (message.type === "ping") return;
    for (const requestId of requestIdsOf(message)) {
      this.refuseCommand(requestId);
    }
  }

  /**
   * Answer a command the transport will not carry, on the same channel a
   * server-side failure would arrive on, so `TelemetryClient` settles the
   * dispatch promise as `failed`. Same shape as `PeerTransport`'s
   * `E_PEER_DISCONNECTED` refusal, including the deferral to a later tick so it
   * never settles inside the caller's own `dispatch()`.
   *
   * `failed` and not `lost` is the honest half: the command never left this
   * machine, so nothing was decided over there and a retry cannot double
   * anything.
   */
  private refuseCommand(requestId: string): void {
    queueMicrotask(() =>
      this.deliver({
        type: "error",
        requestId,
        code: FaultCode.NoClient,
        message: NOT_SENT_MESSAGE,
      }),
    );
  }

  onMessage(listener: (message: ServerMessage) => void): () => void {
    this.messageListeners.add(listener);
    return () => this.messageListeners.delete(listener);
  }

  onStatusChange(listener: (status: TransportStatus) => void): () => void {
    this.statusListeners.add(listener);
    return () => this.statusListeners.delete(listener);
  }

  /** See `Transport.onUndelivered`. This transport holds no command for a later open, so it reports none. */
  onUndelivered(listener: (command: UndeliveredCommand) => void): () => void {
    this.undeliveredListeners.add(listener);
    return () => this.undeliveredListeners.delete(listener);
  }

  /**
   * Permanently tear down: stop retrying, close the socket, and drop all
   * listeners. Idempotent. After this the transport never reconnects, a new
   * instance is required (matches `ReplayTransport.stop`'s finality).
   */
  dispose(): void {
    this.disposed = true;
    this.stopRetrying();
    this.stopConnectWatch();
    this.stopSilenceWatch();
    this.unwatchEnvironment?.();
    this.unwatchEnvironment = null;
    const ws = this.ws;
    this.ws = null;
    ws?.close();
    this.messageListeners.clear();
    this.statusListeners.clear();
    this.dropListeners.clear();
    this.undeliveredListeners.clear();
    this.setStatus("disconnected");
  }

  private open(): void {
    if (this.disposed) return;
    const old = this.ws;
    this.ws = null;
    old?.close();

    let ws: WebSocketLike;
    try {
      ws = new this.WebSocketImpl(
        withPackedStatesQuery(withFramePartsQuery(this.url)),
      );
    } catch {
      // Constructor threw synchronously (e.g. a malformed URL); treat it the same as a failed connection so the retry loop still governs.
      this.scheduleRetry();
      return;
    }
    this.ws = ws;
    this.lastReceivedAt = null;
    this.lastSentAt = null;
    this.stopConnectWatch();
    if (this.connectTimeoutMs > 0) {
      this.connectTimer = setTimeout(() => {
        this.connectTimer = null;
        this.handleDrop(ws, { cause: "connect-timeout" });
      }, this.connectTimeoutMs);
    }

    // The mod server sends stream frames as BINARY WebSocket frames. Request
    // ArrayBuffer delivery so `handleMessage` can decode them synchronously,
    // the browser default is `"blob"`, whose async `.text()` read would both
    // drop frames on the floor here (the old `typeof data !== "string"` guard)
    // and reorder the stream. Guarded because injected/test sockets need not
    // model `binaryType`.
    if ("binaryType" in ws) ws.binaryType = "arraybuffer";

    ws.addEventListener("open", () => {
      if (this.ws !== ws) return;
      this.stopConnectWatch();
      this.failedAttempts = 0;
      this.setStatus("connected");
      // Re-assert the vantage FIRST: the mod reads the session's selected vantage at subscribe time, so a re-subscribe sent ahead of it would re-point every topic at the fresh session's default.
      if (this.selectedVantage !== null) {
        this.sendRaw({ type: "set-vantage", centreId: this.selectedVantage });
      }
      for (const topic of this.subscribedTopics) {
        this.sendRaw({ type: "subscribe", topic });
      }
      // After the subscribes: the mod ignores a rate for a topic the connection has not subscribed.
      for (const [topic, tier] of this.topicTiers) {
        this.sendRaw({ type: "set-rate", topic, tier });
      }
      for (const [tier, samplesPerSecond] of this.tierCaps) {
        this.sendRaw({ type: "cap-rate", tier, samplesPerSecond });
      }
      this.armSilenceWatch();
    });
    const parts = new FramePartJoiner();
    ws.addEventListener("message", (event) => {
      if (this.ws !== ws) return;
      this.lastReceivedAt = this.now();
      this.armSilenceWatch();
      const data: unknown = event.data;
      if (data instanceof ArrayBuffer || ArrayBuffer.isView(data)) {
        const bytes = frameBytes(data as ArrayBuffer | ArrayBufferView);
        if (isFramePart(bytes)) {
          const frame = parts.push(bytes);
          if (frame !== null) this.handleMessage(frame);
          return;
        }
      }
      this.handleMessage(data);
    });
    // Both `close` and `error` route through the same drop handler. An `error`
    // that never fires `close` would otherwise strand the transport (Fix #2);
    // and a socket firing `close` twice would otherwise pass the guard twice,
    // leaking a retry timer and double-opening (Fix #3). `handleDrop` nulls
    // `this.ws` on the first event so any second event on the same socket is
    // ignored by the `this.ws === ws` guard.
    let droppedForError = false;
    ws.addEventListener("close", (raw) => {
      const close = closeEventOf(raw);
      if (this.ws === ws) {
        this.handleDrop(ws, { cause: "close", ...close });
        return;
      }
      // A browser fires `close` straight after the `error` that already dropped this socket, and only the close carries the code.
      if (!droppedForError) return;
      droppedForError = false;
      this.emitDrop({ cause: "close", ...close, closeAfterError: true });
    });
    ws.addEventListener("error", (raw) => {
      if (this.ws !== ws) return;
      const event = errorEventOf(raw);
      droppedForError = true;
      this.handleDrop(ws, {
        cause: "error",
        error: event.message || event.type || "error",
      });
    });
  }

  private emitDrop(info: StreamDropInfo): void {
    this._lastDrop = info;
    for (const listener of this.dropListeners) listener(info);
  }

  private secondsSince(at: number | null): number | undefined {
    if (at === null) return undefined;
    return Math.round((this.now() - at) / 100) / 10;
  }

  /**
   * A socket dropped (closed or errored). Idempotent per socket: the first
   * event nulls `this.ws`, so a follow-up `close` after an `error` (or a
   * double `close`) is a no-op.
   */
  private handleDrop(ws: WebSocketLike, info: StreamDropInfo): void {
    if (this.ws !== ws) return;
    this.ws = null;
    this.emitDrop({
      ...info,
      secondsSinceFrameReceived: this.secondsSince(this.lastReceivedAt),
      secondsSinceFrameSent: this.secondsSince(this.lastSentAt),
    });
    this.stopConnectWatch();
    this.stopSilenceWatch();
    // Defensive close for the error path (harmless on an already-closed socket) so a stuck-open socket can't linger while we reconnect.
    try {
      ws.close();
    } catch {
      // ignore: best-effort teardown
    }
    this.scheduleRetry();
  }

  private scheduleRetry(): void {
    if (this.disposed) return;
    this.setStatus("reconnecting");
    const delay = Math.min(
      this.retryIntervalMs * 2 ** this.failedAttempts,
      Math.max(this.maxRetryIntervalMs, this.retryIntervalMs),
    );
    // Capped well below the exponent's overflow: the delay is already pinned to the ceiling long before this stops growing.
    this.failedAttempts = Math.min(this.failedAttempts + 1, 30);
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      this.open();
    }, delay);
  }

  /**
   * Skip the wait: if a retry is pending, open the next socket now and start
   * the backoff over. A no-op while connected, while an attempt is already in
   * flight, and after `dispose`.
   */
  retryNow(): void {
    if (this.disposed || this.retryTimer === null) return;
    this.stopRetrying();
    this.failedAttempts = 0;
    this.open();
  }

  /**
   * A tab that comes back to the foreground, or a network that comes back, is
   * the moment a wait on a long backoff is most likely to be wasted, so both
   * retry at once.
   */
  private watchEnvironment(): void {
    if (typeof window === "undefined" || typeof document === "undefined") {
      return;
    }
    const onVisible = () => {
      if (document.visibilityState === "visible") this.retryNow();
    };
    const onOnline = () => this.retryNow();
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("online", onOnline);
    this.unwatchEnvironment = () => {
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("online", onOnline);
    };
  }

  /**
   * (Re)start the dead-socket countdown. Runs only while the socket is open
   * and something is subscribed: with nothing subscribed the server has
   * nothing to say, so silence proves nothing.
   */
  private armSilenceWatch(): void {
    this.stopSilenceWatch();
    if (this.silenceTimeoutMs <= 0 || this.disposed) return;
    const ws = this.ws;
    if (!ws || ws.readyState !== this.WebSocketImpl.OPEN) return;
    if (this.subscribedTopics.size === 0) return;
    this.silenceTimer = setTimeout(() => {
      this.silenceTimer = null;
      this.pingCount += 1;
      if (!this.sendRaw({ type: "ping", nonce: String(this.pingCount) })) {
        this.handleDrop(ws, { cause: "probe-timeout" });
        return;
      }
      // Any frame at all, the pong or ordinary data, re-arms the watch and clears this timer.
      this.probeTimer = setTimeout(() => {
        this.probeTimer = null;
        this.handleDrop(ws, { cause: "probe-timeout" });
      }, this.probeTimeoutMs);
    }, this.silenceTimeoutMs);
  }

  private stopSilenceWatch(): void {
    if (this.silenceTimer !== null) {
      clearTimeout(this.silenceTimer);
      this.silenceTimer = null;
    }
    if (this.probeTimer !== null) {
      clearTimeout(this.probeTimer);
      this.probeTimer = null;
    }
  }

  private stopConnectWatch(): void {
    if (this.connectTimer === null) return;
    clearTimeout(this.connectTimer);
    this.connectTimer = null;
  }

  private stopRetrying(): void {
    if (this.retryTimer !== null) {
      clearTimeout(this.retryTimer);
      this.retryTimer = null;
    }
  }

  /** Serialise + send if the socket is open. Returns whether it was actually sent. */
  private sendRaw(message: ClientMessage): boolean {
    const ws = this.ws;
    if (!ws || ws.readyState !== this.WebSocketImpl.OPEN) return false;
    const text = JSON.stringify(message);
    ws.send(text);
    SENT_BYTES_BUDGET.record(text.length);
    this.lastSentAt = this.now();
    return true;
  }

  private handleMessage(data: unknown): void {
    const frame = decodeFrame(data);
    if (frame === null) return;

    if (frame.lane === "unreadable") {
      /*
       * SAID, not swallowed. Every other drop on this path is a malformed
       * JSON envelope, which a client cannot do anything about and which the
       * mod would already have logged. These are different: an unknown lane
       * means this client is older than the mod, and a truncated frame means
       * the transmission genuinely lost bytes. Both are indistinguishable
       * from a quiet channel at every layer above, so the console line is the
       * only place the difference is ever visible.
       */
      console.warn(
        `WebSocketTransport: unreadable frame dropped, ${frame.reason}`,
      );
      return;
    }

    if (frame.lane === "binary") {
      this.handleBinaryFrame(frame.message);
      return;
    }

    if (frame.lane === "packed") {
      this.deliver(frame.message);
      return;
    }

    let message: ServerMessage;
    try {
      message = parseServerMessage(frame.text);
    } catch {
      // Malformed / unknown envelope: drop it, same posture as the legacy data source's own JSON guard.
      return;
    }

    // The probe's own reply: it proved the link is alive by arriving, and means nothing to anything above.
    if (message.type === "pong") return;

    if (message.type === "stream-data") {
      this.onStreamFrame?.({
        topic: message.topic,
        byteLength: frame.text.length,
        replayed: message.meta?.staleness === Staleness.Recorded,
      });
    }

    this.deliver(message);
  }

  /**
   * A delivery off the binary lane.
   *
   * Reported on {@link WebSocketTransportOptions.onBinaryFrame} rather than
   * `onStreamFrame`.
   *
   * **The separate seam is the point, not a tidiness.** `onStreamFrame` feeds a
   * budget sized against a roughly-1 Hz state stream; folding a media lane into
   * the same counter makes the combined number mean nothing, and the media
   * traffic eats headroom that was measured for something else. Two seams, two
   * budgets, two numbers that each still describe one thing.
   */
  private handleBinaryFrame(message: StreamBinaryMessage): void {
    let byteLength = 0;
    for (const segment of message.segments) byteLength += segment.byteLength;
    this.onBinaryFrame?.({
      topic: message.topic,
      segments: message.segments.length,
      byteLength,
    });
    this.deliver(message);
  }

  /** Fan one server message out to every listener. */
  private deliver(message: ServerMessage): void {
    for (const listener of this.messageListeners) {
      try {
        listener(message);
      } catch (error) {
        // One throwing listener must not starve the rest of fan-out, same isolation contract as StubTransport/ReplayTransport.
        console.error("WebSocketTransport: message listener threw", error);
      }
    }
  }

  private setStatus(status: TransportStatus): void {
    if (this._status === status) return;
    this._status = status;
    for (const listener of this.statusListeners) listener(status);
  }
}
