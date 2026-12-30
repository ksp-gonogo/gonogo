import { DashboardItemContext } from "@ksp-gonogo/core";
import { setModeLayer } from "@ksp-gonogo/sitrep-client";
import { Situation, value } from "@ksp-gonogo/sitrep-sdk";
import { TelemetryOverlayProvider } from "@ksp-gonogo/sitrep-sdk/spine";
import {
  act,
  render,
  renderHook,
  screen,
  waitFor,
} from "@ksp-gonogo/test-utils";
import { afterEach, describe, expect, it } from "vitest";
import { emitAt, KERBIN } from "../test/bodyEmits";
import { emitJetCraft, type JetCraft } from "../test/emitJetCraft";
import { setupStreamFixture } from "../test/setupStreamFixture";
import { FlightPlanComponent } from "./index";
import type { FlightPlan } from "./plan";
import { savePlan } from "./planStore";
import { loadSave } from "./saveScene";
import { usePlanLive } from "./usePlanLive";

const plan: FlightPlan = {
  id: "mun-east",
  name: "Mun landing, east",
  reserve: 0.1,
  steps: [
    {
      id: "s1",
      kind: "launch",
      inputs: { heading: value("°", 90) },
    },
    {
      id: "s2",
      kind: "reach-orbit",
      inputs: { body: "Kerbin", periapsis: value("m", 80_000) },
      needsDv: value("m/s", 3_400),
    },
    {
      id: "s3",
      kind: "transfer",
      inputs: { to: "Mun" },
      needsDv: value("m/s", 860),
    },
    {
      id: "s4",
      kind: "land",
      inputs: { on: "Mun" },
      needsDv: value("m/s", 890),
    },
  ],
};

/** The Δv the plan says is left for `craft` while the game states `gameDv` of vacuum Δv. */
async function leftFor(craft: JetCraft, gameDv: number): Promise<HTMLElement> {
  savePlan(plan);
  const fixture = setupStreamFixture({ pinnedUt: 112, suspendFrames: true });
  render(
    <fixture.Provider>
      <DashboardItemContext.Provider value={{ instanceId: "plan-jet" }}>
        <FlightPlanComponent
          config={{ planId: plan.id }}
          id="plan-jet"
          h={12}
        />
      </DashboardItemContext.Provider>
    </fixture.Provider>,
  );
  act(() => {
    loadSave(fixture.emit);
    emitAt(fixture, KERBIN);
    emitJetCraft(fixture, craft);
    fixture.emit("dv.summary", {
      stageCount: 2,
      totalDvVac: gameDv,
      totalDvAsl: gameDv,
      totalDvActual: gameDv,
    });
  });
  const label = await screen.findByText("Left in vacuum");
  return label.parentElement as HTMLElement;
}

const modelled = (el: HTMLElement) => el.textContent?.includes("predicted");

describe("the Δv a plan is scored from on a craft whose engines breathe air", () => {
  it("counts a RAPIER on the runway on its rockets, marked as worked out", async () => {
    const left = await leftFor("rapier", 0);
    await waitFor(() => expect(modelled(left)).toBe(true));
    expect(left.textContent).not.toMatch(/vacuum\s*0\s/);
  });

  it.each([
    ["rapier-closed", 3000, /3[, ]?000/],
    ["jet", 0, /vacuum\s*0\s/],
    ["rocket", 3000, /3[, ]?000/],
  ] as const)("shows the game's figure for %s", async (craft, dv, shown) => {
    const left = await leftFor(craft, dv);
    await waitFor(() => expect(left.textContent).toMatch(shown));
    expect(modelled(left)).toBe(false);
  });
});

describe("the Δv spent by a craft whose engines breathe air", () => {
  afterEach(() => {
    act(() => setModeLayer(undefined));
    localStorage.clear();
  });

  function onPad(fixture: ReturnType<typeof setupStreamFixture>) {
    loadSave(fixture.emit);
    fixture.emit("vessel.identity", {
      vesselId: "v1",
      situation: Situation.PreLaunch,
      parentBodyIndex: 1,
      launchUt: null,
    });
    fixture.emit("dv.summary", { stageCount: 2, totalDvVac: 0 });
    emitJetCraft(fixture, "rapier");
  }

  it("is nothing on the pad while a predicted flight is on screen", () => {
    const first = setupStreamFixture({ pinnedUt: 10, suspendFrames: true });
    const seen = renderHook(() => usePlanLive(plan), {
      wrapper: first.Provider,
    });
    act(() => onPad(first));
    expect(seen.result.current.live.dvVacuumWorked).toBe(true);
    seen.unmount();

    act(() =>
      setModeLayer({ mode: "planning", entry: 1, modelled: true, frames: [] }),
    );
    const live = setupStreamFixture({ pinnedUt: 10, suspendFrames: true });
    const run = setupStreamFixture({ pinnedUt: 10, suspendFrames: true });
    const { result } = renderHook(() => usePlanLive(plan), {
      wrapper: ({ children }) => (
        <live.Provider>
          <run.Provider>
            <span />
          </run.Provider>
          <TelemetryOverlayProvider
            overlay={{
              mode: "planning",
              topics: ["vessel", "dv"],
              client: run.client,
              store: run.store,
            }}
          >
            {children}
          </TelemetryOverlayProvider>
        </live.Provider>
      ),
    });
    act(() => {
      onPad(live);
      /* The moment of the predicted flight on screen is in the air */
      run.emit("vessel.identity", {
        vesselId: "v1",
        situation: Situation.Flying,
        parentBodyIndex: 1,
        launchUt: 0,
      });
    });
    expect(Number(result.current.spent)).toBe(0);
  });
});
