import {
  applyPlan,
  craftId,
  FlightPlanUpkeep,
  savePlan,
  sendPlan,
  setFlightPlanWriter,
  setRemoteFlightPlans,
} from "@ksp-gonogo/components";
import {
  getComponent,
  getModes,
  registerAugment,
  registerDataSource,
  ScreenProvider,
} from "@ksp-gonogo/core";
import type {
  MissionMeta,
  ModeDefinition,
  ModeTimeline,
} from "@ksp-gonogo/sitrep-sdk";
import { value } from "@ksp-gonogo/sitrep-sdk";
import {
  registerContribution,
  type TelemetryOverlay,
  TelemetryOverlayProvider,
} from "@ksp-gonogo/sitrep-sdk/spine";
import {
  harnessThemeFull,
  type StreamFixture,
  setupStreamFixture,
} from "@ksp-gonogo/sitrep-sdk/testing";
import {
  getReplaySessionController,
  ReplaySessionProvider,
} from "@ksp-gonogo/test-utils";
import {
  BannerPill,
  BannerStack,
  Fab,
  FabClusterProvider,
  FabClusterToggle,
  FullscreenEnterIcon,
  ModalProvider,
} from "@ksp-gonogo/ui";
import { setQuantityLocale } from "@ksp-gonogo/ui-kit";
import { type ReactNode, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { ThemeProvider } from "styled-components";
import lowpass from "../../../components/src/LandingStatus/__fixtures__/rig/landing-lowpass.replay.json";
import { ModePane } from "../../src/components/ModePane/ModePane";
import { TileRegion } from "../../src/components/ModePane/TileRegion";
import { ActionGroupDialogMock, SliderFigureMock } from "./ag-dialog-mock";

/* Probe: the built Flight Plan widget and the mode pane over stream fixtures, for the round's renders. */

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

const LAUNCH_UT = 1_000_000;

const PLAN = {
  id: "mun-east",
  name: "Mun landing, east",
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
      inputs: { body: "Kerbin", periapsis: value("m", 80_000) },
      needsDv: value("m/s", 3_400),
      script: { name: "ascent.ks", cpu: "main" },
    },
    {
      id: "g1",
      kind: "action-group",
      inputs: {
        group: 2,
        label: "Jettison fairing",
        armed: "yes",
        when: "threshold",
        reading: "vessel.flight.altitudeAsl",
        op: ">=",
        limit: value("m", 55_000),
        sustain: value("s", 0),
      },
    },
    {
      id: "g2",
      kind: "action-group",
      inputs: {
        group: 4,
        label: "Thermometer report",
        when: "none",
      },
    },
    {
      id: "s3",
      kind: "transfer",
      inputs: { to: "Mun", arrivalPeriapsis: value("m", 15_000) },
      needsDv: value("m/s", 860),
    },
    {
      id: "s4",
      kind: "land",
      inputs: { on: "Mun" },
      needsDv: value("m/s", 890),
    },
    {
      id: "g3",
      kind: "action-group",
      inputs: { group: 1, label: "Extend landing legs", when: "none" },
    },
    {
      id: "g4",
      kind: "action-group",
      inputs: {
        group: 3,
        label: "Deploy panels",
        when: "threshold",
        reading: "vessel.flight.altitudeAsl",
        op: ">=",
        limit: value("m", 70_000),
        sustain: value("s", 0),
        vantage: "command",
      },
    },
  ],
};

const DUNA_RADIUS = 320_000;
/** Mission time of the arrival at Duna in the delay scenes. */
const DUNA_ARRIVAL = 3_000_000;

/** A flight to Duna whose Received Action group step waits on the approach altitude. */
const DUNA_PLAN = {
  id: PLAN.id,
  name: "Duna landing",
  reserve: 0.1,
  steps: [
    {
      id: "s1",
      kind: "launch",
      inputs: { heading: 90, clearAltitude: 10_000 },
    },
    {
      id: "s2",
      kind: "reach-orbit",
      inputs: { body: "Kerbin", periapsis: 80_000 },
      needsDv: 3_400,
    },
    {
      id: "s3",
      kind: "transfer",
      inputs: { to: "Duna", arrivalPeriapsis: 60_000 },
      needsDv: 1_060,
    },
    {
      id: "g1",
      kind: "action-group",
      inputs: {
        group: 3,
        label: "Deploy chutes",
        when: "threshold",
        reading: "vessel.flight.altitudeAsl",
        op: "<=",
        limit: 400_000,
        sustain: 0,
        vantage: "command",
      },
    },
    { id: "s4", kind: "land", inputs: { on: "Duna" }, needsDv: 400 },
  ],
};

/** The plan with a manual step after the orbit: a label, and a game time it is due by (`due` seconds after lift-off). */
/** The Mun plan down to its Transfer step, whose node was placed with 1900 m/s in hand. */
const TRANSFER_PLAN = {
  ...PLAN,
  steps: PLAN.steps
    .filter((step) => step.id === "s3")
    .map((step) => ({
      ...step,
      inputs: {
        ...step.inputs,
        node: "node-7",
        at: value("s", 2_765),
        dvAtNode: value("m/s", 1_900),
      },
    })),
};

/** A short hop: a launch, a Stage step that arms the parachute, and a landing back. */
const HOP_PLAN = {
  ...PLAN,
  name: "Parachute hop",
  steps: [
    {
      id: "s1",
      kind: "launch",
      inputs: { heading: value("°", 90), clearAltitude: value("m", 5_000) },
    },
    { id: "s2", kind: "stage", inputs: {} },
    { id: "s3", kind: "land", inputs: { on: "Kerbin" } },
  ],
};

function planWithManual(due: number | undefined) {
  const [launch, orbit, ...rest] = PLAN.steps;
  return {
    ...PLAN,
    steps: [
      launch,
      orbit,
      {
        id: "m1",
        kind: "manual",
        inputs: {
          label: "Check antenna deployed",
          ...(due === undefined ? {} : { ut: value("ut", LAUNCH_UT + due) }),
        },
      },
      ...rest,
    ],
  };
}

interface Scene {
  /** Seconds to the craft's next apoapsis and periapsis; with these the orbit says where the craft is on it. */
  timeToAp?: number;
  timeToPe?: number;
  /** Keeps only the scene plan's first steps. */
  firstSteps?: number;
  /** Flies the hop's moments over the scene's own plan instead of the short hop's. */
  onPlan?: boolean;
  /** Flies the short hop's plan through these moments in turn, from the pad: each a height, the craft's stage number, the Δv it has left and whether it is on the ground. */
  hop?: readonly {
    t: number;
    altitude: number;
    stage: number;
    dv: number;
    landed?: boolean;
  }[];
  /** Flies the Duna plan to its approach. "transit" has the Received step's condition heard `heardAgo` seconds before the scene's time. */
  duna?: { stage: "pending" | "transit"; heardAgo?: number };
  /** Which plan the scene holds: the default, or one with a manual step due this many seconds after lift-off (`null` for none). */
  manual?: number | null;
  /** A station or pilot screen: "waiting" has been told no plan, "told" shows the main screen's read-only. */
  peer?: "waiting" | "told" | "station";
  /** On a screen told the main screen's plan: the mission time, in seconds, the main screen latched each step done at, by step id. */
  hostDone?: Record<string, number>;
  /** The craft in flight was sent the plan as it stands before any edit of the scene. */
  sent?: boolean;
  /** Once the flight is up, edit the Reach orbit step's periapsis to this many metres, as the vehicle editor does to the applied plan. */
  editPeriapsis?: number;
  /** In flight, show the pane in planning mode, under the same planning overlay as the widget. */
  planningPane?: boolean;
  /** On a station: why the writer says a change cannot reach the main screen. */
  blocked?: string;
  /** On a station: the main screen has not yet told it the plans. */
  noRemote?: boolean;
  /** A screen with no writer, told the main screen holds no plans. */
  toldEmpty?: boolean;
  /** No vessel identity reaches the screen. */
  noCraft?: boolean;
  /** Six more plans are saved beside the scene's own, with differing step counts. */
  otherPlans?: boolean;
  /** The plan is saved and applied to no craft. */
  noPlan?: boolean;
  /** On a station: apply the plan to the editor craft through the writer, as the Plans dialog does. */
  applyHere?: boolean;
  /** Draws the proposed Action group step's dialog alone, with this trigger. */
  agMock?: "none" | "time" | "threshold";
  /** Draws a part window slider alone, its figure written the old way or through the kit. */
  sliderMock?: "old" | "kit";
  /** Names of buttons the driver presses once the scene is up, in order. */
  click?: string[];
  /** Replaces the Timeline's marks. */
  marks?: { t: number; label: string }[];
  /** "editor" puts the game in the VAB; "flight" puts a vessel in flight at `t` seconds after lift-off. */
  game: "editor" | "flight";
  t: number;
  altitude: number;
  dv: number;
  /** The Δv on the pad. */
  padDv?: number;
  /** Whether AG2 has been pressed. */
  ag2: boolean;
  pane: boolean;
  widget?: { w: number; h: number; rows: number };
  /** Mount the widget under a planning overlay holding the same flight, as a prediction. */
  predicted?: boolean;
  screen: { w: number; h: number };
  /** A predicted run to publish on the planning store, scrubbed to `t` by the Timeline. */
  series?: ReadonlyArray<{
    t: number;
    altitude: number;
    dv: number;
    ap: number;
    pe: number;
    ag2: boolean;
  }>;
  /** The run's length, for the Timeline. */
  end?: number;
  /** The live orbit's apoapsis and periapsis heights, in metres. */
  ap?: number;
  pe?: number;
  /** The pane's title. */
  title?: string;
  /** Lay six placeholder tiles out in a grid filling the width beside the pane, as the dashboard does. */
  grid?: boolean;
  /** Contribute an Uplink's step kind under its own Add step heading, as the guide's example does. */
  contributed?: boolean;
  /** Play back a recorded flight (a low pass over the Mun), paused at this fraction of it. */
  replay?: number;
  /** Mount the screen's bottom-right menu and two event banners, as the main screen does. */
  chrome?: boolean;
  /** Add a section to the default mode, as an Uplink would. */
  defaultSection?: boolean;
  /** Flies only the Transfer step, its node placed with 1900 m/s in hand: `left` is what the game's node has still to burn, and an absent `left` is the node deleted in the game. `inOrbit` loads the craft in orbit, so the plan never sees its Δv at lift-off. */
  transferNode?: { left?: number; inOrbit?: boolean };
  /** The custom action groups the editor craft's backend lists, as with a backend that has more than the stock ten. */
  editorGroups?: ReadonlyArray<{ index: number; name: string }>;
}

function deliveredAt(raw: string): number | undefined {
  const frame = JSON.parse(raw) as { meta?: { deliveredAt?: unknown } };
  const at = frame.meta?.deliveredAt;
  return typeof at === "number" ? at : undefined;
}

function startReplay(fraction: number): void {
  const ats = lowpass.frames
    .map(deliveredAt)
    .filter((x): x is number => x !== undefined);
  const first = Math.min(...ats);
  const last = Math.max(...ats);
  const meta: MissionMeta = {
    id: "probe-lowpass",
    vesselName: "Muna 1",
    launchedAt: 0,
    firstFrameUt: first,
    lastFrameUt: last,
    frameCount: lowpass.frames.length,
  };
  const controller = getReplaySessionController();
  controller.start(meta, lowpass as never);
  controller.pause();
  controller.seekTo(first + (last - first) * fraction);
}

let root: Root | undefined;

function emitWorld(f: StreamFixture, s: Scene): void {
  f.emit("ksp.saves", {
    save: "Probe",
    quicksave: null,
    previousQuicksave: null,
  });
  f.emit("spaceCenter.scene", {
    scene: s.game === "editor" ? "Editor" : "Flight",
  });
  if (s.game === "editor") {
    f.emit("editor.craft", {
      revision: 1,
      facility: 1,
      name: "Mun Hopper Mk2",
      mass: 10,
      dryMass: 8,
      centreOfMass: null,
      dvReady: true,
      dvBody: "Kerbin",
      dvAltitude: 0,
      stages: [],
      deltaV: null,
      actionGroups: [],
      customGroups: [],
    });
  }
  f.emit("trackingStation.bodies", {
    bodies: [
      {
        name: "Kerbin",
        index: 1,
        parentIndex: 0,
        radius: 600_000,
        surfaceGravity: 1,
        orbit: null,
      },
      {
        name: "Mun",
        index: 2,
        parentIndex: 1,
        radius: 200_000,
        surfaceGravity: 0.166,
        orbit: null,
      },
      {
        name: "Duna",
        index: 3,
        parentIndex: 0,
        radius: DUNA_RADIUS,
        surfaceGravity: 0.3,
        orbit: null,
      },
    ],
  });
}

/** Puts the craft where the scene has it: through each moment of a hop, through the Duna plan, or straight there. */
async function flyScene(f: StreamFixture, scene: Scene): Promise<void> {
  if (scene.duna) return flyToDuna(f, { ...scene, duna: scene.duna });
  if (!scene.hop) {
    emitCraft(f, scene);
    return;
  }
  for (const moment of scene.hop) {
    f.store.clock.scrubTo(LAUNCH_UT + moment.t);
    await new Promise((r) => setTimeout(r, 80));
    emitCraft(f, { ...scene, ...moment });
    f.emit("vessel.structure", { currentStage: moment.stage });
    await new Promise((r) => setTimeout(r, 120));
  }
}

/** Flies the craft through each step of the Duna plan on the scene's clock, so every time the plan latches is one the flight reached. */
async function flyToDuna(
  f: StreamFixture,
  s: Scene & { duna: NonNullable<Scene["duna"]> },
): Promise<void> {
  const leg = async (t: number, over: Partial<Scene>, bodyIndex = 1) => {
    f.store.clock.scrubTo(LAUNCH_UT + t);
    await new Promise((r) => setTimeout(r, 80));
    emitCraft(f, { ...s, ...over, t, bodyIndex });
    await new Promise((r) => setTimeout(r, 120));
  };
  await leg(90, { altitude: 12_000, ap: 20_000, pe: -500_000, dv: 4_900 });
  await leg(540, { altitude: 80_000, ap: 81_000, pe: 79_000, dv: 2_220 });
  const approach = { ap: 2_000_000, pe: 60_000, dv: 1_160 };
  await leg(DUNA_ARRIVAL, { ...approach, altitude: 900_000 }, 3);
  if (s.duna.stage === "transit") {
    await leg(
      s.t - (s.duna.heardAgo ?? 0),
      { ...approach, altitude: 395_000 },
      3,
    );
    await leg(s.t, { ...approach, altitude: 372_000 }, 3);
  } else {
    await leg(s.t, { ...approach, altitude: 640_000 }, 3);
  }
}

function emitCraft(
  f: StreamFixture,
  s: Scene & { bodyIndex?: number; landed?: boolean },
): void {
  const bodyIndex = s.bodyIndex ?? 1;
  const radius = bodyIndex === 3 ? DUNA_RADIUS : KERBIN_R;
  f.emit("vessel.identity", {
    vesselId: "v1",
    name: "Mun Hopper Mk2",
    vesselType: 0,
    situation: s.landed ? 0 : s.game === "editor" ? 2 : 6,
    parentBodyIndex: bodyIndex,
    launchUt: LAUNCH_UT,
  });
  f.emit("vessel.flight", {
    latitude: 0,
    longitude: 0,
    altitudeAsl: s.altitude,
    altitudeTerrain: s.altitude,
    verticalSpeed: 400,
    surfaceSpeed: 1200,
    orbitalSpeed: 1400,
    gForce: 2,
    dynamicPressureKPa: 4,
    mach: 3,
    atmDensity: 0.01,
    externalTemperature: 250,
    atmosphericTemperature: 250,
  });
  if (s.ap !== undefined && s.pe !== undefined) {
    const ra = radius + s.ap;
    const rp = radius + s.pe;
    f.emit("vessel.orbit", {
      referenceBodyIndex: bodyIndex,
      sma: (ra + rp) / 2,
      ecc: (ra - rp) / (ra + rp),
      inc: 0,
      lan: 0,
      argPe: 0,
      meanAnomalyAtEpoch: 0,
      epoch: LAUNCH_UT + s.t,
      mu: 3.5316e12,
      ...(s.timeToAp === undefined
        ? {}
        : { timeToAp: s.timeToAp, timeToPe: s.timeToPe }),
      horizon: { kind: 1, trajectoryKind: 1 },
    });
  }
  f.emit("vessel.control", {
    actionGroups: [
      { index: 1, name: "AG1", state: false },
      { index: 2, name: "AG2", state: s.ag2 },
      { index: 4, name: "AG4", state: false },
    ],
  });
  f.emit("dv.summary", {
    stageCount: 4,
    totalDvVac: s.dv,
    totalDvAsl: s.dv,
    totalDvActual: s.dv,
  });
}

const KERBIN_R = 600_000;

function emitSeries(f: StreamFixture, s: Scene): void {
  for (const x of s.series ?? []) {
    const at = LAUNCH_UT + x.t;
    const meta = { validAt: at, deliveredAt: at };
    const ra = KERBIN_R + x.ap;
    const rp = KERBIN_R + x.pe;
    f.emit(
      "vessel.identity",
      {
        vesselId: "v1",
        name: "Mun Hopper Mk2",
        vesselType: 0,
        situation: x.t === 0 ? 2 : 6,
        parentBodyIndex: 1,
        launchUt: x.t === 0 ? null : LAUNCH_UT,
      },
      meta,
    );
    f.emit(
      "vessel.flight",
      {
        latitude: 0,
        longitude: 0,
        altitudeAsl: x.altitude,
        altitudeTerrain: x.altitude,
        verticalSpeed: 100,
        surfaceSpeed: 1000,
        orbitalSpeed: 1500,
        gForce: 1,
        dynamicPressureKPa: 1,
        mach: 2,
        atmDensity: 0.01,
        externalTemperature: 250,
        atmosphericTemperature: 250,
      },
      meta,
    );
    f.emit(
      "vessel.orbit",
      {
        referenceBodyIndex: 1,
        sma: (ra + rp) / 2,
        ecc: (ra - rp) / (ra + rp),
        inc: 0,
        lan: 0,
        argPe: 0,
        meanAnomalyAtEpoch: 0,
        epoch: at,
        mu: 3.5316e12,
        horizon: { kind: 1, trajectoryKind: 1 },
      },
      meta,
    );
    f.emit(
      "vessel.control",
      {
        actionGroups: [
          { index: 1, name: "AG1", state: false },
          { index: 2, name: "AG2", state: x.ag2 },
          { index: 4, name: "AG4", state: false },
        ],
      },
      meta,
    );
    f.emit(
      "dv.summary",
      {
        stageCount: 4,
        totalDvVac: x.dv,
        totalDvAsl: x.dv,
        totalDvActual: x.dv,
      },
      meta,
    );
  }
}

function emitPad(f: StreamFixture, s: Scene): void {
  f.emit("vessel.identity", {
    vesselId: "v1",
    name: "Mun Hopper Mk2",
    vesselType: 0,
    situation: 2,
    parentBodyIndex: 1,
    launchUt: null,
  });
  const dv = s.padDv ?? s.dv;
  f.emit("dv.summary", {
    stageCount: 4,
    totalDvVac: dv,
    totalDvAsl: dv,
    totalDvActual: dv,
  });
}

function Tile({
  w,
  h,
  title,
  children,
}: {
  w: number;
  h: number;
  title?: string;
  children?: ReactNode;
}) {
  return (
    <div
      style={{
        width: w,
        height: h,
        display: "flex",
        flexDirection: "column",
        overflow: "hidden",
        border: "1px solid var(--color-border-subtle)",
        borderRadius: "var(--radius-regular)",
        background: "var(--color-surface-panel)",
        color: "var(--color-text-dim)",
        fontSize: 11,
        letterSpacing: "0.08em",
      }}
    >
      {children ?? <div style={{ padding: 8 }}>{title}</div>}
    </div>
  );
}

/** The main screen's bottom-right menu, with three of its buttons, and two banners in its event stack, in the tiles' region as the screen mounts them. */
function ScreenChrome() {
  return (
    <TileRegion>
      <FabClusterProvider>
        <FabClusterToggle />
        {[84, 144, 204].map((bottom) => (
          <Fab key={bottom} bottom={bottom} aria-label={`Menu item ${bottom}`}>
            <FullscreenEnterIcon />
          </Fab>
        ))}
      </FabClusterProvider>
      <BannerStack>
        <BannerPill accent="var(--color-caution-mark)">
          Unscheduled warp: 4x
        </BannerPill>
        <BannerPill accent="var(--color-info-mark)">
          Scene change: vehicle editor
        </BannerPill>
      </BannerStack>
    </TileRegion>
  );
}

async function render(scene: Scene): Promise<void> {
  const detent = localStorage.getItem("gonogo.modePane.detent");
  localStorage.clear();
  if (detent) localStorage.setItem("gonogo.modePane.detent", detent);
  const plan = scene.duna
    ? DUNA_PLAN
    : scene.hop && !scene.onPlan
      ? HOP_PLAN
      : scene.transferNode
        ? TRANSFER_PLAN
        : scene.manual === undefined
          ? PLAN
          : planWithManual(scene.manual === null ? undefined : scene.manual);
  const shown = scene.firstSteps
    ? {
        ...plan,
        steps: plan.steps
          .slice(0, scene.firstSteps)
          .map((step) => ("needsDv" in step ? { ...step, flown: true } : step)),
      }
    : plan;
  localStorage.setItem("gonogo.flightPlans", JSON.stringify([shown]));
  localStorage.setItem(
    "gonogo.flightPlans.applied",
    JSON.stringify({
      [`Probe/${craftId("VAB", "Mun Hopper Mk2")}`]: PLAN.id,
      "Probe/v1": PLAN.id,
    }),
  );
  if (scene.noPlan) localStorage.setItem("gonogo.flightPlans.applied", "{}");
  /* A station or pilot screen has no plan of its own: it shows the main screen's, once told, or none before. */
  setRemoteFlightPlans(undefined);
  setFlightPlanWriter(undefined);
  /* The craft was sent the plan as saved, so an edit to it afterwards is a difference to send. */
  if (scene.sent) sendPlan({ save: "Probe", craft: "v1" });
  if (scene.peer === "station") {
    /* The main screen's round trip stood in by the writer: it stores the change and tells the set back. */
    let held = {
      plans: [plan as never],
      applied: {} as Record<string, string>,
      applies: {},
      fired: {},
    };
    if (scene.noRemote) {
      localStorage.removeItem("gonogo.flightPlans");
      localStorage.removeItem("gonogo.flightPlans.applied");
    } else setRemoteFlightPlans(held);
    setFlightPlanWriter({
      save: () => {},
      remove: () => {},
      carry: () => {},
      launch: () => {},
      send: () => {},
      blocked: () => scene.blocked,
      onBlockedChange: () => () => {},
      apply: (target, id) => {
        const craft = `${target.save}/${target.craft}`;
        const applied = { ...held.applied };
        if (id === undefined) delete applied[craft];
        else applied[craft] = id;
        held = { ...held, applied };
        setRemoteFlightPlans(held);
      },
    });
    if (scene.applyHere)
      applyPlan(
        { save: "Probe", craft: craftId("VAB", "Mun Hopper Mk2") },
        PLAN.id,
      );
  }
  if (!(scene.peer === "station") && scene.peer) {
    localStorage.removeItem("gonogo.flightPlans");
    localStorage.removeItem("gonogo.flightPlans.applied");
    if (scene.toldEmpty)
      setRemoteFlightPlans({
        plans: [],
        applied: {},
        applies: {},
        fired: {},
      });
    if (scene.peer === "told") {
      setRemoteFlightPlans({
        plans: [plan as never],
        applied: { "Probe/editor": PLAN.id, "Probe/v1": PLAN.id },
        applies: {},
        fired: {},
        ...(scene.hostDone
          ? {
              latches: {
                [`Probe/v1/${PLAN.id}`]: {
                  apply: 0,
                  doneAt: scene.hostDone,
                  failedAt: {},
                  firedAt: {},
                  fromPad: true,
                },
              },
            }
          : {}),
      });
    }
  }
  const host = document.getElementById("root");
  if (!host) throw new Error("#root missing");
  root?.unmount();
  const pinnedUt = LAUNCH_UT + scene.t;
  const live = setupStreamFixture({ pinnedUt });
  const planning = setupStreamFixture({ pinnedUt });
  const Widget = getComponent("flight-plan")?.component;
  if (!Widget) throw new Error("flight-plan is not registered");
  const overlay: TelemetryOverlay | undefined = scene.predicted
    ? {
        mode: "planning",
        topics: ["vessel", "dv"],
        client: planning.client,
        store: planning.store,
      }
    : undefined;
  const seriesTimeline = (): ModeTimeline => {
    // Probe only: the run's clock is pinned by the scene, so the cursor's moment is held here.
    const [t, setT] = useState(scene.t);
    return {
      start: LAUNCH_UT,
      end: LAUNCH_UT + (scene.end ?? 400),
      at: LAUNCH_UT + t,
      launchUt: LAUNCH_UT,
      seek: (ut) => {
        setT(ut - LAUNCH_UT);
        planning.store.clock.scrubTo(ut);
      },
      marks: (
        scene.marks ?? [
          { t: 58, label: "1" },
          { t: 232, label: "2" },
          { t: 330, label: "AG4" },
        ]
      ).map((m) => ({ ut: LAUNCH_UT + m.t, label: m.label })),
    };
  };
  const core = (id: string): ModeDefinition => {
    const def = getModes().find((m) => m.id === id);
    if (!def) throw new Error(`mode ${id} is not registered`);
    return def;
  };
  const paneMode: ModeDefinition =
    scene.game === "editor"
      ? scene.series
        ? { ...core("planning"), useTimeline: seriesTimeline }
        : core("planning")
      : scene.pane && !scene.noCraft && !scene.planningPane
        ? core(scene.replay !== undefined ? "replay" : "live")
        : core("planning");
  const widget = scene.widget ? (
    <Tile w={scene.widget.w} h={scene.widget.h}>
      <TelemetryOverlayProvider overlay={overlay}>
        <Widget config={{}} id="plan" w={6} h={scene.widget.rows} />
      </TelemetryOverlayProvider>
    </Tile>
  ) : null;
  if (scene.replay !== undefined) startReplay(scene.replay);
  if (scene.defaultSection) {
    registerAugment({
      id: "example:guidance",
      augments: "mode-sections.default",
      label: "Guidance",
      component: () => (
        <div style={{ color: "var(--color-text-secondary)" }}>
          Ascent program armed
        </div>
      ),
    });
  }
  if (scene.contributed) {
    registerContribution({
      id: "example:ascent",
      contributes: "flight-plan.steps",
      compute: () => [
        {
          id: "example.ascent",
          name: "Guided ascent",
          group: "Example",
          inputs: {
            altitude: { label: "Orbit", unit: "km" as const, default: 80_000 },
          },
        },
      ],
    });
  }
  root = createRoot(host);
  if (scene.sliderMock) {
    root.render(
      <ThemeProvider theme={harnessThemeFull}>
        <div style={{ padding: 16 }}>
          <SliderFigureMock how={scene.sliderMock} />
        </div>
      </ThemeProvider>,
    );
    return;
  }
  if (scene.agMock) {
    root.render(
      <ThemeProvider theme={harnessThemeFull}>
        <div style={{ padding: 16 }}>
          <ActionGroupDialogMock trigger={scene.agMock} />
        </div>
      </ThemeProvider>,
    );
    return;
  }
  root.render(
    <ThemeProvider theme={harnessThemeFull}>
      <ScreenProvider value="main">
        <ModalProvider>
          <live.Provider>
            <ReplaySessionProvider>
              <planning.Provider>
                <span />
              </planning.Provider>
              <div
                style={{
                  width: scene.screen.w,
                  height: scene.screen.h,
                  position: "relative",
                  // Anchors the menu and banners, which are fixed to the screen, to this box.
                  transform: "translateZ(0)",
                  overflow: "hidden",
                  display: "flex",
                  flexDirection: "column",
                }}
              >
                <div style={{ flex: 1, minHeight: 0, display: "flex", gap: 8 }}>
                  {scene.pane ? (
                    <TelemetryOverlayProvider
                      overlay={scene.planningPane ? overlay : undefined}
                    >
                      <ModePane
                        key={paneMode.id}
                        mode={paneMode}
                        title={
                          scene.title ??
                          (scene.game === "editor"
                            ? "Mun Hopper Mk2 rev 3"
                            : "Mun Hopper Mk2")
                        }
                      />
                    </TelemetryOverlayProvider>
                  ) : null}
                  <div
                    style={{
                      flex: 1,
                      minWidth: 0,
                      display: "flex",
                      flexDirection: "column",
                    }}
                  >
                    <div
                      style={
                        scene.grid
                          ? {
                              flex: 1,
                              display: "grid",
                              gridTemplateColumns:
                                "repeat(auto-fill, minmax(280px, 1fr))",
                              gridAutoRows: 200,
                              gap: 8,
                              padding: 8,
                            }
                          : {
                              flex: 1,
                              display: "flex",
                              flexWrap: "wrap",
                              gap: 8,
                              padding: 8,
                              alignContent: "flex-start",
                            }
                      }
                    >
                      {scene.grid
                        ? [
                            "TWR",
                            "ORBITAL ASCENT",
                            "GROUND TRACK",
                            "GRAPH",
                            "ATMOSPHERE PROFILE",
                            "FUEL STATUS",
                          ].map((t) => (
                            <div
                              key={t}
                              style={{
                                border: "1px solid var(--color-border-subtle)",
                                borderRadius: "var(--radius-regular)",
                                background: "var(--color-surface-panel)",
                                color: "var(--color-text-dim)",
                                fontSize: 11,
                                letterSpacing: "0.08em",
                                padding: 8,
                              }}
                            >
                              {t}
                            </div>
                          ))
                        : null}
                      {scene.pane && !scene.grid ? (
                        <Tile
                          w={260}
                          h={220}
                          title={scene.game === "editor" ? "TWR" : "NAVBALL"}
                        />
                      ) : null}
                      {widget}
                      {scene.pane && !scene.widget && !scene.grid ? (
                        <Tile w={260} h={220} title="GRAPH" />
                      ) : null}
                    </div>
                  </div>
                </div>
                {scene.chrome ? <ScreenChrome /> : null}
                {scene.transferNode ? <FlightPlanUpkeep /> : null}
              </div>
            </ReplaySessionProvider>
          </live.Provider>
        </ModalProvider>
      </ScreenProvider>
    </ThemeProvider>,
  );
  await new Promise((r) => setTimeout(r, 50));
  emitWorld(live, scene);
  if (scene.series) {
    emitWorld(planning, scene);
    // The craft in the editor, as the live game reports it, which the pane scores the plan against.
    live.emit("dv.summary", {
      stageCount: 4,
      totalDvVac: scene.padDv ?? scene.dv,
      totalDvAsl: scene.padDv ?? scene.dv,
      totalDvActual: scene.padDv ?? scene.dv,
    });
    // Walk the cursor up the run so the plan sees the pad, then each moment, as it would under a drag.
    for (const x of scene.series) {
      if (x.t > scene.t) break;
      planning.store.clock.scrubTo(LAUNCH_UT + x.t);
      emitSeries(planning, { ...scene, series: [x] });
      await new Promise((r) => setTimeout(r, 60));
    }
    emitSeries(planning, scene);
    planning.store.clock.scrubTo(LAUNCH_UT + scene.t);
    await new Promise((r) => setTimeout(r, 300));
    await new Promise((r) =>
      requestAnimationFrame(() => requestAnimationFrame(r)),
    );
    return;
  }
  if (scene.noCraft) {
    await new Promise((r) => setTimeout(r, 200));
    return;
  }
  const target = scene.predicted ? planning : live;
  if (scene.predicted) emitWorld(planning, scene);
  if (
    (scene.game === "flight" || scene.predicted) &&
    !scene.transferNode?.inOrbit
  ) {
    // The craft on the pad first, so the plan holds the Δv it launched with.
    emitPad(target, scene);
    await new Promise((r) => setTimeout(r, 120));
  }
  await flyScene(target, scene);
  if (scene.transferNode) {
    const listing = (left?: number) =>
      target.emit("vessel.maneuver", {
        planner: "stock",
        nodes:
          left === undefined
            ? []
            : [
                {
                  id: "node-7",
                  ut: LAUNCH_UT + 2_765,
                  dvRadial: 0,
                  dvNormal: 0,
                  dvPrograde: 848.9,
                  dvTotal: 848.9,
                  dvRemaining: left,
                  frame: 0,
                  patches: [],
                },
              ],
      });
    await new Promise((r) => setTimeout(r, 120));
    /* A craft loaded in orbit is shown after its burn, the stage dry with 7.7 m/s of the node left. */
    listing(
      scene.transferNode.left ?? (scene.transferNode.inOrbit ? 7.7 : 848.9),
    );
    if (scene.transferNode.left === undefined) {
      await new Promise((r) => setTimeout(r, 120));
      listing();
    }
  }
  if (scene.otherPlans) {
    const others: [string, string, number][] = [
      ["orbit-return", "Orbit and return", 4],
      ["suborbital-hop", "Suborbital hop", 2],
      ["mun-flyby", "Mun flyby", 5],
      ["minmus-landing", "Minmus landing", 8],
      ["duna-transfer", "Duna transfer", 6],
      ["station-resupply", "Station resupply", 7],
    ];
    for (const [id, name, steps] of others) {
      savePlan({
        ...plan,
        id,
        name,
        steps: plan.steps.slice(0, steps),
      } as never);
    }
  }
  if (scene.editPeriapsis !== undefined) {
    await new Promise((r) => setTimeout(r, 200));
    const edit = scene.editPeriapsis;
    savePlan({
      ...plan,
      steps: plan.steps.map((step) =>
        step.id === "s2"
          ? { ...step, inputs: { ...step.inputs, periapsis: value("m", edit) } }
          : step,
      ),
    } as never);
  }
  if (scene.editorGroups) {
    target.subscribe("editor.craft");
    target.emit("editor.craft", {
      revision: 1,
      facility: 1,
      name: "Mun Hopper Mk2",
      mass: 10,
      dryMass: 8,
      centreOfMass: null,
      dvReady: true,
      dvBody: "Kerbin",
      dvAltitude: 0,
      stages: [],
      deltaV: null,
      actionGroups: [],
      customGroups: scene.editorGroups.map((g) => ({ ...g, state: null })),
    } as never);
  }

  await new Promise((r) => setTimeout(r, 200));

  await new Promise((r) =>
    requestAnimationFrame(() => requestAnimationFrame(r)),
  );
}

(
  window as unknown as { __renderFlightPlan: typeof render }
).__renderFlightPlan = render;
