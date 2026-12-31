import {
  FlightPlanUpkeep,
  ManeuverTriggerProvider,
  WarpIntentProvider,
} from "@ksp-gonogo/components";
import {
  type GameScene,
  getDataSources,
  type Screen,
  ScreenProvider,
  useGameContext,
} from "@ksp-gonogo/core";
import {
  AutoRecordController,
  CoverageMaskCacheProvider,
  FlightsFab,
} from "@ksp-gonogo/data";
import {
  InputDispatcher,
  SerialDeviceProvider,
  SerialDeviceService,
  SerialPortRecoveryWatcher,
} from "@ksp-gonogo/serial";
import type { Transport } from "@ksp-gonogo/sitrep-client";
import { RootProviders } from "@ksp-gonogo/sitrep-sdk";
import {
  BannerStack,
  FabClusterProvider,
  FabClusterToggle,
} from "@ksp-gonogo/ui";
import type { ReactNode } from "react";
import { useEffect, useMemo, useState } from "react";
import styled from "styled-components";
import {
  AlarmBanner,
  AlarmClientService,
  AlarmHostProvider,
  AlarmsCancelledPill,
  AlarmsFab,
  AlarmsLauncherBridge,
  AlarmsModal,
  FiredAlarmPills,
  NO_ALARM_SERVICE,
  PlanAlarmSync,
  SafetyMarginPill,
  UnscheduledWarpPill,
  useAlarmHost,
} from "../alarms";
import type { AlarmSnapshot } from "../alarms/types";
import { AnalyticsConsentHost } from "../analytics/AnalyticsConsentHost";
import { analyticsConsentService } from "../analytics/AnalyticsConsentService";
import { ModLogForwarder } from "../analytics/ModLogForwarder";
import { CommcastLink } from "../commcast/CommcastLink";
import type { CommcastLog } from "../commcast/CommcastLog";
import { CommcastLogProvider } from "../commcast/CommcastLogContext";
import { createCommcastLog } from "../commcast/createCommcastLog";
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
import { ModVersionBanner } from "../components/ModVersionBanner";
import { PlanFlightButton } from "../components/PlanFlightButton";
import { QuickloadBanner } from "../components/QuickloadBanner";
import { SceneChangeBanner } from "../components/SceneChangeBanner";
import { SignalLossIndicator } from "../components/SignalLossIndicator";
import { StationBuildMismatchNotice } from "../components/StationBuildMismatchNotice";
import { SustainedFailureBanner } from "../components/SustainedFailureBanner";
import { UpdateBanner } from "../components/UpdateBanner";
import { FirstRunSetupHost } from "../firstRun/FirstRunSetupHost";
import { followFlightPlans } from "../flightPlans/link";
import {
  GoNoGoHostProvider,
  MainPollHeader,
  PollSettingsControl,
  StageCountdownBridge,
  StationPollControl,
  voteInputSource,
} from "../goNoGo";
import {
  HostingProvider,
  PlainStationFeed,
  useHostingHosts,
} from "../hosting/HostingProvider";
import type { HostJobs } from "../hosting/HostJobs";
import { useHostRole } from "../hosting/HostRoleContext";
import { followHostPlanning } from "../hosting/planningShare";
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
  useMissionProfilesService,
  useProfileDashboard,
} from "../missionProfiles";
import { ProfileMode } from "../missionProfiles/ProfileMode";
import { ModeHost } from "../modes/ModeHost";
import { ModeShortcuts } from "../modes/ModeShortcuts";
import {
  hostPlannerLink,
  PlannerLinkProvider,
  stationPlannerLink,
} from "../modes/planners";
import { NotesHostProvider } from "../notes/NotesHostContext";
import { useHostCentre } from "../peer/HostCommandCentreAnnouncer";
import type { PeerClientService } from "../peer/PeerClientService";
import { peerHostService } from "../peer/PeerHostService";
import { StationInfoBroadcaster } from "../peer/StationInfoBroadcaster";
import { PushedDashboardOverlay } from "../pushToMain/PushedDashboardOverlay";
import { PushHostProvider } from "../pushToMain/PushHostContext";
import { syncAutoPortForward } from "../relay/autoPortForward";
import {
  ConsoleSettingsFromHost,
  SettingsFab,
  SettingsProvider,
  SettingsService,
  useJoinedGame,
  useMissionHistorySettings,
} from "../settings";
import { HelpButton } from "../settings/HelpButton";
import { initSoundSettings } from "../sound";
import { StationApprovalPrompt } from "../stationApproval/StationApprovalPrompt";
import { ScopedStationIdentity, StationNameEditor } from "../stationIdentity";
import { AugmentAvailabilityFeeder } from "../telemetry/AugmentAvailabilityFeeder";
import { syncDataRate } from "../telemetry/dataRate";
import { PilotVantage } from "../telemetry/PilotVantage";
import { PlaytestTrace } from "../telemetry/PlaytestTraceLog";
import { SitrepTelemetryProvider } from "../telemetry/SitrepTelemetryProvider";
import { reportSitrepTransportStatus } from "../telemetry/sitrepRuntime";
import { TourHost } from "../tour/TourHost";
import { StationUplinkLoader } from "../uplinks/StationUplinkLoader";
import { UplinkBanners } from "../uplinks/UplinkBanners";
import { UplinkHealthLogger } from "../uplinks/UplinkHealthLogger";
import { UplinkHealthRetry } from "../uplinks/UplinkHealthRetry";
import { UplinkIntegrityBanner } from "../uplinks/UplinkIntegrityBanner";
import { UplinkLoadGate } from "../uplinks/UplinkLoadGate";
import { bootsWithoutDirectMod } from "./route";
import { SeatSwitch } from "./SeatSwitch";

const EMPTY_DASHBOARD: DashboardConfig = { items: [], layout: [] };

/**
 * What this device is called in the shared thread before anyone renames it.
 * A seat is a truthful thing to be called, and "Station ABCD" is the wrong
 * name for the operator running the mission from KSC.
 */
const DEFAULT_NAME_FOR: Record<Screen, string> = {
  main: "Mission Control",
  station: "Mission Control",
  pilot: "Pilot",
};

/**
 * Provides this screen's own Commcast log when the screen also routes the
 * mesh. A pilot page does not route anything: it joins as a peer, so it renders
 * its children with no provider and the widget builds its own log over the peer
 * link.
 *
 * The log is not a thread on anybody else's behalf. What it holds is what
 * reached this vantage, and the reason it is built here rather than in the
 * widget is that a message addressed here arrives whether or not the tile is on
 * the dashboard, and the relay has to keep running for the other stations.
 */
function CommcastLogProviderOrPassthrough({
  log,
  children,
}: {
  log: CommcastLog | null;
  children: ReactNode;
}) {
  if (!log) return <>{children}</>;
  return <CommcastLogProvider log={log}>{children}</CommcastLogProvider>;
}

/**
 * What a pilot sees when there is no craft to be aboard.
 *
 * Not an error, and not a blank page. The operator is in the VAB or the
 * tracking station and there is simply no vessel; a widget area that says so is
 * the honest answer, and the shared thread keeps working underneath because a
 * pilot sitting on the ground is still someone their crew can talk to.
 *
 * Suppressed until a game signal has arrived, the same way `RequiresGuard`
 * suppresses its overlay: on a refresh `scene` is `"Unknown"` until the first
 * frame, and announcing "no active vessel" across that window would be
 * asserting something no channel has said yet.
 */
function NoActiveVessel({
  hasGameSignal,
  scene,
}: {
  hasGameSignal: boolean;
  scene: GameScene;
}) {
  if (!hasGameSignal) return null;
  return (
    <NoActiveVessel__Body role="status" aria-live="polite">
      <strong>No active vessel</strong>
      <span>
        {scene === "Editor"
          ? "Editor scene: nothing is flying."
          : scene === "SpaceCenter"
            ? "At the space centre. Launch to take a seat."
            : scene === "TrackingStation"
              ? "Tracking station: switch to a vessel to fly it."
              : "Nothing is flying right now."}
      </span>
    </NoActiveVessel__Body>
  );
}

const NoActiveVessel__Body = styled.div`
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: var(--gap-related);
  padding: var(--inset-tile-message);
  color: var(--color-text-muted);
  font-size: var(--font-size-compact);
  text-align: center;
`;

/**
 * A screen with its own view of the game, at whichever seat the route puts it.
 *
 * `"main"` stands at a command centre; `"pilot"` is a human aboard the craft,
 * a different seat on the same kind of connection. Either can host the peer
 * mesh or have joined another screen that does. The two seats share this file
 * rather than forking it because the twenty-deep provider tower below is the
 * thing that would drift.
 */
export function MainScreen({
  screen = "main",
  transport,
  hosting,
  jobs,
  joinedVia,
  hostLink,
  settings,
  inviteCode,
}: {
  screen?: Screen;
  /** The game's code on a screen that joined by it, for its Invite button. */
  inviteCode?: string;
  /**
   * The client settings this screen reads and writes, when its parent already
   * holds them. A setup opened before the dashboard mounts keeps writing to
   * the same instance after it does, so the dashboard hears every change.
   */
  settings?: SettingsService;
  /** Whether this screen hosts the peer mesh. Absent, a mission-control screen does and a pilot's does not. */
  hosting?: boolean;
  /** The hosting screen's connection to the game for its own jobs, when it already holds one. */
  jobs?: HostJobs;
  /**
   * The peer link of a local screen that has joined another host, over which
   * it tells the host who it is and where it stands.
   */
  joinedVia?: PeerClientService;
  /**
   * The peer link to the host whose alarms and notes this screen reads, when it
   * joins one. Defaults to `joinedVia`.
   */
  hostLink?: PeerClientService;
  /**
   * The telemetry transport to observe through, instead of the direct
   * `ws://` socket this screen otherwise builds.
   *
   * A pilot that cannot reach the mod directly (a secure origin cannot open an
   * insecure socket, which is every hosted build) is fed through the peer link
   * it already holds instead, and the host serves it from a session at its own
   * vantage. Omitted everywhere else, which is the LAN case and stays a direct
   * session of its own.
   */
  transport?: Transport;
} = {}) {
  useEffect(() => {
    document.title = screen === "pilot" ? "gonogo - Pilot" : "gonogo - Main";
  }, [screen]);
  /*
   * Whether this screen builds the peer mesh and its canonical thread. A local
   * screen (`LocalScreen`) says so itself: it hosts when the mod grants it the
   * role, and otherwise joins the holder. A screen with no say defaults by
   * seat: mission control hosts, and a pilot page joins the mesh as a client
   * over `PilotScreen`'s link, so the canonical thread is somebody else's.
   */
  const hostsThePeerMesh = hosting ?? screen !== "pilot";
  return (
    <HostingProvider
      ownsMesh={hostsThePeerMesh}
      seat={screen === "pilot" ? "pilot" : "main"}
      jobs={jobs}
    >
      <MainScreenDisplay
        screen={screen}
        transport={transport}
        hostsThePeerMesh={hostsThePeerMesh}
        joinedVia={joinedVia}
        hostLink={hostLink ?? joinedVia}
        settings={settings}
        inviteCode={inviteCode}
      />
    </HostingProvider>
  );
}

/**
 * The screen's own display: a local reader at whatever seat the screen sits at,
 * and the dashboard drawn from it. The host services and the jobs connection it
 * sends commands through come from the hosting piece above.
 */
function MainScreenDisplay({
  screen,
  transport,
  hostsThePeerMesh,
  joinedVia,
  hostLink,
  settings,
  inviteCode,
}: {
  screen: Screen;
  transport?: Transport;
  hostsThePeerMesh: boolean;
  joinedVia?: PeerClientService;
  hostLink?: PeerClientService;
  settings?: SettingsService;
  inviteCode?: string;
}) {
  const hosts = useHostingHosts();
  const joined = useJoinedGame();
  const loadsThroughHost = screen === "pilot" && bootsWithoutDirectMod();
  const [alarmClient] = useState(() =>
    hostLink ? new AlarmClientService(hostLink) : null,
  );
  /* A pilot's warp is judged at the pilot's seat: mission control neither asked for it nor sees it yet. */
  useEffect(
    () => (screen === "pilot" ? alarmClient?.watchOwnWarp() : undefined),
    [screen, alarmClient],
  );
  const [serialService] = useState(
    () => new SerialDeviceService({ screenKey: screen }),
  );
  const [settingsService] = useState(() => settings ?? new SettingsService());
  const [missionProfiles] = useState(() => new MissionProfilesService(screen));
  const [commcastLog] = useState(() =>
    hostsThePeerMesh ? createCommcastLog() : null,
  );
  // Prime the module-scoped sound flag from the persisted setting and keep
  // it in sync. MAIN-ONLY: StationScreen never calls this, so station
  // tones stay structurally impossible. Default ON.
  useEffect(() => initSoundSettings(settingsService), [settingsService]);
  useEffect(() => syncDataRate(settingsService), [settingsService]);
  useEffect(
    () => (hostsThePeerMesh ? syncAutoPortForward(settingsService) : undefined),
    [hostsThePeerMesh, settingsService],
  );

  useEffect(() => {
    // Auto-reopen previously-authorised serial ports on load. Silent no-op
    // on browsers without Web Serial, or when there are no saved devices.
    // Also re-attach the navigator.serial hot-plug listeners: destroy()
    // detaches them, so a StrictMode cleanup→setup cycle would otherwise
    // leave hot-plug silently dead for the rest of the page lifetime.
    serialService.attachNavigatorListeners();
    void serialService.autoReconnect();
    return () => {
      // Detach navigator.serial listeners + tear down transports when the
      // screen unmounts (e.g. route change). Without this the next screen's
      // service would race with the old one to adopt hot-plug events.
      void serialService.destroy();
    };
  }, [serialService]);

  /*
   * A screen fed through a peer link opens no socket to the game, so the
   * Telemetry stream row reports that link's state. Left alone it keeps its
   * default "disconnected" and raises an offline banner over live readouts.
   */
  useEffect(() => {
    if (!transport) return;
    reportSitrepTransportStatus(transport.status);
    return transport.onStatusChange(reportSitrepTransportStatus);
  }, [transport]);

  useEffect(() => {
    const sources = getDataSources();
    sources.forEach((s) => {
      // A source that can't connect settles its own status + schedules its own
      // reconnect; swallow the rejection here so it doesn't surface as an
      // unhandled promise rejection. (An Uplink that connects itself rather
      // than registering a DataSource does so from its own root provider.)
      void s.connect().catch(() => {});
    });
    return () => {
      sources.forEach((s) => {
        s.disconnect();
      });
    };
  }, []);

  /*
   * A screen joined to a host shows the host's plans, and one at mission
   * control may change them; the pilot seat only shows them. The screen that
   * hosts keeps its own.
   */
  const joinedHost = hosts?.alarmHost ? undefined : (hostLink ?? joinedVia);
  const writesPlans = screen !== "pilot";
  useEffect(
    () =>
      joinedHost
        ? followFlightPlans(joinedHost, { writable: writesPlans })
        : undefined,
    [joinedHost, writesPlans],
  );
  /* The prediction is the host's too, so a joined screen flies none of its own. */
  useEffect(
    () => (joinedHost ? followHostPlanning(joinedHost) : undefined),
    [joinedHost],
  );

  if (!hosts) return null;
  const { goNoGoHost, pushHost, notesHost, maneuverTriggerHost } = hosts;
  const alarmHost = hosts.alarmHost ?? alarmClient ?? NO_ALARM_SERVICE;

  return (
    <SitrepTelemetryProvider transport={transport} screenKey={screen}>
      <PlainStationFeed
        ownsMesh={hostsThePeerMesh}
        seat={screen === "pilot" ? "pilot" : "main"}
      />
      <CommcastLink log={commcastLog} />
      <AugmentAvailabilityFeeder />
      {screen === "main" && hostsThePeerMesh && <PlaytestTrace />}
      {/* Every screen that loads its Uplinks itself, a pilot host included, picks up a roster that arrives after startup; the host's Uplink list waits on it. */}
      {!loadsThroughHost && <UplinkHealthRetry />}
      {/*
       * A pilot is aboard, so their session observes from the craft rather
       * than from KSC. Only this seat: `selectedVantageId` is client-wide, and
       * the main screen's own picker owns it there.
       */}
      {screen === "pilot" && <PilotVantage />}
      <ScreenProvider value={screen}>
        <SettingsProvider service={settingsService}>
          {screen === "main" && hostsThePeerMesh && (
            <>
              <AnalyticsConsentHost
                service={analyticsConsentService}
                peerHost={peerHostService}
              />
              <ModLogForwarder />
            </>
          )}
          {/* The setup is for a screen that reads the game itself; one that joined by code has nothing to set up. */}
          {!joined && <FirstRunSetupHost />}
          <ConsoleSettingsFromHost service={settingsService} />
          {/* Outside the mode's layer, so it records the live stream and never a replay of itself. */}
          <AutoRecordControllerWithMissionHistory />
          <AlarmHostProvider service={alarmHost}>
            {/*
             * So a deliberate press on this screen's own warp control does
             * not trip this screen's own unscheduled-warp banner. Scoped to
             * THIS service on purpose: a pilot and a command centre each run
             * their own observer, and the ground is meant to see a warp it
             * did not ask for.
             */}
            <WarpIntentProvider announce={() => alarmHost.announceWarpIntent()}>
              <OptionalNotesHost service={notesHost}>
                <ScopedStationIdentity
                  defaultName={DEFAULT_NAME_FOR[screen]}
                  seat={screen === "pilot" ? "pilot" : "mission-control"}
                >
                  {joinedVia && (
                    <JoinedScreenInfo client={joinedVia} screen={screen} />
                  )}
                  <CommcastLogProviderOrPassthrough log={commcastLog}>
                    <ManeuverTriggerProvider service={maneuverTriggerHost}>
                      <HostUplinks
                        loadedHere={loadsThroughHost}
                        whileLoading={
                          <SerialDeviceProvider service={serialService}>
                            <LoadingMenu inviteCode={inviteCode} />
                          </SerialDeviceProvider>
                        }
                      >
                        <RootProviders screen={screen}>
                          <MissionProfilesProvider service={missionProfiles}>
                            <GoNoGoHostProvider service={goNoGoHost}>
                              <StageCountdownBridge />
                              <PlanAlarmSync service={alarmHost} />
                              {/* Only the screen that holds the plans changes them by itself. */}
                              {hosts.alarmHost && <FlightPlanUpkeep />}
                              <PushHostProvider service={pushHost}>
                                <CoverageMaskCacheProvider>
                                  <SerialDeviceProvider service={serialService}>
                                    <UplinkLoadGate host={peerHostService}>
                                      <MainDashboard
                                        screen={screen}
                                        hosting={hostsThePeerMesh}
                                        joinedHost={joinedHost}
                                        serialService={serialService}
                                        inviteCode={inviteCode}
                                      />
                                    </UplinkLoadGate>
                                  </SerialDeviceProvider>
                                </CoverageMaskCacheProvider>
                              </PushHostProvider>
                            </GoNoGoHostProvider>
                          </MissionProfilesProvider>
                        </RootProviders>
                      </HostUplinks>
                    </ManeuverTriggerProvider>
                  </CommcastLogProviderOrPassthrough>
                </ScopedStationIdentity>
              </OptionalNotesHost>
            </WarpIntentProvider>
          </AlarmHostProvider>
        </SettingsProvider>
      </ScreenProvider>
    </SitrepTelemetryProvider>
  );
}

/*
 * A screen that boots with no direct line to the mod loads its Uplinks through
 * the host after it connects, the way a station does; every other screen
 * loaded them before it rendered.
 *
 * It has to sit above `RootProviders`. A loaded client that registers a root
 * provider changes that set, which remounts everything below it, and a loader
 * remounted there loads every Uplink again, which registers the provider again.
 */
function HostUplinks({
  loadedHere,
  whileLoading,
  children,
}: {
  loadedHere: boolean;
  whileLoading: ReactNode;
  children: ReactNode;
}) {
  if (!loadedHere) return children;
  return (
    <StationUplinkLoader whileLoading={whileLoading}>
      {children}
    </StationUplinkLoader>
  );
}

/** The menu a screen keeps while its Uplinks load through the host, so Settings and Invite stay reachable. */
function LoadingMenu({ inviteCode }: { inviteCode?: string }) {
  return (
    <FabClusterProvider>
      <FabClusterToggle />
      <MainInviteFab code={inviteCode} />
      <FullscreenFab bottom={264} />
      <SettingsFab bottom={324} />
    </FabClusterProvider>
  );
}

/**
 * The scene-keyed dashboard and everything that edits it.
 *
 * Split out of `MainScreen` because the scene is a telemetry read, and
 * `MainScreen` renders the `SitrepTelemetryProvider` rather than sitting under
 * it: read there, the scene never left `"Unknown"`, so the screen stayed on
 * the base layout in every scene.
 */
function MainDashboard({
  screen,
  hosting,
  joinedHost,
  serialService,
  inviteCode,
}: {
  screen: Screen;
  hosting: boolean;
  /** The host this screen joined, which it tells when it plans so the host flies the prediction. */
  joinedHost?: PeerClientService;
  serialService: SerialDeviceService;
  inviteCode?: string;
}) {
  const { scene, inFlight, hasGameSignal } = useGameContext();
  const plannerLink = useMemo(
    () =>
      hosting
        ? hostPlannerLink(peerHostService)
        : joinedHost
          ? stationPlannerLink(joinedHost)
          : null,
    [hosting, joinedHost],
  );
  const joined = useJoinedGame();
  const profiles = useMissionProfilesService();
  const { dashboard, controller } = useProfileDashboard(
    profiles,
    EMPTY_DASHBOARD,
  );

  useEffect(() => {
    const dispatcher = new InputDispatcher({
      service: serialService,
      getItems: () => [...dashboard.getItems(), voteInputSource(screen)],
      ...profileInputOptions(profiles, controller, serialService),
    });
    return () => {
      dispatcher.dispose();
    };
  }, [serialService, dashboard.getItems, profiles, controller, screen]);

  return (
    <PlannerLinkProvider link={plannerLink}>
      <ProfileOverlayProvider dashboard={dashboard}>
        <DashboardShortcuts history={controller} />
        <MainAlarmsLauncherScope>
          <Layout as="main" aria-label="Mission control">
            <UplinkIntegrityBanner />
            <UplinkHealthLogger />
            {/* The hosting screen runs every mode in its host; a screen that joined runs only one it entered by itself. */}
            {hosting ? null : <ModeHost ownOnly />}
            {/* Round the header as well as the tiles, so in a replay the header names the recorded craft and its delay, as the tiles show them. */}
            <ModeFrame ownPlace={!hosting}>
              <MissionBanner
                centre={<PollCentre screen={screen} hosting={hosting} />}
                centreControls={
                  screen === "main" && hosting ? (
                    <PollSettingsControl />
                  ) : undefined
                }
                actions={
                  <>
                    <PlanFlightButton />
                    <SeatSwitch />
                    <LayoutHistoryControl dashboard={controller} />
                    <HelpButton />
                  </>
                }
              />
              <ClearOfPane>
                {screen === "pilot" && !inFlight ? (
                  <NoActiveVessel hasGameSignal={hasGameSignal} scene={scene} />
                ) : null}
                <ProfileDashboardProvider value={controller}>
                  <Dashboard
                    items={dashboard.items}
                    layout={dashboard.layout}
                    onLayoutChange={dashboard.handleLayoutChange}
                    updateItemConfig={dashboard.updateItemConfig}
                    updateItemMappings={dashboard.updateItemMappings}
                    updateItemMobileWidth={dashboard.updateItemMobileWidth}
                    updateItemMobileHeight={dashboard.updateItemMobileHeight}
                    removeItem={dashboard.removeItem}
                    moveItemUp={dashboard.moveItemUp}
                    moveItemDown={dashboard.moveItemDown}
                    lastAddedId={dashboard.lastAddedId}
                    clearLastAdded={dashboard.clearLastAdded}
                  />
                </ProfileDashboardProvider>
              </ClearOfPane>
            </ModeFrame>
            <TileRegion>
              <FabClusterProvider>
                <ComponentOverlay />
                <MainInviteFab code={inviteCode} />
                <FlightsFabWithMissionHistory />
                <SerialPortRecoveryWatcher />
                <FullscreenFab bottom={264} />
                <SettingsFab bottom={324} />
                <MissionProfilesFab bottom={384} dashboard={controller} />
                <MainAlarmsFab />
              </FabClusterProvider>
              <BannerStack>
                {/* BannerStack is row-reverse,
                                        first DOM child sits closest
                                        to the FAB. AlarmBanner stays
                                        adjacent; per-concern pills
                                        (safety margin, fired alarms,
                                        unscheduled warp) stack to its
                                        left as separate single-row
                                        pills. */}
                <AlarmBanner />
                <SafetyMarginPill />
                <FiredAlarmPills />
                <UnscheduledWarpPill />
                <AlarmsCancelledPill />
                <HeaderBadges />
                <SignalLossIndicator />
                <SustainedFailureBanner />
                <SceneChangeBanner />
                <QuickloadBanner />
                <FlightOutcomeBanner />
                <ContactLossBanner />
                <HomeFallbackNotice />
                <ModVersionBanner />
                <UpdateBanner />
                <UplinkBanners />
                {hosting && (
                  <>
                    <StationBuildMismatchNotice host={peerHostService} />
                    <StationApprovalPrompt host={peerHostService} />
                  </>
                )}
                <SceneSwitchPrompt dashboard={controller} />
                <ProfileMode />
                <ModeShortcuts />
                <ProfileSwitchBanner dashboard={controller} />
              </BannerStack>
            </TileRegion>
            <PushedDashboardOverlay />
            {screen === "main" && !joined ? (
              <TourHost
                screen={screen}
                hosting={hosting}
                widgets={dashboard.items.length > 0}
                layouts={controller.hasLayouts()}
                lastAddedId={dashboard.lastAddedId}
              />
            ) : null}
          </Layout>
        </MainAlarmsLauncherScope>
      </ProfileOverlayProvider>
    </PlannerLinkProvider>
  );
}

/**
 * The header's centre: the host's view of the GO/NO-GO poll, or on a
 * mission-control screen that joined another host, its own vote. A pilot has
 * no poll, so its centre is its name, as a station's is beside its vote.
 */
function PollCentre({ screen, hosting }: { screen: Screen; hosting: boolean }) {
  if (screen === "pilot") return <StationNameEditor bare />;
  return hosting ? <MainPollHeader /> : <StationPollControl />;
}

/**
 * The Invite button: on a screen that joined by code, for that code; on a
 * local screen, for the game its host role names.
 */
function MainInviteFab({ code }: { code?: string }) {
  const role = useHostRole();
  if (code) return <InviteFab code={code} />;
  return role ? <InviteFab /> : null;
}

/** Provides the notes the host keeps, or nothing on a screen that reads them from a host. */
function OptionalNotesHost({
  service,
  children,
}: {
  service: NonNullable<ReturnType<typeof useHostingHosts>>["notesHost"];
  children: ReactNode;
}) {
  if (!service) return <>{children}</>;
  return <NotesHostProvider service={service}>{children}</NotesHostProvider>;
}

/**
 * Tells the host who this joined local screen is and the centre it stands at,
 * which the host cannot see, since this screen reads the game over its own
 * connection.
 */
function JoinedScreenInfo({
  client,
  screen,
}: {
  client: PeerClientService;
  screen: Screen;
}) {
  const centre = useHostCentre();
  return (
    <StationInfoBroadcaster
      client={client}
      seat={screen === "pilot" ? "pilot" : "mission-control"}
      centre={screen === "pilot" ? undefined : centre}
    />
  );
}

/**
 * `FlightsFab` needs the resolved mission-history settings, but
 * `@ksp-gonogo/data` (where it lives) has no access to `@ksp-gonogo/app`'s
 * `SettingsService`: this tiny wrapper bridges the two, and must be
 * rendered inside `<SettingsProvider>` (unlike `MainScreen` itself, which
 * constructs the `SettingsService` instance but sits outside its own
 * provider's subtree).
 */
function FlightsFabWithMissionHistory() {
  const { missionHistoryEnabled, recordAllTopics } =
    useMissionHistorySettings();
  return (
    <FlightsFab
      missionHistoryEnabled={missionHistoryEnabled}
      recordAllTopics={recordAllTopics}
    />
  );
}

/**
 * Renders nothing, mounts `AutoRecordController`, the auto-record
 * lifecycle (see that component's own doc comment for the flight-boundary
 * approach), for the app's lifetime. Same settings-bridging need as
 * `FlightsFabWithMissionHistory` above: `@ksp-gonogo/data` has no access to
 * this app's `SettingsService`.
 *
 * Deliberately main-only by construction: this is only ever rendered from
 * `MainScreen`'s own JSX, never `StationScreen`'s: there is no separate
 * `isMain` gate to get wrong.
 */
function AutoRecordControllerWithMissionHistory() {
  const { scene } = useGameContext();
  const { missionHistoryEnabled, recordAllTopics, videoRecordingEnabled } =
    useMissionHistorySettings();
  return (
    <AutoRecordController
      missionHistoryEnabled={missionHistoryEnabled}
      recordAllTopics={recordAllTopics}
      videoRecordingEnabled={videoRecordingEnabled}
      scene={scene}
    />
  );
}

/**
 * Closure-based snapshot hook so the modal works without needing
 * AlarmHostContext in its ancestor tree: ModalProvider mounts portaled
 * modals above this point in the tree, so the context-reading variant
 * (useAlarmSnapshot) throws when called from inside the modal. Same shape
 * as the station-side equivalent in StationScreen.
 */
function useMainAlarmsBindings() {
  const host = useAlarmHost();
  const useSnapshot = useMemo(
    () => () => {
      // biome-ignore lint/correctness/useHookAtTopLevel: defining a hook
      const [snap, setSnap] = useState<AlarmSnapshot>(() => host.snapshot());
      // biome-ignore lint/correctness/useHookAtTopLevel: defining a hook
      useEffect(() => host.subscribe(setSnap), []);
      return snap;
    },
    [host],
  );
  return useMemo(
    () => ({
      useSnapshot,
      onAdd: (input: Parameters<typeof host.addAlarm>[0]) => {
        host.addAlarm(input);
      },
      onUpdate: (id: string, patch: Parameters<typeof host.updateAlarm>[1]) =>
        host.updateAlarm(id, patch),
      onDelete: (id: string) => host.deleteAlarm(id),
      onWarpTo: () => host.beginWarpTo(),
    }),
    [host, useSnapshot],
  );
}

/**
 * Mounts the AlarmsLauncherBridge so widgets (e.g. the ActionGroup bell)
 * can open the alarms modal pre-populated with `onFire`. Wraps the
 * dashboard subtree.
 */
function MainAlarmsLauncherScope({ children }: { children: ReactNode }) {
  const bindings = useMainAlarmsBindings();
  return <AlarmsLauncherBridge {...bindings}>{children}</AlarmsLauncherBridge>;
}

/**
 * Mounts the shared AlarmsFab backed by the main-screen AlarmHostService.
 * Lives here rather than in @ksp-gonogo/app/alarms so the FAB stays agnostic
 * between main (host) and station (peer client).
 */
function MainAlarmsFab() {
  const bindings = useMainAlarmsBindings();
  return (
    <AlarmsFab
      bottom={444}
      useSnapshot={bindings.useSnapshot}
      onAdd={bindings.onAdd}
      onUpdate={bindings.onUpdate}
      onDelete={bindings.onDelete}
      ModalComponent={AlarmsModal}
    />
  );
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
