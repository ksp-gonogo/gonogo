import { runsShown } from "@ksp-gonogo/components";
import {
  type ComponentDefinition,
  getComponent,
  getModes,
  registerAugment,
  registerDataSource,
  registerStockBodies,
  ScreenProvider,
  setPredictionClient,
} from "@ksp-gonogo/core";
import {
  flyRun,
  type PredictionClient,
  type PredictionInput,
  predict,
} from "@ksp-gonogo/prediction";
import {
  harnessTheme,
  setupStreamFixture,
} from "@ksp-gonogo/sitrep-sdk/testing";
import { ReplaySessionProvider } from "@ksp-gonogo/test-utils";
import { ModalProvider } from "@ksp-gonogo/ui";
import { setQuantityLocale } from "@ksp-gonogo/ui-kit";
import { createRoot, type Root } from "react-dom/client";
import { ThemeProvider } from "styled-components";
import editor from "../../../core/src/design/__fixtures__/editor-two-stage.json";
import { WidgetShell } from "../../src/components/Dashboard/TileWidget";
import { ModeFrame } from "../../src/components/ModePane/ModeFrame";
import { ModeHost } from "../../src/modes/ModeHost";
import { useDesignCentreOnLandings } from "../../src/telemetry/useDesignCentreOnLandings";
import world from "./design-mode-world.json";
import { twoStagePilot } from "./twoStageScriptPilot";

/* Probe: design mode over the editor Topics a real game sent for a two-stage craft, with the real prediction, for review renders. */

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
  /** False draws design mode as it is with nothing predicting. */
  wired: boolean;
  /** False leaves out the craft's flight-model figures, as a game without them sends. */
  physics: boolean;
  /** The aerodynamics the game says it flies the craft with. */
  aerodynamics?: string;
  /** Seconds after the pad the Timeline's cursor is moved to. */
  cursor: number;
  /** The plan applied to the craft. */
  plan: "to-10km" | "to-orbit" | "none";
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
  /** True draws each other run as a thin faint line beside the craft's own. */
  otherRuns?: boolean;
}

/* The app does this where it gives design mode its worker, which this probe stands in for. */
function CentreOnLandings() {
  useDesignCentreOnLandings();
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

let flownByScript = false;
let wanted = 0;
let newest: PredictionInput | undefined;
const inThread: PredictionClient = {
  predict: ({ input, onPartial }) => {
    const mine = ++wanted;
    newest = input;
    return predict(input, {
      pilot: flownByScript ? twoStagePilot : undefined,
      onPartial,
      cancelled: () => mine !== wanted,
    });
  },
  full: (run) =>
    newest
      ? flyRun(newest, run, {
          pilot: flownByScript ? twoStagePilot : undefined,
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

/** The dashboard's mode as the mod states it with the vehicle editor open. */
const designState = (timeline: unknown) => ({
  mode: "design",
  name: "Design",
  answers: "craft",
  modelled: true,
  inputs: [],
  timeline,
  noTimeline: "",
  entry: 1,
});

/*
 * Stands in for the mod, which holds a mode's timeline: it states the range
 * the design source last told it, at the moment last sought, each time either
 * changes.
 */
function holdTimeline(live: ReturnType<typeof setupStreamFixture>): () => void {
  let said = "";
  // Each statement is later than the one before and none is later than the moment the screen's clock is held at.
  let tick = NOW_UT - 10_000;
  const timer = setInterval(() => {
    const sent = [...live.transport.sentCommands].reverse();
    const range = sent.find((c) => c.command === "mode.timeline.setRange")
      ?.args as
      | {
          startUt: number;
          endUt: number;
          launchUt: number | null;
          marks: unknown[];
        }
      | undefined;
    const seek = sent.find((c) => c.command === "mode.timeline.seek")?.args as
      | { ut: number }
      | undefined;
    const timeline =
      range && range.endUt > range.startUt
        ? {
            startUt: range.startUt,
            endUt: range.endUt,
            atUt: Math.min(
              Math.max(seek?.ut ?? range.startUt, range.startUt),
              range.endUt,
            ),
            playing: false,
            rate: 1,
            rates: [1],
            marks: range.marks,
            launchUt: range.launchUt,
          }
        : null;
    const next = JSON.stringify(timeline);
    if (next === said) return;
    said = next;
    tick += 1;
    live.emit("mode.state" as never, designState(timeline) as never, {
      validAt: tick,
    });
  }, 30);
  return () => clearInterval(timer);
}

let release: (() => void) | undefined;

let root: Root | undefined;

async function render(scene: Scene): Promise<void> {
  const host = document.getElementById("root");
  if (!host) throw new Error("#root missing");
  root?.unmount();
  release?.();
  localStorage.clear();

  registerStockBodies(scene.bodies);
  realTrack = scene.realTrack ?? [];
  runsShown.otherRuns = scene.otherRuns === true;
  flownByScript = scene.realTrack !== undefined;
  const live = setupStreamFixture({ pinnedUt: NOW_UT });
  setPredictionClient(scene.wired ? inThread : undefined);
  if (scene.plan !== "none") {
    const plan = PLANS[scene.plan];
    localStorage.setItem("gonogo.flightPlans", JSON.stringify([plan]));
    localStorage.setItem(
      "gonogo.flightPlans.applied",
      JSON.stringify({ editor: plan.id }),
    );
  }
  if (!getModes().some((m) => m.id === "design")) {
    throw new Error("design mode is not registered");
  }

  const tiles = scene.tiles.map((tile) => {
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
                <ModeFrame titleFor={() => editor.craft.name}>
                  <div
                    style={{
                      display: "flex",
                      flexWrap: "wrap",
                      gap: 8,
                      alignContent: "flex-start",
                    }}
                  >
                    {tiles}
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

  live.emit("spaceCenter.scene", { scene: "Editor" });
  live.emit("mode.state" as never, designState(null) as never, {
    validAt: NOW_UT - 10_000,
  });
  release = holdTimeline(live);
  /* The design source starts once the mode is on, and hears what is sent after that. */
  await new Promise((r) => setTimeout(r, 100));
  /* The bodies, launch sites and places of interest as a real game sent them. */
  for (const [topic, payload] of Object.entries(world)) {
    live.subscribe(topic as never);
    live.emit(topic as never, structuredClone(payload) as never);
  }
  const wire = structuredClone(editor);
  live.subscribe("editor.craft");
  live.subscribe("editor.parts");
  live.subscribe("editor.physics");
  live.subscribe("editor.launch");
  live.emit("editor.craft", wire.craft as never);
  live.emit("editor.parts", wire.parts as never);
  live.emit("editor.launch", wire.launch as never);
  if (scene.physics) {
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
  while (scene.wired && scene.physics && scene.plan !== "none" && !settled()) {
    if (Date.now() > until) break;
    await new Promise((r) => setTimeout(r, 100));
  }
  /* Every batch of runs is in once the map has drawn the same number of them for a while. */
  const drawn = () =>
    document
      .querySelector("[data-track-annotations]")
      ?.getAttribute("data-runs") ?? "";
  let seen = drawn();
  let since = Date.now();
  while (Date.now() < until + 60_000 && Date.now() - since < 2_000) {
    await new Promise((r) => setTimeout(r, 200));
    if (drawn() !== seen) {
      seen = drawn();
      since = Date.now();
    }
  }
  await new Promise((r) => setTimeout(r, 300));
  if (scene.cursor > 0) {
    /* Moves the Timeline the way a drag does: through its own slider. */
    const slider = document.querySelector<HTMLInputElement>(
      'input[aria-label="Timeline"]',
    );
    if (!slider) throw new Error("the Timeline has no slider to move");
    const set = Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    )?.set;
    set?.call(slider, String(Number(slider.min) + scene.cursor));
    slider.dispatchEvent(new Event("input", { bubbles: true }));
  }
  await new Promise((r) => setTimeout(r, 300));
  await new Promise((r) =>
    requestAnimationFrame(() => requestAnimationFrame(r)),
  );
}

(window as unknown as { __renderDesign: typeof render }).__renderDesign =
  render;
