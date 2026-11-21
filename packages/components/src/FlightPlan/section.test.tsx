import { DashboardItemContext } from "@ksp-gonogo/core";
import { value } from "@ksp-gonogo/sitrep-sdk";
import { TelemetryOverlayProvider } from "@ksp-gonogo/sitrep-sdk/spine";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@ksp-gonogo/test-utils";
import { ModalProvider } from "@ksp-gonogo/ui-kit";
import { visibleText } from "@ksp-gonogo/ui-kit/testing";
import { describe, expect, it, vi } from "vitest";
import { emitAt, KERBIN } from "../test/bodyEmits";
import { setupStreamFixture } from "../test/setupStreamFixture";
import { FlightPlanComponent } from "./index";
import type { FlightPlan } from "./plan";
import { applyPlan, resetPlanStoreCache, savePlan } from "./planStore";
import { FlightPlanSection } from "./section";

const plan: FlightPlan = {
  id: "mun-east",
  name: "Mun landing, east",
  reserve: 0.1,
  steps: [
    {
      id: "s1",
      kind: "launch",
      inputs: { heading: value("°", 90) },
      intents: [],
    },
    {
      id: "s2",
      kind: "reach-orbit",
      inputs: { body: "Kerbin", periapsis: value("m", 80_000) },
      needsDv: value("m/s", 3_400),
      intents: [],
    },
    {
      id: "s3",
      kind: "transfer",
      inputs: { to: "Mun" },
      needsDv: value("m/s", 860),
      intents: [],
    },
    {
      id: "s4",
      kind: "land",
      inputs: { on: "Mun" },
      needsDv: value("m/s", 890),
      intents: [],
    },
  ],
};

function renderSection(fixture: ReturnType<typeof setupStreamFixture>) {
  return render(
    <fixture.Provider>
      <ModalProvider>
        <FlightPlanSection />
      </ModalProvider>
    </fixture.Provider>,
  );
}

function emitCraft(fixture: ReturnType<typeof setupStreamFixture>, dv: number) {
  emitAt(fixture, KERBIN);
  fixture.emit("dv.summary", {
    stageCount: 3,
    totalDvVac: dv,
    totalDvAsl: dv,
    totalDvActual: dv,
  });
}

describe("FlightPlanSection", () => {
  it("offers a new plan or a saved one when none is applied", async () => {
    const fixture = setupStreamFixture({ pinnedUt: 112, suspendFrames: true });
    renderSection(fixture);
    act(() => emitCraft(fixture, 5_030));
    await waitFor(() => expect(visibleText()).toContain("No plan applied"));
    expect(
      screen.getByRole("button", { name: "New plan" }),
    ).toBeInTheDocument();
  });

  it("lists every step with its state and names the m/s a step is short", async () => {
    savePlan(plan);
    applyPlan("v1", plan.id);
    const fixture = setupStreamFixture({ pinnedUt: 112, suspendFrames: true });
    renderSection(fixture);
    act(() => emitCraft(fixture, 2_000));
    await waitFor(() => expect(visibleText()).toContain("Reach orbit"));
    expect(visibleText()).toContain("Land");
    expect(visibleText()).toMatch(/-\d+ m\/s/);
  });

  it("opens the save sheet with the plan's steps", async () => {
    savePlan(plan);
    applyPlan("v1", plan.id);
    const fixture = setupStreamFixture({ pinnedUt: 112, suspendFrames: true });
    renderSection(fixture);
    act(() => emitCraft(fixture, 5_620));
    await waitFor(() =>
      expect(
        screen.getByRole("button", { name: "Save plan" }),
      ).toBeInTheDocument(),
    );
    fireEvent.click(screen.getByRole("button", { name: "Save plan" }));
    expect(
      await screen.findByRole("dialog", { name: "Save plan" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Every save" }),
    ).toBeInTheDocument();
    await act(async () => {});
  });
});

describe("FlightPlanSection in the editor", () => {
  it("edits the plan as step cards and adds a step from Add step", async () => {
    savePlan(plan);
    applyPlan("editor", plan.id);
    const fixture = setupStreamFixture({ pinnedUt: 0, suspendFrames: true });
    render(
      <fixture.Provider>
        <ModalProvider>
          <FlightPlanSection />
        </ModalProvider>
      </fixture.Provider>,
    );
    act(() => {
      fixture.emit("spaceCenter.scene", { scene: "Editor" });
      emitCraft(fixture, 5_030);
    });
    fireEvent.click(await screen.findByRole("button", { name: "+ Land" }));
    await waitFor(() =>
      expect(screen.getAllByRole("button", { name: "Land" }).length).toBe(2),
    );
    await act(async () => {});
  });

  it("narrows Add step's open list to the kinds the filter names", async () => {
    savePlan(plan);
    applyPlan("editor", plan.id);
    const fixture = setupStreamFixture({ pinnedUt: 0, suspendFrames: true });
    render(
      <fixture.Provider>
        <ModalProvider>
          <FlightPlanSection />
        </ModalProvider>
      </fixture.Provider>,
    );
    act(() => {
      fixture.emit("spaceCenter.scene", { scene: "Editor" });
      emitCraft(fixture, 5_030);
    });
    expect(
      await screen.findByRole("button", { name: "+ Wait for" }),
    ).toBeTruthy();
    fireEvent.change(screen.getByRole("searchbox", { name: "Add step" }), {
      target: { value: "phase" },
    });
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: "+ Wait for" })).toBeNull(),
    );
    expect(
      screen.getByRole("button", { name: "+ Wait until a phase angle" }),
    ).toBeTruthy();
    expect(screen.queryByRole("button", { name: "+ Land" })).toBeNull();
    await act(async () => {});
  });

  it("adds an intent inside a step", async () => {
    savePlan(plan);
    applyPlan("editor", plan.id);
    const fixture = setupStreamFixture({ pinnedUt: 0, suspendFrames: true });
    render(
      <fixture.Provider>
        <ModalProvider>
          <FlightPlanSection />
        </ModalProvider>
      </fixture.Provider>,
    );
    act(() => {
      fixture.emit("spaceCenter.scene", { scene: "Editor" });
      emitCraft(fixture, 5_030);
    });
    fireEvent.click(await screen.findByRole("button", { name: "Reach orbit" }));
    const step = await screen.findByRole("dialog", { name: "Reach orbit" });
    fireEvent.click(within(step).getByRole("button", { name: "+ Intent" }));
    const dialog = await screen.findByRole("dialog", { name: "Add intent" });
    fireEvent.change(within(dialog).getByLabelText("Action group"), {
      target: { value: "2" },
    });
    fireEvent.change(within(dialog).getByLabelText("Action"), {
      target: { value: "Jettison fairing" },
    });
    fireEvent.change(within(dialog).getByLabelText("Altitude"), {
      target: { value: "55" },
    });
    fireEvent.click(within(dialog).getByRole("button", { name: "Save" }));
    await waitFor(() =>
      expect(within(step).getByText("Jettison fairing")).toBeInTheDocument(),
    );
    fireEvent.click(within(step).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(visibleText()).toContain("Jettison fairing"));
    expect(visibleText()).toContain("≥ 55.0 km");
    await act(async () => {});
  });

  it("edits a quantity input in the unit its kind declares and saves it with that unit", async () => {
    savePlan(plan);
    applyPlan("editor", plan.id);
    const fixture = setupStreamFixture({ pinnedUt: 0, suspendFrames: true });
    render(
      <fixture.Provider>
        <ModalProvider>
          <FlightPlanSection />
        </ModalProvider>
      </fixture.Provider>,
    );
    act(() => {
      fixture.emit("spaceCenter.scene", { scene: "Editor" });
      emitCraft(fixture, 5_030);
    });
    fireEvent.click(await screen.findByRole("button", { name: "Reach orbit" }));
    const step = await screen.findByRole("dialog", { name: "Reach orbit" });
    const periapsis = within(step).getByLabelText("Periapsis");
    expect(periapsis).toHaveValue(80);
    fireEvent.change(periapsis, { target: { value: "90" } });
    fireEvent.click(within(step).getByRole("button", { name: "Save" }));
    await waitFor(() =>
      expect(
        JSON.parse(localStorage.getItem("gonogo.flightPlans") ?? "[]")[0]
          .steps[1].inputs.periapsis,
      ).toEqual({ magnitude: 90, unit: "km" }),
    );
    await act(async () => {});
  });

  it("draws each step's Δv bar as what is left against what the step needs", async () => {
    savePlan(plan);
    applyPlan("editor", plan.id);
    const fixture = setupStreamFixture({ pinnedUt: 0, suspendFrames: true });
    render(
      <fixture.Provider>
        <ModalProvider>
          <FlightPlanSection />
        </ModalProvider>
      </fixture.Provider>,
    );
    act(() => {
      fixture.emit("spaceCenter.scene", { scene: "Editor" });
      emitCraft(fixture, 5_030);
    });
    await waitFor(() => expect(screen.getAllByRole("meter")).toHaveLength(3));
    const [orbit, transfer, land] = screen.getAllByRole("meter");
    // Reach orbit: 5030 left of 3400 needed, a full bar.
    expect(Number(orbit?.getAttribute("aria-valuenow"))).toBe(
      Number(orbit?.getAttribute("aria-valuemax")),
    );
    // Transfer: 1630 left of 860 needed, a full bar.
    expect(Number(transfer?.getAttribute("aria-valuenow"))).toBe(
      Number(transfer?.getAttribute("aria-valuemax")),
    );
    // Land: 770 left of 890 needed, 120 short, so the bar is under full.
    expect(Number(land?.getAttribute("aria-valuenow"))).toBeLessThan(
      Number(land?.getAttribute("aria-valuemax")),
    );
    expect(visibleText()).toContain("770 m/s of 890 m/s");
    await act(async () => {});
  });
});

describe("FlightPlanSection after a launch from the editor", () => {
  function emitVessel(
    fixture: ReturnType<typeof setupStreamFixture>,
    vesselId: string,
    situation: number,
  ) {
    emitCraft(fixture, 5_620);
    fixture.emit("spaceCenter.scene", { scene: "Flight" });
    fixture.emit("vessel.identity", {
      vesselId,
      name: "Mun Hopper",
      vesselType: 0,
      situation,
      parentBodyIndex: KERBIN.index,
      launchUt: 0,
    });
  }
  const applied = () =>
    JSON.parse(localStorage.getItem("gonogo.flightPlans.applied") ?? "{}");

  it("gives the vessel on the pad the plan applied in the editor, which the editor keeps", async () => {
    savePlan(plan);
    applyPlan("editor", plan.id);
    const fixture = setupStreamFixture({ pinnedUt: 0, suspendFrames: true });
    renderSection(fixture);
    act(() => emitVessel(fixture, "pad-1", 2));
    await waitFor(() => expect(visibleText()).toContain("Reach orbit"));
    expect(applied()["pad-1"]).toBe(plan.id);
    expect(applied().editor).toBe(plan.id);
  });

  it("leaves the editor's plan alone for a vessel already flying", async () => {
    savePlan(plan);
    applyPlan("editor", plan.id);
    const fixture = setupStreamFixture({ pinnedUt: 112, suspendFrames: true });
    renderSection(fixture);
    act(() => emitVessel(fixture, "flying-1", 1));
    await waitFor(() => expect(visibleText()).toContain("No plan applied"));
    expect(applied()["flying-1"]).toBeUndefined();
    expect(applied().editor).toBe(plan.id);
  });
});

/*
 * The whole path an operator takes: apply a plan in the VAB's planning pane, launch,
 * and find it on the Flight Plan tile in flight, where the pane is gone.
 */
describe("a plan applied in the VAB, after launch", () => {
  const LAUNCH_UT = 77_563;

  function inTheVab(fixture: ReturnType<typeof setupStreamFixture>) {
    emitCraft(fixture, 5_620);
    fixture.emit(
      "spaceCenter.scene",
      { scene: "Editor" },
      { validAt: LAUNCH_UT - 60, deliveredAt: LAUNCH_UT - 60 },
    );
  }

  function launched(
    fixture: ReturnType<typeof setupStreamFixture>,
    vesselId: string,
    situation: number,
    launchUt: number | null,
  ) {
    fixture.emit(
      "spaceCenter.scene",
      { scene: "Flight" },
      { validAt: LAUNCH_UT, deliveredAt: LAUNCH_UT },
    );
    fixture.emit(
      "vessel.identity",
      {
        vesselId,
        name: "Splashdown",
        vesselType: 0,
        situation,
        parentBodyIndex: KERBIN.index,
        launchUt,
      },
      { validAt: LAUNCH_UT, deliveredAt: LAUNCH_UT },
    );
  }

  async function applyInTheVab() {
    resetPlanStoreCache();
    localStorage.clear();
    const vab = setupStreamFixture({ suspendFrames: true });
    const pane = renderSection(vab);
    act(() => inTheVab(vab));
    fireEvent.click(await screen.findByRole("button", { name: "New plan" }));
    await waitFor(() => expect(visibleText()).toContain("Launch"));
    expect(localStorage.getItem("gonogo.flightPlans.editorAppliedAt")).toBe(
      String(LAUNCH_UT - 60),
    );
    pane.unmount();
  }

  function renderTile(fixture: ReturnType<typeof setupStreamFixture>) {
    return render(
      <fixture.Provider>
        <DashboardItemContext.Provider value={{ instanceId: "plan-tile" }}>
          <FlightPlanComponent id="plan-tile" h={12} />
        </DashboardItemContext.Provider>
      </fixture.Provider>,
    );
  }

  it("is on the Flight Plan tile once the craft is on the pad", async () => {
    await applyInTheVab();
    const flight = setupStreamFixture({ suspendFrames: true });
    renderTile(flight);
    act(() => launched(flight, "pad-1", 2, null));
    await waitFor(() => expect(visibleText()).not.toContain("No plan applied"));
    expect(visibleText()).toContain("Launch");
  });

  it("is on the tile when the pad frame never arrives and the craft left the pad after the plan was applied", async () => {
    await applyInTheVab();
    const flight = setupStreamFixture({ suspendFrames: true });
    renderTile(flight);
    act(() => launched(flight, "boosted-1", 5, LAUNCH_UT));
    await waitFor(() => expect(visibleText()).not.toContain("No plan applied"));
  });

  it("stays on the editor's craft after it has flown and been reverted, across a reload, and is given to no later craft", async () => {
    await applyInTheVab();
    const flight = setupStreamFixture({ suspendFrames: true });
    const tile = renderTile(flight);
    act(() => launched(flight, "pad-1", 2, null));
    await waitFor(() => expect(visibleText()).not.toContain("No plan applied"));
    tile.unmount();

    /* The page is loaded again in the editor with the craft reverted to it. */
    resetPlanStoreCache();
    const vab = setupStreamFixture({ suspendFrames: true });
    renderTile(vab);
    act(() => inTheVab(vab));
    await waitFor(() => expect(visibleText()).not.toContain("No plan applied"));
    expect(visibleText()).toContain("Launch");
  });

  it("is given again to the craft launched a second time after a revert to the editor", async () => {
    await applyInTheVab();
    const first = setupStreamFixture({ suspendFrames: true });
    const one = renderTile(first);
    act(() => launched(first, "pad-1", 2, null));
    await waitFor(() => expect(visibleText()).not.toContain("No plan applied"));
    one.unmount();

    const vab = setupStreamFixture({ suspendFrames: true });
    const reverted = renderTile(vab);
    act(() => inTheVab(vab));
    await waitFor(() => expect(visibleText()).not.toContain("No plan applied"));
    reverted.unmount();

    const second = setupStreamFixture({ suspendFrames: true });
    renderTile(second);
    act(() => launched(second, "pad-2", 2, null));
    await waitFor(() => expect(visibleText()).not.toContain("No plan applied"));
    expect(visibleText()).toContain("Launch");
  });

  it("is not given to a craft that left the pad before the plan was applied", async () => {
    await applyInTheVab();
    const flight = setupStreamFixture({ suspendFrames: true });
    renderTile(flight);
    act(() => launched(flight, "old-1", 5, LAUNCH_UT - 3_600));
    await waitFor(() => expect(visibleText()).toContain("No plan applied"));
    await act(async () => {});
  });
});

describe("the plan's verdict in the vehicle editor, part-way through a predicted flight", () => {
  it("is one verdict in the pane and on the tile, from the craft's Δv on the pad", async () => {
    savePlan(plan);
    applyPlan("editor", plan.id);
    const game = setupStreamFixture({ pinnedUt: 300, suspendFrames: true });
    const predicted = setupStreamFixture({
      pinnedUt: 300,
      suspendFrames: true,
    });
    const reported = vi.fn();
    render(
      <game.Provider>
        <predicted.Provider>
          <span />
        </predicted.Provider>
        <TelemetryOverlayProvider
          overlay={{
            mode: "planning",
            topics: ["vessel", "dv"],
            client: predicted.client,
            store: predicted.store,
          }}
        >
          <ModalProvider>
            <FlightPlanSection reportStatus={reported} />
          </ModalProvider>
          <DashboardItemContext.Provider value={{ instanceId: "plan-tile" }}>
            <FlightPlanComponent config={{}} id="plan-tile" h={12} />
          </DashboardItemContext.Provider>
        </TelemetryOverlayProvider>
      </game.Provider>,
    );
    const dv = (total: number, validAt: number) =>
      predicted.emit(
        "dv.summary",
        {
          stageCount: 3,
          totalDvVac: total,
          totalDvAsl: total,
          totalDvActual: total,
        },
        { validAt, deliveredAt: validAt * 1000 },
      );
    act(() => {
      game.emit("spaceCenter.scene", { scene: "Editor" });
      emitAt(game, KERBIN);
      emitAt(predicted, KERBIN);
      // 5030 m/s on the pad, and 832 m/s left 300 s into the predicted flight.
      dv(5_030, 0);
      dv(832, 300);
    });
    /*
     * The plan needs 5150 m/s and the craft starts with 5030 m/s, so it fails
     * at the landing, by 120 m/s. Weighed against the 832 m/s left at the
     * moment on screen it would fail at step 2.
     */
    await waitFor(() =>
      expect(reported).toHaveBeenLastCalledWith(
        expect.objectContaining({
          label: "Exp. fail at step 4",
          detail: "margin -120\u00a0m/s on the pad",
        }),
      ),
    );
    // The pane's verdict goes to its heading through `reportStatus`, so the one on screen is the tile's.
    expect(await screen.findByText("Exp. fail at step 4")).toBeInTheDocument();
    expect(visibleText()).not.toContain("Exp. fail at step 2");
    await act(async () => {});
  });
});
