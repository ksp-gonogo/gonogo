import { logger } from "@ksp-gonogo/logger";
import type { Packable } from "peerjs-js-binarypack";
import { encodeFrames } from "./endpointFraming";
import { FramedLink } from "./framedLink";
import { TypedListeners } from "./typedListeners";

/** A message that packs to more than this goes out paced by the station's queue rather than between the pieces of the ones that do. */
export const PACED_ABOVE_BYTES = 256 * 1024;
/** Pieces of a paced message are handed to the endpoint while it holds less than this for the station, half of the 4 MiB at which it drops one. */
export const PACED_QUEUE_BYTES = 2 * 1024 * 1024;
/** Smaller messages are handed to the endpoint while it holds less than this for the station: above the mark for paced pieces, so they still go between them, and under the 4 MiB at which it drops one. */
export const SMALL_QUEUE_BYTES = 3 * 1024 * 1024;
/** A station is closed once this much of smaller messages waits here for its queue to clear, which is what the endpoint itself drops a station at. */
export const HELD_LIMIT_BYTES = 4 * 1024 * 1024;
/** The endpoint reports a station's queue every 500 ms when it has changed, so with a relay whose reports do not say how much it has taken, what was sent longer ago than this is taken as gone or in its last report. */
export const QUEUE_REPORT_SETTLED_MS = 1_200;
/** How often messages waiting on the station's queue look at it again. */
const HELD_RETRY_MS = 100;

/** Where a station on the endpoint is: the home network or the internet. */
export type EndpointPath = "lan" | "internet";

/**
 * One station joined through the endpoint, as the main screen sees it, so a
 * station is served the same way whichever path it joined by.
 */
export class EndpointConnection extends FramedLink {
  /** Set when the endpoint reports the station's data channel open. */
  path: EndpointPath | null = null;
  private reportedQueue: number | null = null;
  /* Frames handed to the endpoint that its last report cannot have counted, oldest first, each with the running total of bytes handed once it went. */
  private readonly unreported: { at: number; bytes: number; upTo: number }[] =
    [];
  private unreportedBytes = 0;
  private handedBytes = 0;
  /* Set once the endpoint's reports say how much it has taken, which then decides what a report has counted. */
  private takenKnown = false;
  private readonly small: Uint8Array<ArrayBuffer>[] = [];
  private smallBytes = 0;
  private readonly paced: Uint8Array<ArrayBuffer>[] = [];
  private heldTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(
    /** The station's broker peer id, which approvals and every per-station record are keyed by. */
    peer: string,
    readonly sid: number,
    private readonly sendTo: (
      sid: number,
      frame: Uint8Array,
      ahead?: boolean,
    ) => void,
    private readonly sendClose: (sid: number) => void,
  ) {
    super(peer);
  }

  /**
   * The bytes waiting to go out to the station, or null until the station
   * opens: what the endpoint last reported it holds, and the smaller messages
   * held back here until it holds less. The endpoint reports only changes,
   * from nothing queued.
   */
  get queuedBytes(): number | null {
    return this.reportedQueue === null
      ? null
      : this.reportedQueue + this.smallBytes;
  }

  /**
   * Takes the endpoint's report of the station's queue. `taken` is every byte
   * of the station's messages the endpoint had taken when it measured `bytes`,
   * so what was handed over after that is still on its way and counts on top
   * of the report. A relay that does not send it leaves those frames counted
   * until QUEUE_REPORT_SETTLED_MS has passed.
   */
  reportQueue(bytes: number, taken?: number): void {
    if (taken !== undefined) {
      this.takenKnown = true;
      while (this.unreported.length > 0 && this.unreported[0].upTo <= taken) {
        this.unreportedBytes -= this.unreported[0].bytes;
        this.unreported.shift();
      }
    }
    this.reportedQueue = bytes;
    this.sendHeld();
  }

  /*
   * The endpoint drops a station once 4 MiB waits for it, and reports what
   * waits only every half second. So nothing is handed to it on its last
   * report alone: every frame sent since that report is counted with it, and
   * a frame goes only while the two together are under a mark. A large
   * message's pieces go under PACED_QUEUE_BYTES, in the order they were sent,
   * since one message can be larger than the endpoint's whole limit (a body's
   * surface map is up to 9 MB). Smaller messages go under SMALL_QUEUE_BYTES,
   * so they pass between those pieces; the reader reassembles pieces by
   * message id. What cannot go yet waits here.
   */
  send(message: Packable): void {
    if (!this.open) return;
    const frames = encodeFrames(message);
    const size = frames.reduce((n, f) => n + f.byteLength, 0);
    if (size > PACED_ABOVE_BYTES) {
      this.paced.push(...frames);
    } else {
      this.small.push(...frames);
      this.smallBytes += size;
    }
    this.sendHeld();
    if (this.smallBytes > HELD_LIMIT_BYTES) {
      logger.warn(
        `[endpoint] station ${this.peer} closed: ${this.smallBytes} bytes wait here for its queue to clear`,
      );
      this.close();
    }
  }

  /** What the endpoint holds for the station as far as can be told: its last report and everything handed to it since. */
  private endpointHolds(): number {
    const settled = performance.now() - QUEUE_REPORT_SETTLED_MS;
    while (
      !this.takenKnown &&
      this.unreported.length > 0 &&
      this.unreported[0].at < settled
    ) {
      this.unreportedBytes -= this.unreported[0].bytes;
      this.unreported.shift();
    }
    return (this.reportedQueue ?? 0) + this.unreportedBytes;
  }

  private hand(frame: Uint8Array<ArrayBuffer>): void {
    this.sendTo(this.sid, frame);
    this.handedBytes += frame.byteLength;
    this.unreported.push({
      at: performance.now(),
      bytes: frame.byteLength,
      upTo: this.handedBytes,
    });
    this.unreportedBytes += frame.byteLength;
  }

  private sendHeld(): void {
    if (!this.open) return;
    while (this.small.length > 0 && this.endpointHolds() < SMALL_QUEUE_BYTES) {
      const frame = this.small.shift() as Uint8Array<ArrayBuffer>;
      this.smallBytes -= frame.byteLength;
      this.hand(frame);
    }
    while (
      this.small.length === 0 &&
      this.paced.length > 0 &&
      this.endpointHolds() < PACED_QUEUE_BYTES
    ) {
      this.hand(this.paced.shift() as Uint8Array<ArrayBuffer>);
    }
    if (this.small.length + this.paced.length > 0 && this.heldTimer === null) {
      this.heldTimer = setTimeout(() => {
        this.heldTimer = null;
        this.sendHeld();
      }, HELD_RETRY_MS);
    }
  }

  private dropHeld(): void {
    this.small.length = 0;
    this.smallBytes = 0;
    this.paced.length = 0;
    if (this.heldTimer !== null) clearTimeout(this.heldTimer);
    this.heldTimer = null;
  }

  /** The endpoint always lets what the station has been sent drain before it closes. */
  close(_options?: { flush?: boolean }): void {
    if (this.isEnded) return;
    this.dropHeld();
    this.sendClose(this.sid);
    this.finished();
  }

  protected sendFrame(frame: Uint8Array<ArrayBuffer>): void {
    this.sendTo(this.sid, frame);
  }

  /**
   * Sends a message to the station ahead of everything the endpoint already
   * holds for it, media and messages, where the endpoint can. For a small
   * message that says the main screen is there, such as its heartbeat.
   */
  sendAhead(message: Packable): void {
    if (!this.open) return;
    for (const frame of encodeFrames(message))
      this.sendTo(this.sid, frame, true);
  }

  /** @internal */
  markOpen(path: EndpointPath | null): void {
    if (this.isEnded || this.open) return;
    this.path = path;
    this.reportedQueue = 0;
    this.opened();
  }

  /** @internal */
  receive(frame: Uint8Array): void {
    this.received(frame);
  }

  /** @internal */
  markClosed(): void {
    this.dropHeld();
    this.finished();
  }
}

/** What the endpoint says about itself when the main screen connects. */
export interface EndpointStatus {
  /** The one port, UDP and TCP, stations connect on. */
  port: number;
  /** The router's public address the endpoint advertises, or null when it found none. */
  publicIp: string | null;
}

/** Set in a data frame's session id, it asks the endpoint to send the frame ahead of everything it holds for that station. */
const AHEAD_BIT = 0x80000000;

interface ControlFrame {
  type?: unknown;
  ahead?: unknown;
  bid?: unknown;
  port?: unknown;
  publicIp?: unknown;
  sid?: unknown;
  sdp?: unknown;
  reason?: unknown;
  path?: unknown;
  bytes?: unknown;
  taken?: unknown;
}

interface PendingJoin {
  conn: EndpointConnection;
  resolve: (answer: string) => void;
  reject: (err: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

const ANSWER_TIMEOUT_MS = 10_000;
const BRIDGE_TIMEOUT_MS = 20_000;

interface PendingBridge {
  upstream: (offer: string) => Promise<string>;
  resolve: (answer: string) => void;
  reject: (err: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}
const MAX_BACKOFF_MS = 30_000;
/** How often the page tells the endpoint it is running. The endpoint drops a main screen that sends nothing for 15 s, because the browser answers its pings even when the page's scripts are stopped. */
export const ALIVE_INTERVAL_MS = 5_000;
/** How often a main screen the endpoint turned away asks again when it is not sure it should host, so it takes over soon after the other one closes. A screen that holds the host role passes a shorter interval. */
const BUSY_RETRY_MS = 10_000;

/**
 * The main screen's socket to the relay's station endpoint. Every station
 * that joins from another network, or from this one while the endpoint is
 * up, is carried on it: the main screen sends the station's offer, gets the
 * endpoint's answer for the station, then exchanges that station's messages
 * through the socket, each binary frame tagged with the station's session id.
 * The socket reconnects on its own, and while it is down `available` is
 * false and stations join the main screen directly.
 */
export class EndpointStations {
  private socket: WebSocket | null = null;
  private up = false;
  /** Whether the endpoint said it reads `AHEAD_BIT`; one that does not would take the marked id as an unknown station. */
  private readsAhead = false;
  private current: EndpointStatus | null = null;
  private stopped = true;
  private attempt = 0;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private aliveTimer: ReturnType<typeof setInterval> | null = null;
  private nextSid = 1;
  private nextBid = 1;
  private readonly bridges = new Map<number, PendingBridge>();
  private readonly links = new Map<number, EndpointConnection>();
  private readonly pending = new Map<number, PendingJoin>();
  private busy = false;
  private probing = false;
  private readonly events = new TypedListeners<{
    available: [up: boolean];
    heldElsewhere: [held: boolean];
  }>();

  constructor(
    private readonly url: () => string,
    private readonly busyRetryMs = BUSY_RETRY_MS,
    private readonly aliveMs = ALIVE_INTERVAL_MS,
    /** Asked before each socket is opened: false means the relay has no endpoint and no socket is opened, null means the relay could not be asked and the attempt is retried. Without it the socket is opened at once. */
    private readonly probe?: () => Promise<boolean | null>,
  ) {}

  /** Whether the endpoint turned this main screen away because another main screen holds it. */
  get heldElsewhere(): boolean {
    return this.busy;
  }

  onHeldElsewhere(cb: (held: boolean) => void): () => void {
    return this.events.on("heldElsewhere", cb);
  }

  /** Whether the endpoint is there to take a station now. */
  get available(): boolean {
    return this.up;
  }

  /** The endpoint's port and public address while it is up, else null. */
  get status(): EndpointStatus | null {
    return this.up ? this.current : null;
  }

  onAvailable(cb: (up: boolean) => void): () => void {
    return this.events.on("available", cb);
  }

  start(): void {
    if (!this.stopped) return;
    this.stopped = false;
    this.connect();
  }

  stop(): void {
    this.stopped = true;
    this.setBusy(false);
    if (this.retryTimer !== null) clearTimeout(this.retryTimer);
    this.retryTimer = null;
    const socket = this.socket;
    this.socket = null;
    this.stopAlive();
    socket?.close();
    this.lost();
  }

  private stopAlive(): void {
    if (this.aliveTimer !== null) clearInterval(this.aliveTimer);
    this.aliveTimer = null;
  }

  /**
   * Hand a station's offer to the endpoint. The connection that will carry
   * the station comes back at once, so its listeners are in place before the
   * endpoint can report it open; `answer` resolves with the endpoint's answer
   * for the station, or rejects (closing the connection) when the endpoint
   * refuses or does not answer.
   */
  join(
    peerId: string,
    sdp: string,
  ): { conn: EndpointConnection; answer: Promise<string> } {
    const sid = this.nextSid++;
    const conn = new EndpointConnection(
      peerId,
      sid,
      (s, frame, ahead) => this.sendData(s, frame, ahead === true),
      (s) => this.sendControl({ type: "close", sid: s }),
    );
    if (!this.up || !this.socket) {
      conn.markClosed();
      return {
        conn,
        answer: Promise.reject(new Error("the endpoint is not running")),
      };
    }
    this.links.set(sid, conn);
    conn.on("close", () => this.links.delete(sid));
    const answer = new Promise<string>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(sid);
        conn.close();
        reject(new Error("the endpoint did not answer"));
      }, ANSWER_TIMEOUT_MS);
      this.pending.set(sid, { conn, resolve, reject, timer });
    });
    this.sendControl({ type: "offer", sid, peerId, sdp });
    return { conn, answer };
  }

  /**
   * Bridge a media connection a station on the endpoint is opening, such as
   * a camera feed, to a server only this network can reach. `offer` is the
   * station's offer; the endpoint makes its own offer for the server, which
   * `upstream` negotiates with that server and answers. Resolves with the
   * endpoint's answer to send the station.
   */
  bridge(
    conn: EndpointConnection,
    offer: string,
    upstream: (offer: string) => Promise<string>,
  ): Promise<string> {
    if (!this.up || !conn.open) {
      return Promise.reject(new Error("the station is not on the endpoint"));
    }
    const bid = this.nextBid++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.bridges.delete(bid);
        this.sendControl({ type: "bridge-close", bid });
        reject(new Error("the endpoint did not bridge the connection in time"));
      }, BRIDGE_TIMEOUT_MS);
      this.bridges.set(bid, { upstream, resolve, reject, timer });
      this.sendControl({ type: "bridge", sid: conn.sid, bid, sdp: offer });
    });
  }

  private connect(): void {
    if (this.stopped) return;
    if (!this.probe) {
      this.openSocket();
      return;
    }
    if (this.probing) return;
    this.probing = true;
    void this.probe().then((has) => {
      this.probing = false;
      if (this.stopped || has === false) return;
      if (has === null) this.scheduleRetry();
      else this.openSocket();
    });
  }

  private openSocket(): void {
    if (this.stopped || this.socket) return;
    let socket: WebSocket;
    try {
      socket = new WebSocket(this.url());
    } catch {
      this.scheduleRetry();
      return;
    }
    socket.binaryType = "arraybuffer";
    this.socket = socket;
    this.stopAlive();
    this.aliveTimer = setInterval(
      () => this.sendControl({ type: "alive" }),
      this.aliveMs,
    );
    socket.addEventListener("message", (event) => {
      if (this.socket !== socket) return;
      if (typeof event.data === "string") {
        this.control(event.data);
        return;
      }
      if (event.data instanceof ArrayBuffer) this.data(event.data);
    });
    socket.addEventListener("close", () => {
      if (this.socket !== socket) return;
      this.socket = null;
      this.stopAlive();
      this.lost();
      this.scheduleRetry();
    });
  }

  private scheduleRetry(): void {
    if (this.stopped || this.retryTimer !== null) return;
    const delay = this.busy
      ? this.busyRetryMs
      : Math.min(1_000 * 2 ** this.attempt, MAX_BACKOFF_MS);
    this.attempt += 1;
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      this.connect();
    }, delay);
  }

  /** Every station on the socket is gone with it: the endpoint drops them when its main screen leaves. */
  private lost(): void {
    for (const p of this.pending.values()) {
      clearTimeout(p.timer);
      p.reject(new Error("the endpoint went away"));
    }
    this.pending.clear();
    for (const b of this.bridges.values()) {
      clearTimeout(b.timer);
      b.reject(new Error("the endpoint went away"));
    }
    this.bridges.clear();
    for (const conn of [...this.links.values()]) conn.markClosed();
    this.links.clear();
    this.setUp(false);
  }

  private setBusy(busy: boolean): void {
    if (this.busy === busy) return;
    this.busy = busy;
    this.events.emit("heldElsewhere", busy);
  }

  private setUp(up: boolean): void {
    if (this.up === up) return;
    this.up = up;
    if (up) {
      this.attempt = 0;
      logger.info("[EndpointStations] the station endpoint is up");
    }
    this.events.emit("available", up);
  }

  private control(text: string): void {
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      return;
    }
    if (typeof parsed !== "object" || parsed === null) return;
    const field = (key: keyof ControlFrame): unknown =>
      Reflect.get(parsed, key);
    const f: ControlFrame = {
      type: field("type"),
      sid: field("sid"),
      bid: field("bid"),
      sdp: field("sdp"),
      reason: field("reason"),
      path: field("path"),
      bytes: field("bytes"),
      taken: field("taken"),
      port: field("port"),
      publicIp: field("publicIp"),
      ahead: field("ahead"),
    };
    const sid = typeof f.sid === "number" ? f.sid : -1;
    const bid = typeof f.bid === "number" ? f.bid : -1;
    switch (f.type) {
      case "bridge-offer": {
        const b = this.bridges.get(bid);
        if (!b || typeof f.sdp !== "string") return;
        b.upstream(f.sdp).then(
          (answer) =>
            this.sendControl({ type: "bridge-answer", bid, sdp: answer }),
          (err: unknown) => {
            this.endBridge(
              bid,
              err instanceof Error ? err : new Error(String(err)),
            );
            this.sendControl({ type: "bridge-close", bid });
          },
        );
        return;
      }
      case "bridge-ready": {
        const b = this.bridges.get(bid);
        if (!b || typeof f.sdp !== "string") return;
        this.bridges.delete(bid);
        clearTimeout(b.timer);
        b.resolve(f.sdp);
        return;
      }
      case "bridge-close":
        this.endBridge(
          bid,
          new Error(
            `the endpoint closed the bridge: ${String(f.reason ?? "")}`,
          ),
        );
        return;
      case "busy":
        this.setBusy(true);
        return;
      case "status":
        this.setBusy(false);
        this.readsAhead = f.ahead === true;
        this.current = {
          port: typeof f.port === "number" ? f.port : 0,
          publicIp:
            typeof f.publicIp === "string" && f.publicIp ? f.publicIp : null,
        };
        this.setUp(true);
        return;
      case "answer": {
        const p = this.pending.get(sid);
        if (!p || typeof f.sdp !== "string") return;
        this.pending.delete(sid);
        clearTimeout(p.timer);
        p.resolve(f.sdp);
        return;
      }
      case "open":
        this.links
          .get(sid)
          ?.markOpen(f.path === "lan" || f.path === "internet" ? f.path : null);
        return;
      case "queued": {
        const link = this.links.get(sid);
        if (link && typeof f.bytes === "number") {
          link.reportQueue(
            f.bytes,
            typeof f.taken === "number" ? f.taken : undefined,
          );
        }
        return;
      }
      case "close": {
        const p = this.pending.get(sid);
        if (p) {
          this.pending.delete(sid);
          clearTimeout(p.timer);
          p.reject(
            new Error(
              `the endpoint refused the station: ${String(f.reason ?? "")}`,
            ),
          );
        }
        this.links.get(sid)?.markClosed();
        return;
      }
    }
  }

  private endBridge(bid: number, err: Error): void {
    const b = this.bridges.get(bid);
    if (!b) return;
    this.bridges.delete(bid);
    clearTimeout(b.timer);
    b.reject(err);
  }

  private data(buffer: ArrayBuffer): void {
    if (buffer.byteLength < 4) return;
    const sid = new DataView(buffer).getUint32(0);
    this.links.get(sid)?.receive(new Uint8Array(buffer, 4));
  }

  private sendControl(frame: Record<string, unknown>): void {
    if (this.socket?.readyState === WebSocket.OPEN) {
      this.socket.send(JSON.stringify(frame));
    }
  }

  private sendData(sid: number, frame: Uint8Array, ahead: boolean): void {
    const socket = this.socket;
    if (socket?.readyState !== WebSocket.OPEN) return;
    const out = new Uint8Array(4 + frame.byteLength);
    new DataView(out.buffer).setUint32(
      0,
      ahead && this.readsAhead ? (sid | AHEAD_BIT) >>> 0 : sid,
    );
    out.set(frame, 4);
    socket.send(out);
  }
}
