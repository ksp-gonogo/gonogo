import { BIOME_TOPIC_PREFIX, PerfBudget } from "@ksp-gonogo/core";
import { BODY_TEXTURE_TOPIC_PREFIX } from "@ksp-gonogo/data";
import {
  keyframeAck,
  readOneWaySeconds,
  type TelemetryClient,
  useTelemetryClientOptional,
  useTelemetryStoreOptional,
} from "@ksp-gonogo/sitrep-client";
import type { ServerMessage, StreamData } from "@ksp-gonogo/sitrep-sdk";
import { samplesPerSecondOf } from "@ksp-gonogo/sitrep-sdk";
import { useCallback, useEffect, useRef, useState } from "react";
import { isTransmission } from "../commcast/topics";
import { HOST_SESSION, type PeerHostService } from "../peer/PeerHostService";
import type { PeerMessage } from "../peer/protocol";
import { requestRateUnderChoice } from "./dataRate";
import { RelayRuns } from "./relayRuns";
import { RELAY_TAIL_PER_TOPIC } from "./relayTail";
import { isReplayedMessage } from "./streamFrameBudgets";

/**
 * The Uplink roster. A station reads it to know which bundles to load, which is
 * the one thing it cannot discover by mounting a widget, so the relay holds it
 * on the station's behalf. Declared by the engine itself rather than by any
 * Uplink's manifest, so it belongs to no mod.
 */
const BOOTSTRAP_TOPIC = "system.uplinks";

/**
 * Fan-out budget for the host relay: separate from `SITREP_STREAM_BUDGET`
 * (WS ingest, `SitrepTelemetryProvider.tsx`) and `PEER_BROADCAST_*` (legacy
 * `data`-type peer traffic, `PeerHostService.ts`), per this repo's "any new
 * fan-out path needs its own budget" rule. Sized off `SITREP_STREAM_BUDGET`'s
 * own 750/sec steady-state figure with headroom for 1-3 connected stations
 * (each relayed frame is broadcast to every connected station, but this
 * budget counts relay events: one record per frame tapped off the host's
 * own client: not per-station sends, so it doesn't need to scale with
 * station count itself).
 */
const SITREP_PEER_RELAY_BUDGET = new PerfBudget({
  name: "Telemetry relay frames/sec",
  threshold: 3000,
  windowMs: 1000,
  unit: "frames",
});

/**
 * Replayed frames the host relay carries, counted apart from
 * `SITREP_PEER_RELAY_BUDGET` so that one counts live traffic only. The relay
 * carries every Topic any connected screen reads, and the 12 that follow the
 * active craft are replayed on a first view of a background craft at about 300
 * frames each: 12 x 300 = 3600 in one burst. The threshold is 3 times that.
 */
const SITREP_PEER_RELAY_REPLAY_BUDGET = new PerfBudget({
  name: "Telemetry relay replayed frames/sec",
  threshold: 10_800,
  windowMs: 1000,
  unit: "frames",
});

/**
 * Station-driven upstream subscribe/release operations. Separate from the frame
 * budget above because it measures a different thing and fails for different
 * reasons: frames are steady-state volume, these are churn, and a widget
 * remounting in a loop or a dashboard thrashing its layout shows up here long
 * before it shows up there. Sized for several stations swapping whole dashboards
 * at once, which is the realistic burst.
 */
const SITREP_PEER_SUB_BUDGET = new PerfBudget({
  name: "Station stream subscribes/sec",
  threshold: 200,
  windowMs: 1000,
  unit: "subscribes",
});

/**
 * Frames served to stations that ask for older points than the tail the relay
 * replays. Counted per frame because the cost of a request is its size, and a
 * station with several charts scrolling back at once is the realistic burst.
 */
const SITREP_PEER_HISTORY_BUDGET = new PerfBudget({
  name: "Station history frames served/sec",
  threshold: 60000,
  windowMs: 1000,
  unit: "frames",
});

type BinaryFrame = Extract<ServerMessage, { type: "stream-binary" }>;

/** The most frames one history request is answered with, the newest of the range, so a reply stays a size the link carries. */
const HISTORY_FRAMES_PER_REQUEST = 6000;

/** Whether `topic` carries a body's surface map or biome map, which describes the body and is the same on every timeline. */
function isBodyMap(topic: string): boolean {
  return (
    topic.startsWith(BODY_TEXTURE_TOPIC_PREFIX) ||
    topic.startsWith(BIOME_TOPIC_PREFIX)
  );
}

/** Whether a frame's payload reports a measured one-way delay, rather than none. */
function reportsOneWayDelay(message: ServerMessage | undefined): boolean {
  return (
    message?.type === "stream-data" &&
    (readOneWaySeconds(message.payload) ?? 0) > 0
  );
}

/** The vantage stamped on a frame that is of no command centre. */
const NO_CENTRE_VANTAGE = "meta";

/**
 * The client's kept value of `topic` as the frame that carried it, `Meta` and
 * all, for a frame that arrived before the relay was listening. Nothing for a
 * value from a command centre the screen no longer reads from, and nothing is
 * asked of the mod: a Topic the client keeps a value of is one it already holds.
 */
function keptFrame(
  client: TelemetryClient,
  topic: string,
): StreamData<unknown> | undefined {
  if (client.getValue(topic) === undefined || isBodyMap(topic)) {
    return undefined;
  }
  const centre = client.selectedVantage ?? client.observedVantage;
  let kept: StreamData<unknown> | undefined;
  const release = client.subscribeFrames(topic, (payload, meta) => {
    if (meta === undefined) return;
    if (meta.vantage !== centre && meta.vantage !== NO_CENTRE_VANTAGE) return;
    kept = { type: "stream-data", topic, payload, meta };
  });
  release();
  return kept && !isTransmission(kept) ? kept : undefined;
}

/**
 * The body map the client keeps for `topic`, as the frame that carried it, for
 * one that arrived before the relay was listening. It describes the body, so it
 * is handed on whichever command centre the screen reads from.
 */
function keptBodyMap(
  client: TelemetryClient,
  topic: string,
): BinaryFrame | undefined {
  if (!isBodyMap(topic) || client.getValue(topic) === undefined) {
    return undefined;
  }
  let kept: BinaryFrame | undefined;
  const release = client.subscribeFrames(topic, (payload, meta) => {
    if (meta === undefined || !Array.isArray(payload)) return;
    kept = { type: "stream-binary", topic, segments: payload, meta };
  });
  release();
  return kept && !isTransmission(kept) ? kept : undefined;
}

/**
 * The game saying it is loading, at its menu, or ready. A fact about the game
 * on the machine and not about any command centre's view of it, so it carries
 * no vantage and goes to every peer, not only those reading from the host's own
 * session.
 */
function isGameState(
  message: ServerMessage,
): message is Extract<ServerMessage, { type: "game-state" }> {
  return message.type === "game-state";
}

function isCarriedFrame(message: ServerMessage): boolean {
  return (
    message.type === "stream-data" ||
    message.type === "stream-binary" ||
    message.type === "event"
  );
}

/**
 * Host-side stream forwarding: taps the host's own live `TelemetryClient`
 * (via `useTelemetryClientOptional()`: the same client instance
 * `SitrepTelemetryProvider` mounted, never a second connection to the mod)
 * and relays every `stream-data`/`stream-binary`/`event`/`game-state` frame it receives verbatim to every
 * connected station, wrapped in a `sitrep-frame` envelope. A body's map is the
 * exception: it goes only to the stations reading that body. Architecturally a
 * live sibling of `StreamRecorder` (`@ksp-gonogo/sitrep-client`): instead of
 * pushing frames into an array for later replay, it pushes them onto the
 * PeerJS wire.
 *
 * Renders nothing. Mount as a child of `<SitrepTelemetryProvider>` (needs to
 * be inside the provider's subtree to read the live client); see
 * `MainScreen.tsx`.
 *
 * Upstream subscription is DEMAND-DRIVEN, and that is the only way a topic gets
 * pulled: `attachSitrepSink` hands `PeerHostService` the ability to hold a
 * `client.subscribe(topic, noop)` keep-alive, and the host holds one per topic
 * any connected station says it is reading. The no-op callbacks carry nothing;
 * delivery happens off the `onRawMessage` tap below. The relay subscribes to
 * nothing on its own account except the bootstrap floor named below, so a
 * station reaches a topic because a widget on it asked, never because the topic
 * appears on a list somebody maintained.
 *
 * What throttles the pull is therefore the refcount alone, and what re-syncs
 * that refcount when a station leaves without saying so is
 * `PeerHostService.reconcileSitrepSubs` plus the host's ICE liveness detector.
 *
 * A station is sent a Topic's frames only while it subscribes that Topic
 * (`PeerHostService.broadcastToVantage`).
 *
 * Backfill: keeps its own short tail of the last `RELAY_TAIL_PER_TOPIC`
 * seconds per topic (the main screen's timeline is the one full run, which a
 * station asks for over `sitrep-history-request`), filled from mount rather than from the first station's arrival, and
 * cleared only when the client is rebuilt, so it stays useful across a
 * connect/disconnect gap. A newly connecting peer is sent `comms.delay` and the
 * game state alone (`sendToPeer`, never `broadcast`), and a station that
 * subscribes a topic the host was already holding is sent the tail, as much
 * of it as fits `REPLAY_RUN_BYTES`, so it
 * does not sit blank on a low-rate topic that has not changed since it asked
 * and a chart starts with the trace the main screen drew. The station
 * discards a frame it has already ingested. A frame older than the one on
 * screen drops the fields only the sample on screen is read for
 * (`supersededPayload`), so a fast `vessel.landing` run keeps its terrain on
 * the frames still to be shown alone. `event` frames and
 * transmissions are one-shot by nature and deliberately not backfilled, same posture as
 * `StreamRecorder`'s "don't replay events out of causal context".
 */
export function SitrepPeerRelay({ peerHost }: { peerHost: PeerHostService }) {
  const client = useTelemetryClientOptional();
  const store = useTelemetryStoreOptional();
  const [hasConnections, setHasConnections] = useState(
    () => peerHost.getConnectedPeerIds().length > 0,
  );
  // Ref, not state: this cache is mutated on every relayed frame (up to
  // hundreds/sec) and must never itself trigger a re-render, only
  // `hasConnections` does. Persists across connect/disconnect churn
  // (cleared only when the client is rebuilt) so a station reconnecting after a gap
  // still gets the last-known value immediately.
  const cacheRef = useRef(new RelayRuns());
  /*
   * The newest binary-lane frame per Topic that is state rather than a
   * transmission, such as a body's surface map, which the mod sends once per
   * subscription and so never again for a station subscribing after the host.
   * Replayed only to a station that subscribes the Topic, never on connect:
   * a map is megabytes, and a station that never draws the body has no use for it.
   */
  const binaryRef = useRef(
    new Map<string, Extract<ServerMessage, { type: "stream-binary" }>>(),
  );
  /** The highest timeline epoch any cached frame carried, which the run of a quiet topic is held to. */
  const newestEpochRef = useRef(0);
  /*
   * The newest `subscribed` ack per topic that declared a keyframe interval.
   * It is sent once, when the host subscribes, so a station that joins later
   * or reads a topic the host already held never sees it live, and without the
   * declared interval it would call a quiet topic held after its own learned
   * cadence while the main screen still reads it as live.
   */
  const acksRef = useRef(new Map<string, ServerMessage>());
  // The newest word on what the game is doing. Held apart from the frame cache because it is keyed by no topic, and kept for the same reason: a station arriving mid-load must hold at once, and no later frame is coming to tell it.
  const gameStateRef = useRef<ServerMessage | undefined>(undefined);
  // What stations were last told about the stream to the mod, so a replaced store can correct it.
  const toldLinkRef = useRef<boolean | undefined>(undefined);

  const holdFrame = useCallback(
    (from: TelemetryClient, message: StreamData<unknown>) => {
      newestEpochRef.current = Math.max(
        newestEpochRef.current,
        message.meta.timelineEpoch ?? 0,
      );
      cacheRef.current.hold(
        message,
        Math.round(
          RELAY_TAIL_PER_TOPIC *
            samplesPerSecondOf(
              from.getValue("system.dataRates"),
              message.topic,
            ),
        ),
        store?.certaintyHorizonUt(),
      );
    },
    [store],
  );

  /*
   * The cache holds only what arrived while this was listening, and the client
   * has often been reading since before the dashboard came up. A Topic with no
   * frame here starts from the one the client keeps.
   */
  const startFromClient = useCallback(
    (topic: string) => {
      if (!client || cacheRef.current.frames(topic).length > 0) return;
      const kept = keptFrame(client, topic);
      if (kept) holdFrame(client, kept);
    },
    [client, holdFrame],
  );

  useEffect(() => {
    const update = () =>
      setHasConnections(peerHost.getConnectedPeerIds().length > 0);
    update();
    const offConnect = peerHost.onPeerConnect(update);
    const offDisconnect = peerHost.onPeerDisconnect(update);
    return () => {
      offConnect();
      offDisconnect();
    };
  }, [peerHost]);

  // A station's commands go to the mod through this screen, so it is told whether the stream to the mod is open, at once when it connects and on every change after.
  useEffect(() => {
    if (!store) return;
    const link = () =>
      ({
        type: "sitrep-link",
        connected: store.streamConnected(),
      }) satisfies PeerMessage;
    /*
     * A rebuilt client brings a store that starts connected and never fires a
     * change, so stations still holding the old store's "not connected" are
     * told the current state as the new store arrives.
     */
    const told = toldLinkRef.current;
    if (told !== undefined && told !== store.streamConnected()) {
      peerHost.broadcast(link());
    }
    toldLinkRef.current = store.streamConnected();
    const offChange = store.subscribeStreamConnected(() => {
      toldLinkRef.current = store.streamConnected();
      peerHost.broadcast(link());
    });
    const offConnect = peerHost.onPeerConnect((peerId) =>
      peerHost.sendToPeer(peerId, link()),
    );
    return () => {
      offChange();
      offConnect();
    };
  }, [peerHost, store]);

  /*
   * What an arriving connection is told before it has subscribed anything,
   * independent of the `hasConnections` gating below. Every other cached frame
   * waits for the station to subscribe its Topic.
   */
  useEffect(() => {
    return peerHost.onPeerConnect((peerId) => {
      const send = (message: ServerMessage) =>
        peerHost.sendToPeer(peerId, {
          type: "sitrep-frame",
          message,
        } satisfies PeerMessage);
      /*
       * A station's clock is set by `comms.delay`. Through a blackout the
       * newest sample reports no delay, so the last measured figure goes first.
       * The craft goes ahead of both, so a station that joins before any figure
       * has arrived waits for one.
       */
      startFromClient("ksp.activeVessel");
      startFromClient("comms.delay");
      const craft = cacheRef.current.frames("ksp.activeVessel").at(-1);
      if (craft) send(craft);
      const run = cacheRef.current.frames("comms.delay");
      const newest = run[run.length - 1];
      if (newest) {
        const figure = [...run].reverse().find(reportsOneWayDelay);
        if (figure && figure !== newest) send(figure);
        send(newest);
      }
      if (gameStateRef.current) send(gameStateRef.current);
    });
  }, [peerHost, startFromClient]);

  // Cache every frame the host's client receives, whether or not a station is
  // connected. The broadcast tap below cannot do this: it lives inside the
  // `hasConnections` gate, so the cache learned nothing until the first station
  // arrived and after that only learned what CHANGED. A station asking for a
  // topic the host was already holding then found an empty cache, and
  // `client.subscribe` sends no wire subscribe and re-emits no frame for a
  // topic already subscribed (it replays the sticky value to the CALLER only),
  // so the mod was never asked either and the station stayed blank forever.
  // Caching from mount is what makes `cachedFrames` able to answer.
  const previousClient = useRef<typeof client>(undefined);
  useEffect(() => {
    if (!client) return;
    // A rebuilt client is a new game process, whose frames carry a lower epoch than anything cached from the last: replaying those would make a station's fresh store refuse the new game.
    if (previousClient.current && previousClient.current !== client) {
      cacheRef.current.clear();
      binaryRef.current.clear();
      newestEpochRef.current = 0;
      acksRef.current.clear();
      gameStateRef.current = undefined;
      peerHost.broadcast({ type: "sitrep-reset" } satisfies PeerMessage);
    }
    previousClient.current = client;
    return client.onRawMessage((message) => {
      if (message.type === "stream-binary" && !isTransmission(message)) {
        binaryRef.current.set(message.topic, message);
      }
      if (message.type === "stream-data" && !isTransmission(message)) {
        holdFrame(client, message);
      }
      if (
        message.type === "event" &&
        message.name === "subscribed" &&
        typeof message.keyframeIntervalUt === "number"
      ) {
        acksRef.current.set(message.topic, message);
      }
      if (isGameState(message)) gameStateRef.current = message;
    });
  }, [client, peerHost, holdFrame]);

  // Demand-driven upstream subscription, independent of `hasConnections`: the
  // host refcounts what stations ask for and this is only the means of acting
  // on it, so it attaches for as long as there is a client to subscribe
  // through. Reads the same frame cache the per-connection backfill above uses,
  // so a station subscribing a quiet topic gets its current value rather than
  // waiting for a change that may never come.
  useEffect(() => {
    if (!client) return;
    return peerHost.attachSitrepSink({
      subscribe: (topic) => {
        SITREP_PEER_SUB_BUDGET.record();
        return client.subscribe(topic, () => {});
      },
      requestRate: (topic, tier) => requestRateUnderChoice(client, topic, tier),
      dataRates: () => client.getValue("system.dataRates"),
      sampleKind: (topic) => store?.tagsOf(topic).kind,
      command: client,
      history: (topic, fromUt, toUt) => {
        /*
         * Every craft's readings, not only the active one's: a station asks for
         * a span once, and has to have them when the active craft changes.
         */
        const points =
          store?.getTimeline<unknown>(topic).range(fromUt, toUt) ?? [];
        const frames = points.slice(-HISTORY_FRAMES_PER_REQUEST).map(
          (point): StreamData<unknown> => ({
            type: "stream-data",
            topic,
            payload: point.payload,
            meta: point.meta,
          }),
        );
        SITREP_PEER_HISTORY_BUDGET.record(frames.length);
        return frames;
      },
      cachedFrames: (topic) => {
        startFromClient(topic);
        const ack = acksRef.current.get(topic) ?? keyframeAck(client, topic);
        /*
         * A topic with nothing new since a quickload still holds the run from
         * the timeline before it, and a station's store refuses an epoch older
         * than the one it has taken from any other topic.
         */
        const run = cacheRef.current.replay(topic, newestEpochRef.current);
        /*
         * A replay sends its first frame and its newest at once and the rest
         * later. Through a blackout the newest `comms.delay` reports no delay,
         * so the last frame that did leads the replay and is read with it.
         */
        const figure =
          topic === "comms.delay" && !reportsOneWayDelay(run[run.length - 1])
            ? [...run].reverse().find(reportsOneWayDelay)
            : undefined;
        const binary =
          binaryRef.current.get(topic) ?? keptBodyMap(client, topic);
        const frames: ServerMessage[] = [
          ...(figure ? [figure] : []),
          ...(ack ? [ack] : []),
          ...run,
          /*
           * A body's map describes the body, not the timeline, and this screen
           * asks the mod for it once, so it is replayed from before a quickload
           * too. A station's store refuses the older epoch, but the map's own
           * subscriber is handed it all the same.
           */
          ...(binary &&
          (isBodyMap(binary.topic) ||
            (binary.meta.timelineEpoch ?? 0) >= newestEpochRef.current)
            ? [binary]
            : []),
        ];
        return frames.map(
          (message) =>
            ({ type: "sitrep-frame", message }) satisfies PeerMessage,
        );
      },
    });
  }, [client, peerHost, store, startFromClient]);

  useEffect(() => {
    if (!client || !hasConnections) return;
    // The bootstrap floor, and the whole of it. A station with nothing mounted
    // correctly asks for nothing, but it cannot mount its Uplinks' widgets
    // until it has read the roster, and it cannot read the roster off a topic
    // nobody is pulling. Holding it from the moment a station connects also
    // warms the frame cache, so the station's own roster read is answered from
    // the replay rather than waiting on the mod's next emission.
    //
    // `system.uplinks` is the engine's own channel, so pinning it names no mod
    // and privileges nothing: every other topic, first-party or not, reaches a
    // station only because a mounted widget asked for it.
    const unsubBootstrap = client.subscribe(BOOTSTRAP_TOPIC, () => {});

    const detachRaw = client.onRawMessage((message) => {
      if (isGameState(message)) {
        peerHost.broadcast({
          type: "sitrep-frame",
          message,
        } satisfies PeerMessage);
        return;
      }
      if (!isCarriedFrame(message)) return;
      (isReplayedMessage(message)
        ? SITREP_PEER_RELAY_REPLAY_BUDGET
        : SITREP_PEER_RELAY_BUDGET
      ).record();
      /*
       * A body's map is megabytes, so it goes to the stations reading it and
       * to no other. One that subscribes it later is answered from the cache.
       */
      if (message.type === "stream-binary" && isBodyMap(message.topic)) {
        peerHost.broadcastToReaders(HOST_SESSION, message.topic, {
          type: "sitrep-frame",
          message,
        } satisfies PeerMessage);
        return;
      }
      // To the connections reading from the HOST's session only. A peer that
      // asked to observe from somewhere else is served by the session at that
      // vantage, and handing it these frames as well would give it two views
      // of one topic with no way to tell them apart: a frame does not carry
      // the delay it travelled under.
      peerHost.broadcastToVantage(HOST_SESSION, {
        type: "sitrep-frame",
        message,
      } satisfies PeerMessage);
    });
    return () => {
      detachRaw();
      unsubBootstrap();
    };
  }, [client, hasConnections, peerHost]);

  return null;
}
