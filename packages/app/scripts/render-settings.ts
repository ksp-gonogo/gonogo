#!/usr/bin/env tsx
import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { STOCK_KERBIN_CALENDAR } from "@ksp-gonogo/sitrep-sdk";
import { build } from "esbuild";
import { chromium } from "playwright";
/**
 * Render the settings surface through a real Chromium page.
 *
 * Run: `pnpm --filter @ksp-gonogo/app render-settings`
 * Output: local_docs/renders/settings/ (SETTINGS_RENDER_OUT overrides, which is
 * what a worktree wants: its own local_docs goes with it when it is pruned, and
 * a reviewer needs the shots at the path they were given).
 *
 * The registry grew four axes (read-only rows, `text` and `number` types, named
 * groups inside a category, and a `stream-backed` value with no writer at all)
 * and the only way to judge those is to look at them. So every scene here is a
 * state a reviewer has to make a call about rather than a happy path: a
 * category with several groups in it, the same category with the Topic silent, a
 * quantity beside a bare count, and a writable row gone inert under its parent.
 */
import { makeTempDir } from "../../../scripts/temp-dir.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const PROBE_DIR = resolve(HERE, "probe");
const PROBE_ENTRY = join(PROBE_DIR, "settings-probe-entry.tsx");
const PROBE_HTML = join(PROBE_DIR, "settings-probe.html");

/**
 * The theme package's source tokens.css. `global.css` only `@import`s it now,
 * so a driver pointing at that file finds no `:root` to extract and every
 * probe renders unthemed.
 */
const THEME_TOKENS_CSS = resolve(HERE, "../../theme/src/tokens.css");

/**
 * Where the renders land. Overridable, because a render is a thing somebody is
 * asked to approve: a reviewer needs it at a path they were given, and a
 * worktree that is pruned takes its own `local_docs` with it.
 */
const OUT_DIR =
  process.env.SETTINGS_RENDER_OUT ??
  resolve(HERE, "../../../local_docs/renders/settings");

/**
 * A stock Kerbin day, in seconds, taken from the unit model's own calendar
 * rather than through ui-kit's re-export: this is the node half of the
 * harness, and importing the design system here pulls styled-components into
 * a runtime with no DOM for it. Pinned to the stock calendar on purpose, a
 * render fixture must not shift with whatever the last test set.
 */
const KSP_DAY = STOCK_KERBIN_CALENDAR.day;

/**
 * The planted Uplink's settings Topic, spelled out rather than imported:
 * `probe/plantedSettings.ts` registers rows at module load, which throws in
 * this Node half where no host is installed.
 */
const TOPIC = "planted.settings";

/** A planted session mid-flight: every row carries a value. */
const PLANTED_LIVE = {
  status: "Reading",
  build: "0.0.0-planted",
  frameName: "Kerbin-centred inertial",
  frameCentre: "Kerbin",
  frameHasApsides: true,
  toleranceMetres: 1,
  maxSteps: 1_000_000,
  windowSeconds: 28 * KSP_DAY,
  historySeconds: 3 * 3600,
  markersHidden: 2,
  logThreshold: "ERROR",
  journaling: false,
};

/** The mod's settings Topic, and its enums as the wire carries them: ordinals. */
const KSP_TOPIC = "settings.gonogo";
const BOOL = 1;
const NUMBER = 2;
const SAVED = 0;
const MEMORY_ONLY = 1;
const RECOVERED = 2;

/** What the mod publishes with a facility-building Uplink running: three of its own rows, and one in that Uplink's block. */
function kspSettings(state: number, reason: string | null = null) {
  return {
    rows: [
      {
        path: "CONSOLE/mission.historyEnabled",
        owner: "gonogo",
        kind: BOOL,
        label: "Record mission history",
        description:
          "Lets the Flight History panel record the live stream as a replayable mission. It captures only the topics the dashboard already carries, so it is cheap to leave on.",
        value: "True",
        default: "True",
      },
      {
        path: "CONSOLE/sound.enabled",
        owner: "gonogo",
        kind: BOOL,
        label: "Sound effects",
        description:
          "Plays the alarm chime, the launch countdown tones and the abort alert on the main screen. Station screens are always silent.",
        value: "True",
        default: "True",
      },
      {
        path: "RECORDING/enabled",
        owner: "gonogo",
        kind: BOOL,
        label:
          "Record a development capture of this session, which costs disk and log",
        value: "False",
        default: "False",
      },
      {
        path: "Uplinks/builder/upgradeSlipWarningDays",
        owner: "builder",
        kind: NUMBER,
        label:
          "Warn before a facility upgrade whose finish date slips past this many days",
        value: "30",
        default: "30",
      },
    ],
    persistence: {
      state,
      path: "GameData/Gonogo/PluginData/gonogo.cfg",
      savedAtUt: null,
      reason,
    },
    undeclared: [],
  };
}

/** The Uplinks the mod reports running, as `system.uplinks` carries them. */
const UPLINKS = {
  uplinks: [
    {
      id: "survival",
      name: "Survival",
      version: "1.0.0",
      available: true,
      reason: null,
      modSettings: true,
      health: {
        state: 1,
        detail: "no reliability backend elected",
        facts: [{ label: "Profile", value: "Default" }],
      },
    },
    {
      id: "builder",
      name: "Builder",
      version: "1.0.0",
      available: true,
      reason: null,
      modSettings: false,
      health: { state: 0, detail: null, facts: [] },
    },
    {
      id: "streamer",
      name: "Streamer",
      version: "1.0.0",
      available: true,
      reason: null,
      modSettings: true,
      health: { state: 0, detail: "2 cameras", facts: [] },
    },
  ],
};

/** What the runtime loader made of each Uplink's client, as the Loaded clients list reads it. */
const OUTCOMES = [
  { id: "survival", name: "Survival", version: "1.0.0", status: "loaded" },
  {
    id: "streamer",
    name: "Streamer",
    version: "1.0.0",
    status: "quarantined",
    reason: "consent declined",
  },
];

/** One mod setting as `settings.<uplink>` carries it. */
function modSetting(fields: Record<string, unknown> & { id: string }) {
  return {
    label: fields.id,
    description: "",
    kind: BOOL,
    unit: null,
    group: "",
    setIn: "",
    writable: false,
    value: null,
    unavailable: null,
    ...fields,
  };
}

/** Survival's reliability switch, the per-save half of it before a save is loaded. */
const SURVIVAL_SETTINGS = {
  uplink: "survival",
  failure: null,
  settings: [
    modSetting({
      id: "reliability",
      label: "Part reliability",
      group: "Reliability",
      setIn: "Survival profile",
      value: "True",
    }),
    modSetting({
      id: "mtbfFailures",
      label: "Failures from wear",
      group: "Reliability",
      setIn: "Difficulty settings, Survival",
      unavailable: "no save loaded",
    }),
    modSetting({
      id: "criticalChance",
      label: "Critical failure chance",
      kind: NUMBER,
      unit: "ratio",
      group: "Reliability",
      setIn: "Difficulty settings, Survival",
      value: "0.25",
    }),
  ],
};

/** Streamer's render throttle, which its Uplink offers to write. */
const STREAMER_SETTINGS = {
  uplink: "streamer",
  failure: null,
  settings: [
    modSetting({
      id: "throttleMainRender",
      label: "Throttle KSP main render",
      description:
        "The main flight cameras stop rendering to leave GPU headroom for streams.",
      writable: true,
      value: "True",
    }),
  ],
};

/** A roster as a phone station meets it: the core features beside the installed Uplinks. */
function phoneRoster() {
  const entry = (id: string, name: string, bundled: boolean) => ({
    id,
    name,
    version: "1.0.0",
    available: true,
    reason: null,
    bundled,
    modSettings: false,
    health: { state: 0, detail: null, facts: [] },
  });
  return {
    uplinks: [
      entry("fleet", "Fleet", true),
      entry("command-centre-delay", "Command centre delay", true),
      entry("comms-contacts", "Comms contacts", true),
      entry("commcast", "Commcast", true),
      entry("breakingGround", "Breaking Ground", true),
      entry("makingHistory", "Making History", true),
      entry("alpha", "Alpha", false),
      entry("beta", "Beta", false),
      entry("survival", "Survival", false),
    ],
  };
}

const PHONE_EMIT = {
  "system.uplinks": phoneRoster(),
  [KSP_TOPIC]: kspSettings(SAVED),
};

const UPLINK_EMIT = {
  "system.uplinks": UPLINKS,
  [KSP_TOPIC]: kspSettings(SAVED),
  "settings.survival": SURVIVAL_SETTINGS,
  "settings.streamer": STREAMER_SETTINGS,
};

/* The reason the mod gives, on the entry it lists for an Uplink it refused at load. */
const NAMELESS_REASON =
  "its manifest declares no display name: set UplinkManifest.Name to the name the operator knows the Uplink by";

/* An Uplink whose manifest names it nowhere: the mod refuses it, and the app refuses its client. */
const NAMELESS_EMIT = {
  ...UPLINK_EMIT,
  "system.uplinks": {
    uplinks: [
      ...UPLINKS.uplinks,
      {
        id: "legacy",
        version: "",
        name: null,
        available: false,
        reason: NAMELESS_REASON,
        modSettings: false,
        health: { state: 2, detail: NAMELESS_REASON, facts: [] },
      },
    ],
  },
};

const NAMELESS_OUTCOMES = [
  ...OUTCOMES,
  {
    id: "legacy",
    version: "1.0.0",
    status: "quarantined",
    reason:
      'legacy\'s gonogo-uplink.json declares no display name: set "name" to the name the operator knows the Uplink by',
  },
];

/* The reason the mod gives for an Uplink built after 1.0 whose manifest carries no version. */
const VERSIONLESS_REASON =
  "its manifest declares no version: set UplinkManifest.Version, which uplink-tools bake writes";

/* An Uplink that names itself but carries no version: the mod refuses it. */
const VERSIONLESS_EMIT = {
  ...UPLINK_EMIT,
  "system.uplinks": {
    uplinks: [
      ...UPLINKS.uplinks,
      {
        id: "unversioned",
        version: "",
        name: "Unversioned",
        available: false,
        reason: VERSIONLESS_REASON,
        modSettings: false,
        health: { state: 2, detail: VERSIONLESS_REASON, facts: [] },
      },
    ],
  },
};

interface Scene {
  name: string;
  emit?: Record<string, unknown>;
  prefs?: Record<string, unknown>;
  pxW: number;
  pxH: number;
  /**
   * A row label to scroll into view before the shot.
   *
   * By label rather than by pixel offset: the panel is its own scroller and a
   * hard offset silently photographs the wrong rows the moment a description
   * gains a line.
   */
  scrollToLabel?: string;
  /** The tab to open on. The General tab when unset. */
  tab?: string;
  /** The screen the modal is drawn for. The main screen when unset. */
  screen?: "main" | "station";
  /** Whether KSP reads as connected, which is what lets a KSP setting be changed. */
  connected?: boolean;
  /** Open every collapsed section before the shot, to show what it holds. */
  openDisclosures?: boolean;
  /** A tab to press once the modal is drawn, by its name: an Uplink's page under the Uplinks tab. */
  clickTab?: string;
  /** What the runtime loader recorded for each Uplink's client. None when unset. */
  outcomes?: readonly Record<string, unknown>[];
  /** Open the settings inside the real dialog on a phone-sized touch screen of this width. */
  phone?: number;
  /** Draw the floating button cluster instead of the settings. */
  fab?: "closed" | "open" | "chosen";
  /** Draw this first-run setup step instead of the settings. */
  setup?: string;
  /** Published after `emit`, for a topic that goes quiet once the setup is open. */
  lapse?: Record<string, unknown>;
}

/** The comms Uplink as `system.uplinks` lists it: compiled into the mod, with a host mod setting tagged for the setup. */
const COMMS_ROSTER = {
  uplinks: [
    {
      id: "comms",
      name: null,
      version: "1.0.0",
      available: true,
      reason: null,
      modSettings: true,
      setupModSettings: true,
      bundled: true,
      health: { state: 0, detail: null },
    },
  ],
};

/**
 * The comms Uplink's host mod settings as `CommsDelayModSettings` lists them:
 * signal delay, light speed, then the charge setting. With no save loaded every
 * row says so; a lock holds the charge setting alone.
 */
function commsSettings(charge: Record<string, unknown>) {
  const noSave = charge.unavailable ?? null;
  const row = (fields: Record<string, unknown>) => ({
    description: "",
    kind: BOOL,
    unit: null,
    group: "",
    setIn: "Difficulty settings, Gonogo",
    writable: true,
    value: "True",
    unavailable: null,
    tags: [],
    lockedBy: null,
    lockReason: null,
    ...fields,
    ...(noSave ? { value: null, unavailable: noSave } : {}),
  });
  return {
    uplink: "comms",
    failure: null,
    settings: [
      row({
        id: "delayEnabled",
        label: "Signal delay",
        description:
          "Commands and readings take the time light needs to cross the distance. Off, they arrive at once; a craft with no path is still out of contact",
      }),
      row({
        id: "lightSpeedScale",
        label: "Light speed",
        kind: NUMBER,
        value: "1",
        description:
          "How fast signals travel, as a fraction of the speed of light. 1 is real light speed and 0.5 doubles every delay. Any value from 0.00000001 to 100",
      }),
      row({
        id: "telemetryRequiresCharge",
        label: "Vessel telemetry requires vessel charge",
        description:
          "A craft with no electric charge takes no command from a command centre and sends nothing home. Its crew can still fly it",
        tags: ["setup"],
        ...charge,
      }),
    ],
  };
}

const SCENES: Scene[] = [
  {
    // Several named groups under one heading, rather than one flat list.
    name: "planted-grouped",
    emit: { [TOPIC]: PLANTED_LIVE },
    pxW: 900,
    pxH: 700,
    scrollToLabel: "Frame",
  },
  {
    // Further down: quantity rows (a tolerance in metres, a window in days, a history in hours) beside the bare counts, and a severity by name.
    name: "planted-quantities",
    emit: { [TOPIC]: PLANTED_LIVE },
    pxW: 900,
    pxH: 700,
    scrollToLabel: "Journal recording now",
  },
  {
    // Nothing on the wire. Every row shows its null placeholder rather than a
    // zero, which is the whole standard for a read-only row: a panel full of
    // zeroes reads as a mod configured to zero.
    name: "planted-topic-silent",
    pxW: 900,
    pxH: 700,
    scrollToLabel: "Frame",
  },
  {
    // `dependsOn`, both ways. The parent is on: the two children are live
    // switches an operator can reach.
    name: "dependson-parent-on",
    prefs: { "planted.settings.parent": true },
    pxW: 900,
    pxH: 460,
  },
  {
    // The parent is off: the children indent under it and go inert, because
    // the consuming hook AND-combines them and a switch that would change
    // nothing must not look like one that would.
    name: "dependson-parent-off",
    prefs: { "planted.settings.parent": false },
    pxW: 900,
    pxH: 460,
  },
  {
    // The Gonogo tab, connected: the mod's own rows drawn from the wire, and SAVE waiting for a change.
    name: "ksp-connected",
    tab: "gonogo",
    connected: true,
    emit: { [KSP_TOPIC]: kspSettings(SAVED) },
    pxW: 900,
    pxH: 620,
  },
  {
    // The last save could not write the file: in force for this session only, and the standing line says so and why.
    name: "ksp-memory-only",
    tab: "gonogo",
    connected: true,
    emit: {
      [KSP_TOPIC]: kspSettings(MEMORY_ONLY, "Access to the path is denied"),
    },
    pxW: 900,
    pxH: 620,
  },
  {
    // The file was damaged at start-up and its backup was read.
    name: "ksp-recovered",
    tab: "gonogo",
    connected: true,
    emit: { [KSP_TOPIC]: kspSettings(RECOVERED) },
    pxW: 900,
    pxH: 620,
  },
  {
    // KSP is not connected: the last values stay readable, and nothing can be changed, which the footer says.
    name: "ksp-disconnected",
    tab: "gonogo",
    connected: false,
    emit: { [KSP_TOPIC]: kspSettings(SAVED) },
    pxW: 900,
    pxH: 620,
  },
  {
    // A station reads the settings and has no SAVE.
    name: "ksp-station",
    tab: "gonogo",
    screen: "station",
    emit: { [KSP_TOPIC]: kspSettings(SAVED) },
    pxW: 900,
    pxH: 620,
  },
  {
    // Connected, and the mod has not reported its settings yet.
    name: "ksp-waiting",
    tab: "gonogo",
    connected: true,
    pxW: 900,
    pxH: 300,
  },
  {
    // The Connection tab: the game host and whether the stream is up.
    name: "connection",
    tab: "connection",
    connected: true,
    emit: UPLINK_EMIT,
    outcomes: OUTCOMES,
    pxW: 900,
    pxH: 620,
  },
  {
    // The Uplinks tab on its first page: Survival's own settings as its Uplink reads them, one of them unknown until a save is loaded.
    name: "uplinks-survival",
    tab: "uplinks",
    connected: true,
    emit: UPLINK_EMIT,
    outcomes: OUTCOMES,
    pxW: 900,
    pxH: 620,
  },
  {
    // An Uplink that names itself nowhere, refused by the mod and its client refused by the app.
    name: "uplinks-nameless",
    tab: "uplinks",
    clickTab: "legacy",
    connected: true,
    emit: NAMELESS_EMIT,
    outcomes: NAMELESS_OUTCOMES,
    pxW: 900,
    pxH: 620,
  },
  {
    // An Uplink built after 1.0 with no version, refused by the mod.
    name: "uplinks-versionless",
    tab: "uplinks",
    clickTab: "Unversioned",
    connected: true,
    emit: VERSIONLESS_EMIT,
    outcomes: OUTCOMES,
    pxW: 900,
    pxH: 620,
  },
  {
    // The Builder Uplink's page: its rows in Gonogo's own settings file, with their SAVE.
    name: "uplinks-builder",
    tab: "uplinks",
    clickTab: "Builder",
    connected: true,
    emit: UPLINK_EMIT,
    outcomes: OUTCOMES,
    pxW: 900,
    pxH: 620,
  },
  {
    // Streamer's page: the render throttle its Uplink offers to write, then the preference its client keeps on this screen.
    name: "uplinks-streamer",
    tab: "uplinks",
    clickTab: "Streamer",
    connected: true,
    emit: UPLINK_EMIT,
    outcomes: OUTCOMES,
    pxW: 900,
    pxH: 620,
  },
  {
    name: "phone-fab-closed",
    fab: "closed",
    phone: 390,
    pxW: 390,
    pxH: 844,
    screen: "station",
  },
  {
    name: "phone-fab-open",
    fab: "open",
    phone: 390,
    pxW: 390,
    pxH: 844,
    screen: "station",
  },
  {
    name: "phone-fab-after-choosing",
    fab: "chosen",
    phone: 390,
    pxW: 390,
    pxH: 844,
    screen: "station",
  },
  ...["general", "gonogo", "devices", "uplinks", "backup", "diagnostics"].map(
    (tab): Scene => ({
      name: `phone-station-settings-${tab}`,
      tab,
      phone: 390,
      pxW: 390,
      pxH: 844,
      screen: "station",
      connected: true,
      emit: PHONE_EMIT,
    }),
  ),
  {
    name: "phone-host-settings-uplinks",
    tab: "uplinks",
    phone: 390,
    pxW: 390,
    pxH: 844,
    screen: "main",
    connected: true,
    emit: PHONE_EMIT,
  },
  {
    name: "phone-host-settings-gonogo",
    tab: "gonogo",
    phone: 390,
    pxW: 390,
    pxH: 844,
    screen: "main",
    connected: true,
    emit: PHONE_EMIT,
  },
  {
    // The Settings window's Gonogo tab: the loaded save's comms settings, the charge setting a switch.
    name: "settings-loaded-save-charge",
    tab: "gonogo",
    connected: true,
    emit: {
      [KSP_TOPIC]: kspSettings(SAVED),
      "settings.comms": commsSettings({ value: "False" }),
    },
    pxW: 900,
    pxH: 620,
  },
  {
    // Three switches from the same section: on and enabled, on and locked (disabled), off and locked (disabled).
    name: "switch-states",
    tab: "gonogo",
    connected: true,
    emit: {
      "system.uplinks": COMMS_ROSTER,
      [KSP_TOPIC]: kspSettings(SAVED),
      "settings.comms": {
        uplink: "comms",
        failure: null,
        settings: [
          {
            id: "a",
            label: "On, enabled",
            description: "",
            kind: BOOL,
            unit: null,
            group: "",
            setIn: "",
            writable: true,
            value: "True",
            unavailable: null,
            tags: [],
            lockedBy: null,
            lockReason: null,
          },
          {
            id: "b",
            label: "On, locked",
            description: "",
            kind: BOOL,
            unit: null,
            group: "",
            setIn: "",
            writable: true,
            value: "True",
            unavailable: null,
            tags: [],
            lockedBy: "Example Antennas",
            lockReason: "locked on",
          },
          {
            id: "c",
            label: "Off, locked",
            description: "",
            kind: BOOL,
            unit: null,
            group: "",
            setIn: "",
            writable: true,
            value: "False",
            unavailable: null,
            tags: [],
            lockedBy: "Example Antennas",
            lockReason: "locked off",
          },
        ],
      },
    },
    pxW: 900,
    pxH: 620,
  },
  {
    // The charge setting switched on and not locked, to set beside the locked one.
    name: "settings-loaded-save-charge-on",
    tab: "gonogo",
    connected: true,
    emit: {
      "system.uplinks": COMMS_ROSTER,
      [KSP_TOPIC]: kspSettings(SAVED),
      "settings.comms": commsSettings({ value: "True" }),
    },
    pxW: 900,
    pxH: 620,
  },
  {
    // The same with no save loaded: every row says so and none offers a control.
    name: "settings-loaded-save-charge-no-save",
    tab: "gonogo",
    connected: true,
    emit: {
      "system.uplinks": COMMS_ROSTER,
      [KSP_TOPIC]: kspSettings(SAVED),
      "settings.comms": commsSettings({
        value: null,
        unavailable: "no save is loaded",
      }),
    },
    pxW: 900,
    pxH: 620,
  },
  {
    // With Example Antennas installed: the switch at its value, disabled, with which Uplink and why.
    name: "settings-loaded-save-charge-locked",
    tab: "gonogo",
    connected: true,
    emit: {
      "system.uplinks": COMMS_ROSTER,
      [KSP_TOPIC]: kspSettings(SAVED),
      "settings.comms": commsSettings({
        value: "True",
        lockedBy: "Example Antennas",
        lockReason:
          "Example Antennas already cuts the link of a craft with no charge",
      }),
    },
    pxW: 900,
    pxH: 620,
  },
  {
    // The first-run setup's signal delay step: the comms settings Settings shows on its Gonogo tab, less the one the recommended step offers.
    name: "setup-delay",
    emit: {
      "system.uplinks": COMMS_ROSTER,
      "settings.comms": commsSettings({ value: "False" }),
    },
    pxW: 900,
    pxH: 560,
    connected: true,
    setup: "delay",
  },
  {
    // The first-run setup's recommended settings with a save loaded: the charge setting as a switch.
    name: "setup-recommended-charge",
    emit: {
      "system.uplinks": COMMS_ROSTER,
      "settings.comms": commsSettings({ value: "False" }),
    },
    pxW: 900,
    pxH: 560,
    connected: true,
    setup: "recommended",
  },
  {
    // The same before any save is loaded: the row says so and offers no switch.
    name: "setup-recommended-charge-no-save",
    emit: {
      "system.uplinks": COMMS_ROSTER,
      "settings.comms": commsSettings({
        value: null,
        unavailable: "no save is loaded",
      }),
    },
    pxW: 900,
    pxH: 560,
    connected: true,
    setup: "recommended",
  },
  {
    // With Example Antennas installed: the value its Uplink holds, with which Uplink and why.
    name: "setup-recommended-charge-locked",
    emit: {
      "system.uplinks": COMMS_ROSTER,
      "settings.comms": commsSettings({
        value: "True",
        lockedBy: "Example Antennas",
        lockReason:
          "Example Antennas already cuts the link of a craft with no charge",
      }),
    },
    pxW: 900,
    pxH: 560,
    connected: true,
    setup: "recommended",
  },
  {
    // The setup opened on the delay step after the mod's settings report lapsed: the count still holds the recommended step.
    name: "setup-count-lapsed",
    emit: {
      "system.uplinks": COMMS_ROSTER,
      "settings.comms": commsSettings({ value: "False" }),
    },
    lapse: { "system.uplinks": { uplinks: [] } },
    pxW: 900,
    pxH: 560,
    connected: true,
    setup: "delay",
  },
  {
    // The same step with the settings present throughout.
    name: "setup-count-welcome",
    emit: {
      "system.uplinks": COMMS_ROSTER,
      "settings.comms": commsSettings({ value: "False" }),
    },
    pxW: 900,
    pxH: 560,
    connected: true,
    setup: "welcome",
  },
];

/** The theme sheet whole, checked to be the tokens file. The border-box reset
 *  the kit's primitives are drawn against sits outside the `:root` block. */
function themeCss(css: string): string {
  if (!/:root\s*\{/.test(css)) {
    throw new Error("tokens.css: no :root block found");
  }
  return css;
}

async function prepareProbePage(): Promise<string> {
  console.log("Bundling settings probe with esbuild...");
  const result = await build({
    entryPoints: [PROBE_ENTRY],
    bundle: true,
    format: "esm",
    target: "es2022",
    platform: "browser",
    jsx: "automatic",
    write: false,
    sourcemap: "inline",
    define: {
      "process.env.NODE_ENV": '"production"',
      "import.meta.env.DEV": "false",
      "import.meta.env.PROD": "true",
      "import.meta.env.MODE": '"production"',
      "import.meta.env": "{}",
    },
    loader: { ".css": "text", ".svg": "dataurl", ".png": "dataurl" },
  });
  const bundleJs = result.outputFiles[0].text;
  const html = await readFile(PROBE_HTML, "utf8");
  const theme = themeCss(await readFile(THEME_TOKENS_CSS, "utf8"));
  const escaped = bundleJs.replace(/<\/script/gi, "<\\/script");
  const out = html
    .replace(
      '<style id="probe-theme">/* injected by the render driver from packages/theme/src/tokens.css */</style>',
      () => `<style id="probe-theme">${theme}</style>`,
    )
    .replace(
      '<script type="module" src="./settings-probe-entry.bundle.js"></script>',
      () => `<script type="module">${escaped}</script>`,
    );
  const file = join(
    makeTempDir("gonogo-probe-"),
    `settings-probe-${process.pid}.html`,
  );
  await writeFile(file, out, "utf8");
  return file;
}

async function cleanRenders(dir: string): Promise<void> {
  let entries: string[] = [];
  try {
    entries = await readdir(dir);
  } catch {
    return;
  }
  for (const e of entries) {
    if (e.endsWith(".png")) await rm(join(dir, e));
  }
}

async function main(): Promise<void> {
  const probeHtml = await prepareProbePage();
  await mkdir(OUT_DIR, { recursive: true });
  await cleanRenders(OUT_DIR);

  console.log("Launching Chromium...");
  const browser = await chromium.launch();
  let failures = 0;
  try {
    const context = await browser.newContext({
      viewport: { width: 960, height: 1400 },
      deviceScaleFactor: 2,
    });
    /*
     * The visible viewport of a 390 by 844 phone with the browser's address and
     * navigation bars showing: 110px of the screen is chrome. A dvh length is
     * this height; a vh length would be the 844 behind the bars.
     */
    const phoneContext = await browser.newContext({
      viewport: { width: 390, height: 734 },
      deviceScaleFactor: 2,
      isMobile: true,
      hasTouch: true,
    });
    const only = process.env.SETTINGS_RENDER_ONLY;
    const phoneOnly = only === "phone";
    const page = await (phoneOnly ? phoneContext : context).newPage();
    page.on("pageerror", (err) => {
      failures++;
      console.error("  [page error]", err.message);
    });
    page.on("console", (msg) => {
      if (msg.type() === "error") console.error("  [console]", msg.text());
    });

    await page.goto(pathToFileURL(probeHtml).toString(), {
      waitUntil: "domcontentloaded",
    });
    await page.waitForFunction(
      () =>
        typeof (window as unknown as { __renderSettings?: unknown })
          .__renderSettings === "function",
      undefined,
      { timeout: 15_000 },
    );

    for (const {
      name,
      emit,
      prefs,
      pxW,
      pxH,
      scrollToLabel,
      tab,
      screen,
      connected,
      openDisclosures,
      clickTab,
      outcomes,
      phone,
      fab,
      setup,
      lapse,
    } of SCENES) {
      if (phoneOnly !== (phone !== undefined)) continue;
      await page.evaluate(
        (s) =>
          (
            window as unknown as {
              __renderSettings: (p: unknown) => Promise<void>;
            }
          ).__renderSettings(s),
        {
          emit,
          prefs,
          pxW,
          pxH,
          tab,
          screen,
          connected,
          outcomes,
          modal: phone !== undefined && fab === undefined,
          fab: fab !== undefined,
          setup,
          lapse,
        },
      );
      if (clickTab !== undefined) {
        await page.getByRole("tab", { name: clickTab, exact: true }).click();
        await page.waitForTimeout(150);
        await page.evaluate(
          (s) =>
            (
              window as unknown as {
                __emitSettings: (e: unknown) => Promise<void>;
              }
            ).__emitSettings(s),
          emit,
        );
      }
      if (openDisclosures) {
        await page.$$eval("details", (all) => {
          for (const details of all)
            (details as HTMLDetailsElement).open = true;
        });
      }
      if (scrollToLabel !== undefined) {
        await page
          .getByText(scrollToLabel, { exact: true })
          .first()
          .scrollIntoViewIfNeeded();
      }
      if (fab === "open" || fab === "chosen") {
        await page.getByRole("button", { name: "Menu" }).tap();
      }
      if (fab === "chosen") {
        await page.getByRole("button", { name: "Settings" }).tap();
      }
      await page.waitForTimeout(400);
      if (phone !== undefined) {
        const out = join(OUT_DIR, `${name}.png`);
        await page.screenshot({ path: out });
        console.log(`  ✓ ${name} → ${out}`);
        continue;
      }
      const root = await page.$("#root");
      if (!root) throw new Error("#root missing after render");
      const out = join(OUT_DIR, `${name}.png`);
      await root.screenshot({ path: out });
      console.log(`  ✓ ${name} → ${out}`);
    }
  } finally {
    await browser.close();
  }

  // A page error means a scene rendered wrong, and a silently wrong render is worse than no render: it goes to a reviewer looking like the real thing.
  if (failures > 0) {
    throw new Error(`${failures} page error(s) during rendering; see above`);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
