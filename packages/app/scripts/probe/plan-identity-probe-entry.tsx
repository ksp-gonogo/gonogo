import {
  applyPlan,
  craftId,
  FlightPlanUpkeep,
  LaunchDirectorComponent,
  noteEditorCraft,
  resetPlanStoreCache,
  savePlan,
} from "@ksp-gonogo/components";
import { DashboardItemContext, registerDataSource } from "@ksp-gonogo/core";
import {
  harnessThemeFull,
  setupStreamFixture,
} from "@ksp-gonogo/sitrep-sdk/testing";
import { ModalProvider } from "@ksp-gonogo/ui";
import { createRoot, type Root } from "react-dom/client";
import { ThemeProvider } from "styled-components";

/**
 * Browser entry for the plan identity renders. esbuild bundles it into
 * `plan-identity-probe.html`, and `scripts/render-plan-identity.ts` drives it
 * through `window.__renderPlanIdentity`.
 *
 * `mismatch` draws the real Launch & Recovery widget with a plan open in the
 * editor for another craft; `rename` draws the real upkeep over an editor that
 * saves a craft under a new name. Both then wait for the driver to press.
 */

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

type Fixture = ReturnType<typeof setupStreamFixture>;

interface Scene {
  kind: "mismatch" | "rename";
  width: number;
  /** The widget's tile in grid units, the default size when left out. */
  tile?: { w: number; h: number };
}

const GRID_COLS = 36;
const GRID_WIDTH = 1280;
const GRID_GAP = 20;
const ROW_PITCH = 33;

/** The pixel box the dashboard grid gives a tile of `w` by `h` units on a 1280px grid. */
function tileBox(tile: { w: number; h: number }) {
  return {
    width: Math.round(
      ((GRID_WIDTH + GRID_GAP) / GRID_COLS) * tile.w - GRID_GAP,
    ),
    height: tile.h * ROW_PITCH - GRID_GAP,
  };
}

const SAVE = "Apollo";
const SHIP = "Mun Hopper";
const PLAN = { id: "p", name: "Lander plan", reserve: 0.1, steps: [] };

let root: Root | undefined;
let fixture: Fixture | undefined;

const frames = (): Promise<unknown> =>
  new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));

const editorCraft = (name: string) => ({
  revision: 1,
  facility: 1,
  name,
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

const ship = (name: string) => ({
  name,
  partCount: 12,
  totalMass: 5.5,
  facility: "VAB",
  facilityOrdinal: 1,
  requiresFunds: 8000,
  missingParts: [],
});

async function emitPad(f: Fixture): Promise<void> {
  f.emit("ksp.saves", { save: SAVE, quicksave: null, previousQuicksave: null });
  f.emit("career.status", {
    balances: { funds: 100_000, reputation: 0, science: 0 },
    facilities: null,
    contracts: null,
    strategies: null,
    tech: null,
  });
  f.emit("spaceCenter.scene", {
    scene: "SpaceCenter",
    launchSite: "LaunchPad",
  });
  f.emit("spaceCenter.launchSites", [
    {
      name: "LaunchPad",
      displayName: "KSC Pad",
      editorFacility: "VAB",
      bodyIndex: 1,
      isStock: true,
      padOccupied: null,
      padVesselTitle: null,
    },
  ]);
  f.emit("spaceCenter.savedShips", [ship(SHIP), ship("Lander")]);
  f.emit("spaceCenter.crewRoster", []);
}

async function renderScene(scene: Scene): Promise<void> {
  const tile = scene.tile ?? { w: 7, h: 10 };
  const host = document.getElementById("root");
  if (!host) throw new Error("#root missing");
  root?.unmount();
  localStorage.clear();
  resetPlanStoreCache();
  savePlan(PLAN);
  const f = setupStreamFixture({ pinnedUt: 10 });
  fixture = f;
  root = createRoot(host);
  root.render(
    <ThemeProvider theme={harnessThemeFull}>
      <ModalProvider>
        <f.Provider>
          <div style={{ width: scene.width, padding: 16 }}>
            <div
              data-tile=""
              style={{
                ...tileBox(tile),
                position: "relative",
                overflow: "hidden",
              }}
            >
              <DashboardItemContext.Provider value={{ instanceId: "ld" }}>
                <LaunchDirectorComponent id="ld" w={tile.w} h={tile.h} />
              </DashboardItemContext.Provider>
            </div>
            {scene.kind === "rename" && <FlightPlanUpkeep />}
          </div>
        </f.Provider>
      </ModalProvider>
    </ThemeProvider>,
  );
  await frames();
  if (scene.kind === "mismatch") {
    await emitPad(f);
    await frames();
    const lander = craftId("VAB", "Lander");
    applyPlan({ save: SAVE, craft: lander }, PLAN.id);
    noteEditorCraft(SAVE, lander);
  } else {
    await emitPad(f);
    f.emit("ksp.saves", {
      save: SAVE,
      quicksave: null,
      previousQuicksave: null,
    });
    f.emit("spaceCenter.scene", { scene: "Editor" });
    f.emit("spaceCenter.savedShips", [ship("Hopper")]);
    f.emit("editor.craft", editorCraft("Hopper"));
    await frames();
    applyPlan({ save: SAVE, craft: craftId("VAB", "Hopper") }, PLAN.id);
    f.emit("editor.craft", editorCraft("Hopper Two"));
    await frames();
    f.emit("spaceCenter.savedShips", [ship("Hopper"), ship("Hopper Two")]);
  }
  await frames();
}

/** Emits again what a widget mounted since the last emit has not yet been told. */
async function again(): Promise<void> {
  if (fixture) await emitPad(fixture);
  await frames();
}

const api = window as unknown as {
  __renderPlanIdentity: (s: Scene) => Promise<void>;
  __planIdentityAgain: () => Promise<void>;
};
api.__renderPlanIdentity = renderScene;
api.__planIdentityAgain = again;
