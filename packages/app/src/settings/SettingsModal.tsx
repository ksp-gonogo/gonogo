import {
  getSettingsTabsForScreen,
  useDataSources,
  useScreen,
  useTelemetry,
} from "@ksp-gonogo/core";
import {
  SerialDevicesMenu,
  useSerialAggregateStatus,
} from "@ksp-gonogo/serial";
import { SettingsPersistenceState } from "@ksp-gonogo/sitrep-sdk";
import { Switch, type TabDescriptor, Tabs } from "@ksp-gonogo/ui";
import { Button, LiveRegion, SectionTitle, Stack } from "@ksp-gonogo/ui-kit";
import { useState } from "react";
import styled from "styled-components";
import { useAxiomShipping } from "../analytics/axiomShipping";
import {
  useAnalyticsConsent,
  useAnalyticsRunId,
} from "../analytics/useAnalyticsConsent";
import { BackupManager } from "../backup/BackupManager";
import { say } from "../firstRun/copy";
import { LogsManager } from "../logs/LogsManager";
import { joinPath, leaveGame, setJoined } from "../screens/seatChoice";
import { ApprovedStations } from "../stationApproval/ApprovedStations";
import { StationNameEditor } from "../stationIdentity";
import {
  DATA_RATE_SETTING,
  DEFAULT_DATA_RATE,
  dataRateChoiceOf,
} from "../telemetry/dataRate";
import { ThemeRow } from "../theme/ThemeRow";
import type { TourId } from "../tour/tours";
import { AppVersion } from "./AppVersion";
import { ControlFrameSettings } from "./ControlFrameSettings";
import { GonogoSettings } from "./GonogoSettings";
import { HelpSettings } from "./HelpSettings";
import type { JoinedGame } from "./JoinedGameContext";
import { ModSettingsSection } from "./ModSettingsSection";
import type { SettingDefinition } from "./registry";
import { getSettingsForScreen } from "./registry";
import { bucketBy, CategoryRows } from "./SettingRows";
import { useSetting } from "./SettingsContext";
import { SitrepConnection } from "./SitrepConnection";
import { useSettingsHomes } from "./settingsHomes";
import {
  Empty,
  RowDesc,
  RowLabel,
  RowText,
  SectionStack,
  SettingLine,
} from "./settingsLayout";
import { UplinksSettings, useUplinkPages } from "./UplinksSettings";

export interface SettingsModalProps {
  /** The tab to open on, such as "connection". Otherwise the first tab asking for attention. */
  initialTabId?: string;
  /** Closes this dialog and opens the first-run setup. Without it the Connection tab offers no way to rerun the setup. */
  onRunSetupAgain?: () => void;
  /** Closes this dialog and starts a guided tour. Without it the Help tab offers none. */
  onStartTour?: (tour: TourId) => void;
  /**
   * The game this screen joined by code. A joined station or pilot has only
   * its own settings: its name and display, its devices, the code it joined
   * with and Help.
   */
  joined?: JoinedGame | null;
  /** Whether this screen's analytics switch does anything, as the screen that opened the dialog knows. Absent, it follows the screen's seat. */
  ownsAnalytics?: boolean;
}

/**
 * Tabbed settings surface: this screen's registered settings under General,
 * Gonogo's own settings in KSP's settings file, connection and device
 * management, one page per Uplink under Uplinks, then backup and diagnostics.
 * Each tab can raise an attention dot; the Settings FAB aggregates those dots
 * into its own badge (see SettingsFab).
 */
export function SettingsModal({
  initialTabId,
  onRunSetupAgain,
  onStartTour,
  joined,
  ownsAnalytics,
}: SettingsModalProps = {}) {
  const screen = useScreen();
  const settings = getSettingsForScreen(screen).filter(
    (def) => def.uplink === undefined,
  );
  const uplinkPages = useUplinkPages(screen);
  // The analytics-consent toggle belongs to the hosting main screen: every joined screen follows it over PeerJS and has no local control.
  const showConsent = ownsAnalytics ?? screen === "main";
  /*
   * The connection belongs to whichever screen holds its own telemetry session.
   * A station follows the host over PeerJS and has nothing to manage; a pilot
   * holds its own direct connection to the mod, so gating on the main screen
   * would lock a pilot out of its own host setting.
   */
  const showConnection = screen !== "station";

  const sitrepSource = useDataSources().find((s) => s.id === "sitrep");
  const connectionIssue =
    showConnection &&
    (sitrepSource?.status === "disconnected" ||
      sitrepSource?.status === "error");
  const serialStatus = useSerialAggregateStatus();
  const serialIssue = serialStatus === "partial" || serialStatus === "error";
  // The Gonogo tab's dot: the settings file does not hold what is in force, or
  // could not be read. A first run with no file yet is not a problem.
  const gonogoSettings = useTelemetry("settings.gonogo");
  const gonogoIssue =
    gonogoSettings.state === "observed" || gonogoSettings.state === "held"
      ? gonogoSettings.value.persistence.state !==
          SettingsPersistenceState.Saved &&
        gonogoSettings.value.persistence.state !==
          SettingsPersistenceState.Defaults
      : false;

  const tabs: TabDescriptor[] = [];
  if (joined) {
    tabs.push(
      {
        id: "general",
        label: "General",
        content: (
          <SectionStack>
            <Stack as="section" gap="related-comfortable">
              <SectionTitle as="h3" $rule>
                Name
              </SectionTitle>
              <StationNameEditor bare />
            </Stack>
            <GeneralSettings
              settings={settings}
              showConsent={false}
              showDataRate={false}
            />
          </SectionStack>
        ),
      },
      {
        id: "devices",
        label: "Devices",
        content: <SerialDevicesMenu />,
        indicator: serialIssue,
      },
      {
        id: "connection",
        label: "Connection",
        content: <JoinedConnectionPanel game={joined} />,
      },
      {
        id: "help",
        label: "Help",
        content: <HelpSettings onStartTour={onStartTour} />,
      },
    );
  }
  if (!joined) {
    tabs.push({
      id: "general",
      label: "General",
      content: (
        <GeneralSettings
          settings={settings}
          showConsent={showConsent}
          showDataRate={screen !== "station"}
        />
      ),
    });
    tabs.push({
      id: "gonogo",
      label: "Gonogo",
      content: (
        <SectionStack>
          <GonogoTabHomes />

          <Stack as="section" gap="related-comfortable">
            <SectionTitle as="h3" $rule>
              Control Frame
            </SectionTitle>
            <ControlFrameSettings />
          </Stack>
        </SectionStack>
      ),
      indicator: gonogoIssue,
    });
    if (showConnection) {
      tabs.push({
        id: "connection",
        label: "Connection",
        content: (
          <ConnectionPanel
            onRunSetupAgain={onRunSetupAgain}
            hostsStations={screen === "main"}
          />
        ),
        indicator: connectionIssue,
      });
    }
    tabs.push({
      id: "devices",
      label: "Devices",
      content: <SerialDevicesMenu />,
      indicator: serialIssue,
    });
    for (const tab of getSettingsTabsForScreen(screen)) {
      if (tab.uplink !== undefined) continue;
      tabs.push({
        id: tab.id,
        label: tab.label,
        content: <tab.component />,
      });
    }
    if (uplinkPages.length > 0) {
      tabs.push({
        id: "uplinks",
        label: "Uplinks",
        content: <UplinksSettings pages={uplinkPages} />,
        indicator: uplinkPages.some((page) => page.attention),
      });
    }
    tabs.push({
      id: "backup",
      label: "Backup & Restore",
      content: <BackupManager />,
    });
    if (showConnection) {
      tabs.push({
        id: "help",
        label: "Help",
        content: <HelpSettings onStartTour={onStartTour} />,
      });
    }
    tabs.push({
      id: "diagnostics",
      label: "Diagnostics",
      content: <LogsManager />,
    });
  }

  // An explicit initial tab wins; otherwise the first tab that wants attention, else the first tab.
  const [activeId, setActiveId] = useState(
    () =>
      initialTabId ??
      tabs.find((t) => t.indicator)?.id ??
      tabs[0]?.id ??
      "general",
  );

  if (tabs.length === 0) {
    return <Empty>No settings yet on the {screen} screen</Empty>;
  }

  return (
    <Wrap>
      <Tabs
        tabs={tabs}
        activeId={activeId}
        onChange={setActiveId}
        aria-label="Settings"
      />
    </Wrap>
  );
}

/**
 * The Connection tab: the game host this screen streams from, whether the
 * stream is up, and on the main screen the stations it has approved. Each installed Uplink's own health is on its page
 * under Uplinks.
 */
function ConnectionPanel({
  onRunSetupAgain,
  hostsStations,
}: Readonly<{ onRunSetupAgain?: () => void; hostsStations: boolean }>) {
  return (
    <SectionStack>
      <Stack as="section" gap="related-comfortable">
        <SectionTitle as="h3" $rule>
          Game host
        </SectionTitle>
        <SitrepConnection />
      </Stack>
      {hostsStations && (
        <Stack as="section" gap="related-comfortable">
          <SectionTitle as="h3" $rule>
            Approved screens
          </SectionTitle>
          <ApprovedStations />
        </Stack>
      )}
      {onRunSetupAgain && <RunSetupAgain onRunSetupAgain={onRunSetupAgain} />}
    </SectionStack>
  );
}

/**
 * The Connection tab of a screen that joined by code: the code it joined
 * with, the way back to the two seats, and Leave.
 */
function JoinedConnectionPanel({ game }: Readonly<{ game: JoinedGame }>) {
  return (
    <SectionStack>
      <Stack as="section" gap="related-comfortable">
        <SectionTitle as="h3" $rule>
          Game
        </SectionTitle>
        <SettingLine>
          <RowText>
            <RowLabel>Join code</RowLabel>
            <RowDesc>
              <JoinedCode>{game.code}</JoinedCode>
            </RowDesc>
          </RowText>
        </SettingLine>
        <SettingLine>
          <RowText>
            <RowLabel>Seat</RowLabel>
            <RowDesc>{game.seat === "pilot" ? "Pilot" : "Station"}</RowDesc>
          </RowText>
          <Button
            onClick={() => {
              setJoined(null);
              globalThis.location.assign(joinPath(game.code));
            }}
          >
            Change seat
          </Button>
        </SettingLine>
        <SettingLine>
          <RowText>
            <RowLabel>Leave this game</RowLabel>
          </RowText>
          <Button onClick={leaveGame}>Leave</Button>
        </SettingLine>
      </Stack>
    </SectionStack>
  );
}

const JoinedCode = styled.code`
  font-size: var(--font-size-value);
  letter-spacing: calc(0.12em * var(--tracking-scale));
  color: var(--color-info-text);
`;

/** The Connection tab's section offering the first-run setup again. */
export function RunSetupAgain({
  onRunSetupAgain,
}: Readonly<{ onRunSetupAgain: () => void }>) {
  return (
    <Stack as="section" gap="related-comfortable">
      <SectionTitle as="h3" $rule>
        {say("settings.heading")}
      </SectionTitle>
      <SettingLine>
        <RowText>
          <RowLabel>{say("settings.label")}</RowLabel>
          <RowDesc>{say("settings.description")}</RowDesc>
        </RowText>
        <Button onClick={onRunSetupAgain}>{say("settings.action")}</Button>
      </SettingLine>
    </Stack>
  );
}

/** The auto-rendered registered settings + the privacy consent toggle. */
function GeneralSettings({
  settings,
  showConsent,
  showDataRate,
}: {
  settings: SettingDefinition[];
  showConsent: boolean;
  showDataRate: boolean;
}) {
  const byCategory = bucketBy(settings, (s) => s.category);

  return (
    <SectionStack>
      <Stack as="section" gap="related-comfortable">
        <SectionTitle as="h3" $rule>
          Appearance
        </SectionTitle>
        <ThemeRow />
      </Stack>
      {[...byCategory.entries()].map(([category, items]) => (
        <Stack as="section" gap="related-comfortable" key={category}>
          <SectionTitle as="h3" $rule>
            {category}
          </SectionTitle>
          <CategoryRows items={items} />
        </Stack>
      ))}
      {showDataRate && (
        <Stack as="section" gap="related-comfortable">
          <SectionTitle as="h3" $rule>
            Telemetry
          </SectionTitle>
          <DataRateRow />
        </Stack>
      )}
      {showConsent && (
        <Stack as="section" gap="related-comfortable">
          <SectionTitle as="h3" $rule>
            Privacy
          </SectionTitle>
          <AnalyticsConsentRow />
        </Stack>
      )}
      <Stack as="section" gap="related-comfortable">
        <SectionTitle as="h3" $rule>
          About
        </SectionTitle>
        <AppVersion />
      </Stack>
    </SectionStack>
  );
}

/**
 * The switch for technical analytics, off until the operator turns it on.
 * Bound directly to `analyticsConsentService` (its own localStorage slot)
 * rather than the settings registry: the browser Axiom gate and the
 * peer/relay propagation read that same service, so routing this through the
 * registry's `gonogo.settings` store would split the source of truth.
 */
function AnalyticsConsentRow() {
  const [enabled, setEnabled] = useAnalyticsConsent();
  const runId = useAnalyticsRunId();
  const shipping = useAxiomShipping();
  const notSending = !enabled
    ? ""
    : shipping === "no-token"
      ? "Not sending: this build has no log-delivery token, so nothing leaves this screen. Use a release build to send logs."
      : shipping === "failing"
        ? "Not sending: the log service refused the last delivery. Logs stay on this screen."
        : "";
  return (
    <SettingLine>
      <RowText>
        <RowLabel>Send anonymous logs and errors</RowLabel>
        <RowDesc>
          Share anonymous technical logs and errors, including the mod's own
          lines from KSP.log, with the developer to help debugging. Applies to
          this main screen and every connected station.
        </RowDesc>
        <RowDesc>
          <LiveRegion as="div">{notSending}</LiveRegion>
        </RowDesc>
        {runId && (
          <RowDesc>
            Run <code>{runId}</code>. Switching analytics off and on starts a
            new run.
          </RowDesc>
        )}
      </RowText>
      <Switch
        checked={enabled}
        onChange={setEnabled}
        aria-label="Send anonymous logs and errors"
      />
    </SettingLine>
  );
}

/**
 * Whether widgets here and on stations may raise flight readings above the base
 * rate. Stations follow this choice and have no control of their own.
 */
function DataRateRow() {
  const [stored, setStored] = useSetting<string>(
    DATA_RATE_SETTING,
    DEFAULT_DATA_RATE,
  );
  return (
    <SettingLine>
      <RowText>
        <RowLabel>Faster data rate</RowLabel>
        <RowDesc>Updates flight readings faster. Reduces performance.</RowDesc>
      </RowText>
      <Switch
        checked={dataRateChoiceOf(stored) === "faster"}
        onChange={(on) => setStored(on ? "faster" : "normal")}
        aria-label="Faster data rate"
      />
    </SettingLine>
  );
}

const Wrap = styled.div`
  display: flex;
  flex-direction: column;
  /* Give the tab system a workable box: wide enough for the embedded
     Connection / Devices / Diagnostics panels, and a minimum height so
     tabs of different length do not resize the modal. The wrapper grows
     with a tall tab and the modal body scrolls, which keeps the body's
     bottom padding under the last element of every tab. The minimum gives
     way to a narrower dialog, so a phone is not made to scroll sideways. */
  min-width: min(460px, 100%);
  max-width: 80vw;
  min-height: min(70vh, 640px);
  min-height: min(70dvh, 640px);
`;

/**
 * Every place on the Gonogo tab: the mod's own settings, the settings file's
 * rows of each Uplink compiled into the mod, and under "Game" the host mod
 * settings those Uplinks read off the game, such as signal delay in the loaded
 * save.
 */
function GonogoTabHomes() {
  const homes = useSettingsHomes().filter(
    (home) => home.where === "gonogo-tab",
  );
  const game = homes.filter((home) => home.kind === "mod");
  return (
    <>
      {homes
        .filter((home) => home.kind === "gonogo")
        .map((home) => (
          <GonogoSettings key={home.id} owner={home.id} />
        ))}
      {game.length > 0 && (
        <Stack as="section" gap="related-comfortable">
          <SectionTitle as="h3" $rule>
            Game
          </SectionTitle>
          {game.map((home) => (
            <ModSettingsSection
              key={home.id}
              uplinkId={home.id}
              name={home.name}
            />
          ))}
        </Stack>
      )}
    </>
  );
}
