import {
  type DataSource,
  type DataSourceStatus,
  registerDataSource,
  ScreenProvider,
} from "@ksp-gonogo/core";
import { SerialDeviceProvider, SerialDeviceService } from "@ksp-gonogo/serial";
import {
  harnessThemeFull,
  installRealTestHost,
  type StreamFixture,
  setupStreamFixture,
} from "@ksp-gonogo/sitrep-sdk/testing";
import {
  BellIcon,
  Fab,
  FabClusterProvider,
  FabClusterToggle,
  SettingsIcon,
} from "@ksp-gonogo/ui";
import {
  AugmentSlot,
  clearAugments,
  getAugmentsForSlot,
  ModalProvider,
  registerAugment,
  setQuantityLocale,
  useModal,
} from "@ksp-gonogo/ui-kit";
import { useEffect } from "react";
import { createRoot, type Root } from "react-dom/client";
import { ThemeProvider } from "styled-components";
import {
  FirstRunSetup,
  type SetupStep,
} from "../../src/firstRun/FirstRunSetup";
import { SettingsProvider } from "../../src/settings/SettingsContext";
import { SettingsModal } from "../../src/settings/SettingsModal";
import { SettingsService } from "../../src/settings/SettingsService";
import { ThemeHost } from "../../src/theme/ThemeHost";
import {
  __resetUplinkOutcomes,
  setUplinkOutcome,
  type UplinkLoadOutcome,
} from "../../src/uplinks/loaderState";

/**
 * Browser entry for the settings-surface render harness. esbuild bundles it
 * into `settings-probe.html`, and `scripts/render-settings.ts` drives it
 * through `window.__renderSettings`, screenshotting `#root`.
 *
 * The modal is the real one, reading the real registry over a real
 * `TelemetryProvider`. Nothing is stubbed at the component boundary, so a row
 * that would render its null placeholder in the app renders it here: the whole
 * point of a render is to see the state a reviewer would actually meet.
 *
 * The rows are a planted Uplink's (`plantedSettings.ts`), not a real one's. `SettingsModal` is in a package an Uplink may not import, so no
 * Uplink's own harness can render its settings rows, and the app depends on no
 * Uplink it could import for them instead.
 */

installRealTestHost({
  AugmentSlot,
  clearAugments,
  getAugmentsForSlot,
  registerAugment,
});

// Pin the locale every quantity is written in. It defaults to the reader's,
// which is right for an operator and wrong for a render that has to look the
// same on every machine.
setQuantityLocale("en-GB");

/**
 * The rows, registered after the host is in place.
 *
 * Dynamic because a static side-effect import is hoisted above every
 * statement in this file, so `registerSetting` would run against an
 * uninstalled host and throw.
 */
const registered = import("./plantedSettings");

/** What one shot asks for. */
interface Scene {
  /** Topics the fixture carries, and the payload to publish on each. */
  emit?: Record<string, unknown>;
  /** Settings written into the service before mount, by id. */
  prefs?: Record<string, unknown>;
  pxW: number;
  pxH: number;
  /** The tab to open on. The General tab when unset. */
  tab?: string;
  /** The screen the modal is drawn for. The main screen when unset. */
  screen?: "main" | "station";
  /** Whether KSP reads as connected, which is what lets a KSP setting be changed. */
  connected?: boolean;
  /** What the runtime loader recorded for each Uplink's client. */
  outcomes?: UplinkLoadOutcome[];
  /** Open the modal inside the real dialog, as the settings button does, rather than bare. */
  modal?: boolean;
  /** Draw the station's floating button cluster instead of the settings modal. */
  fab?: boolean;
  /** Draw this first-run setup step instead of the settings modal. */
  setup?: SetupStep;
  /** Published after `emit` has settled, for a topic that goes quiet once the setup is open. */
  lapse?: Record<string, unknown>;
  /** The id of the theme this device has chosen, as Settings stores it. */
  theme?: string;
}

const FAB_LABELS = [
  "Mission alarms",
  "Dashboard layouts",
  "Settings",
  "Enter fullscreen",
  "Connection",
  "Flight history",
  "Add widget",
];

function FabScene() {
  return (
    <FabClusterProvider>
      <FabClusterToggle />
      {FAB_LABELS.map((label, i) => (
        <Fab key={label} bottom={84 + i * 60} aria-label={label}>
          {i % 2 === 0 ? <BellIcon /> : <SettingsIcon />}
        </Fab>
      ))}
    </FabClusterProvider>
  );
}

function OpenSettings({ tab, screen }: { tab: string; screen: string }) {
  const { open } = useModal();
  // biome-ignore lint/correctness/useExhaustiveDependencies: opens once on mount
  useEffect(() => {
    open(<SettingsModal initialTabId={tab} />, { title: "Settings" });
  }, []);
  return <span data-screen={screen} />;
}

/**
 * The Sitrep stream's connection, as the modal asks after it: only its status
 * is read, so nothing else here does anything.
 */
function sitrepSource(status: DataSourceStatus): DataSource {
  return {
    id: "sitrep",
    name: "Sitrep Stream",
    status,
    connect: async () => {},
    disconnect: () => {},
    schema: () => [],
    subscribe: () => () => {},
    configSchema: () => [],
    getConfig: () => ({}),
    configure: () => {},
    onStatusChange: () => () => {},
  };
}

let root: Root | undefined;
let fixture: StreamFixture | undefined;

function memoryStorage(): Storage {
  const m = new Map<string, string>();
  return {
    get length() {
      return m.size;
    },
    clear: () => m.clear(),
    key: (i: number) => [...m.keys()][i] ?? null,
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => {
      m.set(k, String(v));
    },
    removeItem: (k: string) => {
      m.delete(k);
    },
  } as Storage;
}

async function renderScene(scene: Scene): Promise<void> {
  await registered;

  const host = document.getElementById("root");
  if (!host) throw new Error("#root missing");
  host.style.width = scene.modal || scene.fab ? "" : `${scene.pxW}px`;
  host.style.height = scene.modal || scene.fab ? "" : `${scene.pxH}px`;
  host.style.overflow = "hidden";

  if (root) {
    root.unmount();
    root = undefined;
  }

  const mounted = setupStreamFixture({
    pinnedUt: 1_000_000,
  });
  fixture = mounted;

  registerDataSource(
    sitrepSource(scene.connected ? "connected" : "disconnected"),
  );

  __resetUplinkOutcomes();
  for (const outcome of scene.outcomes ?? []) setUplinkOutcome(outcome);

  const service = new SettingsService(memoryStorage());
  for (const [id, v] of Object.entries(scene.prefs ?? {})) {
    service.set(id, v);
  }

  if (scene.theme) localStorage.setItem("gonogo.theme", scene.theme);
  else localStorage.removeItem("gonogo.theme");

  root = createRoot(host);
  root.render(
    <ThemeProvider theme={harnessThemeFull}>
      <ThemeHost>
        <ScreenProvider value={scene.screen ?? "main"}>
          <SettingsProvider service={service}>
            <SerialDeviceProvider
              service={new SerialDeviceService({ screenKey: "render-probe" })}
            >
              <mounted.Provider>
                {scene.fab ? (
                  <FabScene />
                ) : scene.setup ? (
                  <FirstRunSetup initialStep={scene.setup} />
                ) : scene.modal ? (
                  <ModalProvider>
                    <OpenSettings
                      tab={scene.tab ?? "general"}
                      screen={scene.screen ?? "main"}
                    />
                  </ModalProvider>
                ) : (
                  <SettingsModal initialTabId={scene.tab ?? "general"} />
                )}
              </mounted.Provider>
            </SerialDeviceProvider>
          </SettingsProvider>
        </ScreenProvider>
      </ThemeHost>
    </ThemeProvider>,
  );

  // A `StubTransport` emit is subscription-gated, so the rows have to be
  // mounted and subscribed before anything is published. Two frames is what it
  // takes for React to commit and for the rows' effects to run.
  await new Promise((r) =>
    requestAnimationFrame(() => requestAnimationFrame(r)),
  );
  await emitSettings(scene.emit);
  if (scene.lapse) await emitSettings(scene.lapse);
}

/**
 * Publish every topic three times, because a topic can be subscribed only once an
 * earlier one has drawn what reads it: an Uplink's page mounts off the roster,
 * and only then reads that Uplink's own settings topic.
 */
async function emitSettings(emit: Record<string, unknown> | undefined) {
  for (let pass = 0; pass < 3; pass++) {
    for (const [topic, payload] of Object.entries(emit ?? {})) {
      fixture?.emit(topic, payload as never);
    }
    await new Promise((r) =>
      requestAnimationFrame(() => requestAnimationFrame(r)),
    );
  }
}

(
  window as unknown as { __renderSettings: (s: Scene) => Promise<void> }
).__renderSettings = renderScene;
(
  window as unknown as {
    __emitSettings: (e: Record<string, unknown> | undefined) => Promise<void>;
  }
).__emitSettings = emitSettings;
