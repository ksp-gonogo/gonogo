import {
  ManeuverTriggerProvider,
  WarpIntentProvider,
} from "@ksp-gonogo/components";
import { ScreenProvider } from "@ksp-gonogo/core";
import { CoverageMaskCacheProvider, FlightsFab } from "@ksp-gonogo/data";
import { debugPeer } from "@ksp-gonogo/logger";
import {
  InputDispatcher,
  SerialDeviceProvider,
  SerialDeviceService,
  SerialPortRecoveryWatcher,
} from "@ksp-gonogo/serial";
import { RootProviders } from "@ksp-gonogo/sitrep-sdk";
import {
  BannerStack,
  BannerStackScope,
  type ConnectProgress,
  FabClusterProvider,
  StationConnectView,
} from "@ksp-gonogo/ui";
import { useEffect, useMemo, useRef, useState } from "react";
import styled from "styled-components";
import {
  AlarmClientService,
  type AlarmSnapshot,
  AlarmsFab,
  AlarmsLauncherBridge,
  AlarmsModal,
  StationAlarmBanner,
} from "../alarms";
import { pageCounter } from "../analytics/pageCounts";
import { useFollowHostAnalytics } from "../analytics/useFollowHostAnalytics";
import { ComponentOverlay } from "../components/ComponentOverlay";
import type { DashboardConfig } from "../components/Dashboard";
import { Dashboard } from "../components/Dashboard";
import { DashboardShortcuts } from "../components/DashboardShortcuts";
import {
  ContactLossBanner,
  FlightOutcomeBanner,
} from "../components/FlightOutcomeBanner";
import { FullscreenFab } from "../components/FullscreenFab";
import { HeaderBadges } from "../components/HeaderBadges";
import { HomeFallbackNotice } from "../components/HomeFallbackNotice";
import { InviteFab } from "../components/InviteFab";
import { MissionBanner } from "../components/MissionBanner";
import { ModeFrame } from "../components/ModePane/ModeFrame";
import { ClearOfPane, TileRegion } from "../components/ModePane/TileRegion";
import { PlanFlightButton } from "../components/PlanFlightButton";
import { QuickloadBanner } from "../components/QuickloadBanner";
import { SceneChangeBanner } from "../components/SceneChangeBanner";
import { SignalLossIndicator } from "../components/SignalLossIndicator";
import { StationConnectionFab } from "../components/StationConnectionFab";
import { StationSupersededNotice } from "../components/StationSupersededNotice";
import { SustainedFailureBanner } from "../components/SustainedFailureBanner";
import { followFlightPlans } from "../flightPlans/link";
import { StationPollControl, voteInputSource } from "../goNoGo";
import { followHostPlanning } from "../hosting/planningShare";
import { downloadLogs } from "../logs/downloadLogs";
import { ManeuverTriggerClientService } from "../maneuverTriggers";
import {
  LayoutHistoryControl,
  MissionProfilesFab,
  MissionProfilesProvider,
  MissionProfilesService,
  ProfileDashboardProvider,
  ProfileOverlayProvider,
  ProfileSwitchBanner,
  profileInputOptions,
  SceneSwitchPrompt,
  useProfileDashboard,
} from "../missionProfiles";
import { ProfileMode } from "../missionProfiles/ProfileMode";
import { ModeHost } from "../modes/ModeHost";
import { ModeLayerProvider } from "../modes/ModeLayerProvider";
import { ModeShortcuts } from "../modes/ModeShortcuts";
import { PlannerLinkProvider, stationPlannerLink } from "../modes/planners";
import { HostDisconnectBanner } from "../peer/HostDisconnectBanner";
import { HostVersionBanner } from "../peer/HostVersionBanner";
import { onlyOnChange } from "../peer/onlyOnChange";
import { PeerClientProvider } from "../peer/PeerClientContext";
import type { ConnStatus } from "../peer/PeerClientService";
import { PeerClientService } from "../peer/PeerClientService";
import { registerHostSources } from "../peer/registerHostSources";
import { StationInfoBroadcaster } from "../peer/StationInfoBroadcaster";
import { getStationKey } from "../peer/stationPeerId";
import { PushClientProvider } from "../pushToMain/PushClientContext";
import {
  ConsoleSettingsFromHost,
  SettingsFab,
  SettingsProvider,
  SettingsService,
  useStationWakeLock,
} from "../settings";
import { HelpButton } from "../settings/HelpButton";
import { StationApprovalNotice } from "../stationApproval/StationApprovalNotice";
import { ScopedStationIdentity, StationNameEditor } from "../stationIdentity";
import { AugmentAvailabilityFeeder } from "../telemetry/AugmentAvailabilityFeeder";
import { PeerTransport } from "../telemetry/PeerTransport";
import { SitrepTelemetryProvider } from "../telemetry/SitrepTelemetryProvider";
import type { HostUplinkFailure } from "../uplinks/loadFailures";
import { StationUplinkLoader } from "../uplinks/StationUplinkLoader";
import { UplinkBanners } from "../uplinks/UplinkBanners";
import { UplinkIntegrityBanner } from "../uplinks/UplinkIntegrityBanner";
import { UplinkLoadFailureScreen } from "../uplinks/UplinkLoadFailureScreen";
import { useStationBrokers } from "../uplinks/useStationBrokers";
import { JoinWaiting } from "./JoinWaiting";
import { SeatSwitch, SeatSwitchProvider } from "./SeatSwitch";
import { joinPath, leaveGame, normaliseCode, setJoined } from "./seatChoice";

const DEFAULT_CONFIG: DashboardConfig = {
  items: [],
  layout: [],
};

/**
 * A station: a screen at mission control that joined the game under `code`
 * from the join page and reads everything through the host.
 */
export function StationScreen({ code }: { code: string }) {
  useEffect(() => {
    document.title = "gonogo - Station";
  }, []);
  const [connected, setConnected] = useState(false);
  const [connStatus, setConnStatus] = useState<ConnStatus>("idle");
  const [hostNotFound, setHostNotFound] = useState(false);
  const [brokerUnreachable, setBrokerUnreachable] = useState(false);
  const [brokerClosed, setBrokerClosed] = useState(false);
  const [hostChannelFailed, setHostChannelFailed] = useState(false);
  const [progress, setProgress] = useState<ConnectProgress>();
  const [hostInput, setHostInput] = useState(code);
  const [client] = useState(() => new PeerClientService());
  const plannerLink = useMemo(() => stationPlannerLink(client), [client]);
  const [approval, setApproval] = useState(() => client.getApproval());
  useEffect(() => {
    setApproval(client.getApproval());
    return client.onApprovalChange(setApproval);
  }, [client]);
  // Build the `PeerTransport` INSIDE an effect rather than as a stable
  // `useState` singleton. `PeerTransport` subscribes to `client.onSitrepFrame`
  // in its constructor, so its lifecycle must be tied to the effect that owns
  // its disposal: exactly the reasoning `SitrepTelemetryProvider` gives for
  // building its `WebSocketTransport` in `useEffect`.
  //
  // A `useState(singleton)` + `useEffect(() => () => singleton.dispose())`
  // shape breaks under StrictMode: `useState` preserves the SAME instance
  // across StrictMode's simulated unmount then remount, but the cleanup still
  // fires `dispose()`, tearing down the `onSitrepFrame` subscription, and setup
  // never re-subscribes. Every relayed frame is then delivered to a dead
  // transport and station widgets sit on "SYNCING" forever. Rebuilding in the
  // effect gives a fresh, re-subscribed instance on every remount, real or
  // simulated.
  const [peerTransport, setPeerTransport] = useState<PeerTransport | null>(
    null,
  );
  useEffect(() => {
    const transport = new PeerTransport(client);
    setPeerTransport(transport);
    return () => {
      transport.dispose();
      setPeerTransport(null);
    };
  }, [client]);
  // True once this station has reached "connected" at least once this
  // session. Lets the connect screen tell "host mid-reclaim after a restart"
  // (connected once already, so show "Host reconnecting...") apart from "wrong
  // code / host never up" (never connected, so "couldn't find that code"). On
  // the wire both look like the same `peer-unavailable`.
  const [everConnected, setEverConnected] = useState(false);
  const [serialService] = useState(
    () => new SerialDeviceService({ screenKey: "station" }),
  );
  const [settingsService] = useState(() => new SettingsService());
  const [missionProfiles] = useState(
    () => new MissionProfilesService("station"),
  );
  const { dashboard, controller } = useProfileDashboard(
    missionProfiles,
    DEFAULT_CONFIG,
  );
  const [alarmClient] = useState(() => new AlarmClientService(client));
  /* The plan on a station is the host's: changes go to it and come back. */
  useEffect(() => followFlightPlans(client, { writable: true }), [client]);
  /* The prediction is the host's: it flies it, and a change asked here goes to it. */
  useEffect(() => followHostPlanning(client), [client]);
  const [maneuverTriggerClient] = useState(
    () => new ManeuverTriggerClientService(client),
  );
  const [_alarmSnapshot, setAlarmSnapshot] = useState<AlarmSnapshot>(
    alarmClient.snapshot(),
  );
  useEffect(() => alarmClient.subscribe(setAlarmSnapshot), [alarmClient]);
  // Stable hook the AlarmsFab/Modal can call from inside its own render
  // tree to subscribe to live alarm snapshots. Capturing a snapshot at
  // open() time made the second alarm in a session anchor to a stale UT.
  const useStationAlarmSnapshot = useMemo(
    () => () => {
      // biome-ignore lint/correctness/useHookAtTopLevel: defining a hook
      const [snap, setSnap] = useState<AlarmSnapshot>(() =>
        alarmClient.snapshot(),
      );
      // biome-ignore lint/correctness/useHookAtTopLevel: defining a hook
      useEffect(() => alarmClient.subscribe(setSnap), []);
      return snap;
    },
    [alarmClient],
  );
  const unsubsRef = useRef<Array<() => void>>([]);
  const schemaHandledRef = useRef(false);

  useEffect(() => {
    const dispatcher = new InputDispatcher({
      service: serialService,
      getItems: () => [...dashboard.getItems(), voteInputSource("station")],
      ...profileInputOptions(missionProfiles, controller, serialService),
    });
    return () => {
      dispatcher.dispose();
    };
  }, [serialService, dashboard.getItems, missionProfiles, controller]);

  useEffect(() => {
    // Reopen the serial ports this origin is already authorised for, with no
    // user prompt, so a station refresh reconnects its hardware by itself. Also
    // re-attach the hot-plug listeners: destroy() detaches them, so a
    // StrictMode cleanup-then-setup cycle would otherwise silently kill
    // hot-plug for the rest of the page lifetime.
    serialService.attachNavigatorListeners();
    void serialService.autoReconnect();
    return () => {
      // Detach navigator.serial listeners + tear down transports on unmount.
      void serialService.destroy();
    };
  }, [serialService]);

  useFollowHostAnalytics(client);

  const [hostUplinkFailures, setHostUplinkFailures] = useState<
    HostUplinkFailure[]
  >([]);
  useEffect(
    () => client.onHostUplinkFailuresChange(setHostUplinkFailures),
    [client],
  );

  useStationBrokers(client);

  function attemptConnect(hostId: string) {
    const trimmed = normaliseCode(hostId);
    if (!trimmed) return;
    /* Another code is another game, chosen on its own join page. */
    if (trimmed !== code) {
      setJoined(null);
      globalThis.location.assign(joinPath(trimmed));
      return;
    }
    setHostInput(trimmed);

    debugPeer("StationScreen attemptConnect", {
      host: trimmed,
      listenerCountsBefore: client._listenerCounts(),
    });

    // Drain any prior listeners before (re)registering: otherwise listener Sets on the client grow on every retry / StrictMode cycle.
    unsubsRef.current.forEach((u) => {
      u();
    });
    unsubsRef.current = [];
    schemaHandledRef.current = false;

    // The client repeats both reports on every retry while the host stays away.
    const showNotFound = onlyOnChange(setHostNotFound);
    const showConnStatus = onlyOnChange(setConnStatus);
    showNotFound(false);
    unsubsRef.current.push(
      client.onConnectionStatus((s) => {
        showConnStatus(s);
        // A live connection clears the "not found" badge, the most recent attempt for this host succeeded.
        if (s === "connected") {
          showNotFound(false);
          setEverConnected(true);
          pageCounter().event("station-joined");
        }
      }),
    );
    unsubsRef.current.push(client.onConnectProgress(setProgress));
    unsubsRef.current.push(
      client.onHostUnavailable(() => {
        showNotFound(true);
      }),
    );
    unsubsRef.current.push(
      client.onBrokerReachable((reachable) => {
        setBrokerUnreachable(!reachable);
      }),
    );
    unsubsRef.current.push(client.onBrokerClosed(setBrokerClosed));
    unsubsRef.current.push(client.onHostChannelFailed(setHostChannelFailed));
    // The host's broker peer id is derived from the share code
    // (`gonogo-host-<code>`) and never changes for a given code, so a refresh
    // re-derives the same target.

    unsubsRef.current.push(
      client.onSchema((sources) => {
        if (schemaHandledRef.current) return;
        schemaHandledRef.current = true;
        registerHostSources(sources, client);

        setConnected(true);
      }),
    );
    client.connect(trimmed);
  }

  // biome-ignore lint/correctness/useExhaustiveDependencies: mount-only, attemptConnect and client are captured once at mount; re-running would cause reconnect loops
  useEffect(() => {
    attemptConnect(code);
    return () => {
      unsubsRef.current.forEach((u) => {
        u();
      });
      unsubsRef.current = [];
      client.disconnect();
    };
  }, []);

  /* The host sends a station nothing, the schema included, until it is
     approved, so the dashboard below never mounts while it waits. The station
     still introduces itself, since its station-info is what raises it on the
     main screen. */
  const failed =
    hostNotFound || brokerUnreachable || brokerClosed || hostChannelFailed;
  const waitingPhase =
    approval === "refused"
      ? "refused"
      : connStatus === "connected" && approval === "pending"
        ? "pending"
        : !everConnected && !failed && connStatus !== "disconnected"
          ? "reaching"
          : null;
  if (!connected && waitingPhase) {
    return (
      <ScreenProvider value="station">
        <ScopedStationIdentity>
          <StationInfoBroadcaster client={client} seat="mission-control" />
          <StationSupersededNotice client={client} />
          <JoinWaiting
            code={code}
            phase={waitingPhase}
            onAskAgain={() => client.askAgain()}
          />
        </ScopedStationIdentity>
      </ScreenProvider>
    );
  }

  if (!connected) {
    return (
      <ScreenProvider value="station">
        <SettingsProvider service={settingsService}>
          <MissionProfilesProvider service={missionProfiles}>
            <ScopedStationIdentity>
              <StationInfoBroadcaster client={client} seat="mission-control" />
              <StationSupersededNotice client={client} />
              <StationApprovalNotice client={client} />
              <StationConnectView
                hostInput={hostInput}
                connStatus={connStatus}
                hostNotFound={hostNotFound}
                brokerUnreachable={brokerUnreachable}
                brokerClosed={brokerClosed}
                hostChannelFailed={hostChannelFailed}
                progress={progress}
                everConnected={everConnected}
                onHostInputChange={setHostInput}
                onConnect={attemptConnect}
                onDownloadLogs={downloadLogs}
                nameEditor={<StationNameEditor />}
              />
            </ScopedStationIdentity>
          </MissionProfilesProvider>
        </SettingsProvider>
      </ScreenProvider>
    );
  }

  // `peerTransport` is created by the mount effect above and is non-null for
  // every render once mounted; this guard is a transient-null safety (and the
  // type narrowing that lets us pass it as a non-null `transport` below).
  // Passing `null`/`undefined` here would make `SitrepTelemetryProvider` build
  // its OWN `WebSocketTransport` straight to the mod, exactly the direct
  // station→KSP connection the peer architecture forbids.
  if (!peerTransport) return null;

  if (hostUplinkFailures.length > 0) {
    return (
      <UplinkLoadFailureScreen
        audience="station"
        failures={hostUplinkFailures}
      />
    );
  }

  return (
    <ScreenProvider value="station">
      <SettingsProvider service={settingsService}>
        <MissionProfilesProvider service={missionProfiles}>
          <StationWakeLockBridge />
          <ScopedStationIdentity>
            <StationInfoBroadcaster client={client} seat="mission-control" />
            <BannerStackScope>
              <StationSupersededNotice client={client} />
              <StationApprovalNotice client={client} />
              <PeerClientProvider client={client}>
                <PlannerLinkProvider link={plannerLink}>
                  <WarpIntentProvider
                    announce={() => alarmClient.announceWarpIntent()}
                  >
                    <SitrepTelemetryProvider
                      flyLiveRun={false}
                      transport={peerTransport}
                      screenKey={`station-${getStationKey(undefined, "mission-control")}`}
                    >
                      <AugmentAvailabilityFeeder />
                      <ModeHost ownOnly />
                      <ConsoleSettingsFromHost service={settingsService} />
                      <ManeuverTriggerProvider service={maneuverTriggerClient}>
                        <PushClientProvider>
                          <CoverageMaskCacheProvider>
                            <SerialDeviceProvider service={serialService}>
                              <ProfileOverlayProvider dashboard={dashboard}>
                                <DashboardShortcuts history={controller} />
                                <AlarmsLauncherBridge
                                  useSnapshot={useStationAlarmSnapshot}
                                  onAdd={(input) => alarmClient.addAlarm(input)}
                                  onUpdate={(id, patch) =>
                                    alarmClient.updateAlarm(id, patch)
                                  }
                                  onDelete={(id) => alarmClient.deleteAlarm(id)}
                                  onWarpTo={() => alarmClient.beginWarpTo()}
                                >
                                  <Layout
                                    as="main"
                                    aria-label="Station dashboard"
                                  >
                                    <UplinkIntegrityBanner />
                                    {/* Round the header as well as the tiles, so in a replay the header names the recorded craft and its delay, as the tiles show them. */}
                                    <ModeLayerProvider>
                                      <MissionBanner
                                        centre={<StationPollControl />}
                                        actions={
                                          <>
                                            <PlanFlightButton />
                                            <SeatSwitchProvider
                                              seat="station"
                                              switchTo={() => {
                                                setJoined({
                                                  code,
                                                  seat: "pilot",
                                                });
                                                globalThis.location.assign(
                                                  joinPath(code),
                                                );
                                              }}
                                            >
                                              <SeatSwitch />
                                            </SeatSwitchProvider>
                                            <LayoutHistoryControl
                                              dashboard={controller}
                                            />
                                            <HelpButton />
                                          </>
                                        }
                                      />
                                      <StationUplinkLoader>
                                        <RootProviders screen="station">
                                          <ModeFrame ownPlace layered={false}>
                                            <ClearOfPane>
                                              <ProfileDashboardProvider
                                                value={controller}
                                              >
                                                <Dashboard
                                                  items={dashboard.items}
                                                  layout={dashboard.layout}
                                                  onLayoutChange={
                                                    dashboard.handleLayoutChange
                                                  }
                                                  updateItemConfig={
                                                    dashboard.updateItemConfig
                                                  }
                                                  updateItemMappings={
                                                    dashboard.updateItemMappings
                                                  }
                                                  updateItemMobileWidth={
                                                    dashboard.updateItemMobileWidth
                                                  }
                                                  updateItemMobileHeight={
                                                    dashboard.updateItemMobileHeight
                                                  }
                                                  removeItem={
                                                    dashboard.removeItem
                                                  }
                                                  moveItemUp={
                                                    dashboard.moveItemUp
                                                  }
                                                  moveItemDown={
                                                    dashboard.moveItemDown
                                                  }
                                                  lastAddedId={
                                                    dashboard.lastAddedId
                                                  }
                                                  clearLastAdded={
                                                    dashboard.clearLastAdded
                                                  }
                                                />
                                              </ProfileDashboardProvider>
                                            </ClearOfPane>
                                          </ModeFrame>
                                        </RootProviders>
                                      </StationUplinkLoader>
                                    </ModeLayerProvider>
                                    <TileRegion>
                                      <FabClusterProvider>
                                        <ComponentOverlay />
                                        <InviteFab code={code} />
                                        <FlightsFab />
                                        <SerialPortRecoveryWatcher />
                                        <StationConnectionFab
                                          bottom={204}
                                          hostId={hostInput || null}
                                          connStatus={connStatus}
                                          onChangeSeat={() => {
                                            setJoined(null);
                                            globalThis.location.assign(
                                              joinPath(code),
                                            );
                                          }}
                                          onLeave={leaveGame}
                                        />
                                        <FullscreenFab bottom={264} />
                                        <SettingsFab bottom={324} />
                                        <MissionProfilesFab
                                          bottom={384}
                                          dashboard={controller}
                                        />
                                        <AlarmsFab
                                          bottom={444}
                                          useSnapshot={useStationAlarmSnapshot}
                                          onAdd={(input) =>
                                            alarmClient.addAlarm(input)
                                          }
                                          onUpdate={(id, patch) =>
                                            alarmClient.updateAlarm(id, patch)
                                          }
                                          onDelete={(id) =>
                                            alarmClient.deleteAlarm(id)
                                          }
                                          ModalComponent={AlarmsModal}
                                        />
                                      </FabClusterProvider>
                                    </TileRegion>
                                    <BannerStack>
                                      <StationAlarmBanner
                                        useSnapshot={useStationAlarmSnapshot}
                                        onAcknowledge={(id) =>
                                          alarmClient.acknowledgeAlarm(id)
                                        }
                                      />
                                      <HostDisconnectBanner client={client} />
                                      <HeaderBadges />
                                      <SignalLossIndicator />
                                      <SustainedFailureBanner />
                                      <HostVersionBanner client={client} />
                                      <UplinkBanners />
                                      <SceneChangeBanner />
                                      <QuickloadBanner />
                                      <FlightOutcomeBanner />
                                      <ContactLossBanner />
                                      <HomeFallbackNotice />
                                      <SceneSwitchPrompt
                                        dashboard={controller}
                                      />
                                      <ProfileMode />
                                      <ModeShortcuts />
                                      <ProfileSwitchBanner
                                        dashboard={controller}
                                      />
                                    </BannerStack>
                                  </Layout>
                                </AlarmsLauncherBridge>
                              </ProfileOverlayProvider>
                            </SerialDeviceProvider>
                          </CoverageMaskCacheProvider>
                        </PushClientProvider>
                      </ManeuverTriggerProvider>
                    </SitrepTelemetryProvider>
                  </WarpIntentProvider>
                </PlannerLinkProvider>
              </PeerClientProvider>
            </BannerStackScope>
          </ScopedStationIdentity>
        </MissionProfilesProvider>
      </SettingsProvider>
    </ScreenProvider>
  );
}

/**
 * Mounted inside the SettingsProvider (and only under the connected branch)
 * so `useStationWakeLock` can resolve the setting via context. Exists as a
 * component rather than a top-level hook call because the provider that
 * supplies the context is defined inside this same screen.
 */
function StationWakeLockBridge() {
  useStationWakeLock(true);
  return null;
}

const Layout = styled.div`
  padding: var(--gutter-screen);
  padding-top: calc(var(--gap-mission-bar) + env(safe-area-inset-top, 0px));
  padding-bottom: calc(
    var(--gutter-screen) + var(--fab-size) + var(--fab-edge) +
      var(--mode-foot-height, 0px) + env(safe-area-inset-bottom, 0px)
  );
  padding-left: calc(
    var(--gutter-screen) + env(safe-area-inset-left, 0px)
  );
  padding-right: calc(var(--gutter-screen) + env(safe-area-inset-right, 0px));
  background: var(--color-surface-app);
  min-height: 100vh;
`;
