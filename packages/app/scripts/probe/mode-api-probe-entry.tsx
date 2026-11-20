import "@ksp-gonogo/components";
import {
  getComponent,
  registerDataSource,
  ScreenProvider,
} from "@ksp-gonogo/core";
import { setModeLayer } from "@ksp-gonogo/sitrep-client";
import {
  DashboardItemContext,
  resetModeViewForTests,
} from "@ksp-gonogo/sitrep-sdk/spine";
import {
  harnessTheme,
  type StreamFixture,
  setupStreamFixture,
} from "@ksp-gonogo/sitrep-sdk/testing";
import { ModalProvider } from "@ksp-gonogo/ui";
import { setQuantityLocale } from "@ksp-gonogo/ui-kit";
import type { ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { ThemeProvider } from "styled-components";
import maneuverFrame from "../../../components/src/BurnPreview/__fixtures__/rig/mun-encounter.maneuver.json";
import orbitFrame from "../../../components/src/BurnPreview/__fixtures__/rig/mun-encounter.orbit.json";
import { ModeFrame } from "../../src/components/ModePane/ModeFrame";
import { ModeHost } from "../../src/modes/ModeHost";

/* Probe: a main screen or a station with the mode pane, the Timeline and real orbit tiles, over the frames a Deck run recorded. */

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

interface Scene {
  screen: "main" | "station";
  size: { w: number; h: number };
  /** `mun`: the recorded node, which meets the Mun. `one-node`: the same node with one closed orbit after it. `none`: no node. */
  plan: "mun" | "one-node" | "none";
  mode: "live" | "burn-preview";
  /** Seconds after the node the shared timeline stands at. */
  after?: number;
  /** Whether the preview answers the orbit with reckoning on. Off is what the mod declares. */
  reckon?: boolean;
}

const NOW = orbitFrame.meta.validAt;
const RECORDED = maneuverFrame.payload.nodes[0];

function nodes(plan: Scene["plan"]): unknown[] {
  if (plan === "none") return [];
  if (plan === "mun") return [RECORDED];
  const patch = RECORDED.patches[0];
  // The recorded burn cut down to 300 m/s, which stays in a closed orbit about Kerbin with no encounter.
  const sma = 1_050_000;
  const period = 2 * Math.PI * Math.sqrt(sma ** 3 / patch.mu);
  return [
    {
      ...RECORDED,
      dvPrograde: 300,
      dvTotal: 300,
      patches: [
        {
          ...patch,
          sma,
          ecc: 1 - 700_000 / sma,
          period,
          endUt: patch.startUt + period,
          patchEndTransition: 1,
          apA: 2 * sma - 700_000 - 600_000,
          closestEncounterBody: null,
          closestEncounterBodyIndex: null,
        },
      ],
    },
  ];
}

const LIVE = {
  mode: "live",
  name: "Live",
  answers: [],
  inputs: [],
  timeline: null,
  noTimeline: "",
  entry: 0,
};

/**
 * Stands in for the mod's mode board: answers the `mode.*` commands and says
 * `mode.state` to every screen in the probe, as the engine does.
 */
function fakeMod(screens: StreamFixture[], reckon: boolean) {
  let state: Record<string, unknown> = LIVE;
  let entry = 0;
  let tick = NOW;
  const say = () => {
    tick += 0.01;
    for (const s of screens) s.emit("mode.state", state, { validAt: tick });
  };
  const answer = (command: string, raw: unknown) => {
    const args = raw as Record<string, unknown>;
    const timeline = state.timeline as Record<string, unknown> | null;
    if (command === "mode.enter") {
      entry += 1;
      state = {
        mode: "burn-preview",
        name: "Burn Preview",
        answers: [{ topic: "vessel.orbit", modelled: true, reckon }],
        inputs: [],
        timeline: null,
        noTimeline: "",
        entry,
      };
    } else if (command === "mode.exit") {
      entry += 1;
      state = { ...LIVE, entry };
    } else if (command === "mode.timeline.setRange") {
      const empty = !(Number(args.endUt) > Number(args.startUt));
      state = {
        ...state,
        noTimeline: empty ? args.noTimeline : "",
        timeline: empty
          ? null
          : {
              startUt: args.startUt,
              endUt: args.endUt,
              atUt: timeline?.atUt ?? args.startUt,
              playing: false,
              rate: 1,
              rates: [1, 10, 100, 1000],
              marks: args.marks,
              launchUt: args.launchUt,
            },
      };
    } else if (command === "mode.timeline.seek" && timeline) {
      state = { ...state, timeline: { ...timeline, atUt: args.ut } };
    } else if (command === "mode.timeline.play" && timeline) {
      state = { ...state, timeline: { ...timeline, playing: true } };
    } else if (command === "mode.timeline.pause" && timeline) {
      state = { ...state, timeline: { ...timeline, playing: false } };
    } else {
      return { success: true };
    }
    say();
    return { success: true };
  };
  for (const s of screens) s.transport.setCommandHandler(answer);
  return { say, answer };
}

function emitWorld(f: StreamFixture, plan: Scene["plan"]): void {
  f.emit("spaceCenter.scene", { scene: "Flight" });
  f.emit("trackingStation.bodies", {
    bodies: [
      {
        name: "Kerbin",
        index: 1,
        parentIndex: 0,
        radius: 600_000,
        surfaceGravity: 1,
        gravParameter: 3.5316e12,
        sphereOfInfluence: 84_159_286,
        rotationPeriod: 21_549.425,
        orbit: null,
      },
      {
        name: "Mun",
        index: 2,
        parentIndex: 1,
        radius: 200_000,
        surfaceGravity: 0.166,
        gravParameter: 6.5138398e10,
        sphereOfInfluence: 2_429_559,
        rotationPeriod: 138_984.38,
        orbit: null,
      },
    ],
  });
  f.emit("vessel.identity", {
    vesselId: "v1",
    name: "Mun Hopper Mk2",
    vesselType: 0,
    situation: 6,
    parentBodyIndex: 1,
    launchUt: NOW - 600,
  });
  f.emit("vessel.flight", {
    latitude: 0,
    longitude: 0,
    altitudeAsl: 100_000,
    altitudeTerrain: 100_000,
    verticalSpeed: 0,
    surfaceSpeed: 2071,
    orbitalSpeed: 2246,
    gForce: 0,
    dynamicPressureKPa: 0,
    mach: 0,
    atmDensity: 0,
    externalTemperature: 4,
    atmosphericTemperature: 4,
  });
  f.emit("vessel.orbit", orbitFrame.payload, { validAt: NOW });
  f.emit(
    "vessel.maneuver",
    { ...maneuverFrame.payload, nodes: nodes(plan) },
    { validAt: NOW },
  );
}

function Tile({
  w,
  h,
  children,
}: {
  w: number;
  h: number;
  children: ReactNode;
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
      }}
    >
      {children}
    </div>
  );
}

function Widget({
  id,
  w,
  h,
  rows,
}: {
  id: string;
  w: number;
  h: number;
  rows: number;
}) {
  const Component = getComponent(id)?.component;
  if (!Component) throw new Error(`${id} is not registered`);
  return (
    <Tile w={w} h={h}>
      <DashboardItemContext.Provider value={{ instanceId: id }}>
        <Component config={{}} id={id} w={8} h={rows} />
      </DashboardItemContext.Provider>
    </Tile>
  );
}

let root: Root | undefined;
let mod: ReturnType<typeof fakeMod> | undefined;

async function settle(ms = 250): Promise<void> {
  await new Promise((r) => setTimeout(r, ms));
  await new Promise((r) =>
    requestAnimationFrame(() => requestAnimationFrame(r)),
  );
}

async function render(scene: Scene): Promise<void> {
  const host = document.getElementById("root");
  if (!host) throw new Error("#root missing");
  root?.unmount();
  setModeLayer(undefined);
  resetModeViewForTests();

  const pinnedUt = NOW + 1;
  const main = setupStreamFixture({ pinnedUt });
  // A station is a second screen with its own stream; its mode layer comes from the main screen's.
  const shown =
    scene.screen === "station" ? setupStreamFixture({ pinnedUt }) : main;
  mod = fakeMod(
    scene.screen === "station" ? [main, shown] : [main],
    scene.reckon === true,
  );

  root = createRoot(host);
  root.render(
    <ThemeProvider theme={harnessTheme}>
      <ModalProvider>
        <main.Provider>
          <ModeHost />
          {scene.screen === "station" ? null : <Screen scene={scene} />}
        </main.Provider>
        {scene.screen === "station" ? (
          <shown.Provider>
            <Screen scene={scene} />
          </shown.Provider>
        ) : null}
      </ModalProvider>
    </ThemeProvider>,
  );
  await settle(50);
  for (const f of new Set([main, shown])) emitWorld(f, scene.plan);
  mod.say();
  await settle();
  if (scene.mode === "burn-preview") {
    mod.answer("mode.enter", { mode: "burn-preview" });
    await settle();
    // The mod answers a new subscription with the newest value, which is how the source hears the orbit and the nodes.
    emitWorld(main, scene.plan);
    await settle();
    if (scene.after !== undefined) {
      mod.answer("mode.timeline.seek", {
        mode: "burn-preview",
        ut: RECORDED.ut + scene.after,
      });
      await settle();
    }
  }
}

function Screen({ scene }: { scene: Scene }) {
  return (
    <ScreenProvider value={scene.screen}>
      <div
        style={{
          width: scene.size.w,
          height: scene.size.h,
          position: "relative",
          // Anchors the pane and the Timeline, which are fixed to the screen, to this box.
          transform: "translateZ(0)",
          overflow: "hidden",
          padding: 8,
          boxSizing: "border-box",
        }}
      >
        <ModeFrame
          titleFor={(m) =>
            scene.screen === "station" ? m.name : "Mun Hopper Mk2"
          }
        >
          <div
            style={{
              display: "flex",
              flexWrap: "wrap",
              gap: 8,
              alignContent: "flex-start",
            }}
          >
            <Widget id="orbit-view" w={300} h={420} rows={18} />
            <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
              <Widget id="semi-major-axis" w={280} h={206} rows={8} />
              <Widget id="kepler-period" w={280} h={206} rows={8} />
            </div>
            <Widget id="maneuver-planner" w={360} h={420} rows={22} />
          </div>
        </ModeFrame>
      </div>
    </ScreenProvider>
  );
}

(window as unknown as { __renderModeApi: typeof render }).__renderModeApi =
  render;
