import "../../src/uplinks/install-host-first";
import { ScreenProvider } from "@ksp-gonogo/core";
import { TelemetryClient, TelemetryProvider } from "@ksp-gonogo/sitrep-client";
import { enterScreenMode, exitScreenMode } from "@ksp-gonogo/sitrep-sdk/spine";
import {
  harnessThemeFull,
  StubTransport,
} from "@ksp-gonogo/sitrep-sdk/testing";
import { setQuantityLocale } from "@ksp-gonogo/ui-kit";
import { createRoot, type Root } from "react-dom/client";
import { ThemeProvider } from "styled-components";
import { MissionBanner } from "../../src/components/MissionBanner";
import { PlanFlightButton } from "../../src/components/PlanFlightButton";
import { LayoutHistoryControl } from "../../src/missionProfiles/LayoutHistoryControl";
import { MissionProfilesProvider } from "../../src/missionProfiles/MissionProfilesContext";
import { MissionProfilesService } from "../../src/missionProfiles/MissionProfilesService";
import { ProfileDashboard } from "../../src/missionProfiles/ProfileDashboard";
import { PlannerLinkProvider } from "../../src/modes/planners";

/**
 * Browser entry for the layouts header render harness. esbuild bundles it into
 * `layouts-header-probe.html`, and `scripts/render-layouts-header.ts` drives it
 * through `window.__renderLayoutsHeader`.
 */

setQuantityLocale("en-GB");

interface Scene {
  layoutName: string;
  /** Widget changes made before the shot: a flushed edit is an Undo step, a stepped-back one a Redo step. */
  edits: number;
  undone: boolean;
  pxW: number;
  pxH: number;
  /**
   * Puts the Plan button in the header's actions, in one of its states: this
   * screen planning, another screen planning (the dot), or a Flight Plan
   * applied to the craft with nobody planning (the ring).
   */
  plan?: "planning" | "another" | "applied";
}

/* The others' names as the host would list them, the same array on every read. */
const ANOTHER: readonly string[] = ["Booster"];
const NOBODY: readonly string[] = [];

let root: Root | undefined;
let client: TelemetryClient | undefined;

const twoFrames = (): Promise<unknown> =>
  new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));

function memoryStorage(): Storage {
  const map = new Map<string, string>();
  return {
    length: 0,
    clear: () => map.clear(),
    key: () => null,
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => {
      map.set(k, String(v));
    },
    removeItem: (k) => {
      map.delete(k);
    },
  } as Storage;
}

async function renderScene(scene: Scene): Promise<void> {
  const host = document.getElementById("root");
  if (!host) throw new Error("#root missing");
  host.style.width = `${scene.pxW}px`;
  host.style.height = `${scene.pxH}px`;

  root?.unmount();
  client?.dispose();
  const transport = new StubTransport();
  client = new TelemetryClient(transport);

  const svc = new MissionProfilesService("main", memoryStorage());
  svc.setCurrent(svc.save(scene.layoutName, [], []).id);
  const dashboard = new ProfileDashboard(svc, () => {}, {
    items: [],
    layout: [],
  });
  dashboard.attach();
  for (let n = 1; n <= scene.edits; n++) {
    const id = `w${n}`;
    dashboard.recordChange(
      [{ i: id, componentId: "fuel-status" }],
      [{ i: id, x: 0, y: 0, w: 4, h: 4, moved: false, static: false }],
    );
    dashboard.flush();
  }
  if (scene.undone) dashboard.undo();
  exitScreenMode();
  if (scene.plan === "planning")
    enterScreenMode({
      mode: "planning",
      name: "Planning",
      answers: "craft",
      modelled: true,
    });
  try {
    localStorage.removeItem("gonogo.flightPlans");
    localStorage.removeItem("gonogo.flightPlans.applied");
    if (scene.plan === "applied") {
      localStorage.setItem(
        "gonogo.flightPlans",
        JSON.stringify([{ id: "p1", name: "Ascent", reserve: 0.1, steps: [] }]),
      );
      localStorage.setItem(
        "gonogo.flightPlans.applied",
        JSON.stringify({ v1: "p1" }),
      );
    }
  } catch {
    // A page with no storage shows no applied plan.
  }

  root = createRoot(host);
  root.render(
    <ThemeProvider theme={harnessThemeFull}>
      <ScreenProvider value="main">
        <TelemetryProvider client={client}>
          <MissionProfilesProvider service={svc}>
            <PlannerLinkProvider
              link={{
                report: () => {},
                others: () => (scene.plan === "another" ? ANOTHER : NOBODY),
                onChange: () => () => {},
              }}
            >
              <MissionBanner
                actions={
                  <>
                    {scene.plan ? <PlanFlightButton /> : null}
                    <LayoutHistoryControl dashboard={dashboard} />
                  </>
                }
              />
            </PlannerLinkProvider>
          </MissionProfilesProvider>
        </TelemetryProvider>
      </ScreenProvider>
    </ThemeProvider>,
  );
  /*
   * A vessel in flight with a delay, so the strip carries the fields the real
   * header does. Emits are subscription-gated, so publish until each topic
   * has a subscriber.
   */
  const topics: [string, unknown][] = [
    ["spaceCenter.scene", { scene: "Flight" }],
    ["ksp.saves", { save: "Probe", quicksave: null, previousQuicksave: null }],
    ["vessel.identity", { vesselId: "v1", name: "Kerbal X" }],
    ["ksp.activeVessel", { vesselId: "v1", name: "Kerbal X" }],
    ["comms.delay", { oneWaySeconds: 3.2, source: 1 }],
    ["comms.link", { connected: true }],
  ];
  for (let pass = 0; pass < 120; pass++) {
    const at = 98_557 + pass * 400;
    for (const [topic, payload] of topics) {
      transport.emit(topic, payload, {
        vantage: "ground:Kerbal Space Center",
        validAt: at,
        deliveredAt: at,
      });
    }
    await twoFrames();
    const text = host.textContent ?? "";
    /* The Plan button finds the craft's plan by its delayed identity, which lands a few passes after the header's name. */
    const settled = !scene.plan || pass >= 20;
    if (text.includes("Delay") && text.includes("Kerbal X") && settled) break;
  }
  await twoFrames();
}

(
  window as unknown as { __renderLayoutsHeader: (s: Scene) => Promise<void> }
).__renderLayoutsHeader = renderScene;
