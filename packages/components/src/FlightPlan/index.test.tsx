import { DashboardItemContext } from "@ksp-gonogo/core";
import { setModeLayer } from "@ksp-gonogo/sitrep-client";
import { Situation, value } from "@ksp-gonogo/sitrep-sdk";
import { TelemetryOverlayProvider } from "@ksp-gonogo/sitrep-sdk/spine";
import { act, render, screen, waitFor } from "@ksp-gonogo/test-utils";
import {
  expectNoA11yViolations,
  visibleText,
} from "@ksp-gonogo/ui-kit/testing";
import { afterEach, describe, expect, it } from "vitest";
import { emitAt, KERBIN, MUN } from "../test/bodyEmits";
import { setupStreamFixture } from "../test/setupStreamFixture";
import { FlightPlanComponent } from "./index";
import type { FlightPlan } from "./plan";
import { savePlan } from "./planStore";
import { applyHere, EDITOR_CRAFT, loadSave } from "./saveScene";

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

function emitFlight(
  fixture: ReturnType<typeof setupStreamFixture>,
  altitude: number,
  dvLeft: number,
  ag2: boolean,
) {
  loadSave(fixture.emit);
  emitAt(fixture, KERBIN);
  fixture.emit("vessel.flight", {
    latitude: 0,
    longitude: 0,
    altitudeAsl: altitude,
    altitudeTerrain: altitude,
    verticalSpeed: 0,
    surfaceSpeed: 0,
    orbitalSpeed: 0,
    gForce: 1,
    dynamicPressureKPa: 0,
    mach: 0,
    atmDensity: 0,
    externalTemperature: 250,
    atmosphericTemperature: 250,
  });
  fixture.emit("vessel.control", {
    actionGroups: [
      { index: 1, name: "AG1", state: false },
      { index: 2, name: "AG2", state: ag2 },
    ],
  });
  fixture.emit("dv.summary", {
    stageCount: 3,
    totalDvVac: dvLeft,
    totalDvAsl: dvLeft,
    totalDvActual: dvLeft,
  });
}

function renderPlan(
  fixture: ReturnType<typeof setupStreamFixture>,
  h = 12,
  planId = plan.id,
) {
  return render(
    <fixture.Provider>
      <DashboardItemContext.Provider value={{ instanceId: "plan-test" }}>
        <FlightPlanComponent config={{ planId }} id="plan-test" h={h} />
      </DashboardItemContext.Provider>
    </fixture.Provider>,
  );
}

/** Planning on, with the stretch the predicted run gives each step: `[id, from, to]`, and `"unmet"` for one the run ended still in. */
const predictedSteps = (...steps: [string, number, number, "unmet"?][]) =>
  act(() =>
    setModeLayer({
      mode: "planning",
      entry: 1,
      modelled: true,
      frames: [],
      steps: steps.map(([id, fromUt, toUt, unmet]) => ({
        id,
        kind: "step",
        fromUt,
        toUt,
        ...(unmet ? { unmet: true } : {}),
      })),
    }),
  );

describe("FlightPlanComponent", () => {
  afterEach(() => {
    act(() => setModeLayer(undefined));
  });

  it("says there is no flight plan when the tile names none", async () => {
    const fixture = setupStreamFixture({ pinnedUt: 112, suspendFrames: true });
    renderPlan(fixture, 12, "never-saved");
    await waitFor(() => expect(visibleText()).toContain("No flight plan"));
  });

  it("shows each step, and the plan's state", async () => {
    savePlan(plan);
    const fixture = setupStreamFixture({ pinnedUt: 112, suspendFrames: true });
    const { container } = renderPlan(fixture);
    act(() => emitFlight(fixture, 41_600, 5_620, false));
    await waitFor(() => expect(visibleText()).toContain("Reach orbit"));
    await expectNoA11yViolations(container);
  });

  it("names the first step the Δv left cannot reach", async () => {
    savePlan(plan);
    applyHere("v1", plan.id);
    const fixture = setupStreamFixture({ pinnedUt: 112, suspendFrames: true });
    renderPlan(fixture);
    /* 2,000 m/s in hand and the whole 3,400 m/s of Reach orbit still to fly, with no pad reading to count what the climb has spent. */
    act(() => emitFlight(fixture, 41_600, 2_000, false));
    await waitFor(() => expect(visibleText()).toContain("Exp. fail at step 2"));
    expect(visibleText()).toContain("Short");
  });

  it("says Paused in time warp in flight outside Planning, and only in on-rails warp", async () => {
    savePlan(plan);
    applyHere("v1", plan.id);
    const fixture = setupStreamFixture({ pinnedUt: 112, suspendFrames: true });
    renderPlan(fixture);
    act(() => emitFlight(fixture, 41_600, 5_620, false));
    const warp = (warpRate: number, warpMode: number) =>
      act(() =>
        fixture.emit("time.warp", {
          warpRate,
          warpRateIndex: 2,
          warpMode,
          paused: false,
        }),
      );
    warp(1, 0);
    await waitFor(() => expect(visibleText()).toContain("Reach orbit"));
    expect(visibleText()).not.toContain("Paused in time warp");
    warp(10, 0);
    await waitFor(() => expect(visibleText()).toContain("Paused in time warp"));
    warp(4, 1);
    await waitFor(() =>
      expect(visibleText()).not.toContain("Paused in time warp"),
    );
  });

  it("keeps the step and the margin in its small form", async () => {
    savePlan(plan);
    applyHere("v1", plan.id);
    const fixture = setupStreamFixture({ pinnedUt: 112, suspendFrames: true });
    renderPlan(fixture, 5);
    act(() => emitFlight(fixture, 41_600, 5_620, false));
    await waitFor(() => expect(visibleText()).toContain("2 of 4"));
    expect(visibleText()).toContain("Δv margin");
  });

  it("follows the predicted run under the cursor in planning mode, with no tag of its own", async () => {
    savePlan(plan);
    const live = setupStreamFixture({ pinnedUt: 112, suspendFrames: true });
    const planning = setupStreamFixture({ pinnedUt: 112, suspendFrames: true });
    render(
      <live.Provider>
        <planning.Provider>
          <span />
        </planning.Provider>
        <TelemetryOverlayProvider
          overlay={{
            mode: "planning",
            topics: ["vessel", "dv"],
            client: planning.client,
            store: planning.store,
          }}
        >
          <DashboardItemContext.Provider
            value={{ instanceId: "plan-planning" }}
          >
            <FlightPlanComponent
              config={{ planId: plan.id }}
              id="plan-planning"
              h={12}
            />
          </DashboardItemContext.Provider>
        </TelemetryOverlayProvider>
      </live.Provider>,
    );
    act(() => emitFlight(planning, 41_600, 5_620, false));
    await waitFor(() => expect(visibleText()).toContain("Reach orbit"));
    expect(visibleText()).not.toContain("Predicted");
    expect(visibleText()).toContain("5620 m/s");
  });

  it.each([
    { cursor: 95, done: 1 },
    { cursor: 150, done: 2 },
  ])("reads an Action group step done from the moment the predicted run fires it, at the cursor $cursor", async ({
    cursor,
    done,
  }) => {
    const received: FlightPlan = {
      id: "received",
      name: "Received",
      reserve: 0.1,
      steps: [
        { id: "s1", kind: "launch", inputs: { heading: 90 } },
        {
          id: "g1",
          kind: "action-group",
          inputs: {
            group: 2,
            label: "Fairing",
            when: "threshold",
            reading: "vessel.flight.altitudeAsl",
            op: ">=",
            limit: value("m", 50_000),
            sustain: 0,
          },
        },
        { id: "s2", kind: "land", inputs: { on: "Mun" } },
      ],
    };
    savePlan(received);
    applyHere("v1", received.id);
    const live = setupStreamFixture({
      pinnedUt: cursor,
      suspendFrames: true,
    });
    const planning = setupStreamFixture({
      pinnedUt: cursor,
      suspendFrames: true,
    });
    render(
      <live.Provider>
        <planning.Provider>
          <span />
        </planning.Provider>
        <TelemetryOverlayProvider
          overlay={{
            mode: "planning",
            topics: ["vessel", "dv"],
            client: planning.client,
            store: planning.store,
          }}
        >
          <DashboardItemContext.Provider
            value={{ instanceId: "plan-received" }}
          >
            <FlightPlanComponent config={{}} id="plan-received" h={12} />
          </DashboardItemContext.Provider>
        </TelemetryOverlayProvider>
      </live.Provider>,
    );
    predictedSteps(["s1", 10, 90], ["g1", 90, 100], ["s2", 90, 300, "unmet"]);
    act(() => {
      loadSave(live.emit);
      planning.emit(
        "vessel.identity",
        { vesselId: "v1", situation: 6, parentBodyIndex: 1, launchUt: 10 },
        { validAt: 10, deliveredAt: 10_000 },
      );
    });
    await waitFor(() =>
      expect(visibleText().match(/Done/gi)).toHaveLength(done),
    );
    /* A step the craft does not fire itself says so on its row. */
    expect(visibleText()).toContain("Advisory");
    expect(visibleText()).not.toContain("Armed");
  });

  it.each([
    { scene: "Flight", cursor: 95, chips: 0 },
    { scene: "Flight", cursor: 300, chips: 1 },
    { scene: "Editor", cursor: 300, chips: 1 },
  ])("badges a step the predicted run does not fly as not known once the plan reaches it, in the $scene scene at the cursor $cursor", async ({
    scene,
    cursor,
    chips,
  }) => {
    const unflown: FlightPlan = {
      id: "unflown",
      name: "Unflown",
      reserve: 0.1,
      steps: [
        { id: "s1", kind: "launch", inputs: { heading: value("°", 90) } },
        { id: "m1", kind: "maneuver", inputs: { at: value("s", 120) } },
        { id: "w1", kind: "wait", inputs: { duration: value("s", 60) } },
      ],
    };
    const craft = scene === "Editor" ? EDITOR_CRAFT : "v1";
    savePlan(unflown);
    applyHere(craft, unflown.id);
    const live = setupStreamFixture({ pinnedUt: cursor, suspendFrames: true });
    const planning = setupStreamFixture({
      pinnedUt: cursor,
      suspendFrames: true,
    });
    render(
      <live.Provider>
        <planning.Provider>
          <span />
        </planning.Provider>
        <TelemetryOverlayProvider
          overlay={{
            mode: "planning",
            topics: ["vessel", "dv"],
            client: planning.client,
            store: planning.store,
          }}
        >
          <DashboardItemContext.Provider value={{ instanceId: "plan-unflown" }}>
            <FlightPlanComponent config={{}} id="plan-unflown" h={12} />
          </DashboardItemContext.Provider>
        </TelemetryOverlayProvider>
      </live.Provider>,
    );
    /* The run flies the launch and the wait, and states no stretch for the maneuver between them. */
    predictedSteps(["s1", 0, 100], ["w1", 100, 160]);
    act(() => {
      loadSave(live.emit);
      live.emit("spaceCenter.scene", { scene });
      planning.emit(
        "vessel.identity",
        { vesselId: craft, situation: 6, parentBodyIndex: 1, launchUt: 0 },
        { validAt: 1, deliveredAt: 1_000 },
      );
    });
    await waitFor(() => expect(visibleText()).toContain("Maneuver"));
    /* The step's badge, and the plan's own, which says the same of the whole plan. */
    await waitFor(() =>
      expect(screen.queryAllByText("Not known")).toHaveLength(chips * 2),
    );
    expect(screen.queryAllByText("On plan")).toHaveLength(chips === 0 ? 1 : 0);
    if (chips === 0) return;
    /* The step's badge stands where Done would, with no time beside it. */
    expect(
      screen
        .getAllByText("Not known")
        .map((badge) => badge.parentElement?.textContent),
    ).toContain("Not known");
    expect(screen.getAllByText("Done")).toHaveLength(2);
  });

  it("shows the steps a predicted run has met as done, and the one it is still in as current", async () => {
    savePlan(plan);
    applyHere("v1", plan.id);
    const live = setupStreamFixture({ pinnedUt: 300, suspendFrames: true });
    const planning = setupStreamFixture({ pinnedUt: 300, suspendFrames: true });
    render(
      <live.Provider>
        <planning.Provider>
          <span />
        </planning.Provider>
        <TelemetryOverlayProvider
          overlay={{
            mode: "planning",
            topics: ["vessel", "dv"],
            client: planning.client,
            store: planning.store,
          }}
        >
          <DashboardItemContext.Provider value={{ instanceId: "plan-mun" }}>
            <FlightPlanComponent config={{}} id="plan-mun" h={12} />
          </DashboardItemContext.Provider>
        </TelemetryOverlayProvider>
      </live.Provider>,
    );
    predictedSteps(
      ["s1", 0, 80],
      ["s2", 80, 100],
      ["s3", 100, 200],
      ["s4", 200, 400, "unmet"],
    );
    act(() => {
      loadSave(live.emit);
      emitAt(live, KERBIN);
      planning.emit(
        "vessel.identity",
        {
          vesselId: "v1",
          name: "Active Vessel",
          vesselType: 0,
          situation: Situation.Escaping,
          parentBodyIndex: MUN.index,
          launchUt: 0,
        },
        { validAt: 200, deliveredAt: 200_000 },
      );
    });
    await waitFor(() => expect(visibleText()).toContain("Transfer"));
    /* The launch, the orbit of Kerbin and the transfer are behind the craft, and the landing is the step being flown. */
    await waitFor(() =>
      expect(document.querySelector("[data-current]")?.textContent).toContain(
        "Land",
      ),
    );
    expect(visibleText().match(/Done/g)).toHaveLength(3);
  });
});
