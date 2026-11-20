import { PerfBudget } from "@ksp-gonogo/core";
import { logger } from "@ksp-gonogo/logger";
import {
  localStorageOutstandingCommands,
  TelemetryClient,
  TelemetryProvider,
  type Transport,
  WebSocketTransport,
} from "@ksp-gonogo/sitrep-client";
import { FaultCode } from "@ksp-gonogo/sitrep-sdk";
import {
  type ReactNode,
  useCallback,
  useEffect,
  useState,
  useSyncExternalStore,
} from "react";
import { pageCounter } from "../analytics/pageCounts";
import { KspCalendarObserver } from "./KspCalendarObserver";
import { PlanningPredictionFeeder } from "./PlanningPredictionFeeder";
import { StreamSummaryLog } from "./StreamSummaryLog";
import {
  getChosenSitrepVantage,
  getSitrepHostConfig,
  getSitrepReconnectNonce,
  reportSitrepHello,
  reportSitrepTransportStatus,
  setChosenSitrepVantage,
  setSitrepRetryHandler,
  subscribeSitrepHostConfig,
  subscribeSitrepReconnectNonce,
} from "./sitrepRuntime";
import { streamStatusTracer, traceHello } from "./streamTrace";
import { VantageRestore } from "./VantageRestore";
import { VantageRefusedContext } from "./vantageRefused";

/**
 * Soft cap on `stream-data` frames delivered off the live Sitrep WebSocket
 * (the repo mandates a sample/dispatch-rate `PerfBudget` per data source; the
 * streaming ingest had none).
 *
 * **Metric choice: frames/sec, not wire-bytes.** The mod's channel engine is
 * change-gated + keyframed, so both byte volume and frame count are bursty on
 * keyframe boundaries; neither is smooth. Frame count is picked because the
 * three regressions a budget must catch here, a runaway server tick rate, a
 * duplicated subscription (same topic fanned twice), and a reconnect storm
 * re-sending every keyframe: all show up directly as excess frames, whereas a
 * byte budget would also trip on a legitimately large one-off keyframe payload
 * (a big `trackingStation.bodies`/parts snapshot) that isn't a rate problem at all.
 *
 * **Threshold.** Steady state across the ~15 streamed channels at their mixed
 * cadences (vessel.orbit ~1 Hz, most others slower, occasional keyframes) sits
 * comfortably under ~150 frames/sec even under warp catch-up bursts. 750
 * leaves ~5x headroom: tight enough to flag a runaway/duplicated stream,
 * loose enough to absorb a normal keyframe burst.
 */
const SITREP_STREAM_BUDGET = new PerfBudget({
  name: "Telemetry stream frames/sec",
  threshold: 750,
  windowMs: 1000,
  unit: "frames",
});

/**
 * Soft cap on BINARY-LANE frames delivered off the same socket.
 *
 * **Its own budget, and that is the load-bearing decision.** Folding the lane
 * into {@link SITREP_STREAM_BUDGET} would have cost nothing to write and made
 * both numbers meaningless: that one is sized against a ~1 Hz state stream with
 * ~150/sec of stated headroom, and media traffic would eat the headroom that
 * was measured for a reconnect storm while making the combined rate describe
 * neither population. Two lanes, two counters, two numbers that each still
 * answer a question.
 *
 * **Threshold, derived the same way the mod side's twin is.** The shape the
 * lane exists for is batched media: push-to-talk audio on the 20 ms Opus grid
 * batched to 200 ms is 5 frames/sec per talker, and the worst case anyone has
 * argued for is three talkers heard at once, so 15/sec. 250 is well clear of
 * that and deliberately the same number as `RADIO_CHUNK_BUDGET` next door
 * (`packages/app/src/commcast/radio/wire.ts`) so a reader comparing the PeerJS
 * radio path against this one is comparing like with like.
 *
 * What it actually catches is a producer that forgot to batch: unbatched, those
 * same three talkers are 150 frames/sec, still under this cap but ten times
 * where they should be, which is why {@link SITREP_BINARY_BYTES_BUDGET} is
 * counted alongside it rather than instead of it.
 */
const SITREP_BINARY_FRAME_BUDGET = new PerfBudget({
  name: "Telemetry binary-lane frames/sec",
  threshold: 250,
  windowMs: 1000,
  unit: "frames",
});

/**
 * Payload bytes arriving on the binary lane, per second, summed across every
 * segment of every frame.
 *
 * A real byte count, unlike `StreamFrameInfo.byteLength` next door, which is a
 * UTF-16 string length. Sized identically to the shipped `RADIO_BYTES_BUDGET`
 * and for its stated reason: loose enough to survive a codec that overshoots
 * its bitrate hint (firefox does, measured at 4338 B/s against a 24 kbit hint),
 * tight enough that raw PCM cannot hide behind it, since int16 at 16 kHz is
 * 32 kB/s and trips this inside a second.
 *
 * The pair is what makes the frame budget diagnostic. Bytes high with frames
 * low is a producer sending more than it should; frames high with bytes low is
 * a producer that is not batching. Either alone reads as ambiguous load.
 */
const SITREP_BINARY_BYTES_BUDGET = new PerfBudget({
  name: "Telemetry binary-lane bytes/sec",
  threshold: 40_000,
  windowMs: 1000,
  unit: "bytes",
});

function hasGameRestartSignal(
  transport: Transport | null,
): transport is Transport & {
  onGameRestart(listener: () => void): () => void;
} {
  return (
    transport !== null &&
    typeof (transport as { onGameRestart?: unknown }).onGameRestart ===
      "function"
  );
}

export interface SitrepTelemetryProviderProps {
  children: ReactNode;
  /**
   * The stream is on by default, the mod is the app's only telemetry
   * source since the legacy `DataSource` was deleted.
   * This only exists as a test/embedding seam (e.g. asserting the
   * "disabled" fallback still renders `children` untouched); nothing in the
   * app itself passes `false`.
   */
  enabled?: boolean;
  /**
   * Overrides the runtime host (Connection tab config, `KSP_HOST` seed,
   * or `VITE_SITREP_HOST`/`localhost` build default: see `sitrepRuntime.ts`).
   * Tests pass this directly; production code leaves it unset so panel
   * edits take effect live.
   */
  host?: string;
  /** Overrides the runtime port the same way `host` does. */
  port?: number;
  /**
   * Inject the transport instead of building a `WebSocketTransport` from
   * host/port: for tests that drive the mount with a scriptable `Transport`
   * (e.g. `StubTransport`), or for future alternate transports. When omitted,
   * a live `WebSocketTransport` to the mod host/port is built.
   */
  transport?: Transport;
  /**
   * Names this screen's list of commands still waiting on the mod, kept in
   * local storage so a reload of this screen can claim their answers. Omitted
   * for a screen with nothing to claim, which then claims only after a
   * reconnect that keeps the page.
   */
  screenKey?: string;
}

/**
 * Mounts a live `<TelemetryProvider>` fed by a `WebSocketTransport` to the mod
 * server: on by default. The legacy `DataSource` is deleted, so this is the
 * app's only telemetry source; there is no dev flag gating it and no fallback
 * to fall back to.
 *
 * Host/port are runtime-configurable, not just build-time env vars: they
 * come from `sitrepRuntime.ts`, which layers a saved Connection tab
 * config (see `../dataSources/sitrep.ts`) over a `KSP_HOST` bundle seed
 * (`../dataSources/seedKspHost.ts`) over `VITE_SITREP_HOST`/`_PORT` build
 * defaults. Editing the panel's Host/Port fields reconnects the live
 * transport immediately: no rebuild, no restart.
 *
 * Every `useTelemetry` read below it comes off this stream. Mounted on both
 * screens: the main screen builds its own
 * `WebSocketTransport` here (the default, unset-`transport` path below);
 * the station screen injects a `PeerTransport`
 * (`packages/app/src/telemetry/PeerTransport.ts`) fed by `SitrepPeerRelay`'s
 * forwarded frames instead: see `StationScreen.tsx`.
 */
export function SitrepTelemetryProvider({
  children,
  enabled = true,
  host,
  port,
  transport: injectedTransport,
  screenKey,
}: SitrepTelemetryProviderProps) {
  const liveHostConfig = useSyncExternalStore(
    subscribeSitrepHostConfig,
    getSitrepHostConfig,
    getSitrepHostConfig,
  );
  const reconnectNonce = useSyncExternalStore(
    subscribeSitrepReconnectNonce,
    getSitrepReconnectNonce,
    getSitrepReconnectNonce,
  );
  const resolvedHost = host ?? liveHostConfig.host;
  const resolvedPort = port ?? liveHostConfig.port;

  // The transport opens its WebSocket in its constructor, a side effect: and
  // the client/transport are disposable resources. Building them in `useEffect`
  // (not `useMemo`) ties their lifecycle to the effect: StrictMode's
  // mount→unmount→remount disposes the first socket in the cleanup and builds a
  // FRESH one on re-setup, instead of leaving the memo pinned to a disposed
  // transport (which silently strands the whole live stream, the socket never
  // reconnects and no frame ever arrives).
  const [transport, setTransport] = useState<Transport | null>(null);
  const [client, setClient] = useState<TelemetryClient | null>(null);
  /*
   * Bumped when the mod reports a run it had not reported before (`Hello.bootId`
   * differs). A restarted mod counts its timeline epoch from zero, and a store
   * holding a higher epoch refuses every frame of the new game as a straggler,
   * so nothing remembered of the old run can be kept. A reconnect to the SAME
   * run keeps the client and its store: the transport sets the connection's
   * subscriptions and vantage up again, and the readings held stay held.
   */
  const [generation, setGeneration] = useState(0);
  // The mod refused the vantage on this connection as no active command centre: see `VantageRestore`.
  const [vantageRefused, setVantageRefused] = useState(false);
  const clearVantageRefused = useCallback(() => setVantageRefused(false), []);

  // biome-ignore lint/correctness/useExhaustiveDependencies: reconnectNonce has no direct use in the body, bumping it (the panel's Reconnect action, when no transport is mounted) must force this effect to tear down and rebuild even when host/port are unchanged.
  useEffect(() => {
    if (!enabled) {
      setTransport(null);
      reportSitrepTransportStatus("disconnected");
      return;
    }
    // An injected transport is the caller's to dispose (tests own its lifecycle); a WebSocketTransport we build here is ours.
    const ownsTransport = injectedTransport === undefined;
    const ownedTransport = ownsTransport
      ? new WebSocketTransport({
          host: resolvedHost,
          port: resolvedPort,
          onStreamFrame: () => SITREP_STREAM_BUDGET.record(),
          onBinaryFrame: (info) => {
            SITREP_BINARY_FRAME_BUDGET.record();
            SITREP_BINARY_BYTES_BUDGET.record(info.byteLength);
          },
        })
      : undefined;
    /*
     * Mirror the status of the transport this screen reads through, owned or
     * injected: a pilot or station has no socket of its own to the game, so
     * its stream is the link to the host, and that is what every instrument
     * guard and the offline banner must report.
     */
    const traceStatus = streamStatusTracer(logger.tag("sitrep"));
    const statusSource = ownedTransport ?? injectedTransport;
    const unsubStatus = statusSource?.onStatusChange((status) => {
      reportSitrepTransportStatus(status);
      traceStatus(status);
      if (status === "connected") {
        setVantageRefused(false);
        if (ownedTransport) pageCounter().event("game-connected");
      }
    });
    if (statusSource) {
      reportSitrepTransportStatus(statusSource.status);
      traceStatus(statusSource.status);
    }
    setSitrepRetryHandler(
      ownedTransport ? () => ownedTransport.retryNow() : null,
    );
    logger.tag("sitrep").info("live stream transport mounted", {
      host: resolvedHost,
      port: resolvedPort,
      injected: injectedTransport !== undefined,
    });
    setTransport(injectedTransport ?? ownedTransport ?? null);
    return () => {
      unsubStatus?.();
      setSitrepRetryHandler(null);
      ownedTransport?.dispose();
      setTransport(null);
    };
  }, [enabled, resolvedHost, resolvedPort, injectedTransport, reconnectNonce]);

  useEffect(() => {
    if (!transport) return;
    let bootId: string | undefined;
    const off = transport.onMessage((message) => {
      // A refused command carries its request's id and says nothing about the centre this screen reads from.
      if (
        message.type === "error" &&
        message.code === FaultCode.UnknownVantage &&
        !message.requestId
      ) {
        setVantageRefused(true);
      }
      if (message.type === "hello") {
        reportSitrepHello({
          modVersion: message.modVersion,
          contractMajor: message.contractMajor,
          contractMinor: message.contractMinor,
          bootId: message.bootId,
        });
        const rebooted = bootId !== undefined && bootId !== message.bootId;
        bootId = message.bootId;
        traceHello(logger.tag("sitrep"), {
          modVersion: message.modVersion,
          contractMajor: message.contractMajor,
          contractMinor: message.contractMinor,
          rebooted,
        });
        if (rebooted) setGeneration((g) => g + 1);
      }
    });
    return () => {
      off();
      reportSitrepHello(undefined);
    };
  }, [transport]);

  // A transport the host drives (a station's or a relayed pilot's) never drops when the game restarts, so the host says so and the store is rebuilt on its word.
  useEffect(() => {
    if (!hasGameRestartSignal(transport)) return;
    return transport.onGameRestart(() => setGeneration((g) => g + 1));
  }, [transport]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: generation has no direct use in the body, bumping it on a reconnect must rebuild the client (and with it the store) over the same transport.
  useEffect(() => {
    if (!transport) {
      setClient(null);
      return;
    }
    const telemetryClient = new TelemetryClient(transport, undefined, {
      outstanding: screenKey
        ? localStorageOutstandingCommands(screenKey)
        : undefined,
    });
    const chosen = getChosenSitrepVantage();
    if (chosen !== undefined) telemetryClient.setVantage(chosen);
    const unsubVantage = telemetryClient.onSelectedVantageChange(() => {
      setChosenSitrepVantage(telemetryClient.selectedVantage);
    });
    setClient(telemetryClient);
    return () => {
      unsubVantage();
      telemetryClient.dispose();
      setClient(null);
    };
  }, [transport, generation, screenKey]);

  /*
   * With the stream on, nothing below mounts until the client exists. Drawn
   * first without a provider, the children would be wrapped in one the moment
   * the client arrived, which moves them in the tree and remounts every widget
   * on the screen once per page load.
   */
  if (!client) return enabled ? null : <>{children}</>;

  return (
    <TelemetryProvider client={client}>
      {/* Inside the provider, so it can read the stream; before the children,
          so the calendar is adopted before anything formats a duration with
          it. Renders nothing. */}
      <KspCalendarObserver />
      <PlanningPredictionFeeder />
      <StreamSummaryLog />
      <VantageRestore refused={vantageRefused} onRetry={clearVantageRefused} />
      <VantageRefusedContext.Provider value={vantageRefused}>
        {children}
      </VantageRefusedContext.Provider>
    </TelemetryProvider>
  );
}
