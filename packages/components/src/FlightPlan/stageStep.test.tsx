import {
  DashboardItemContext,
  PerfBudget,
  registerStockBodies,
  resetPlanningRun,
  setPathSource,
  setPlanningSteps,
  setPredictionClient,
} from "@ksp-gonogo/core";
import { predict } from "@ksp-gonogo/prediction";
import { keplerSource } from "@ksp-gonogo/prediction/testing";
import { setModeLayer } from "@ksp-gonogo/sitrep-client";
import { getModeSource, Situation, value } from "@ksp-gonogo/sitrep-sdk";
import {
  resetScreenModeForTests,
  TelemetryOverlayProvider,
} from "@ksp-gonogo/sitrep-sdk/spine";
import { act, render, screen, waitFor } from "@ksp-gonogo/test-utils";
import { ModalProvider } from "@ksp-gonogo/ui-kit";
import { visibleText } from "@ksp-gonogo/ui-kit/testing";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import editor from "../../../core/src/planning/__fixtures__/editor-scripted-launch.json";
import { setupStreamFixture } from "../test/setupStreamFixture";
import "./coreFigures";
import { FlightPlanComponent } from "./index";
import type { FlightPlan, PlanStep } from "./plan";
import { readFlightPlanSet, resetPlanStoreCache, savePlan } from "./planStore";
import { applyHere, EDITOR_CRAFT, loadSave } from "./saveScene";
import { FlightPlanSection } from "./section";

const PAD_UT = 50_000;

const steps: PlanStep[] = [
  {
    id: "up",
    kind: "launch",
    inputs: { heading: value("°", 90), clearAltitude: value("m", 5_000) },
  },
  { id: "drop", kind: "stage", inputs: {} },
  { id: "down", kind: "land", inputs: { on: "Kerbin" } },
];
const plan: FlightPlan = { id: "hop", name: "Hop", reserve: 0.1, steps };

beforeEach(() => {
  localStorage.clear();
  resetPlanStoreCache();
  for (const b of PerfBudget.getAll()) b.reset();
});

describe("a Stage step between a launch and a landing, in flight", () => {
  /** Mounts the tile on a craft on the pad with two stages to fire, and returns what moves the flight on. */
  function fly(flown: FlightPlan = plan) {
    if (readFlightPlanSet().plans.length === 0) {
      savePlan(flown);
      applyHere("v1", flown.id);
    }
    const stream = setupStreamFixture({
      pinnedUt: PAD_UT,
      suspendFrames: true,
    });
    const view = render(
      <stream.Provider>
        <DashboardItemContext.Provider value={{ instanceId: "hop" }}>
          <FlightPlanComponent config={{}} id="hop" h={14} />
        </DashboardItemContext.Provider>
      </stream.Provider>,
    );
    const to = (
      altitude: number,
      stage: number | undefined,
      situation = Situation.Flying,
    ) =>
      act(() => {
        stream.emit("vessel.flight", { altitudeAsl: altitude });
        if (stage !== undefined)
          stream.emit("vessel.structure", { currentStage: stage });
        stream.emit("vessel.identity", {
          vesselId: "v1",
          name: "Hopper",
          vesselType: 0,
          situation,
          parentBodyIndex: 1,
          launchUt: situation === Situation.PreLaunch ? null : PAD_UT - 20,
        });
      });
    act(() => {
      loadSave(stream.emit);
      stream.emit("spaceCenter.scene", { scene: "Flight" });
      stream.emit("trackingStation.bodies", {
        bodies: [{ name: "Kerbin", index: 1, radius: 600_000 }],
      });
      stream.emit("dv.summary", {
        stageCount: 2,
        totalDvVac: 898,
        totalDvAsl: 800,
        totalDvActual: 800,
      });
    });
    return { to, view };
  }

  /** The name of the step being flown, as the tile marks it. */
  const current = () =>
    [...document.querySelectorAll("[data-current]")].map((el) =>
      ["Launch", "Stage", "Land"].find((n) => el.textContent?.includes(n)),
    );
  const done = () => screen.queryAllByText("Done").length;

  it("is the step being flown once the launch is done, and done when the craft's next stage fires", () => {
    const { to } = fly();
    to(70, 2, Situation.PreLaunch);
    to(1_000, 1);
    expect(current()).toEqual(["Launch"]);
    to(5_200, 1);
    expect(current()).toEqual(["Stage"]);
    expect(done()).toBe(1);
    to(4_000, 0);
    expect(current()).toEqual(["Land"]);
    expect(done()).toBe(2);
    to(70, 0, Situation.Landed);
    expect(current()).toEqual([]);
    expect(done()).toBe(3);
    expect(visibleText()).not.toContain("Not known");
  });

  it("holds the landing back until the stage has fired", () => {
    const { to } = fly();
    to(70, 2, Situation.PreLaunch);
    to(5_200, 1);
    to(70, 1, Situation.Landed);
    expect(current()).toEqual(["Stage"]);
    expect(done()).toBe(1);
  });

  it("keeps the stage it began at across a reload, so a stage fired while the screen was away finishes it", () => {
    const first = fly();
    first.to(70, 2, Situation.PreLaunch);
    first.to(5_200, 1);
    first.view.unmount();
    const second = fly();
    second.to(4_000, 0);
    expect(current()).toEqual(["Land"]);
    expect(done()).toBe(2);
  });

  it("takes one firing for each of two Stage steps, seen together or apart", () => {
    const { to } = fly({
      ...plan,
      steps: [
        steps[0],
        steps[1],
        { id: "again", kind: "stage", inputs: {} },
        steps[2],
      ],
    });
    to(70, 3, Situation.PreLaunch);
    to(5_200, 2);
    to(5_300, 0);
    expect(current()).toEqual(["Land"]);
    expect(done()).toBe(3);
  });

  it.each([
    ["the craft has no stage left to fire", 0],
    ["the craft's stage is not known", undefined],
  ])("is not known and lets the plan go on when %s", (_, stage) => {
    const { to } = fly();
    to(70, stage, Situation.PreLaunch);
    to(5_200, stage);
    expect(current()).toEqual(["Land"]);
    expect(screen.queryAllByText("Not known").length).toBeGreaterThan(0);
    to(70, stage, Situation.Landed);
    expect(done()).toBe(2);
  });
});

function startPlanning() {
  const watchers = new Map<
    string,
    (payload: unknown, validAt: number, current: boolean) => void
  >();
  const source = getModeSource("planning");
  if (!source) throw new Error("no planning source is registered");
  const stop = source.start({
    inputs: {},
    watch: (topic, onValue) => {
      watchers.set(topic, onValue);
      return () => watchers.delete(topic);
    },
    publish: () => undefined,
  });
  const say = (topic: string, payload: unknown) =>
    watchers.get(topic)?.(payload, PAD_UT, true);
  say("spaceCenter.scene", { scene: "Editor" });
  say("trackingStation.bodies", {
    bodies: [
      {
        name: "Kerbin",
        index: 1,
        radius: editor.body.radius,
        gravParameter: editor.body.mu,
        rotationPeriod: editor.body.rotationPeriod,
      },
    ],
  });
  say("editor.craft", editor.craft);
  say("editor.parts", editor.parts);
  /* Parts that survive the speed the craft comes down at under its one parachute. */
  say("editor.physics", {
    ...editor.physics,
    parts: editor.physics.parts.map((p) => ({ ...p, crashTolerance: 20 })),
  });
  say("editor.launch", editor.launch);
  return stop;
}

describe("a Stage step along a predicted flight, at the moment on screen", () => {
  const LAUNCH_END = PAD_UT + 60;

  afterEach(() => {
    act(() => setModeLayer(undefined));
  });

  it.each([
    { at: "on the pad", cursor: PAD_UT, current: "Launch", done: 0 },
    {
      at: "just before the launch ends",
      cursor: LAUNCH_END - 1,
      current: "Launch",
      done: 0,
    },
    {
      at: "as the launch ends and the stage fires",
      cursor: LAUNCH_END,
      current: "Land",
      done: 2,
    },
    { at: "on the way down", cursor: PAD_UT + 200, current: "Land", done: 2 },
  ])("leaves $current the step being flown $at", async ({
    cursor,
    current,
    done,
  }) => {
    savePlan(plan);
    applyHere("v1", plan.id);
    const live = setupStreamFixture({ pinnedUt: cursor, suspendFrames: true });
    const run = setupStreamFixture({ pinnedUt: cursor, suspendFrames: true });
    render(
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
          <DashboardItemContext.Provider value={{ instanceId: "hop" }}>
            <FlightPlanComponent config={{}} id="hop" h={14} />
          </DashboardItemContext.Provider>
        </TelemetryOverlayProvider>
      </live.Provider>,
    );
    act(() => {
      /* The run fires the stage the moment the launch ends, so the step's stretch has no length. */
      setModeLayer({
        mode: "planning",
        entry: 1,
        modelled: true,
        frames: [],
        steps: [
          { id: "up", kind: "launch", fromUt: PAD_UT, toUt: LAUNCH_END },
          { id: "drop", kind: "stage", fromUt: LAUNCH_END, toUt: LAUNCH_END },
          { id: "down", kind: "land", fromUt: LAUNCH_END, toUt: PAD_UT + 363 },
        ],
      });
      loadSave(live.emit);
      live.emit("spaceCenter.scene", { scene: "Flight" });
      run.emit(
        "vessel.identity",
        {
          vesselId: "v1",
          name: "Hopper",
          vesselType: 0,
          situation: Situation.Flying,
          parentBodyIndex: 1,
          launchUt: PAD_UT,
        },
        { validAt: PAD_UT, deliveredAt: PAD_UT * 1000 },
      );
    });
    await waitFor(() =>
      expect(document.querySelector("[data-current]")?.textContent).toContain(
        current,
      ),
    );
    expect(screen.queryAllByText("Done")).toHaveLength(done);
  });
});

/** The prediction flown on this thread, its main run alone. */
const flying: NonNullable<Parameters<typeof setPredictionClient>[0]> = {
  predict: ({ input, paths, onPartial }) =>
    predict(input, { batches: 0, paths, onPartial }),
  balance: () => Promise.resolve(undefined),
  full: () => Promise.resolve(undefined),
  cancel: () => {},
  dispose: () => {},
};

describe("a Stage step between a launch and a landing, in Planning", () => {
  let stop: (() => void) | undefined;

  beforeEach(() => {
    registerStockBodies();
    resetPlanningRun();
  });

  afterEach(() => {
    act(() => {
      resetScreenModeForTests();
      setModeLayer(undefined);
    });
    stop?.();
    stop = undefined;
  });

  it("is met, as the landing after it is, and has no control to open it", async () => {
    act(() =>
      setModeLayer({ mode: "planning", entry: 1, modelled: true, frames: [] }),
    );
    savePlan(plan);
    applyHere(EDITOR_CRAFT, plan.id);
    const stream = setupStreamFixture({
      pinnedUt: PAD_UT,
      suspendFrames: true,
    });
    render(
      <stream.Provider>
        <TelemetryOverlayProvider
          overlay={{
            mode: "planning",
            topics: ["dv"],
            client: stream.client,
            store: stream.store,
          }}
        >
          <ModalProvider>
            <FlightPlanSection />
          </ModalProvider>
        </TelemetryOverlayProvider>
      </stream.Provider>,
    );
    await act(async () => {
      loadSave(stream.emit);
      stream.emit("spaceCenter.scene", { scene: "Editor" });
      stream.emit("dv.summary", {
        stageCount: 2,
        totalDvVac: 3_100,
        totalDvAsl: 2_900,
        totalDvActual: 2_900,
      });
      setPredictionClient(flying);
      setPathSource(keplerSource);
      setPlanningSteps(steps);
      stop = startPlanning();
      await new Promise((r) => setTimeout(r, 0));
    });
    await waitFor(() => expect(screen.queryAllByText("Met")).toHaveLength(3), {
      timeout: 20_000,
    });
    expect(screen.queryByText("Not reached")).toBeNull();
    expect(
      screen
        .getAllByRole("button", { name: /^Open step \d figures$/ })
        .map((b) => b.getAttribute("aria-label")),
    ).toEqual(["Open step 1 figures", "Open step 3 figures"]);
    await act(async () => {
      stop?.();
      stop = undefined;
    });
  }, 40_000);
});
