import { applyPlan, craftId } from "@ksp-gonogo/components";
import {
  CORE_UPLINK_CLIENT,
  type ComponentDefinition,
  flightWire,
  getAugmentsForSlot,
  getComponent,
  getModes,
  getPlanningShared,
  registerAugment,
  registerDataSource,
  registerStockBodies,
  resetPlanningRun,
  ScreenProvider,
  setContactSweeper,
  setPathSource,
  setPlanningFrom,
  setPredictionClient,
  setTerrainSource,
  transferNodeFor,
} from "@ksp-gonogo/core";
import {
  asTheWorkerHandsOn,
  inThreadContactSweeper,
} from "@ksp-gonogo/core/test";
import { CoverageMaskCacheProvider } from "@ksp-gonogo/data";
import {
  type AeroModel,
  balanceOf,
  createPredictionClient,
  type FramedRequest,
  flyRun,
  type Pilot,
  type PilotLink,
  type PredictionClient,
  type PredictionInput,
  type PredictionRequest,
  type PredictOptions,
  predict,
  resolveAero,
} from "@ksp-gonogo/prediction";
import { keplerSource } from "@ksp-gonogo/prediction/testing";
import { SerialDeviceProvider, SerialDeviceService } from "@ksp-gonogo/serial";
import {
  clearAeroModels,
  clearPredictionModels,
  type PredictionEngineRule,
  registerAeroModel,
  registerCommsModel,
  registerMode,
  registerPilot,
  registerPredictionModel,
  value,
} from "@ksp-gonogo/sitrep-sdk";
import { getPredictionModels } from "@ksp-gonogo/sitrep-sdk/registry";
import {
  enterScreenMode,
  exitScreenMode,
  TelemetryOverlayProvider,
  useTelemetryClientOptional,
  useTelemetryStoreOptional,
} from "@ksp-gonogo/sitrep-sdk/spine";
import { setupStreamFixture } from "@ksp-gonogo/sitrep-sdk/testing";
import { ReplaySessionProvider } from "@ksp-gonogo/test-utils";
import { ModalProvider } from "@ksp-gonogo/ui";
import {
  createDomainAvailabilityStore,
  DomainAvailabilityContext,
  ScrollArea,
  setQuantityLocale,
} from "@ksp-gonogo/ui-kit";
import { type ReactNode, type RefObject, useMemo } from "react";
import { createRoot, type Root } from "react-dom/client";
import ReactGridLayout, {
  useContainerWidth,
  verticalCompactor,
} from "react-grid-layout";
import gridStyles from "react-grid-layout/css/styles.css";
import armRoverEditor from "../../../core/src/planning/__fixtures__/editor-bg-arm-rover.json";
import heliElectricEditor from "../../../core/src/planning/__fixtures__/editor-bg-heli-electric.json";
import heliEngineEditor from "../../../core/src/planning/__fixtures__/editor-bg-heli-engine.json";
import highlandEditor from "../../../core/src/planning/__fixtures__/editor-highland-launch.json";
import planeWire from "../../../core/src/planning/__fixtures__/editor-plane.json";
import rigS from "../../../core/src/planning/__fixtures__/editor-rig-rf-s.json";
import chuteEditor from "../../../core/src/planning/__fixtures__/editor-scripted-launch.json";
import editor from "../../../core/src/planning/__fixtures__/editor-two-stage.json";
import { dashboardGridConfig } from "../../src/components/Dashboard/gridConfig";
import {
  GRID_GAP,
  gridUnitsForBox,
} from "../../src/components/Dashboard/gridMetrics";
import { COLS } from "../../src/components/Dashboard/layoutNormalization";
import { WidgetShell } from "../../src/components/Dashboard/TileWidget";
import { MissionBanner } from "../../src/components/MissionBanner";
import { ModeFrame } from "../../src/components/ModePane/ModeFrame";
import { ClearOfPane } from "../../src/components/ModePane/TileRegion";
import { PlanFlightButton } from "../../src/components/PlanFlightButton";
import { followHostPlanning } from "../../src/hosting/planningShare";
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
import { ThemeHost } from "../../src/theme/ThemeHost";
import { worldEmitOptions } from "./capture";
import world from "./planning-mode-world.json";
import {
  SCRIPT_KIND,
  SCRIPT_STEP,
  stoppingPilot,
  twoStagePilot,
  WAIT_SCRIPT_STEP,
  waitingPilot,
} from "./twoStageScriptPilot";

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

/**
 * The tiles inside the dashboard's own grid, with its own configuration, so
 * they stand where the app puts them, the top inset included. Each cell spans
 * the units its tile's box covers and the tiles run left to right, wrapping at
 * the grid's width.
 */
function HarnessGrid({
  cells,
}: {
  cells: { key: string; w: number; h: number; node: ReactNode }[];
}) {
  const { width, containerRef, mounted } = useContainerWidth({
    measureBeforeMount: true,
  });
  const layout = useMemo(() => {
    let x = 0;
    let y = 0;
    let rowH = 0;
    return cells.map((cell) => {
      const { w, h } = gridUnitsForBox(cell.w, cell.h, width, COLS);
      if (x + w > COLS) {
        x = 0;
        y += rowH;
        rowH = 0;
      }
      const item = { i: cell.key, x, y, w, h, static: true };
      x += w;
      rowH = Math.max(rowH, h);
      return item;
    });
  }, [cells, width]);
  return (
    <div ref={containerRef as RefObject<HTMLDivElement>} data-grid="">
      <style>{gridStyles as unknown as string}</style>
      {mounted ? (
        <ReactGridLayout
          className="dashboard-grid"
          width={width}
          layout={layout}
          gridConfig={dashboardGridConfig(width)}
          compactor={verticalCompactor}
        >
          {cells.map((cell) => (
            <div key={cell.key}>{cell.node}</div>
          ))}
        </ReactGridLayout>
      ) : null}
    </div>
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
  /** The tile's size in grid units, where a phone's dashboard gives a full-width tile more columns than its pixels at 75 a column. */
  units?: { w: number; h: number };
}

interface Scene {
  /**
   * Draws the screen again as a station that has pressed Plan, following the
   * share of the prediction this page flew: `"before"` holds the share without
   * the source's output and titles the pane by the mode's name, `"after"` holds
   * the whole share and titles the pane as every screen does.
   */
  station?: "before" | "after";
  /** False draws planning mode as it is with nothing predicting. */
  wired: boolean;
  /** The prediction never answers, so the page is drawn while it is still flying. */
  unfinished?: boolean;
  /** False leaves out the craft's flight-model figures, as a game without them sends. */
  physics: boolean;
  /** The aerodynamics the game says it flies the craft with. */
  aerodynamics?: string;
  /** With a non-stock `aerodynamics`: `"waiting"` registers a model whose data has not arrived, absent registers none. */
  aeroModel?: "waiting";
  /**
   * A model module whose data has arrived: a JavaScript module's source exporting `model`
   * (the `AeroModel`) and `input(topics)` (its data from the Topics named in `deps`),
   * registered under `aerodynamics`. The Topics it reads come in `extraTopics`.
   */
  aeroModule?: { source: string; deps: string[]; requires?: string };
  /**
   * How the running mod would declare each Topic's delay, as `system.uplinks`
   * carries it, so a section reading an Uplink's Topic reads it as received. The
   * render driver fills it from the mod's own lists and the Topics `heldAtHome` adds.
   */
  delayRoles?: {
    trueNow: string[];
    heldAtHome: string[];
    addressed: string[];
  };
  /** The bodies, launch sites and places of interest of another game, such as an RSS one, in place of the Kerbin system's. */
  world?: Record<string, unknown>;
  /** The editor's payloads as a game sent them for the craft, in place of the recorded two-stage craft. */
  editorWire?: unknown;
  /** The last payload of each Topic a game sent for a craft in flight, by Topic, in place of the two-stage craft flown aloft. Needs `flight`. */
  flightWire?: Record<string, unknown>;
  /** The game time the scene is drawn at, in seconds, such as the time a `flightWire` was recorded at. Absent is the probe's own. */
  now?: number;
  /** Seconds after the pad the Timeline's cursor is moved to. */
  cursor: number;
  /** The plan applied to the craft. */
  plan:
    | "to-10km"
    | "to-orbit"
    | "orbit-then-raise"
    | "to-orbit-settled"
    | "to-orbit-settled-motor"
    | "rig-s-unsettled"
    | "rig-s-settled-once"
    | "rig-s-settled-twice"
    | "rig-s-settled-odd"
    | "to-orbit-and-a-module-step"
    | "to-orbit-and-a-maneuver"
    | "a-long-wait"
    | "a-wait-with-no-duration"
    | "a-wait-with-no-time"
    | "ag-scet"
    | "ag-received"
    | "script-after-orbit"
    | "script-after-target"
    | "to-mun"
    | "to-mun-landing"
    | "mun-flyby-and-back"
    | "take-off"
    | "none";
  /** A jet plane in the Spaceplane Hangar, on the Space Center's runway, in place of the two-stage craft. */
  plane?: "plain" | "late-gear" | "aft-gear" | "no-wheels" | "island";
  /** Metres a second a signal travels, in a scene with two stations; the default is fast enough that the delay passes a second. */
  signalSpeed?: number;
  /** The comms Topics the game sends: ground stations and occlusion with an antenna on the craft, with no antenna, or with no ground station. Absent sends none. */
  comms?: "ksc" | "no-antenna" | "no-station" | "two-stations";
  /** A mark to move to by its label, pressed where the Timeline draws it, in place of moving the cursor to a time. `cursor` is then seconds past that mark. */
  mark?: string;
  /**
   * In a flight scene, the to-orbit-and-a-maneuver plan's Maneuver step is
   * the craft's manoeuvre node, placed from the plan, when this is set.
   */
  placedManeuver?: boolean;
  /**
   * In a flight scene, the craft's manoeuvre node as a planner that integrates
   * finite burns publishes it: under this planner's name, its id this prefix
   * and its index, lit `ignitionLead` seconds before its half-Δv instant and
   * cut as long after it, with no patch chain.
   */
  integratedPlanner?: {
    planner: string;
    idPrefix: string;
    ignitionLead: number;
  };
  /** The step the to-orbit-and-a-module-step plan ends with, of a kind a loaded module contributes. */
  moduleStep?: { kind: string; inputs: Record<string, number | string> };
  extraWorld?: Record<string, unknown>;
  /** A scanner that draws `perSecond` charge through a scan step and stops itself once the craft is out of it: the part it is on, its draw, the shared id of its device and the kind of the scan step it draws through. */
  scannerStops?: {
    partId: string;
    perSecond: number;
    device: string;
    stepKind: string;
    /** True where the scanner's state at the start is not known, so the flight cannot state when the scan step ends. */
    unknownState?: boolean;
  };
  heading?: number;
  /** RCS on the upper stack as the stock parts are configured: four RV-105 thruster blocks, or a Vernor Engine. */
  rcs?: "blocks" | "vernor";
  /** A Sepratron I on the upper stack, never staged. */
  motor?: boolean;
  /**
   * The craft recorded on the Deck as rig-rf-S, which reaches orbit as built,
   * with the wire the engine mod's Uplink sent. Its four
   * Sepratron I motors stand in the stage the Terrier lights in, and the
   * Deck's ascent fired them by hand in pairs, so the scene takes them out
   * of the staging for the plan's settling steps to fire.
   */
  rigS?: boolean;
  /**
   * Multiplies the propellant in each named part, by the part's internal
   * name. The craft is then not the one the game sent: its mass is added up
   * again from its parts and the game's own Δv rows for it are left out.
   */
  propellant?: Record<string, number>;
  /** What the command part holds, by resource: its amount and what it holds when full. Applied to the craft in the editor and the craft flying. */
  partResources?: Record<string, readonly [number, number]>;
  /** Multiplies the thrust of each named engine, by the part's internal name, as `propellant` does its propellant. */
  thrust?: Record<string, number>;
  /**
   * A rule for the upper stage's engine, registered as an Uplink registers a
   * prediction model: `"ground-only"` lights it on the ground only, and
   * `"ullage"` follows the propellant through the coast with a career install's ullage settings, so a relight after a long coast fails.
   */
  engineModel?: "ground-only" | "ullage";
  /**
   * Gives the craft the power rows its parts would carry. The recorded craft
   * is from a game that did not report them, so the rows are the stock configs
   * of its probe core and processor. `"drain"` flies it as it is, on the
   * charge its parts hold; `"panels"` adds a tracking solar panel and a
   * battery bank to the probe core; `"rtg"` adds a generator that runs at its
   * rating whatever the light, as a radioisotope generator does.
   */
  power?: "drain" | "panels" | "rtg";
  /** With `power`, leaves the probe core's command module drawing nothing, as a mod that moves the draw to its own part leaves it. */
  commandDrawMoved?: boolean;
  /** Review only: a power-hungry device on the probe core, left on or off as the editor has it, with the charge the core holds. */
  device?: {
    on: boolean;
    rate: number;
    charge: number;
    unknown?: boolean;
    /** True where the draw is flown at two ends, half the rate and one and a half times it, so the charge left is a range. */
    ranged?: boolean;
  };
  /** A Breaking Ground craft's editor payloads, in place of the two-stage craft. */
  craft?: "heli-electric" | "heli-engine" | "arm-rover";
  /** The name the screen's frame shows, in place of the editor craft's. */
  title?: string;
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
  /** A second script waits for a target part-way through the predicted flight. */
  kosWait?: boolean;
  /** A script beside the plan from the pad that reads, 45 seconds in, what the prediction does not carry. */
  scriptStops?: boolean;
  /** A provider that refuses the bodies' accurate places, in these words. */
  refuseBodies?: string;
  /** The provider places the bodies and says nothing of how any of them turns, so the stations' places are not known. */
  noOrientation?: boolean;
  /**
   * The stock comms model's data as the game's network would give it: `ranges` has every
   * station within a long range of the craft, `short` within 2 500 km, and `unlisted` has
   * the network describe no station, so the model cannot answer for any.
   */
  stockModel?: "ranges" | "short" | "unlisted" | "mixed";
  /**
   * A comms model registered by the scene whose link answer says no link and gives no reason,
   * beyond 2 500 km: the loss it shows is the one named without a cause.
   */
  silentModel?: boolean;
  /** The prediction flies and nothing sweeps it for contact, so the contacts are never said. */
  noSweeper?: boolean;
  /** The provider's answer for how a body turns always fails. */
  failBodies?: boolean;
  /** The provider turns the bodies for this many seconds from the scene's clock and says nothing of it after. */
  orientationEndsAfter?: number;
  /** The single-stage craft with a parachute, in place of the two-stage craft. */
  chute?: boolean;
  /** The two-stage craft with two of the single-stage craft's parachute on its probe core, staged after its upper engine. Read with `propellant`. */
  upperStageChute?: boolean;
  /**
   * The two-stage craft's upper stage already flying, in a 100 km orbit of
   * Kerbin, in place of the editor's craft: `planning` says whether an
   * operator has entered planning mode, and `node` whether the craft has a
   * manoeuvre node for a transfer to the Mun. The cursor is then counted from
   * the node when `cursorFromNode` is set.
   */
  flight?: {
    planning: boolean;
    node: boolean;
    /** The body the orbit is about, by name, in place of Kerbin. */
    body?: string;
    /** The orbit's height above that body, in metres, in place of 100 km. */
    altitude?: number;
    /** The situation `vessel.identity` gives the craft, as the game's number for it, in place of the one the orbit has. A landed one holds the craft at rest. */
    situation?: number;
  };
  /** Other screens planning by themselves, by name, as the host would list them. */
  others?: string[];
  /** Applies a Flight Plan to the flying craft that waits for the Mun's phase angle and then transfers to it. */
  waitPlan?: boolean;
  /** Seconds after now the plan in flight starts from, as the Timeline's control sets it. */
  planFrom?: number;
  /** An Uplink's step kind added to the end of the plan. */
  uplinkStepInPlan?: boolean;
  /** Contributions an Uplink would add to a step's figures and to the plan's, drawn from the attitude the prediction carries. */
  figures?: boolean;
  /** Two sections an Uplink would add to the planning pane, beside the Flight Plan. */
  sections?: boolean;
  /** A third stand-in section, listed first, whose list scrolls in the kit's scroller. */
  longSection?: boolean;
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
  /** This screen's stored values by key, each written as JSON once the scene's plan is stored, such as the progress the Flight Plan widget kept for a craft. */
  storage?: Record<string, unknown>;
  /** Steps for the plan applied to the craft, in place of the named one, such as an Uplink's own step kind. */
  steps?: {
    id: string;
    kind: string;
    inputs: Record<string, number | string>;
  }[];
  /** Payloads sent on Topics beside the editor's, by Topic id, as an Uplink's mod sends its own. */
  extraTopics?: Record<string, unknown>;
  /** Seconds after the manoeuvre node the Timeline's cursor is moved to, in a flight scene. */
  cursorFromNode?: number;
  /** The game's on-rails time warp rate in a flight scene, said before the craft's Topics, or after the run is on show when `after` is set. */
  warp?: { rate: number; after?: boolean };
  /**
   * The editor's Topics and the world's, as a real game sent them and the
   * capture loader read them from a recording, in place of the recorded
   * two-stage craft and the stock world. The scene's plan, its steps and its
   * names are then the scene's to give for that world.
   */
  capture?: { editor: unknown; world: Record<string, unknown> };
  /** The craft whose finless upper stage tumbles, on a launch site 736 m up, in place of the two-stage craft. */
  highland?: boolean;
  /**
   * What answers for the ground under each run: `"terrain"` gives 1,869 m at
   * every landing place, `"sea"` gives sea level, and `"unanswered"` cannot
   * answer. Absent gives planning mode nothing to ask.
   */
  terrain?: "terrain" | "sea" | "unanswered";
  /** How many batches of drawn runs follow the main run, such as 0 for a long plan the page would otherwise be busy flying for minutes. Absent flies the prediction's own number. */
  batches?: number;
  /** Seconds to wait, at most, for the Timeline's slider once the runs are in, for a long plan whose timeline is published a while after its runs. */
  timelineWait?: number;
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
      kind: "wait",
      inputs: { until: "phase angle", to: "Mun", angle: value("°", 110) },
    },
    {
      id: "t1",
      kind: "transfer",
      inputs: { to: "Mun", arrivalPeriapsis: value("m", 20_000) },
      needsDv: value("m/s", 860),
    },
  ],
};

/* Two sections of the kind an Uplink adds to the planning pane, with enough in them to take room. */
function registerStandInSections(long = false): void {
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
  if (long)
    registerAugment({
      id: "probe.resources",
      augments: "mode-sections.planning",
      label: "Resources",
      /* A list longer than the tab group holds, in the kit's scroller, so its edge glow shows. */
      component: () => (
        <div style={{ height: 200, display: "flex", flexDirection: "column" }}>
          <ScrollArea>
            {rows(
              Array.from({ length: 24 }, (_, i) => [
                `Tank ${i + 1}`,
                `${(97 - i * 3).toFixed(0)} %`,
              ]),
            )()}
          </ScrollArea>
        </div>
      ),
    } as never);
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

/*
 * What a guidance Uplink and a life-support Uplink would add to a step and to
 * the plan. The prediction carries no Topic of theirs, so the guidance figures
 * read the attitude it does carry and the life-support readings are fixed text.
 */
function registerStandInFigures(): void {
  const pitch = { topic: "vessel.attitude", field: "pitch" } as const;
  const heading = { topic: "vessel.attitude", field: "heading" } as const;
  CORE_UPLINK_CLIENT.registerContribution({
    id: "probe.guidance-step-figures",
    contributes: "flight-plan.step-figures",
    compute: () => [
      {
        step: "probe.ascent",
        subject: "attitude",
        source: "Guidance (stand-in)",
        series: [
          { id: "pitch", label: "Pitch", source: pitch },
          { id: "heading", label: "Heading", source: heading, dashed: true },
        ],
        unit: "°",
      },
    ],
  } as never);
  CORE_UPLINK_CLIENT.registerContribution({
    id: "probe.life-support-step-meters",
    contributes: "flight-plan.step-meters",
    compute: () => [
      {
        step: "launch",
        source: "Life support (stand-in)",
        label: "Oxygen left",
        value: "99%",
      },
      {
        step: "launch",
        source: "Life support (stand-in)",
        label: "Radiation dose",
        value: "0.4 rad",
      },
      {
        step: "probe.ascent",
        source: "Guidance (stand-in)",
        label: "Target orbit",
        value: "80 km",
      },
    ],
  } as never);
  CORE_UPLINK_CLIENT.registerContribution({
    id: "probe.guidance-plan-figures",
    contributes: "flight-plan.plan-figures",
    compute: () => [
      {
        category: "Guidance (stand-in)",
        subject: "attitude",
        series: [
          { id: "pitch", label: "Pitch", source: pitch },
          { id: "heading", label: "Heading", source: heading, dashed: true },
        ],
        unit: "°",
      },
    ],
  } as never);
}

/* The proposed "Wait until a place on the orbit", as a step kind in Add step, for a mock of how it reads. */
/* A script step, flown by a registered pilot, which the plan starts and the prediction then follows while it waits. */
function registerMockScript(): void {
  registerPilot({
    id: waitingPilot.id,
    steps: [SCRIPT_KIND],
    module: { url: "", export: "" },
    deps: [],
    settings: () => ({}),
  } as never);
  CORE_UPLINK_CLIENT.registerContribution({
    id: "mock.script-step",
    contributes: "flight-plan.steps",
    compute: () => [
      {
        id: SCRIPT_KIND,
        name: "Run rendezvous.ks",
        group: "Scripts",
        inputs: {},
      },
    ],
  } as never);
}

/*
 * Stand-in "Script" and "Wait for script" steps, flown by a script pilot that
 * stops at a read the prediction does not carry.
 */
function registerMockStoppingScript(): void {
  registerPilot({
    id: stoppingPilot.id,
    steps: [SCRIPT_STEP, WAIT_SCRIPT_STEP],
    module: { url: "", export: "" },
    deps: [],
    settings: () => ({}),
  } as never);
  const target = (inputs: Readonly<Record<string, unknown>>) =>
    `${inputs.cpu} · ${inputs.file}`;
  CORE_UPLINK_CLIENT.registerContribution({
    id: "mock.script-plan-steps",
    contributes: "flight-plan.steps",
    compute: () => [
      {
        id: SCRIPT_STEP,
        name: "Script",
        group: "Script",
        inputs: {
          cpu: { label: "CPU", default: "" },
          file: { label: "File", default: "" },
          args: { label: "Parameters", default: "", optional: true },
        },
        target,
      },
      {
        id: WAIT_SCRIPT_STEP,
        name: "Wait for script",
        group: "Script",
        inputs: {
          cpu: { label: "CPU", default: "" },
          file: { label: "File", default: "" },
        },
        target,
      },
    ],
  } as never);
}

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
        inputs: { heading: value("°", 90), clearAltitude: value("m", 10_000) },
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
        inputs: { heading: value("°", 90), clearAltitude: value("m", 10_000) },
      },
      {
        id: "s2",
        kind: "reach-orbit",
        inputs: { body: "Kerbin", periapsis: value("km", 80) },
        needsDv: value("m/s", 3_400),
      },
    ],
  },
  /* Three steps that each spend Δv on a craft fuelled to make orbit, so a column of Δv rows has a figure to line up on every card. */
  "orbit-then-raise": {
    id: "orbit-raise",
    name: "Orbit, then raise",
    reserve: 0.1,
    steps: [
      {
        id: "s1",
        kind: "launch",
        inputs: { heading: value("°", 90), clearAltitude: value("m", 10_000) },
      },
      {
        id: "s2",
        kind: "reach-orbit",
        inputs: { body: "Kerbin", periapsis: value("km", 80) },
        needsDv: value("m/s", 3_400),
      },
      {
        id: "s3",
        kind: "reach-orbit",
        inputs: { body: "Kerbin", periapsis: value("km", 120) },
        needsDv: value("m/s", 3_500),
      },
    ],
  },
};

const TO_ORBIT = PLANS["to-orbit"];
const ALL_PLANS = {
  ...PLANS,
  "ag-scet": {
    id: "ag-scet",
    name: "Launch, a fairing, then orbit",
    reserve: 0.1,
    steps: [
      TO_ORBIT.steps[0],
      {
        id: "g1",
        kind: "action-group",
        inputs: {
          group: 2,
          label: "Jettison fairing",
          when: "threshold",
          reading: "vessel.flight.altitudeAsl",
          op: ">=",
          limit: value("m", 20_000),
          sustain: value("s", 0),
          vantage: "scet",
        },
      },
      TO_ORBIT.steps[1],
    ],
  },
  "ag-received": {
    id: "ag-received",
    name: "Launch, a fairing on receipt, then orbit",
    reserve: 0.1,
    steps: [
      TO_ORBIT.steps[0],
      {
        id: "g1",
        kind: "action-group",
        inputs: {
          group: 2,
          label: "Jettison fairing",
          when: "threshold",
          reading: "vessel.flight.altitudeAsl",
          op: ">=",
          limit: value("m", 20_000),
          sustain: value("s", 0),
          vantage: "command",
        },
      },
      TO_ORBIT.steps[1],
    ],
  },
  /* rig-rf-S reaches a 150 km orbit by the planner's two burns, with a coast of over two minutes between them, which is long enough for the propellant to unsettle. */
  "rig-s-unsettled": {
    id: "rig-s-unsettled",
    name: "Kerbin orbit, propellant not settled",
    reserve: 0.1,
    steps: [
      TO_ORBIT.steps[0],
      {
        id: "s2",
        kind: "reach-orbit",
        inputs: { body: "Kerbin", periapsis: value("km", 150) },
        needsDv: value("m/s", 3_400),
        intents: [],
      },
    ],
  },
  "rig-s-settled-once": {
    id: "rig-s-settled-once",
    name: "Kerbin orbit, propellant settled once",
    reserve: 0.1,
    steps: [
      TO_ORBIT.steps[0],
      {
        id: "z1",
        kind: "settle-propellant",
        inputs: { source: "Sepratron I", duration: value("s", 5), count: 2 },
        intents: [],
      },
      {
        id: "s2",
        kind: "reach-orbit",
        inputs: { body: "Kerbin", periapsis: value("km", 150) },
        needsDv: value("m/s", 3_400),
        intents: [],
      },
    ],
  },
  "rig-s-settled-twice": {
    id: "rig-s-settled-twice",
    name: "Kerbin orbit, propellant settled twice",
    reserve: 0.1,
    steps: [
      TO_ORBIT.steps[0],
      {
        id: "z1",
        kind: "settle-propellant",
        inputs: { source: "Sepratron I", duration: value("s", 5), count: 2 },
        intents: [],
      },
      {
        id: "z2",
        kind: "settle-propellant",
        inputs: { source: "Sepratron I", duration: value("s", 5), count: 2 },
        intents: [],
      },
      {
        id: "s2",
        kind: "reach-orbit",
        inputs: { body: "Kerbin", periapsis: value("km", 150) },
        needsDv: value("m/s", 3_400),
        intents: [],
      },
    ],
  },
  "rig-s-settled-odd": {
    id: "rig-s-settled-odd",
    name: "Kerbin orbit, one motor fired",
    reserve: 0.1,
    steps: [
      TO_ORBIT.steps[0],
      {
        id: "z1",
        kind: "settle-propellant",
        inputs: { source: "Sepratron I", duration: value("s", 5), count: 1 },
        intents: [],
      },
      {
        id: "s2",
        kind: "reach-orbit",
        inputs: { body: "Kerbin", periapsis: value("km", 150) },
        needsDv: value("m/s", 3_400),
        intents: [],
      },
    ],
  },
  "a-wait-with-no-duration": {
    id: "a-wait-with-no-duration",
    name: "A wait with no duration",
    reserve: 0.1,
    steps: [{ id: "w1", kind: "wait", inputs: { duration: 40_000 as never } }],
  },
  "a-wait-with-no-time": {
    id: "a-wait-with-no-time",
    name: "A wait with no game time",
    reserve: 0.1,
    steps: [
      {
        id: "w1",
        kind: "wait",
        inputs: { until: "game time", ut: 40_000 as never },
      },
    ],
  },
  "a-long-wait": {
    id: "a-long-wait",
    name: "Eleven hours",
    reserve: 0.1,
    steps: [
      { id: "w1", kind: "wait", inputs: { duration: value("s", 40_000) } },
    ],
  },
  "script-after-orbit": {
    id: "script-after-orbit",
    name: "Orbit, then a script",
    reserve: 0.1,
    steps: [
      ...TO_ORBIT.steps,
      { id: "k1", kind: SCRIPT_KIND, inputs: {} },
      { id: "w1", kind: "wait", inputs: { duration: 600 } },
    ],
  },
  "script-stops-mid-flight": {
    id: "script-stops-mid-flight",
    name: "Orbit on launch.ks",
    reserve: 0.1,
    steps: [
      {
        id: "k1",
        kind: SCRIPT_STEP,
        inputs: { cpu: "main", file: "launch.ks", args: "" },
      },
      {
        id: "kw",
        kind: WAIT_SCRIPT_STEP,
        inputs: { cpu: "main", file: "launch.ks" },
      },
      TO_ORBIT.steps[1],
    ],
  },
  "script-after-target": {
    id: "script-after-target",
    name: "Orbit, a target, then a script",
    reserve: 0.1,
    steps: [
      ...TO_ORBIT.steps,
      {
        id: "p1",
        kind: "target",
        inputs: { target: "Kerbin Station" },
      },
      { id: "k1", kind: SCRIPT_KIND, inputs: {} },
      { id: "w1", kind: "wait", inputs: { duration: 600 } },
    ],
  },
  "to-orbit-settled-motor": {
    id: "orbit-settled-motor",
    name: "Kerbin orbit, propellant settled",
    reserve: 0.1,
    steps: [
      TO_ORBIT.steps[0],
      {
        id: "s1b",
        kind: "settle-propellant",
        inputs: { source: "Sepratron I", duration: value("s", 5), count: 1 },
        intents: [],
      },
      TO_ORBIT.steps[1],
    ],
  },
  "to-orbit-settled": {
    id: "orbit-settled",
    name: "Kerbin orbit, propellant settled",
    reserve: 0.1,
    steps: [
      TO_ORBIT.steps[0],
      {
        id: "s1b",
        kind: "settle-propellant",
        inputs: { source: "RCS", duration: value("s", 1), count: 1 },
        intents: [],
      },
      TO_ORBIT.steps[1],
    ],
  },
  "take-off": {
    id: "take-off",
    name: "Take off",
    reserve: 0.1,
    steps: [
      {
        id: "s1",
        kind: "take-off",
        inputs: { pitch: value("°", 12), until: value("m", 150) },
      },
    ],
  },
  "to-mun": {
    id: "mun",
    name: "Mun transfer",
    reserve: 0.1,
    steps: [
      ...TO_ORBIT.steps,
      {
        id: "s3",
        kind: "transfer",
        inputs: { to: "Mun", arrivalPeriapsis: value("m", 15_000) },
        needsDv: value("m/s", 860),
      },
    ],
  },
  /* Past the Mun with no burn there, and back down onto Kerbin. */
  "mun-flyby-and-back": {
    id: "mun-flyby",
    name: "Mun flyby and back",
    reserve: 0.1,
    steps: [
      ...TO_ORBIT.steps,
      {
        id: "s3",
        kind: "transfer",
        inputs: { to: "Mun", arrivalPeriapsis: value("m", 15_000) },
        needsDv: value("m/s", 870),
      },
      { id: "s4", kind: "land", inputs: { on: "Kerbin" } },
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
        inputs: { to: "Mun", arrivalPeriapsis: value("m", 15_000) },
        needsDv: value("m/s", 860),
      },
      {
        id: "s4",
        kind: "reach-orbit",
        inputs: { body: "Mun", periapsis: value("m", 10_000) },
        needsDv: value("m/s", 310),
      },
      {
        id: "s5",
        kind: "land",
        inputs: { on: "Mun" },
        needsDv: value("m/s", 580),
      },
    ],
  },
};

/**
 * The editor's payloads with a part added to the upper stack, on the probe
 * core and never staged, with the figures the part's config gives. `resources`
 * are its tanks, by name, with the amount, the most it holds and the density
 * in tonnes a unit.
 */
function withPart(
  wire: typeof editor,
  spec: {
    name: string;
    title: string;
    dryMass: number;
    resources?: Record<string, { amount: number; density: number }>;
    engines?: unknown[];
    rcs?: unknown[];
  },
): typeof editor {
  const core = wire.parts.parts.find((p) => p.name.startsWith("probeCoreOcto"));
  const physics = wire.physics.parts.find((p) => p.id === core?.id);
  if (!core || !physics) return wire;
  const id = String(1_000_300_000 + wire.parts.parts.length);
  const resources = spec.resources ?? {};
  wire.parts.parts.push({
    ...structuredClone(core),
    id,
    parentId: core.id,
    name: spec.name,
    title: spec.title,
    dryMass: spec.dryMass,
    inverseStage: -1,
    modules: [],
    resources: Object.fromEntries(
      Object.entries(resources).map(([name, r]) => [
        name,
        { amount: r.amount, maxAmount: r.amount },
      ]),
    ),
  } as never);
  wire.physics.parts.push({
    ...structuredClone(physics),
    id,
    resources: Object.entries(resources).map(([name, r]) => ({
      name,
      density: r.density,
    })),
    stackAttachments: [],
    engines: spec.engines ?? [],
    rcs: spec.rcs ?? [],
    reactionWheel: null,
    power: [],
  } as never);
  const held = Object.values(resources).reduce(
    (sum, r) => sum + r.amount * r.density,
    0,
  );
  return {
    ...wire,
    craft: {
      ...wire.craft,
      mass: wire.craft.mass + spec.dryMass + held,
      centreOfMass: null,
      dvReady: false,
      deltaV: null,
      stages: [],
    },
  } as unknown as typeof editor;
}

const key = (time: number, value: number) => ({
  time,
  value,
  inTangent: 0,
  outTangent: 0,
});
const push = (x: number, y: number, z: number) => ({ x, y, z });

/** The RV-105 RCS thruster block as its config gives it: 1 kN a thruster, 240 s in vacuum, burning MonoPropellant at 0.004 t a unit. Four blocks, each with a thruster pushing each way along the craft and across it, and 30 units of monopropellant on the first. */
function withBlocks(wire: typeof editor): typeof editor {
  let out = wire;
  for (let i = 0; i < 4; i++)
    out = withPart(out, {
      name: "rcsBlockRV-105",
      title: "RV-105 RCS Thruster Block",
      dryMass: 0.04,
      resources:
        i === 0 ? { MonoPropellant: { amount: 30, density: 0.004 } } : {},
      rcs: [
        {
          thrusterPower: 1,
          thrustPercentage: 100,
          fullThrust: false,
          fullThrustMin: 0.2,
          propellants: [{ name: "MonoPropellant", ratio: 1 }],
          ispCurve: [key(0, 240), key(1, 100), key(4, 0.001)],
          thrusterDirections: [
            push(0, 1, 0),
            push(0, -1, 0),
            push(1, 0, 0),
            push(-1, 0, 0),
          ],
        },
      ],
    });
  return out;
}

/** The Vernor Engine as its config gives it: an RCS module of 12 kN, 260 s in vacuum, drawing LiquidFuel and Oxidizer from the craft's tanks at 0.9 to 1.1. One thruster along the craft. */
function withVernor(wire: typeof editor): typeof editor {
  return withPart(wire, {
    name: "vernierEngine",
    title: "Vernor Engine",
    dryMass: 0.08,
    rcs: [
      {
        thrusterPower: 12,
        thrustPercentage: 100,
        fullThrust: false,
        fullThrustMin: 0.2,
        propellants: [
          { name: "LiquidFuel", ratio: 0.9 },
          { name: "Oxidizer", ratio: 1.1 },
        ],
        ispCurve: [key(0, 260), key(1, 140), key(5, 0.001)],
        thrusterDirections: [push(0, 1, 0)],
      },
    ],
  });
}

/** The Sepratron I as its config gives it: a solid motor of 18 kN, 154 s in vacuum, with 8 units of SolidFuel at 0.0075 t a unit, which burns about five seconds. */
function withMotor(wire: typeof editor): typeof editor {
  return withPart(wire, {
    name: "sepMotor1",
    title: "Sepratron I",
    dryMass: 0.0125,
    resources: { SolidFuel: { amount: 8, density: 0.0075 } },
    engines: [
      {
        maxThrust: 18,
        thrustPercentage: 100,
        throttleLocked: true,
        propellants: [{ name: "SolidFuel", ratio: 1 }],
        ispCurve: [key(0, 154), key(1, 118), key(6, 0.001)],
        gimbalRange: 0,
        thrustPosition: push(0, 0, 0),
        thrustDirection: push(0, 1, 0),
        atmCurve: [],
        velCurve: [],
        accelerationSpeed: null,
        decelerationSpeed: null,
      },
    ],
  });
}

/** rig-rf-S's payloads with its Sepratron I motors out of the staging. */
function unstageMotors(wire: typeof editor): typeof editor {
  for (const part of wire.parts.parts)
    if (part.title === "Sepratron I")
      (part as { inverseStage: number }).inverseStage = -1;
  return wire;
}

/** The craft with the command part holding what a scene says, each resource shaped like the charge it already holds, and no other part holding charge. */
function withCommandResources<Wire extends { parts: { parts: unknown[] } }>(
  wire: Wire,
  held: Record<string, readonly [number, number]> | undefined,
): Wire {
  if (!held) return wire;
  const parts = wire.parts.parts as {
    modules: string[];
    resources: Record<string, Record<string, unknown>>;
  }[];
  const command =
    parts.find((p) => p.modules.includes("ModuleCommand")) ?? parts[0];
  const template = command.resources.ElectricCharge ?? {};
  /* The charge the command part is given is all the craft holds. */
  if (held.ElectricCharge)
    for (const p of parts)
      if (p !== command && p.resources.ElectricCharge)
        p.resources.ElectricCharge = {
          ...p.resources.ElectricCharge,
          amount: 0,
          maxAmount: 0,
        };
  for (const [name, [amount, max]] of Object.entries(held))
    command.resources[name] = { ...template, amount, maxAmount: max };
  return wire;
}

/** The two-stage craft's payloads with two of the single-stage craft's parachute on its probe core, one stacked on top and one on its side. Every other part stages one step earlier, so the parachutes are the last thing staged. */
function withUpperStageChute(): typeof editor {
  const wire = structuredClone(editor);
  const from = chuteEditor as unknown as typeof editor;
  const chute = from.parts.parts.find((p) => p.name === "parachuteSingle");
  const chutePhysics = from.physics.parts.find((p) => p.id === chute?.id);
  const root = wire.parts.parts.find((p) => p.parentId === null);
  const rootPhysics = wire.physics.parts.find((p) => p.id === root?.id);
  if (!chute || !chutePhysics || !root || !rootPhysics) return wire;
  for (const part of wire.parts.parts)
    if (part.inverseStage >= 0) part.inverseStage += 1;
  const stacked = structuredClone(chute);
  stacked.parentId = root.id as never;
  const stackedPhysics = structuredClone(chutePhysics);
  stackedPhysics.stackAttachments = stackedPhysics.stackAttachments.map(
    (a) => ({ ...a, partId: root.id }),
  );
  (rootPhysics.stackAttachments as unknown[]).push({
    partId: stacked.id,
    direction: { x: 0, y: 1, z: 0 },
  });
  const side = structuredClone(stacked);
  side.id = `${stacked.id}1`;
  side.position = { ...side.position, x: 0.6, y: 0 };
  const sidePhysics = structuredClone(chutePhysics);
  sidePhysics.id = side.id;
  sidePhysics.stackAttachments = [];
  wire.parts.parts.push(stacked, side);
  wire.physics.parts.push(stackedPhysics, sidePhysics);
  wire.craft.mass += 2 * chute.dryMass;
  wire.craft.dryMass += 2 * chute.dryMass;
  return wire;
}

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
  kind: "drain" | "panels" | "rtg",
  commandDrawMoved = false,
  device?: {
    on: boolean;
    rate: number;
    charge: number;
    unknown?: boolean;
    ranged?: boolean;
  },
): typeof editor {
  const flow = (
    module: string,
    flowKind: string,
    rate: number,
    demand: string,
    panel: unknown = null,
    on = true,
  ) => ({ module, kind: flowKind, rate, onByDefault: on, demand, panel });
  const rows: Record<string, unknown[]> = {
    probeCoreOcto: [
      flow(
        "ModuleCommand",
        "command",
        commandDrawMoved ? 0 : -0.0277778,
        "constant",
      ),
      flow("ModuleReactionWheel", "reactionWheel", -0.03, "steering"),
      ...(device && !device.unknown && !device.ranged
        ? [
            flow(
              "ModuleLight",
              "light",
              -device.rate,
              "constant",
              null,
              device.on,
            ),
          ]
        : []),
      ...(kind === "rtg"
        ? [flow("ModuleGenerator", "generator", 0.75, "constant")]
        : []),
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
  /* The game gives each resource its own display name on the wire, which this recorded craft predates. */
  const DISPLAY: Record<string, string> = {
    ElectricCharge: "Electric Charge",
    LiquidFuel: "Liquid Fuel",
    Oxidizer: "Oxidizer",
  };
  for (const part of wire.physics.parts as unknown as {
    resources: { name: string; displayName?: string }[];
  }[])
    for (const r of part.resources)
      if (DISPLAY[r.name]) r.displayName = DISPLAY[r.name];
  const named = new Map(wire.parts.parts.map((p) => [p.id, p.name]));
  for (const part of wire.physics.parts as unknown as {
    id: string;
    power?: unknown[];
  }[]) {
    const name = (named.get(part.id) ?? "").replace(/\.v2$/, "");
    part.power = rows[name] ?? [];
  }
  if (device?.unknown && !device.ranged) {
    /* A device the craft does not say the state of, declared as an Uplink's model would. */
    const part = wire.parts.parts.find((p) =>
      p.name.startsWith("probeCoreOcto"),
    );
    const rate = device.rate;
    registerPredictionModel({
      id: "probe.unknown-device",
      deps: [],
      build: () => ({
        id: "probe.unknown-device",
        switches: [{ id: "device", partId: part?.id ?? "", label: "Scanner" }],
        resources: [
          {
            partId: part?.id ?? "",
            resource: "ElectricCharge",
            perSecond: -rate,
            switch: "device",
          },
        ],
        conditions: [
          {
            id: "unknown-out",
            resource: "ElectricCharge",
            atOrBelow: 0,
            effects: ["no-control"],
            mark: "Out of power",
          },
        ],
      }),
    } as never);
  }
  if (device?.ranged) {
    const part = wire.parts.parts.find((p) =>
      p.name.startsWith("probeCoreOcto"),
    );
    const draws = (perSecond: number) => ({
      id: "probe.ranged-device",
      resources: [
        {
          partId: part?.id ?? "",
          resource: "ElectricCharge",
          perSecond: -perSecond,
        },
      ],
    });
    registerPredictionModel({
      id: "probe.ranged-device",
      deps: [],
      build: () => ({
        ...draws(device.rate),
        bounds: {
          least: draws(device.rate / 2),
          most: draws(device.rate * 1.5),
        },
      }),
    } as never);
  }
  if (device) {
    const core = wire.parts.parts.find((p) =>
      p.name.startsWith("probeCoreOcto"),
    );
    const ec = (
      core?.resources as Record<string, { amount: number; maxAmount: number }>
    ).ElectricCharge;
    ec.amount = device.charge;
    ec.maxAmount = device.charge;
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

/** The plane's editor payloads, with the main wheels moved to `mainAt` along the craft when given. */
function planeWith(
  mainAt: number | undefined,
  fault?: "no-wheels" | "island",
): typeof editor {
  const wire = structuredClone(planeWire) as unknown as typeof editor;
  if (fault === "no-wheels")
    for (const part of wire.physics.parts)
      (part as { wheel?: unknown }).wheel = null;
  if (fault === "island") wire.launch.siteName = "Island Airfield";
  if (mainAt !== undefined)
    for (const part of wire.parts.parts)
      if (part.name.startsWith("main-")) part.position.z = mainAt;
  return wire;
}

let flownByScript = false;
let wanted = 0;
let newest: PredictionInput | undefined;
/* The scene's number of drawn batches, when it gives one. */
let sceneBatches: number | undefined;
let waitingScript = false;
let stoppingScript = false;
const pilotNow = () =>
  stoppingScript
    ? stoppingPilot
    : waitingScript
      ? waitingPilot
      : flownByScript
        ? twoStagePilot
        : undefined;
/* The newest prediction asked for, which settles once every one of its runs has flown. */
let flying: Promise<unknown> | undefined;
/* The flights are swept for contact through the contact worker's own handler, in the page's thread, which the page waits on as it waits on a prediction. */
const contactSweeper = inThreadContactSweeper();
/* The pilot the newest prediction asked for, as the worker would be asked to load it. */
let asked: Pick<
  PredictionRequest,
  "pilot" | "pilotSettings" | "relay" | "aero" | "waitEnds"
> = {};
/* The aero model a request names, loaded as the worker would load it. */
async function aeroOf(
  ref: PredictionRequest["aero"],
): Promise<{ aero?: AeroModel; aeroData?: unknown }> {
  if (!ref) return {};
  const loaded = (await import(/* @vite-ignore */ ref.module.url)) as Record<
    string,
    AeroModel
  >;
  return { aero: loaded[ref.module.export], aeroData: ref.data };
}
async function registered(
  request: Pick<
    PredictionRequest,
    "pilot" | "pilotSettings" | "relay" | "aero" | "waitEnds"
  >,
): Promise<{
  waitEnds?: PredictOptions["waitEnds"];
  pilot: Pilot | undefined;
  pilotSettings?: unknown;
  link?: PilotLink;
  aero?: AeroModel;
  aeroData?: unknown;
}> {
  const aero0 = await aeroOf(request.aero);
  const waitEnds = await Promise.all(
    (request.waitEnds ?? []).map(async (ref) => {
      const held = (
        globalThis as unknown as {
          __waitEndModules?: Record<string, Record<string, unknown>>;
        }
      ).__waitEndModules?.[ref.id]?.[ref.module.export];
      const provider = (held ??
        (
          (await import(/* @vite-ignore */ ref.module.url)) as Record<
            string,
            unknown
          >
        )[ref.module.export]) as never;
      const send = request.relay;
      return {
        steps: new Set(ref.steps),
        provider,
        settings: ref.settings,
        ...(ref.relayed && send
          ? {
              link: {
                send: (message: unknown) => send({ waitEnd: ref.id, message }),
              },
            }
          : {}),
      };
    }),
  );
  const aero = { ...aero0, ...(waitEnds.length > 0 ? { waitEnds } : {}) };
  if (!request.pilot || waitingScript || stoppingScript)
    return { pilot: pilotNow(), ...aero };
  const loaded = (await import(/* @vite-ignore */ request.pilot.url)) as Record<
    string,
    Pilot
  >;
  const relay = request.relay;
  return {
    ...aero,
    pilot: loaded[request.pilot.export],
    pilotSettings: request.pilotSettings,
    ...(relay ? { link: { send: relay } } : {}),
  };
}
let handOn = asTheWorkerHandsOn({});
/** A scene that draws the page while its prediction is still flying: the prediction asked for never answers. */
let predictionNeverAnswers = false;
const inThread: PredictionClient = {
  predict: ((request: PredictionRequest | FramedRequest) => {
    if (predictionNeverAnswers) return new Promise(() => {});
    const {
      input,
      onPartial,
      pilot,
      pilotSettings,
      relay,
      aero,
      waitEnds,
      paths,
    } = request;
    const mine = ++wanted;
    newest = input;
    asked = { pilot, pilotSettings, relay, aero, waitEnds };
    const hand = asTheWorkerHandsOn(request);
    handOn = hand;
    const flight = (async () =>
      predict(input, {
        paths,
        ...(await registered(asked)),
        ...(sceneBatches !== undefined ? { batches: sceneBatches } : {}),
        onPartial: onPartial && ((p) => onPartial(hand.each(p) as never)),
        cancelled: () => mine !== wanted,
      }).then(hand.each))();
    flying = flight;
    return flight;
  }) as PredictionClient["predict"],
  balance: async ({ craft, attack, hangar, aero }) => {
    const { aero: model, aeroData } = await aeroOf(aero);
    const found = resolveAero(craft.aerodynamics, model);
    return found
      ? balanceOf(craft, attack, hangar, { model: found, data: aeroData })
      : undefined;
  },
  full: async (run) =>
    newest
      ? handOn.run(
          await flyRun(newest, run, {
            ...(await registered(asked)),
            paths: keplerSource,
          }),
        )
      : undefined,
  cancel: () => {
    wanted += 1;
  },
  dispose: () => {},
};

/**
 * The client a wired scene predicts through: the page's own thread by default, or
 * a real Worker where the render was asked for one, which the page then waits on
 * as it waits on its own thread.
 */
let workerClient: PredictionClient | undefined;
function predictionClient(): PredictionClient {
  if (
    !(globalThis as { __realPredictionWorker?: boolean }).__realPredictionWorker
  )
    return inThread;
  if (!workerClient) {
    const real = createPredictionClient(
      new Worker("/prediction-worker.js", { type: "module" }),
    );
    workerClient = {
      ...real,
      predict: ((request: FramedRequest) => {
        const flight = real.predict(request);
        flying = flight;
        return flight;
      }) as PredictionClient["predict"],
    };
  }
  return workerClient;
}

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
let unfollowHost: (() => void) | undefined;

/** Stores the plan a scene opens with, so the Flight Plan reads it as it would a saved one. */
/** The to-orbit plan ending with a Maneuver step, on the flight's node when the scene places it. */
function maneuverPlan(
  scene: Scene,
  aloftWire: ReturnType<typeof flightWire> | undefined,
) {
  const node = aloftWire?.["vessel.maneuver"].nodes[0];
  const launchUt = (aloftWire?.["vessel.identity"] as { launchUt?: number })
    ?.launchUt;
  return {
    ...TO_ORBIT,
    id: "orbit-and-maneuver",
    steps: [
      ...TO_ORBIT.steps,
      {
        id: "s3",
        kind: "maneuver",
        inputs:
          scene.placedManeuver && node && launchUt !== undefined
            ? {
                at: value("s", Number(node.ut) - launchUt),
                prograde: value("m/s", Number(node.dvPrograde)),
                normal: value("m/s", 0),
                radial: value("m/s", 0),
                node: String(node.id),
              }
            : {
                at: value("s", 2_400),
                prograde: value("m/s", 860),
                normal: value("m/s", 0),
                radial: value("m/s", 0),
              },
        needsDv: value("m/s", 860),
      },
    ],
  };
}

/** The game save every scene is in. */
const SAVE = "Probe";

/**
 * The applied-plan record that applies `planId` to whichever craft the scene
 * draws: every recorded craft by its name in either editor, and the vessel in
 * flight where there is one.
 */
function appliedTo(
  scene: Scene,
  planId: string,
  flying?: string,
): Record<string, string> {
  const wires: unknown[] = [
    editor,
    chuteEditor,
    rigS,
    planeWire,
    highlandEditor,
    heliElectricEditor,
    heliEngineEditor,
    armRoverEditor,
    scene.capture?.editor,
    scene.editorWire,
  ];
  const names = wires.flatMap((wire) => {
    const name = (wire as { craft?: { name?: string } } | undefined)?.craft
      ?.name;
    return name ? [name] : [];
  });
  return Object.fromEntries([
    ...names.flatMap((name) => [
      [`${SAVE}/craft:VAB/${name}`, planId],
      [`${SAVE}/craft:SPH/${name}`, planId],
    ]),
    ...(flying ? [[`${SAVE}/${flying}`, planId]] : []),
  ]);
}

function storeScenePlan(
  scene: Scene,
  aloftWire?: ReturnType<typeof flightWire>,
): void {
  if (scene.steps) {
    const plan = {
      id: "custom",
      name: "Custom",
      reserve: 0.1,
      steps: scene.steps,
    };
    const flying = (
      aloftWire?.["vessel.identity"] as { vesselId?: string } | undefined
    )?.vesselId;
    localStorage.setItem("gonogo.flightPlans", JSON.stringify([plan]));
    localStorage.setItem(
      "gonogo.flightPlans.applied",
      JSON.stringify(appliedTo(scene, plan.id, flying)),
    );
    return;
  }
  if (scene.waitPlan) {
    localStorage.setItem("gonogo.flightPlans", JSON.stringify([WAIT_PLAN]));
    localStorage.setItem(
      "gonogo.flightPlans.applied",
      JSON.stringify(appliedTo(scene, WAIT_PLAN.id, "fixture")),
    );
    return;
  }
  if (scene.plan !== "none") {
    const chosen =
      scene.plan === "to-orbit-and-a-maneuver"
        ? maneuverPlan(scene, aloftWire)
        : scene.plan === "to-orbit-and-a-module-step"
          ? {
              ...TO_ORBIT,
              id: "orbit-and-module-step",
              steps: [
                {
                  ...TO_ORBIT.steps[0],
                  inputs: {
                    ...TO_ORBIT.steps[0].inputs,
                    heading: value("°", scene.heading ?? 90),
                  },
                },
                ...TO_ORBIT.steps.slice(1),
                {
                  id: "s3",
                  kind: scene.moduleStep?.kind ?? "",
                  inputs: scene.moduleStep?.inputs ?? {},
                },
              ],
            }
          : ALL_PLANS[scene.plan];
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
            },
            ...chosen.steps.slice(2),
          ],
        }
      : scene.uplinkStepInPlan
        ? {
            ...chosen,
            steps: [
              ...chosen.steps,
              {
                id: "s9",
                kind: "probe.ascent",
                inputs: { altitude: 80_000 },
              },
            ],
          }
        : chosen;
    localStorage.setItem("gonogo.flightPlans", JSON.stringify([plan]));
    localStorage.setItem(
      "gonogo.flightPlans.applied",
      JSON.stringify(
        appliedTo(scene, plan.id, aloftWire ? "fixture" : undefined),
      ),
    );
  }
}

async function render(scene: Scene): Promise<void> {
  sceneBatches = scene.batches;
  const now = scene.now ?? NOW_UT;
  const host = document.getElementById("root");
  if (!host) throw new Error("#root missing");
  root?.unmount();
  unfollowHost?.();
  unfollowHost = undefined;
  exitScreenMode();
  setPlanningFrom(undefined);
  release?.();
  release = undefined;
  nodeAt = undefined;
  localStorage.clear();

  /* What the scene draws from: its capture when it has one, else the recorded two-stage craft and the stock world. */
  const baseEditor = (scene.capture?.editor ?? editor) as typeof editor;
  const baseWorld = (scene.capture?.world ?? world) as typeof world;

  registerStockBodies(scene.bodies);
  clearPredictionModels();
  clearAeroModels();
  if (scene.aeroModel === "waiting" && scene.aerodynamics)
    registerAeroModel({
      id: scene.aerodynamics,
      module: { url: "data:text/javascript,", export: "none" },
      deps: [],
      data: () => null,
    });
  if (scene.aeroModule && scene.aerodynamics) {
    const url = URL.createObjectURL(
      new Blob([scene.aeroModule.source], { type: "text/javascript" }),
    );
    const loaded = (await import(/* @vite-ignore */ url)) as {
      input: (topics: Record<string, unknown>) => unknown;
    };
    registerAeroModel({
      id: scene.aerodynamics,
      module: { url, export: "model" },
      deps: scene.aeroModule.deps as never,
      ...(scene.aeroModule.requires
        ? { requires: scene.aeroModule.requires }
        : {}),
      data: loaded.input as never,
    });
  }
  for (const model of FROM_MODULES) registerPredictionModel(model);
  if (scene.scannerStops) {
    const { partId, perSecond, device, stepKind, unknownState } =
      scene.scannerStops;
    registerPredictionModel({
      id: "probe.scanner-stops",
      deps: [],
      build: () => ({
        id: "probe.scanner-stops",
        switches: [
          {
            id: device,
            partId,
            label: "Scanner",
            ...(unknownState ? {} : { initially: true }),
            stopsWhenShort: {
              resource: "ElectricCharge",
              stopsAtOrBelow: 0,
              restartsAtShare: 0.99,
            },
          },
        ],
        resources: [
          {
            partId,
            resource: "ElectricCharge",
            perSecond: -perSecond,
            switch: device,
            when: {
              kind: "plan-step" as const,
              stepKind,
            },
          },
        ],
      }),
    });
  }
  if (scene.engineModel) {
    const rule: Omit<PredictionEngineRule, "partId"> =
      scene.engineModel === "ground-only"
        ? { groundOnly: true }
        : {
            ullage: {
              settings: {
                stabilityPower: 0.5,
                naturalDiffusionAccThreshold: 0.005,
                naturalDiffusionRateX: 0.05,
                naturalDiffusionRateY: 0.06,
                translateAxialCoefficientX: 0.3,
                translateAxialCoefficientY: 1.5,
                translateSidewayCoefficientX: 0.05,
                translateSidewayCoefficientY: 0.03,
                rotateYawPitchCoefficientX: 0.018,
                rotateYawPitchCoefficientY: 0.012,
                rotateRollCoefficientX: 0.018,
                rotateRollCoefficientY: 0.024,
              },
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
  if (scene.sections) registerStandInSections(scene.longSection);
  if (scene.uplinkSteps) registerStandInSteps();
  if (scene.figures) registerStandInFigures();
  if (scene.mockPlaceStep) registerMockPlaceStep();
  if (scene.kosWait) registerMockScript();
  if (scene.scriptStops) registerMockStoppingScript();
  realTrack = scene.realTrack ?? [];
  flownByScript = scene.realTrack !== undefined;
  waitingScript = scene.kosWait === true;
  stoppingScript = scene.scriptStops === true;
  const live = setupStreamFixture({ pinnedUt: now });
  const refuseBodies = scene.refuseBodies;
  let askedFrom: number | undefined;
  setPathSource(
    scene.failBodies
      ? {
          ...keplerSource,
          bodies: async (ask, listed) => {
            if (listed?.turning) throw new Error("the game did not answer");
            return keplerSource.bodies(ask, listed);
          },
        }
      : scene.noOrientation || scene.orientationEndsAfter !== undefined
        ? {
            ...keplerSource,
            bodies: async (ask, listed) => {
              const answer = await keplerSource.bodies(ask, listed);
              askedFrom = Math.min(askedFrom ?? ask.uts[0], ask.uts[0]);
              return answer.kind === "states"
                ? {
                    kind: "states",
                    states: answer.states.map((s) =>
                      scene.orientationEndsAfter !== undefined &&
                      s.ut <= (askedFrom ?? now) + scene.orientationEndsAfter
                        ? s
                        : (({ orientation: _turned, ...place }) => place)(s),
                    ),
                  }
                : answer;
            },
          }
        : refuseBodies
          ? {
              ...keplerSource,
              bodies: async (ask, listed) =>
                ask.answer === "accurate"
                  ? { kind: "refused", refusal: refuseBodies }
                  : keplerSource.bodies(ask, listed),
            }
          : keplerSource,
  );
  setContactSweeper(
    scene.wired && !scene.noSweeper ? contactSweeper : undefined,
  );
  predictionNeverAnswers = scene.unfinished === true;
  setPredictionClient(scene.wired ? predictionClient() : undefined);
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
  const aloftWire = scene.flight
    ? scene.flightWire
      ? (structuredClone(scene.flightWire) as unknown as ReturnType<
          typeof flightWire
        >)
      : integrated(
          flightWire(
            (scene.power
              ? withPower(
                  withCommandResources(
                    structuredClone(baseEditor),
                    scene.partResources,
                  ),
                  scene.power,
                  scene.commandDrawMoved,
                  scene.device,
                )
              : withCommandResources(
                  structuredClone(baseEditor),
                  scene.partResources,
                )) as never,
            structuredClone(baseWorld["trackingStation.bodies"]) as never,
            now,
            {
              node: scene.flight.node
                ? ((await transferNodeFor(
                    structuredClone(
                      baseWorld["trackingStation.bodies"],
                    ) as never,
                    now,
                  )) ?? false)
                : false,
              ...(scene.flight.body ? { body: scene.flight.body } : {}),
              ...(scene.flight.altitude !== undefined
                ? { altitude: scene.flight.altitude }
                : {}),
            },
          ),
          scene.integratedPlanner,
        )
    : undefined;
  if (aloftWire && scene.flight?.situation !== undefined)
    Object.assign(aloftWire["vessel.identity"] as object, {
      situation: scene.flight.situation,
    });
  storeScenePlan(scene, aloftWire);
  for (const [key, stored] of Object.entries(scene.storage ?? {}))
    localStorage.setItem(key, JSON.stringify(stored));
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
            w={tile.units?.w ?? Math.round(tile.w / 75)}
            h={tile.units?.h ?? Math.round(tile.h / 40)}
            config={config}
          />
        </WidgetShell>
      </div>
    );
  });

  /* The Domains the scene says are present, so a section an extra module gates on one is offered in the pane. */
  const domains = createDomainAvailabilityStore();
  for (const domain of scene.available ?? [])
    domains.setAvailable(domain, true);
  /* Review only: the scan badge moved beside the body name, where Ground Track's own chip used to sit, to see the two positions side by side. */
  if ((scene as { badgeInToolbar?: boolean }).badgeInToolbar) {
    const labels =
      /^(IMAGING|TOO LOW|TOO HIGH|OUT OF RANGE|SCANNERS OFF|NO LIGHT)/;
    setInterval(() => {
      const badge = [...document.querySelectorAll("span")].find(
        (el) => el.children.length === 0 && labels.test(el.textContent ?? ""),
      );
      const name = [...document.querySelectorAll("span")].find(
        (el) => el.children.length === 0 && el.textContent === "Kerbin",
      );
      const chip = badge?.closest("[class]") ? badge : undefined;
      if (!chip || !name?.parentElement) return;
      const shell = chip.parentElement as HTMLElement;
      if (name.parentElement.contains(shell)) return;
      name.parentElement.insertBefore(shell, name.nextSibling);
    }, 100);
  }
  let asStation: Scene["station"];
  const tree = () => (
    <ThemeHost>
      <DomainAvailabilityContext.Provider value={domains}>
        <ScreenProvider value="main">
          <ModalProvider>
            <live.Provider>
              <CoverageMaskCacheProvider>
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
                      // The screen's own layout keeps clear of the Timeline, and its tiles of the docked pane, as the main screen's do.
                      padding: `var(--gap-mission-bar) var(--gutter-screen) calc(var(--gap-mission-bar) + var(--mode-foot-height, 0px)) var(--gutter-screen)`,
                      boxSizing: "border-box",
                    }}
                  >
                    <ModeFrame
                      titleFor={
                        asStation === "after"
                          ? undefined
                          : asStation === "before"
                            ? (mode) => mode.name
                            : () =>
                                scene.flight
                                  ? "Two Stage"
                                  : scene.title
                                    ? scene.title
                                    : scene.craft
                                      ? scene.craft
                                      : scene.plane
                                        ? "Test plane"
                                        : baseEditor.craft.name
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
                      <ClearOfPane>
                        <OverlayAs mode={scene.overlayMode}>
                          {layouts ? (
                            <div style={{ paddingTop: GRID_GAP }}>
                              {layouts}
                            </div>
                          ) : (
                            <HarnessGrid
                              cells={tiles.map((tile, i) => ({
                                key: scene.tiles[i].id,
                                w: scene.tiles[i].w,
                                h: scene.tiles[i].h,
                                node: tile,
                              }))}
                            />
                          )}
                        </OverlayAs>
                      </ClearOfPane>
                    </ModeFrame>
                  </div>
                </ReplaySessionProvider>
              </CoverageMaskCacheProvider>
            </live.Provider>
          </ModalProvider>
        </ScreenProvider>
      </DomainAvailabilityContext.Provider>
    </ThemeHost>
  );
  root = createRoot(host);
  root.render(tree());
  await new Promise((r) => setTimeout(r, 50));

  const aloft = scene.flight;
  live.emit("spaceCenter.scene", { scene: aloft ? "Flight" : "Editor" });
  live.emit("ksp.saves", {
    save: SAVE,
    quicksave: null,
    previousQuicksave: null,
  });
  /* In flight every screen is live as the mod says, and this one plans by itself. */
  if (aloft) {
    live.emit("mode.state" as never, liveState as never, {
      validAt: now - 10_000,
    });
    if (aloft.planning) {
      enterScreenMode({
        mode: "planning",
        name: "Planning",
        answers: "craft",
        modelled: true,
      });
      if (scene.planFrom !== undefined) setPlanningFrom(now + scene.planFrom);
    }
  } else {
    /* The editor is live as the mod says, and this screen plans by itself unless the scene keeps it live. */
    live.emit("mode.state" as never, liveState as never, {
      validAt: now - 10_000,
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
  live.subscribe("ksp.saves");
  live.emit(
    "ksp.saves",
    { save: "Probe", quicksave: null, previousQuicksave: null },
    { validAt: now },
  );
  /* The bodies, launch sites and places of interest as a real game sent them. */
  for (const [topic, payload] of Object.entries(scene.world ?? baseWorld)) {
    live.subscribe(topic as never);
    live.emit(
      topic as never,
      structuredClone(payload) as never,
      worldEmitOptions(scene.capture !== undefined, now),
    );
  }
  for (const [topic, payload] of Object.entries(scene.extraWorld ?? {})) {
    live.subscribe(topic as never);
    live.emit(topic as never, structuredClone(payload) as never, {
      validAt: now,
    });
  }
  /* Review only: a base layer that stops withholding the stock texture, which the app never does while the Domain is live. */
  if ((scene as { stockBase?: boolean }).stockBase)
    for (const a of getAugmentsForSlot("ground-track.base"))
      a.suppressesVanillaBase = false;
  const unvisited = (scene as { unvisited?: string[] }).unvisited;
  if (unvisited?.length) {
    const listed = structuredClone(baseWorld["trackingStation.bodies"]) as {
      bodies: { name: string; visited?: boolean }[];
    };
    for (const b of listed.bodies)
      if (unvisited.includes(b.name)) b.visited = false;
    live.emit("trackingStation.bodies" as never, listed as never, {
      validAt: now,
    });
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
  const sayWarp = (rate: number) => {
    live.subscribe("time.warp" as never);
    live.emit(
      "time.warp" as never,
      {
        warpRate: rate,
        warpRateIndex: rate > 1 ? 3 : 0,
        warpMode: 0,
        paused: false,
      } as never,
      { validAt: now },
    );
  };
  if (aloft && scene.warp && !scene.warp.after) sayWarp(scene.warp.rate);
  if (aloft && aloftWire) {
    const wire = aloftWire;
    for (const [topic, payload] of Object.entries(wire)) {
      live.subscribe(topic as never);
      live.emit(topic as never, payload as never, { validAt: now });
    }
    const ut = wire["vessel.maneuver"].nodes[0]?.ut;
    nodeAt = typeof ut === "number" ? ut : undefined;
  }
  const roboticsCrafts = {
    "heli-electric": heliElectricEditor,
    "heli-engine": heliEngineEditor,
    "arm-rover": armRoverEditor,
  };
  /* The recorded crafts were loaded in the hangar, where only a runway take-off is predicted; they are drawn as built in the assembly building so their own plans can be flown from the launch pad. */
  const roboticsCraft = (name: NonNullable<Scene["craft"]>) => {
    const wire = structuredClone(
      roboticsCrafts[name],
    ) as unknown as typeof editor;
    wire.craft.facility = 1;
    return wire;
  };
  const staged = scene.editorWire
    ? (structuredClone(scene.editorWire) as typeof editor)
    : scene.rigS
      ? unstageMotors(structuredClone(rigS) as unknown as typeof editor)
      : scene.craft
        ? roboticsCraft(scene.craft)
        : scene.propellant
          ? withPropellant(
              scene.upperStageChute
                ? withUpperStageChute()
                : structuredClone(
                    scene.chute
                      ? (chuteEditor as unknown as typeof editor)
                      : baseEditor,
                  ),
              scene.propellant,
              scene.thrust,
            )
          : scene.plane
            ? planeWith(
                scene.plane === "aft-gear"
                  ? -2.8
                  : scene.plane === "late-gear"
                    ? -2.4
                    : undefined,
                scene.plane === "no-wheels" || scene.plane === "island"
                  ? scene.plane
                  : undefined,
              )
            : structuredClone(
                scene.highland
                  ? (highlandEditor as unknown as typeof editor)
                  : scene.chute
                    ? (chuteEditor as unknown as typeof editor)
                    : baseEditor,
              );
  const stocked = withCommandResources(staged, scene.partResources);
  const powered = scene.power
    ? withPower(stocked, scene.power, scene.commandDrawMoved, scene.device)
    : stocked;
  const withRcsParts =
    scene.rcs === "blocks"
      ? withBlocks(powered)
      : scene.rcs === "vernor"
        ? withVernor(powered)
        : powered;
  const wire = scene.motor ? withMotor(withRcsParts) : withRcsParts;
  if (scene.comms && !aloft) {
    const isAntenna = (m: string) =>
      m === "ModuleDataTransmitter" ||
      (m.includes("Antenna") && m !== "ModuleDeployableAntenna");
    for (const part of wire.parts.parts) {
      part.modules = part.modules.filter((m) => !isAntenna(m));
    }
    if (scene.comms !== "no-antenna") {
      wire.parts.parts[0].modules = [
        ...wire.parts.parts[0].modules,
        "ModuleDataTransmitter",
      ];
    }
    live.subscribe("comms.occlusion" as never);
    live.subscribe("comms.groundStations" as never);
    live.subscribe("comms.editorLinks" as never);
    live.emit(
      "comms.occlusion" as never,
      {
        modelId: "commnet",
        modelName: "CommNet",
        bodies: (
          baseWorld["trackingStation.bodies"] as {
            bodies: { name: string; index: number; radius: number }[];
          }
        ).bodies.map((b) => ({
          index: b.index,
          name: b.name,
          radiusMeters: b.radius,
          hasAtmosphere: b.name === "Kerbin",
          occludingRadiusMeters: b.radius * 0.75,
        })),
      } as never,
    );
    live.emit(
      "comms.groundStations" as never,
      {
        stations:
          scene.comms === "no-station"
            ? []
            : [
                {
                  id: "ksc",
                  name: "Kerbal Space Center",
                  bodyName: "Kerbin",
                  latitude: -0.1,
                  longitude: -74.5,
                },
                ...(scene.comms === "two-stations"
                  ? [
                      {
                        id: "woomerang",
                        name: "Woomerang",
                        bodyName: "Kerbin",
                        latitude: 45.3,
                        longitude: 136.1,
                      },
                    ]
                  : []),
              ],
      } as never,
    );
    if (scene.stockModel) {
      const smooth = [
        { time: 0, value: 0, inTangent: 0, outTangent: 0 },
        { time: 1, value: 1, inTangent: 0, outTangent: 0 },
      ];
      /* "mixed": the first station is a long way in range, the second only within 2 500 km, so a stretch behind the planet is a loss for both reasons. */
      const rangeOf = (id: string) =>
        scene.stockModel === "short" ||
        (scene.stockModel === "mixed" && id === "woomerang")
          ? 2.5e6
          : 5e10;
      const kerbin = (
        baseWorld["trackingStation.bodies"] as {
          bodies: { name: string; index: number; radius: number }[];
        }
      ).bodies.find((b) => b.name === "Kerbin");
      live.subscribe("comms.stockModel" as never);
      live.emit(
        "comms.stockModel" as never,
        {
          pairs: [],
          nodes:
            scene.stockModel === "unlisted"
              ? []
              : ["ksc", "woomerang"].map((id) => ({
                  id: `ground:${id}`,
                  distanceOffset: 0,
                  relayCurve: smooth,
                  transmitCurve: null,
                })),
          occluders: kerbin
            ? [
                {
                  bodyIndex: kerbin.index,
                  radiusX: kerbin.radius * 0.75,
                  radiusY: kerbin.radius * 0.75,
                  radiusZ: kerbin.radius * 0.75,
                },
              ]
            : [],
        } as never,
      );
      live.emit(
        "comms.editorLinks" as never,
        {
          signalSpeed: scene.signalSpeed ?? 3e5,
          relayCurve: smooth,
          transmitCurve: null,
          nodes: ["ksc", "woomerang"].map((id) => ({
            id,
            name: id,
            reachMeters: null,
            relayRelayRange: rangeOf(id),
            craftRelayStationTransmitRange: null,
            stationRelayCraftTransmitRange: null,
          })),
        } as never,
      );
    }
    if (scene.silentModel) {
      registerCommsModel({
        id: "silent",
        module: {
          url: `data:text/javascript,${encodeURIComponent(
            "export const silent = { id: 'silent', configure: () => ({ linkAt: (from, to) => { const d = Math.hypot(from.position[0]-to.position[0], from.position[1]-to.position[1], from.position[2]-to.position[2]); return { known: true, connected: d < 2.5e6, rateBitsPerSecond: null, strength: null }; } }) };",
          )}`,
          export: "silent",
        },
        deps: [],
        data: () => ({ value: {} }),
      });
    }
    if (!scene.stockModel && scene.comms === "two-stations") {
      /* Signals at a tenth of a percent of the speed of light, so the delay to the Mun's side of Kerbin passes a second. */
      live.emit(
        "comms.editorLinks" as never,
        {
          signalSpeed: scene.signalSpeed ?? 3e5,
          nodes: [
            { id: "ksc", name: "Kerbal Space Center", reachMeters: null },
            { id: "woomerang", name: "Woomerang", reachMeters: null },
          ],
        } as never,
      );
    }
  }
  if (!aloft) {
    live.subscribe("editor.craft");
    live.subscribe("editor.parts");
    live.subscribe("editor.physics");
    live.subscribe("editor.launch");
    live.emit("editor.craft", wire.craft as never);
    /* A plan is applied to a craft of the loaded save, by its facility and name. */
    const stored = JSON.parse(
      localStorage.getItem("gonogo.flightPlans.applied") ?? "{}",
    ) as Record<string, string>;
    const planId = stored.editor ?? stored["Probe/editor"];
    if (planId !== undefined)
      applyPlan(
        {
          save: "Probe",
          craft: craftId(
            wire.craft.facility === 2 ? "SPH" : "VAB",
            wire.craft.name,
          ),
        },
        planId,
      );
    live.emit("editor.parts", wire.parts as never);
    live.emit("editor.launch", wire.launch as never);
  }
  if (scene.rigS) {
    for (const [topic, payload] of Object.entries(rigS.uplinkTopics)) {
      live.subscribe(topic as never);
      live.emit(topic as never, structuredClone(payload) as never);
    }
  }
  if (scene.delayRoles) {
    live.subscribe("system.uplinks" as never);
    live.emit(
      "system.uplinks" as never,
      {
        uplinks: [],
        delayRoles: { ...scene.delayRoles, trueNowPrefixes: [] },
      } as never,
    );
  }
  for (const [topic, payload] of Object.entries(scene.extraTopics ?? {})) {
    live.subscribe(topic as never);
    live.emit(topic as never, structuredClone(payload) as never);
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
    !scene.unfinished &&
    (aloft ? aloft.planning : scene.physics && scene.plan !== "none");
  while (predicting && !settled()) {
    if (Date.now() > until) break;
    await new Promise((r) => setTimeout(r, 100));
  }
  /* Every run is in once the newest prediction asked for has settled, and its contacts once every sweep asked for is back. A sweep can have the plan flown again, and a flight is swept. */
  for (let swept = -1; swept !== contactSweeper.asked(); ) {
    swept = contactSweeper.asked();
    for (let asked = flying; asked; asked = flying) {
      await asked.catch(() => undefined);
      /* A prediction flown again down to its ground is asked for a moment after the first settles. */
      await new Promise((r) => setTimeout(r, 50));
      if (asked === flying) break;
    }
    await contactSweeper.idle();
    await new Promise((r) => setTimeout(r, 50));
  }
  await new Promise((r) => setTimeout(r, 300));
  const timelineBy = Date.now() + (scene.timelineWait ?? 0) * 1_000;
  while (
    !document.querySelector('input[aria-label="Timeline"]') &&
    Date.now() < timelineBy
  )
    await new Promise((r) => setTimeout(r, 200));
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
    ].find(
      (b) =>
        b.textContent?.trim() === scene.mark ||
        b.getAttribute("aria-label") === scene.mark,
    );
    if (mark) {
      mark.click();
      await new Promise((r) => setTimeout(r, 200));
      from = Number(slider?.value ?? from);
    } else {
      /* A moment the Timeline does not mark is still one of the run's own. */
      const own = (
        globalThis as typeof globalThis & {
          __GONOGO_PLANNING_RESOURCES__?: {
            value?: { marks?: { ut: number; label: string }[] };
          };
        }
      ).__GONOGO_PLANNING_RESOURCES__?.value?.marks?.find(
        (m) => m.label === scene.mark,
      );
      if (!own) throw new Error(`the run has no mark "${scene.mark}"`);
      from = own.ut;
    }
  }
  const cursor =
    scene.cursorFromNode !== undefined && nodeAt !== undefined
      ? nodeAt - now + scene.cursorFromNode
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
  if (aloft && scene.warp?.after) sayWarp(scene.warp.rate);
  await new Promise((r) => setTimeout(r, 300));
  if (scene.station) {
    const flown = getPlanningShared();
    const held =
      scene.station === "before" ? { ...flown, output: undefined } : flown;
    root?.unmount();
    resetPlanningRun();
    unfollowHost = followHostPlanning({
      getPlanningShare: () => held,
      onPlanningShare: () => () => {},
      sendPlanningInput: () => {},
      onConnectionStatus: () => () => {},
    });
    asStation = scene.station;
    root = createRoot(host);
    root.render(tree());
    await new Promise((r) => setTimeout(r, 1_000));
  }
  await new Promise((r) =>
    requestAnimationFrame(() => requestAnimationFrame(r)),
  );
}

(window as unknown as { __renderPlanning: typeof render }).__renderPlanning =
  render;

/**
 * The flight's manoeuvre node as a planner that integrates finite burns
 * publishes it, or the flight as it is with no such planner: under its own
 * name and ids, stating when its engines light and cut, with no patch chain.
 * Its burn is in a frame centred on the body the craft orbits, so its Δv is in
 * stock's basis.
 */
function integrated(
  wire: ReturnType<typeof flightWire>,
  as: Scene["integratedPlanner"],
): ReturnType<typeof flightWire> {
  if (!as) return wire;
  const maneuver = wire["vessel.maneuver"];
  return {
    ...wire,
    "vessel.maneuver": {
      ...maneuver,
      planner: as.planner,
      nodes: maneuver.nodes.map((n, i) => ({
        ...n,
        id: `${as.idPrefix}${i}`,
        ignitionUt: Number(n.ut) - as.ignitionLead,
        cutoffUt: Number(n.ut) + as.ignitionLead,
        patches: [],
      })),
    },
  };
}
