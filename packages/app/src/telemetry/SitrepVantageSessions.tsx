import { PerfBudget } from "@ksp-gonogo/core";
import {
  DelayAuthority,
  TelemetryClient,
  type Transport,
  WebSocketTransport,
} from "@ksp-gonogo/sitrep-client";
import type { DataRateTier, ServerMessage } from "@ksp-gonogo/sitrep-sdk";
import { useEffect, useSyncExternalStore } from "react";
import { isTransmission } from "../commcast/topics";
import {
  type CommandRoute,
  HOME_SESSION,
  type PeerHostService,
} from "../peer/PeerHostService";
import type { PeerMessage } from "../peer/protocol";
import { requestRateUnderChoice } from "./dataRate";
import {
  getSitrepHostConfig,
  subscribeSitrepHostConfig,
} from "./sitrepRuntime";

/**
 * Frames relayed out of a second session, counted apart from the host's own
 * (`Telemetry relay frames/sec`). Separate because the two answer different
 * questions: that one asks whether the host's stream is healthy, this one asks
 * what an extra remote vantage is costing, and a budget that mixed them could
 * not say which had run away.
 *
 * Sized level with the host's own fan-out: a second vantage is a second copy of
 * the same traffic, not a fraction of it.
 */
const SITREP_VANTAGE_RELAY_BUDGET = new PerfBudget({
  name: "Extra-vantage relay frames/sec",
  threshold: 3000,
  windowMs: 1000,
  unit: "frames",
});

/**
 * Replayed frames a second session receives, counted apart from
 * {@link SITREP_VANTAGE_RELAY_BUDGET} so that one counts live traffic only. A
 * screen at a vantage can read every Topic that follows the active craft, 12 of
 * them, and the first view of a background craft is about 300 frames of each:
 * 12 x 300 = 3600 in one burst. The threshold is 3 times that.
 */
const SITREP_VANTAGE_REPLAY_BUDGET = new PerfBudget({
  name: "Extra-vantage relay replayed frames/sec",
  threshold: 10_800,
  windowMs: 1000,
  unit: "frames",
});

type StreamFrame = Extract<
  ServerMessage,
  { type: "stream-data" | "stream-binary" }
>;

function isStreamFrame(message: ServerMessage): message is StreamFrame {
  return message.type === "stream-data" || message.type === "stream-binary";
}

type SubscribedAck = Extract<ServerMessage, { type: "event" }>;

/** The mod's answer to a subscribe, which carries how often it repeats a quiet Topic. */
function isSubscribedAck(message: ServerMessage): message is SubscribedAck {
  return message.type === "event" && message.name === "subscribed";
}

/**
 * The slice of the host this component drives: open a session for a vantage,
 * serve that vantage's subscriptions, and send its frames to the peers reading
 * from it. Declared off `PeerHostService`'s own members so it cannot drift,
 * and narrow for the same reason `StationInfoBroadcaster` takes a
 * `StationInfoAnnouncer`: a caller standing one up for a test should not have
 * to build a broker connection.
 */
export interface VantageSessionHost {
  onRequestedVantagesChanged: PeerHostService["onRequestedVantagesChanged"];
  attachSitrepSinkFor: PeerHostService["attachSitrepSinkFor"];
  broadcastToVantage: PeerHostService["broadcastToVantage"];
}

export interface VantageSession {
  /** Hold an upstream subscription for `topic` on this session. */
  subscribe(topic: string, cb: () => void): () => void;
  /** Hold an upstream request for `topic` at `tier` on this session. */
  requestRate(topic: string, tier: DataRateTier): () => void;
  /** Every raw frame this session receives. */
  onRawMessage(cb: (message: ServerMessage) => void): () => void;
  /** Whether the session's stream to the game is open, at once and again on every change. A session without it is taken as always open. */
  onConnectionChange?(cb: (connected: boolean) => void): () => void;
  /** Close the session and its socket. */
  dispose(): void;
  /** This session as the route a command leaves through, for a connection that follows the active craft. */
  command?: CommandRoute;
}

/**
 * Build a live session observing from `vantage`. Replaceable so a test can
 * drive the open/close reconciliation without a socket, the same seam
 * `SitrepTelemetryProvider` offers for its own transport.
 */
export type OpenVantageSession = (vantage: string) => VantageSession;

export const openLiveSession: OpenVantageSession = (vantage) => {
  const { host, port } = getSitrepHostConfig();
  const transport = new WebSocketTransport({
    host,
    port,
    onStreamFrame: (info) =>
      (info.replayed
        ? SITREP_VANTAGE_REPLAY_BUDGET
        : SITREP_VANTAGE_RELAY_BUDGET
      ).record(),
  });
  const client = new TelemetryClient(transport as Transport);
  // A session that chooses no vantage is placed at the home command centre.
  if (vantage !== HOME_SESSION) client.setVantage(vantage);
  // A command routed through this session is timed against the delay of the centre the session stands at, so one nothing answers is settled rather than left hanging.
  const authority = new DelayAuthority();
  const detachAuthority = authority.attach(client);
  const clearDelaySource = client.setDelaySource(authority.delaySeconds);
  return {
    subscribe: (topic, cb) => client.subscribe(topic, cb),
    requestRate: (topic, tier) => requestRateUnderChoice(client, topic, tier),
    onRawMessage: (cb) => client.onRawMessage(cb),
    onConnectionChange: (cb) => client.onConnectionChange(cb),
    dispose: () => {
      clearDelaySource();
      detachAuthority();
      client.dispose();
      // The client leaves its transport open, so the socket is closed here.
      transport.dispose();
    },
    command: client,
  };
};

/**
 * One live mod session per vantage a connected peer has asked to observe from,
 * and the relay of each session's frames to the peers at that vantage.
 *
 * **Why a second session at all.** The mod keeps the chosen vantage per client
 * session and applies each subscriber's delay from it, so two humans observing
 * from two places need two sessions. There is no way to serve both from one:
 * re-pointing the host's own session would move every station with it, and a
 * frame does not carry the delay it travelled under, so the second view cannot
 * be re-derived at this end from the first.
 *
 * **A bare `TelemetryClient`, deliberately never a second `TelemetryProvider`.**
 * The spine registers `activeTelemetryClient`, `activeViewClock` and
 * `activeTimelineStore` as module-scope last-writer-wins singletons, so a
 * second provider would hijack `getActiveTelemetryClient()` out from under
 * `PeerHostService.handleSitrepCommand`, `ScetAlarmBridge` and
 * `uplinks/host.ts`, all of which mean the host's client when they ask for it.
 * Nothing here needs a store or a clock: the session is a pipe, and the peer at
 * the far end does its own deriving.
 *
 * Mounted beside `SitrepPeerRelay`, which serves the host's own session the
 * same way. This one serves every other vantage and holds nothing when no peer
 * has asked for one, which is every session that has no remote pilot in it.
 */
export function SitrepVantageSessions({
  peerHost,
  openSession = openLiveSession,
}: {
  peerHost: VantageSessionHost;
  openSession?: OpenVantageSession;
}) {
  /*
   * A live session reads the host once, when it opens, so a change of host or
   * port rebuilds every session: one left standing would keep retrying the
   * address it was opened against.
   */
  const hostConfig = useSyncExternalStore(
    subscribeSitrepHostConfig,
    getSitrepHostConfig,
    getSitrepHostConfig,
  );

  // biome-ignore lint/correctness/useExhaustiveDependencies: hostConfig has no use in the body, a change to it must tear the sessions down and reopen them against the new address.
  useEffect(() => {
    /*
     * Keyed by vantage so a vantage that is still wanted across a change keeps
     * the session it already has: tearing every session down and rebuilding on
     * each change would drop a pilot's socket whenever an unrelated peer
     * arrived.
     */
    const sessions = new Map<string, () => void>();

    const open = (vantage: string) => {
      const client = openSession(vantage);

      /*
       * The last frame seen per topic, so a peer subscribing to something this
       * session already holds is answered at once rather than waiting on the
       * mod's next emission, which on a low-rate topic can be never. The host's
       * own relay keeps one for the same reason.
       */
      const cache = new Map<string, StreamFrame>();
      /*
       * The newest `subscribed` ack per Topic that declared a keyframe
       * interval. The mod sends it once per subscribe of this session, so a
       * peer that subscribes a Topic the session already holds never sees it
       * live, and without the declared interval it would call a quiet Topic
       * held after the short gaps it learned from a burst.
       */
      const acks = new Map<string, SubscribedAck>();
      /*
       * A game that is started again counts its timeline epochs from zero, and
       * a station's store refuses every frame of an epoch below one it has
       * taken. So the cache answers only with frames of the run the session's
       * stream is on: nothing between a drop of that stream and the game's
       * next greeting, which says whether the run is the same, and nothing of
       * a run that greeting has replaced.
       */
      let run: string | undefined;
      let runKnown = true;
      let newestEpoch = 0;
      const detachConnection = client.onConnectionChange?.((connected) => {
        if (!connected) runKnown = false;
      });
      const detachRaw = client.onRawMessage((message) => {
        if (message.type === "hello") {
          if (run !== undefined && message.bootId !== run) {
            cache.clear();
            acks.clear();
            newestEpoch = 0;
          }
          run = message.bootId;
          runKnown = true;
          return;
        }
        // A load drops readings the station holds from after the instant gone back to, and this says which.
        if (message.type === "event" && message.name === "timeline-reset") {
          peerHost.broadcastToVantage(vantage, {
            type: "sitrep-frame",
            message,
          } satisfies PeerMessage);
          return;
        }
        if (isSubscribedAck(message)) {
          if (typeof message.keyframeIntervalUt === "number") {
            acks.set(message.topic, message);
          } else {
            acks.delete(message.topic);
          }
          peerHost.broadcastToVantage(vantage, {
            type: "sitrep-frame",
            message,
          } satisfies PeerMessage);
          return;
        }
        if (!isStreamFrame(message)) return;
        if (!isTransmission(message)) {
          newestEpoch = Math.max(newestEpoch, message.meta.timelineEpoch ?? 0);
          cache.set(message.topic, message);
        }
        peerHost.broadcastToVantage(vantage, {
          type: "sitrep-frame",
          message,
        } satisfies PeerMessage);
      });

      const detachSink = peerHost.attachSitrepSinkFor(vantage, {
        subscribe: (topic) => client.subscribe(topic, () => {}),
        requestRate: (topic, tier) =>
          requestRateUnderChoice(client, topic, tier),
        cachedFrames: (topic) => {
          if (!runKnown) return [];
          const ack = acks.get(topic);
          const frame = cache.get(topic);
          /* A Topic with nothing new since a load still holds a frame of the timeline before it, which the station's store would refuse. */
          const current =
            frame && (frame.meta.timelineEpoch ?? 0) >= newestEpoch;
          return [...(ack ? [ack] : []), ...(current ? [frame] : [])].map(
            (message) =>
              ({ type: "sitrep-frame", message }) satisfies PeerMessage,
          );
        },
        command: client.command,
      });

      sessions.set(vantage, () => {
        detachSink();
        detachRaw();
        detachConnection?.();
        client.dispose();
      });
    };

    const reconcile = (wanted: readonly string[]) => {
      const keep = new Set(wanted);
      for (const [vantage, close] of [...sessions]) {
        if (keep.has(vantage)) continue;
        close();
        sessions.delete(vantage);
      }
      for (const vantage of wanted) {
        if (!sessions.has(vantage)) open(vantage);
      }
    };

    const off = peerHost.onRequestedVantagesChanged(reconcile);
    return () => {
      off();
      for (const close of sessions.values()) close();
      sessions.clear();
    };
  }, [peerHost, openSession, hostConfig]);

  return null;
}
