import { DashboardItemContext } from "@ksp-gonogo/core";
import { value } from "@ksp-gonogo/sitrep-sdk";
import { act, fireEvent, render, waitFor } from "@ksp-gonogo/test-utils";
import { visibleText } from "@ksp-gonogo/ui-kit/testing";
import { beforeEach, describe, expect, it } from "vitest";
import { emitAt, KERBIN } from "../test/bodyEmits";
import { setupStreamFixture } from "../test/setupStreamFixture";
import { stepTarget } from "./format";
import { FlightPlanComponent } from "./index";
import { manualDueAt, resetManualDoneCache } from "./manualStep";
import type { FlightPlan, PlanStep } from "./plan";
import { resetPlanStoreCache, savePlan } from "./planStore";
import { applyHere, loadSave } from "./saveScene";
import { type PlanLive, scorePlan } from "./scoring";

const manual = (inputs: PlanStep["inputs"]): PlanStep => ({
  id: "m",
  kind: "manual",
  inputs: { label: "Check antenna", ...inputs },
});

const plan = (step: PlanStep): FlightPlan => ({
  id: "manual-plan",
  name: "Manual plan",
  reserve: 0.1,
  steps: [
    { id: "up", kind: "launch", inputs: { heading: 90 } },
    step,
    { id: "down", kind: "land", inputs: { on: "Kerbin" } },
  ],
});

function emitFlight(fixture: ReturnType<typeof setupStreamFixture>) {
  loadSave(fixture.emit);
  emitAt(fixture, KERBIN);
  fixture.emit("vessel.flight", {
    latitude: 0,
    longitude: 0,
    altitudeAsl: 41_600,
    altitudeTerrain: 41_600,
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
}

function renderPlan(fixture: ReturnType<typeof setupStreamFixture>) {
  return render(
    <fixture.Provider>
      <DashboardItemContext.Provider value={{ instanceId: "manual-test" }}>
        <FlightPlanComponent
          config={{ planId: "manual-plan" }}
          id="manual-test"
          h={12}
        />
      </DashboardItemContext.Provider>
    </fixture.Provider>,
  );
}

/* Each finished step carries the clock time it finished at. */
const doneCount = () => (visibleText().match(/T\+/g) ?? []).length;

beforeEach(() => {
  localStorage.clear();
  resetManualDoneCache();
  resetPlanStoreCache();
});

describe("a manual step in flight", () => {
  it("shows its label and a Done button, and the plan moves on when Done is pressed", async () => {
    savePlan(plan(manual({})));
    applyHere("v1", "manual-plan");
    const fixture = setupStreamFixture({ pinnedUt: 112, suspendFrames: true });
    const { findByRole, getByRole, queryByRole } = renderPlan(fixture);
    act(() => emitFlight(fixture));
    const done = await findByRole("button", { name: "Done" });
    /* Done sits at the end of a row of its own, after a stretch that takes the rest of the width. */
    expect(done.parentElement?.firstElementChild).not.toBe(done);
    expect(done.parentElement?.lastElementChild).toBe(done);
    expect(done.parentElement?.nextElementSibling).toBeNull();
    const before = doneCount();
    fireEvent.click(getByRole("button", { name: "Done" }));
    await waitFor(() =>
      expect(queryByRole("button", { name: "Done" })).toBeNull(),
    );
    expect(doneCount()).toBeGreaterThan(before);
  });

  const careerWith = (
    fixture: ReturnType<typeof setupStreamFixture>,
    state: "Incomplete" | "Complete" | "Failed",
    stateOrdinal: number,
  ) =>
    act(() => {
      fixture.emit("career.status", {
        balances: null,
        facilities: null,
        contracts: {
          active: [
            {
              id: "7",
              title: "Fly high",
              agent: "Kerbin Space Program",
              state: "Active",
              parameters: [
                {
                  title: "Check antenna",
                  state,
                  stateOrdinal,
                  parameterType: "CollectScience",
                },
              ],
            },
          ],
          offered: [],
          completedRecent: [],
          failedRecent: [],
        },
      });
      fixture.store.beginFrame();
    });

  it("has no Done control on a step made from an objective the game tracks, and is done once the game marks it complete", async () => {
    savePlan(plan({ ...manual({}), objective: "7:0" }));
    applyHere("v1", "manual-plan");
    const fixture = setupStreamFixture({ pinnedUt: 112, suspendFrames: true });
    const { queryByRole } = renderPlan(fixture);
    act(() => emitFlight(fixture));
    careerWith(fixture, "Incomplete", 0);
    await waitFor(() => expect(visibleText()).toContain("Check antenna"));
    expect(queryByRole("button", { name: "Done" })).toBeNull();
    const before = doneCount();
    careerWith(fixture, "Complete", 1);
    await waitFor(() => expect(doneCount()).toBeGreaterThan(before));
  });

  it("fails a step made from an objective the game fails, and the plan moves on", async () => {
    savePlan(plan({ ...manual({}), objective: "7:0" }));
    applyHere("v1", "manual-plan");
    const fixture = setupStreamFixture({ pinnedUt: 112, suspendFrames: true });
    renderPlan(fixture);
    act(() => emitFlight(fixture));
    careerWith(fixture, "Incomplete", 0);
    careerWith(fixture, "Failed", 2);
    await waitFor(() => expect(visibleText()).toContain("Failed"));
  });

  it("keeps a step done across a reload of the screen", async () => {
    savePlan(plan(manual({})));
    applyHere("v1", "manual-plan");
    const fixture = setupStreamFixture({ pinnedUt: 112, suspendFrames: true });
    const first = renderPlan(fixture);
    act(() => emitFlight(fixture));
    const button = await first.findByRole("button", { name: "Done" });
    const before = doneCount();
    fireEvent.click(button);
    await waitFor(() => expect(doneCount()).toBeGreaterThan(before));
    first.unmount();
    resetManualDoneCache();
    const again = setupStreamFixture({ pinnedUt: 130, suspendFrames: true });
    const second = renderPlan(again);
    act(() => emitFlight(again));
    await waitFor(() => expect(doneCount()).toBeGreaterThan(before));
    expect(second.queryByRole("button", { name: "Done" })).toBeNull();
  });

  it("is late once the flight passes its target time without it being done", async () => {
    savePlan(plan(manual({ ut: value("ut", 200) })));
    applyHere("v1", "manual-plan");
    const fixture = setupStreamFixture({ pinnedUt: 300, suspendFrames: true });
    const { container } = renderPlan(fixture);
    act(() => emitFlight(fixture));
    await waitFor(() => expect(visibleText()).toContain("Late"));
    expect(container.querySelector("[data-flagged]")?.textContent).toContain(
      "Check antenna",
    );
  });

  it("is not late before its target time", async () => {
    savePlan(plan(manual({ ut: value("ut", 400) })));
    applyHere("v1", "manual-plan");
    const fixture = setupStreamFixture({ pinnedUt: 300, suspendFrames: true });
    renderPlan(fixture);
    act(() => emitFlight(fixture));
    await waitFor(() => expect(visibleText()).toContain("Check antenna"));
    expect(visibleText()).not.toContain("Late");
  });
});

describe("a manual step marked done, then a load to before the press", () => {
  it("asks for Done again on the new timeline, and forgets the press", async () => {
    savePlan(plan(manual({})));
    applyHere("v1", "manual-plan");
    const fixture = setupStreamFixture({ pinnedUt: 112, suspendFrames: true });
    const view = renderPlan(fixture);
    act(() => emitFlight(fixture));
    await view.findByRole("button", { name: "Done" });
    fireEvent.click(view.getByRole("button", { name: "Done" }));
    await waitFor(() =>
      expect(view.queryByRole("button", { name: "Done" })).toBeNull(),
    );
    expect(localStorage.getItem("gonogo.flightPlans.manualDone")).toContain(
      "manual-plan",
    );

    /* The same flight again on the timeline a quickload or a revert starts. */
    const loaded: typeof fixture = {
      ...fixture,
      emit: (topic, payload, meta) =>
        fixture.emit(topic, payload, { ...meta, timelineEpoch: 1 }),
    };
    act(() => emitFlight(loaded));

    expect(await view.findByRole("button", { name: "Done" })).toBeTruthy();
    expect(localStorage.getItem("gonogo.flightPlans.manualDone")).toBe("{}");

    /* Pressed again, it is done on the new timeline. */
    fireEvent.click(view.getByRole("button", { name: "Done" }));
    await waitFor(() =>
      expect(view.queryByRole("button", { name: "Done" })).toBeNull(),
    );
  });
});

describe("a manual step's target time", () => {
  it("counts a duration from when the step started, and a game time from lift-off", () => {
    expect(manualDueAt(manual({ duration: value("s", 60) }), 112, 0)).toBe(172);
    expect(manualDueAt(manual({ ut: value("ut", 1_200) }), 112, 1_000)).toBe(
      200,
    );
    expect(manualDueAt(manual({}), 112, 0)).toBeUndefined();
    expect(
      manualDueAt(manual({ ut: value("ut", 1_200) }), 112, undefined),
    ).toBeUndefined();
  });

  it("is late a duration after the step before it was done", () => {
    const p = plan(manual({ duration: value("s", 60) }));
    const live = (at: number): PlanLive => ({
      missionTime: value("s", at),
      launchUt: 0,
      altitude: undefined,
      apoapsis: undefined,
      periapsis: undefined,
      body: undefined,
      landed: undefined,
      dvLeft: undefined,
      dvVacuum: undefined,
      firedAt: new Map(),
    });
    const progress = {
      doneAt: new Map([["up", value("s", 100)]]),
      vacuumDvAtLaunch: undefined,
    };
    expect(scorePlan(p, live(150), progress).steps[1].late).toBe(false);
    expect(scorePlan(p, live(161), progress).steps[1].late).toBe(true);
  });

  it("counts a first step's duration from lift-off only for a flight seen from the pad", () => {
    const first: FlightPlan = {
      ...plan(manual({})),
      steps: [manual({ duration: value("s", 60) })],
    };
    const live: PlanLive = {
      missionTime: value("s", 500),
      launchUt: 0,
      altitude: undefined,
      apoapsis: undefined,
      periapsis: undefined,
      body: undefined,
      landed: undefined,
      dvLeft: undefined,
      dvVacuum: undefined,
      firedAt: new Map(),
    };
    const progress = { doneAt: new Map(), vacuumDvAtLaunch: undefined };
    expect(scorePlan(first, live, progress).steps[0].late).toBe(false);
    expect(
      scorePlan(first, live, { ...progress, fromPad: true }).steps[0].late,
    ).toBe(true);
  });

  it("is not late after a step the flight never saw reached", () => {
    const p = plan(manual({ duration: value("s", 60) }));
    const live: PlanLive = {
      missionTime: value("s", 500),
      launchUt: 0,
      altitude: undefined,
      apoapsis: undefined,
      periapsis: undefined,
      body: undefined,
      landed: undefined,
      dvLeft: undefined,
      dvVacuum: undefined,
      firedAt: new Map(),
    };
    const progress = {
      doneAt: new Map(),
      notKnown: new Set(["up"]),
      fromPad: true,
      vacuumDvAtLaunch: undefined,
    };
    const scored = scorePlan(p, live, progress);
    expect(scored.current).toBe(1);
    expect(scored.steps[1].late).toBe(false);
  });

  it("reads on the card as its label and the time it asks", () => {
    expect(stepTarget(manual({ duration: value("s", 600) }))).toMatch(
      /^Check antenna · 10.?min$/,
    );
    expect(stepTarget(manual({}))).toBe("Check antenna");
    /* A game time reads as a game date, never a bare number of seconds. */
    expect(stepTarget(manual({ ut: value("ut", 1_000_600) }))).toBe(
      "Check antenna \u00b7 Y1 D47 01:56:40",
    );
  });
});
