import {
  CORE_UPLINK_CLIENT,
  type ComponentDefinition,
  flightWire,
  getComponent,
  getModes,
  registerAugment,
  registerDataSource,
  registerStockBodies,
  ScreenProvider,
  setPlanningFrom,
  setPredictionClient,
  setTerrainSource,
} from "@ksp-gonogo/core";
import {
  flyRun,
  type PredictionClient,
  type PredictionInput,
  predict,
} from "@ksp-gonogo/prediction";
import { SerialDeviceProvider, SerialDeviceService } from "@ksp-gonogo/serial";
import {
  clearPredictionModels,
  type PredictionEngineRule,
  registerMode,
  registerPredictionModel,
} from "@ksp-gonogo/sitrep-sdk";
import { getPredictionModels } from "@ksp-gonogo/sitrep-sdk/registry";
import {
  enterScreenMode,
  exitScreenMode,
  TelemetryOverlayProvider,
  useTelemetryClientOptional,
  useTelemetryStoreOptional,
} from "@ksp-gonogo/sitrep-sdk/spine";
import {
  harnessTheme,
  setupStreamFixture,
} from "@ksp-gonogo/sitrep-sdk/testing";
import { ReplaySessionProvider } from "@ksp-gonogo/test-utils";
import { ModalProvider } from "@ksp-gonogo/ui";
import { setQuantityLocale } from "@ksp-gonogo/ui-kit";
import type { ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { ThemeProvider } from "styled-components";
import highlandEditor from "../../../core/src/planning/__fixtures__/editor-highland-launch.json";
import chuteEditor from "../../../core/src/planning/__fixtures__/editor-scripted-launch.json";
import editor from "../../../core/src/planning/__fixtures__/editor-two-stage.json";
import { WidgetShell } from "../../src/components/Dashboard/TileWidget";
import { MissionBanner } from "../../src/components/MissionBanner";
import { ModeFrame } from "../../src/components/ModePane/ModeFrame";
import { PlanFlightButton } from "../../src/components/PlanFlightButton";
import { MissionProfilesProvider } from "../../src/missionProfiles/MissionProfilesContext";
import { MissionProfilesModal } from "../../src/missionProfiles/MissionProfilesModal";
import { MissionProfilesService } from "../../src/missionProfiles/MissionProfilesService";
import { ProfileDashboard } from "../../src/missionProfiles/ProfileDashboard";
import { ModeHost } from "../../src/modes/ModeHost";
import {
  type PlannerLink,
  PlannerLinkProvider,
} from "../../src/modes/planners";
import { usePlanningCentreOnLandings } from "../../src/telemetry/usePlanningCentreOnLandings";
import world from "./planning-mode-world.json";
import { twoStagePilot } from "./twoStageScriptPilot";

declare module "@ksp-gonogo/sitrep-sdk" {
  interface ModeRegistry {
    /** A stand-in second mode that offers itself to layouts. */
    rehearsal: true;
  }
}

function OverlayAs({
  mode,
  children,
}: {
  mode: "replay" | undefined;
  children: ReactNode;
}) {
  const client = useTelemetryClientOptional();
  const store = useTelemetryStoreOptional();
  if (!mode || !client || !store) return <>{children}</>;
  return (
    <TelemetryOverlayProvider
      overlay={{ mode, topics: [], wholeCraft: true, client, store }}
    >
      {children}
    </TelemetryOverlayProvider>
  );
}

/* Probe: planning mode over the editor Topics a real game sent for a two-stage craft, with the real prediction, for review renders. */

setQuantityLocale("en-GB");

registerDataSource({
  id: "sitrep",
  name: "Sitrep Stream",
  status: "connected",
  connect: async () => {},
  disconnect: () => {},
  schema: () => [],
  subscribe: () => () => {},
  onStatusChange: () => () => {},
  configSchema: () => [],
  configure: () => {},
  getConfig: () => ({}),
} as never);

const NOW_UT = 77_560;

interface Tile {
  id: string;
  w: number;
  h: number;
  config?: Record<string, unknown>;
}

interface Scene {
  /** False draws planning mode as it is with nothing predicting. */
  wired: boolean;
  /** False leaves out the craft's flight-model figures, as a game without them sends. */
  physics: boolean;
  /** The aerodynamics the game says it flies the craft with. */
  aerodynamics?: string;
  /** Seconds after the pad the Timeline's cursor is moved to. */
  cursor: number;
  /** The plan applied to the craft. */
  plan: "to-10km" | "to-orbit" | "to-mun" | "to-mun-landing" | "none";
  /** A mark on the Timeline to press, by its label, in place of moving the cursor to a time. `cursor` is then seconds past that mark. */
  mark?: string;
  /**
   * Multiplies the propellant in each named part, by the part's internal
   * name. The craft is then not the one the game sent: its mass is added up
   * again from its parts and the game's own Δv rows for it are left out.
   */
  propellant?: Record<string, number>;
  /** Multiplies the thrust of each named engine, by the part's internal name, as `propellant` does its propellant. */
  thrust?: Record<string, number>;
  /**
   * A rule for the upper stage's engine, registered as an Uplink registers a
   * prediction model: `"ground-only"` lights it on the ground only, and
   * `"ullage"` gives a relight in free fall a 45% chance of failing.
   */
  engineModel?: "ground-only" | "ullage";
  /**
   * Gives the craft the power rows its parts would carry. The recorded craft
   * is from a game that did not report them, so the rows are the stock configs
   * of its probe core and processor. `"drain"` flies it as it is, on the
   * charge its parts hold; `"panels"` adds a tracking solar panel and a
   * battery bank to the probe core.
   */
  power?: "drain" | "panels";
  /** Gaps-only models, registered as an Uplink for an n-body mod or a failure mod registers its own. */
  gapModels?: ("nbody" | "nbody-integrated" | "failures")[];
  /** Domains whose `<id>.available` Topic reads true, so a model an extra module registers for that domain is built. */
  available?: readonly string[];
  /** Wraps the tiles in a whole-craft overlay of this mode, as a recording's layer is, so controls read it. */
  overlayMode?: "replay";
  screen: { w: number; h: number };
  tiles: Tile[];
  /** Where the body maps are served from. */
  bodies: string;
  /**
   * A real flight's ground track, drawn over the Ground Track for a
   * comparison picture. With it the prediction is flown by that flight's own
   * script, so the two are the same flight.
   */
  realTrack?: { lat: number; lon: number }[];
  /** The single-stage craft with a parachute, in place of the two-stage craft. */
  chute?: boolean;
  /**
   * The two-stage craft's upper stage already flying, in a 100 km orbit of
   * Kerbin, in place of the editor's craft: `planning` says whether an
   * operator has entered planning mode, and `node` whether the craft has a
   * manoeuvre node for a transfer to the Mun. The cursor is then counted from
   * the node when `cursorFromNode` is set.
   */
  flight?: { planning: boolean; node: boolean };
  /** Other screens planning by themselves, by name, as the host would list them. */
  others?: string[];
  /** Applies a Flight Plan to the flying craft that waits for the Mun's phase angle and then transfers to it. */
  waitPlan?: boolean;
  /** Seconds after now the plan in flight starts from, as the Timeline's control sets it. */
  planFrom?: number;
  /** Two sections an Uplink would add to the planning pane, beside the Flight Plan. */
  sections?: boolean;
  /** Step kinds an Uplink's guidance would add to the Flight Plan, under its own heading. */
  uplinkSteps?: boolean;
  /**
   * A mock of a wait not yet built, "Wait until a place on the orbit", offered
   * in Add step and set in the plan before its transfer. The prediction does
   * not fly it.
   */
  mockPlaceStep?: boolean;
  /** The vehicle editor with this screen left live, as a layout without "Enter Planning" leaves it. */
  editorLive?: boolean;
  /** Draws the layouts window, with a layout bound to the vehicle editor that enters Planning, in place of the tiles. */
  layoutsWindow?: boolean;
  /** True when the page serves the game's body maps under `bodies`. */
  maps?: boolean;
  /** Registers a second mode that offers itself to layouts, so the layouts window shows its choice of mode rather than one switch. */
  standInMode?: boolean;
  /** How far up a phone's sheet is lifted. */
  detent?: "peek" | "half" | "full";
  /** Seconds after the manoeuvre node the Timeline's cursor is moved to, in a flight scene. */
  cursorFromNode?: number;
  /** The craft whose finless upper stage tumbles, on a launch site 736 m up, in place of the two-stage craft. */
  highland?: boolean;
  /**
   * What answers for the ground under each run: `"terrain"` gives 1,869 m at
   * every landing place, `"sea"` gives sea level, and `"unanswered"` cannot
   * answer. Absent gives planning mode nothing to ask.
   */
  terrain?: "terrain" | "sea" | "unanswered";
}

/* The prediction models the extra modules registered as they loaded, put back after each scene clears the registry. */
const FROM_MODULES = getPredictionModels();
/* A Flight Plan for a craft already in orbit: wait for the Mun's phase angle, then transfer to it. */
const WAIT_PLAN = {
  id: "wait-mun",
  name: "Wait, then the Mun",
  reserve: 0.1,
  steps: [
    {
      id: "w1",
      kind: "wait-phase",
      inputs: { to: "Mun", angle: 110 },
      intents: [],
    },
    {
      id: "t1",
      kind: "transfer",
      inputs: { to: "Mun", arrivalPeriapsis: 20_000 },
      needsDv: 860,
      intents: [],
    },
  ],
};

/* Two sections of the kind an Uplink adds to the planning pane, with enough in them to take room. */
function registerStandInSections(): void {
  const rows = (figures: [string, string][]) => () => (
    <div style={{ display: "grid", gap: 6 }}>
      {figures.map(([name, figure]) => (
        <div
          key={name}
          style={{ display: "flex", justifyContent: "space-between" }}
        >
          <span>{name}</span>
          <span>{figure}</span>
        </div>
      ))}
    </div>
  );
  registerAugment({
    id: "probe.burn-timing",
    augments: "mode-sections.planning",
    label: "Burn timing",
    component: rows([
      ["Ignition", "T+4min 12s"],
      ["Cut-off", "T+5min 03s"],
      ["Burn length", "51 s"],
      ["Throttle", "100%"],
      ["Gimbal", "3°"],
    ]),
  } as never);
  registerAugment({
    id: "probe.life-support",
    augments: "mode-sections.planning",
    label: "Life support",
    component: rows([
      ["Oxygen", "12 days"],
      ["Food", "9 days"],
      ["Water", "11 days"],
    ]),
  } as never);
}

/* Step kinds of the kind an Uplink's guidance adds, under its own heading in Add step. */
function registerStandInSteps(): void {
  CORE_UPLINK_CLIENT.registerContribution({
    id: "probe.guidance-steps",
    contributes: "flight-plan.steps",
    compute: () => [
      {
        id: "probe.ascent",
        name: "Ascent guidance",
        group: "Guidance",
        inputs: { altitude: { label: "Orbit", unit: "km", default: 80_000 } },
      },
      {
        id: "probe.land",
        name: "Landing guidance",
        group: "Guidance",
        inputs: { on: { label: "On", default: "Mun" } },
      },
    ],
  } as never);
}

/* The proposed "Wait until a place on the orbit", as a step kind in Add step, for a mock of how it reads. */
function registerMockPlaceStep(): void {
  CORE_UPLINK_CLIENT.registerContribution({
    id: "mock.wait-place-step",
    contributes: "flight-plan.steps",
    compute: () => [
      {
        id: "mock.wait-place",
        name: "Wait until a place on the orbit",
        group: "Wait",
        inputs: {
          at: {
            label: "Burn point",
            default: "an angle from the ascending node",
            options: [
              "an angle from the ascending node",
              "a manoeuvre node's place",
              "where the craft is now",
            ],
          },
          angle: { label: "Angle", unit: "°", default: 90 },
          pass: {
            label: "Pass",
            default: "the next that reaches the target",
            options: [
              "the next that reaches the target",
              "the next",
              "the second",
              "the third",
            ],
          },
          to: { label: "Target", default: "Mun" },
        },
      },
    ],
  } as never);
}

/** The layouts window over a screen's layouts: one bound to the vehicle editor that enters Planning, one bound to flight that does not. */
function layoutsWindow(width: number) {
  const store = new Map<string, string>();
  const storage = {
    length: 0,
    clear: () => store.clear(),
    key: () => null,
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => {
      store.set(k, String(v));
    },
    removeItem: (k: string) => {
      store.delete(k);
    },
  } as Storage;
  const svc = new MissionProfilesService("main", storage);
  const build = svc.save("VAB", [], [], ["Editor"], true);
  svc.update(build.id, { entersMode: "planning" });
  svc.save("Ascent", [], [], ["Flight"], true);
  svc.save("Orbit", [], []);
  svc.setCurrent(build.id);
  const dashboard = new ProfileDashboard(svc, () => {}, {
    items: [],
    layout: [],
  });
  dashboard.attach();
  return (
    <div data-tile="layouts" style={{ width }}>
      <SerialDeviceProvider
        service={new SerialDeviceService({ screenKey: "probe-layouts" })}
      >
        <MissionProfilesProvider service={svc}>
          <MissionProfilesModal dashboard={dashboard} />
        </MissionProfilesProvider>
      </SerialDeviceProvider>
    </div>
  );
}

/** Stands in for the host's list of the other screens planning by themselves. */
function othersLink(names: string[] = []): PlannerLink {
  return {
    report: () => {},
    others: () => names,
    onChange: () => () => {},
  };
}

/* The app does this where it gives planning mode its worker, which this probe stands in for. */
function CentreOnLandings() {
  usePlanningCentreOnLandings();
  return null;
}

const PLANS = {
  "to-10km": {
    id: "east",
    name: "East to 10 km",
    reserve: 0.1,
    steps: [
      {
        id: "s1",
        kind: "launch",
        inputs: { heading: 90, clearAltitude: 10_000 },
        intents: [],
      },
    ],
  },
  "to-orbit": {
    id: "orbit",
    name: "Kerbin orbit",
    reserve: 0.1,
    steps: [
      {
        id: "s1",
        kind: "launch",
        inputs: { heading: 90, clearAltitude: 10_000 },
        intents: [],
      },
      {
        id: "s2",
        kind: "reach-orbit",
        inputs: { body: "Kerbin", periapsis: 80_000 },
        needsDv: 3_400,
        intents: [],
      },
    ],
  },
};

const TO_ORBIT = PLANS["to-orbit"];
const ALL_PLANS = {
  ...PLANS,
  "to-mun": {
    id: "mun",
    name: "Mun transfer",
    reserve: 0.1,
    steps: [
      ...TO_ORBIT.steps,
      {
        id: "s3",
        kind: "transfer",
        inputs: { to: "Mun", arrivalPeriapsis: 15_000 },
        needsDv: 860,
        intents: [],
      },
    ],
  },
  "to-mun-landing": {
    id: "mun-landing",
    name: "Mun landing",
    reserve: 0.1,
    steps: [
      ...TO_ORBIT.steps,
      {
        id: "s3",
        kind: "transfer",
        inputs: { to: "Mun", arrivalPeriapsis: 15_000 },
        needsDv: 860,
        intents: [],
      },
      {
        id: "s4",
        kind: "reach-orbit",
        inputs: { body: "Mun", periapsis: 10_000 },
        needsDv: 310,
        intents: [],
      },
      {
        id: "s5",
        kind: "land",
        inputs: { on: "Mun" },
        needsDv: 580,
        intents: [],
      },
    ],
  },
};

/** The editor's payloads with the propellant of the named parts multiplied, weighed again, and without the game's Δv rows, which were for the craft as sent. */
function withPropellant(
  wire: typeof editor,
  by: Record<string, number>,
  thrust: Record<string, number> = {},
): typeof editor {
  const named = new Map(wire.parts.parts.map((p) => [p.id, p.name]));
  for (const part of wire.physics.parts) {
    const factor = thrust[named.get(part.id) ?? ""] ?? 1;
    for (const engine of part.engines) engine.maxThrust *= factor;
  }
  const density = new Map(
    wire.physics.parts.map((p) => [
      p.id,
      new Map(p.resources.map((r) => [r.name, r.density])),
    ]),
  );
  let added = 0;
  for (const part of wire.parts.parts) {
    const factor = by[part.name] ?? 1;
    if (factor === 1) continue;
    for (const [name, resource] of Object.entries(
      part.resources as Record<string, { amount: number; maxAmount: number }>,
    )) {
      added +=
        resource.amount * (factor - 1) * (density.get(part.id)?.get(name) ?? 0);
      resource.amount *= factor;
      resource.maxAmount *= factor;
    }
  }
  return {
    ...wire,
    craft: {
      ...wire.craft,
      mass: wire.craft.mass + added,
      centreOfMass: null,
      dvReady: false,
      deltaV: null,
      stages: [],
    },
  } as unknown as typeof editor;
}

/** The editor's payloads with the power rows the craft's probe core and processor carry in stock, and with the panel and battery bank of `"panels"`. */
function withPower(
  wire: typeof editor,
  kind: "drain" | "panels",
): typeof editor {
  const flow = (
    module: string,
    flowKind: string,
    rate: number,
    demand: string,
    panel: unknown = null,
  ) => ({ module, kind: flowKind, rate, onByDefault: true, demand, panel });
  const rows: Record<string, unknown[]> = {
    probeCoreOcto: [
      flow("ModuleCommand", "command", -0.0277778, "constant"),
      flow("ModuleReactionWheel", "reactionWheel", -0.03, "steering"),
      ...(kind === "panels"
        ? [
            flow("ModuleDeployableSolarPanel", "solarPanel", 1.64, "constant", {
              shape: "flat",
              tracking: true,
              normal: { x: 0, y: 0, z: 1 },
              sunCurve: [],
            }),
          ]
        : []),
    ],
  };
  const named = new Map(wire.parts.parts.map((p) => [p.id, p.name]));
  for (const part of wire.physics.parts as unknown as {
    id: string;
    power?: unknown[];
  }[]) {
    const name = (named.get(part.id) ?? "").replace(/\.v2$/, "");
    part.power = rows[name] ?? [];
  }
  if (kind === "panels") {
    const core = wire.parts.parts.find((p) =>
      p.name.startsWith("probeCoreOcto"),
    );
    const ec = (
      core?.resources as Record<string, { amount: number; maxAmount: number }>
    ).ElectricCharge;
    ec.amount = 100;
    ec.maxAmount = 100;
  }
  return wire;
}

let flownByScript = false;
let wanted = 0;
let newest: PredictionInput | undefined;
const pilotNow = () => (flownByScript ? twoStagePilot : undefined);
/* The newest prediction asked for, which settles once every one of its runs has flown. */
let flying: Promise<unknown> | undefined;
const inThread: PredictionClient = {
  predict: ({ input, onPartial }) => {
    const mine = ++wanted;
    newest = input;
    const flight = predict(input, {
      pilot: pilotNow(),
      onPartial,
      cancelled: () => mine !== wanted,
    });
    flying = flight;
    return flight;
  },
  full: (run) =>
    newest
      ? flyRun(newest, run, {
          pilot: pilotNow(),
        })
      : Promise.resolve(undefined),
  cancel: () => {
    wanted += 1;
  },
  dispose: () => {},
};

/* The real flight's track for the comparison picture. Nothing in the app registers this: it exists in this probe only. */
let realTrack: { lat: number; lon: number }[] = [];
registerAugment({
  id: "probe.real-track",
  augments: "ground-track.overlay",
  component: ({ project, width, height }) => {
    if (realTrack.length < 2) return null;
    const points = realTrack.map((p) => project(p.lat, p.lon));
    const end = points[points.length - 1];
    return (
      <svg
        width={width}
        height={height}
        style={{ position: "absolute", inset: 0, pointerEvents: "none" }}
        aria-hidden="true"
      >
        <polyline
          points={points.map((p) => `${p.x},${p.y}`).join(" ")}
          fill="none"
          stroke="#ffffff"
          strokeWidth={1.5}
          strokeDasharray="5 4"
        />
        <path
          d={`M${end.x - 6},${end.y - 6} L${end.x + 6},${end.y + 6} M${end.x - 6},${end.y + 6} L${end.x + 6},${end.y - 6}`}
          stroke="#ffffff"
          strokeWidth={2}
        />
        <text x={end.x + 10} y={end.y - 8} fill="#ffffff" fontSize={11}>
          real flight
        </text>
      </svg>
    );
  },
});

/** The dashboard's mode as the mod states it with nothing but the live game on. */
const liveState = {
  mode: "live",
  name: "Live",
  answers: "nothing",
  modelled: false,
  inputs: [],
  timeline: null,
  noTimeline: "",
  entry: 1,
};

let release: (() => void) | undefined;
/* The game time of the flight scene's manoeuvre node, once it is placed. */
let nodeAt: number | undefined;

let root: Root | undefined;

async function render(scene: Scene): Promise<void> {
  const host = document.getElementById("root");
  if (!host) throw new Error("#root missing");
  root?.unmount();
  exitScreenMode();
  setPlanningFrom(undefined);
  release?.();
  release = undefined;
  nodeAt = undefined;
  localStorage.clear();

  registerStockBodies(scene.bodies);
  clearPredictionModels();
  for (const model of FROM_MODULES) registerPredictionModel(model);
  if (scene.engineModel) {
    const rule: Omit<PredictionEngineRule, "partId"> =
      scene.engineModel === "ground-only"
        ? { groundOnly: true }
        : {
            ullage: {
              settledAbove: 0.5,
              unsettleSeconds: 5,
              failChance: [
                { x: 0, y: 0.45 },
                { x: 1, y: 0 },
              ],
            },
          };
    registerPredictionModel({
      id: "probe.engines",
      deps: ["editor.parts"],
      build: (topics) => ({
        id: "probe.engines",
        engines: (topics["editor.parts"]?.parts ?? [])
          .filter((p) => p.name === "liquidEngine3.v2")
          .map((p) => ({ partId: p.id, ...rule })),
      }),
    });
  }
  for (const gap of scene.gapModels ?? []) {
    const gaps =
      gap === "nbody"
        ? [
            {
              id: "n-body-orbits",
              label: "Orbits are patched conics; the n-body orbits drift",
            },
          ]
        : gap === "nbody-integrated"
          ? [
              {
                id: "nbody-burns",
                label:
                  "Burns are flown by the pilot, not as constant-thrust burns",
              },
            ]
          : [
              {
                id: "random-failures",
                label: "Random failures are not modelled",
              },
            ];
    registerPredictionModel({
      id: `probe.gaps.${gap}`,
      deps: [],
      build: () => ({ id: `probe.gaps.${gap}`, gaps }),
    });
  }
  if (scene.detent)
    localStorage.setItem("gonogo.modePane.detent", scene.detent);
  if (scene.sections) registerStandInSections();
  if (scene.uplinkSteps) registerStandInSteps();
  if (scene.mockPlaceStep) registerMockPlaceStep();
  realTrack = scene.realTrack ?? [];
  flownByScript = scene.realTrack !== undefined;
  const live = setupStreamFixture({ pinnedUt: NOW_UT });
  setPredictionClient(scene.wired ? inThread : undefined);
  setTerrainSource(
    scene.terrain
      ? {
          label: "terrain",
          heights: async (_, points) =>
            scene.terrain === "unanswered"
              ? undefined
              : points.map(() => (scene.terrain === "terrain" ? 1_869 : 0)),
        }
      : undefined,
  );
  if (scene.waitPlan) {
    localStorage.setItem("gonogo.flightPlans", JSON.stringify([WAIT_PLAN]));
    localStorage.setItem(
      "gonogo.flightPlans.applied",
      JSON.stringify({ fixture: WAIT_PLAN.id }),
    );
  } else if (scene.plan !== "none") {
    const chosen = ALL_PLANS[scene.plan];
    const plan = scene.mockPlaceStep
      ? {
          ...chosen,
          steps: [
            ...chosen.steps.slice(0, 2),
            {
              id: "place",
              kind: "mock.wait-place",
              inputs: {
                at: "an angle from the ascending node",
                angle: 90,
                pass: "the next that reaches the target",
                to: "Mun",
              },
              intents: [],
            },
            ...chosen.steps.slice(2),
          ],
        }
      : chosen;
    localStorage.setItem("gonogo.flightPlans", JSON.stringify([plan]));
    localStorage.setItem(
      "gonogo.flightPlans.applied",
      JSON.stringify({ editor: plan.id }),
    );
  }
  if (!getModes().some((m) => m.id === "planning")) {
    throw new Error("planning mode is not registered");
  }

  if (scene.standInMode)
    registerMode({
      id: "rehearsal",
      name: "Rehearsal",
      useActive: () => false,
      screenEntry: {
        answers: "nothing",
        modelled: false,
        scenes: ["Flight"],
        layout: true,
      },
    });
  const layouts = scene.layoutsWindow
    ? layoutsWindow(scene.tiles[0]?.w ?? 720)
    : null;
  const tiles = (layouts ? [] : scene.tiles).map((tile) => {
    const def = getComponent(tile.id) as ComponentDefinition | undefined;
    if (!def) throw new Error(`no widget ${tile.id}`);
    const Body = def.component;
    const config = { ...(def.defaultConfig ?? {}), ...(tile.config ?? {}) };
    return (
      <div
        key={tile.id}
        data-tile={tile.id}
        style={{
          width: tile.w,
          height: tile.h,
          display: "flex",
          flexDirection: "column",
          overflow: "hidden",
        }}
      >
        <WidgetShell
          def={def}
          item={{ i: tile.id, componentId: tile.id, config } as never}
          config={config}
          updateItemConfig={() => {}}
          title={def.name}
        >
          <Body
            id={tile.id}
            w={Math.round(tile.w / 75)}
            h={Math.round(tile.h / 40)}
            config={config}
          />
        </WidgetShell>
      </div>
    );
  });

  root = createRoot(host);
  root.render(
    <ThemeProvider theme={harnessTheme}>
      <ScreenProvider value="main">
        <ModalProvider>
          <live.Provider>
            <ReplaySessionProvider>
              <ModeHost />
              {scene.wired ? <CentreOnLandings /> : null}
              <div
                data-screen=""
                style={{
                  width: scene.screen.w,
                  height: scene.screen.h,
                  position: "relative",
                  // Anchors the pane and the Timeline, which are fixed to the screen, to this box.
                  transform: "translateZ(0)",
                  overflow: "hidden",
                  // The screen's own layout keeps clear of the docked pane and the Timeline, as the main screen's does.
                  padding: `8px 8px calc(8px + var(--mode-foot-height, 0px)) calc(8px + var(--mode-side-width, 0px))`,
                  boxSizing: "border-box",
                }}
              >
                <ModeFrame
                  titleFor={() =>
                    scene.flight ? "Two Stage" : editor.craft.name
                  }
                >
                  {scene.flight ? (
                    <PlannerLinkProvider link={othersLink(scene.others)}>
                      <MissionBanner
                        actions={
                          <span data-plan-button="" style={{ padding: 6 }}>
                            <PlanFlightButton />
                          </span>
                        }
                      />
                    </PlannerLinkProvider>
                  ) : null}
                  <div
                    style={{
                      display: "flex",
                      flexWrap: "wrap",
                      gap: 8,
                      alignContent: "flex-start",
                    }}
                  >
                    <OverlayAs mode={scene.overlayMode}>
                      {layouts ?? tiles}
                    </OverlayAs>
                  </div>
                </ModeFrame>
              </div>
            </ReplaySessionProvider>
          </live.Provider>
        </ModalProvider>
      </ScreenProvider>
    </ThemeProvider>,
  );
  await new Promise((r) => setTimeout(r, 50));

  const aloft = scene.flight;
  live.emit("spaceCenter.scene", { scene: aloft ? "Flight" : "Editor" });
  /* In flight every screen is live as the mod says, and this one plans by itself. */
  if (aloft) {
    live.emit("mode.state" as never, liveState as never, {
      validAt: NOW_UT - 10_000,
    });
    if (aloft.planning) {
      enterScreenMode({
        mode: "planning",
        name: "Planning",
        answers: "craft",
        modelled: true,
      });
      if (scene.planFrom !== undefined)
        setPlanningFrom(NOW_UT + scene.planFrom);
    }
  } else {
    /* The editor is live as the mod says, and this screen plans by itself unless the scene keeps it live. */
    live.emit("mode.state" as never, liveState as never, {
      validAt: NOW_UT - 10_000,
    });
    if (!scene.editorLive)
      enterScreenMode({
        mode: "planning",
        name: "Planning",
        answers: "craft",
        modelled: true,
      });
  }
  /* The planning source starts once the mode is on, and hears what is sent after that. */
  await new Promise((r) => setTimeout(r, 100));
  /* The bodies, launch sites and places of interest as a real game sent them. */
  for (const [topic, payload] of Object.entries(world)) {
    live.subscribe(topic as never);
    live.emit(topic as never, structuredClone(payload) as never);
  }
  /* Each body's map as the mod sends it: one PNG segment on its texture Topic. */
  for (const body of scene.maps ? ["Kerbin", "Mun"] : []) {
    const map = await fetch(`${scene.bodies}/${body}_Color.png`).catch(
      () => undefined,
    );
    if (!map?.ok) continue;
    const png = new Uint8Array(await map.arrayBuffer());
    live.subscribe(`bodies.texture.${body}` as never);
    live.emit(`bodies.texture.${body}` as never, [png] as never);
  }
  for (const domain of scene.available ?? []) {
    live.subscribe(`${domain}.available` as never);
    live.emit(`${domain}.available` as never, true as never);
  }
  if (aloft) {
    const wire = flightWire(
      structuredClone(editor) as never,
      world["trackingStation.bodies"] as never,
      NOW_UT,
      { node: aloft.node },
    );
    for (const [topic, payload] of Object.entries(wire)) {
      live.subscribe(topic as never);
      live.emit(topic as never, payload as never, { validAt: NOW_UT });
    }
    const ut = wire["vessel.maneuver"].nodes[0]?.ut;
    nodeAt = typeof ut === "number" ? ut : undefined;
  }
  const staged = scene.propellant
    ? withPropellant(structuredClone(editor), scene.propellant, scene.thrust)
    : structuredClone(
        scene.highland
          ? (highlandEditor as unknown as typeof editor)
          : scene.chute
            ? (chuteEditor as unknown as typeof editor)
            : editor,
      );
  const wire = scene.power ? withPower(staged, scene.power) : staged;
  if (!aloft) {
    live.subscribe("editor.craft");
    live.subscribe("editor.parts");
    live.subscribe("editor.physics");
    live.subscribe("editor.launch");
    live.emit("editor.craft", wire.craft as never);
    live.emit("editor.parts", wire.parts as never);
    live.emit("editor.launch", wire.launch as never);
  }
  if (scene.physics && !aloft) {
    live.emit("editor.physics", {
      ...wire.physics,
      aerodynamics: scene.aerodynamics ?? "stock",
    } as never);
  }

  /* The prediction flies in this thread, so the page is busy until it is done. */
  const settled = () =>
    document.querySelector("[data-screen]")?.textContent?.includes("T+") ??
    false;
  const until = Date.now() + 30_000;
  const predicting =
    scene.wired &&
    (aloft ? aloft.planning : scene.physics && scene.plan !== "none");
  while (predicting && !settled()) {
    if (Date.now() > until) break;
    await new Promise((r) => setTimeout(r, 100));
  }
  /* Every run is in once the newest prediction asked for has settled. */
  for (let asked = flying; asked; asked = flying) {
    await asked.catch(() => undefined);
    /* A prediction flown again down to its ground is asked for a moment after the first settles. */
    await new Promise((r) => setTimeout(r, 50));
    if (asked === flying) break;
  }
  await new Promise((r) => setTimeout(r, 300));
  const slider = document.querySelector<HTMLInputElement>(
    'input[aria-label="Timeline"]',
  );
  let from = Number(slider?.min ?? 0);
  if (scene.mark !== undefined) {
    /* Pressing a mark moves the Timeline to its moment. */
    const mark = [
      ...document.querySelectorAll<HTMLElement>(
        '[aria-label="Timeline"] button, [role="region"][aria-label="Timeline"] button',
      ),
    ].find((b) => b.textContent?.trim() === scene.mark);
    if (!mark) throw new Error(`the Timeline has no mark "${scene.mark}"`);
    mark.click();
    await new Promise((r) => setTimeout(r, 200));
    from = Number(slider?.value ?? from);
  }
  const cursor =
    scene.cursorFromNode !== undefined && nodeAt !== undefined
      ? nodeAt - NOW_UT + scene.cursorFromNode
      : scene.cursor;
  if (cursor > 0) {
    /* Moves the Timeline the way a drag does: through its own slider. */
    if (!slider) throw new Error("the Timeline has no slider to move");
    const set = Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    )?.set;
    set?.call(slider, String(from + cursor));
    slider.dispatchEvent(new Event("input", { bubbles: true }));
  }
  await new Promise((r) => setTimeout(r, 300));
  await new Promise((r) =>
    requestAnimationFrame(() => requestAnimationFrame(r)),
  );
}

(window as unknown as { __renderPlanning: typeof render }).__renderPlanning =
  render;
