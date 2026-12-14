import {
  DashboardItemContext,
  PerfBudget,
  registerStockBodies,
  resetPlanningRun,
  setPathSource,
  setPlanningSteps,
  setPredictionClient,
} from "@ksp-gonogo/core";
import { keplerSource } from "@ksp-gonogo/prediction/testing";
import { setModeLayer } from "@ksp-gonogo/sitrep-client";
import { getModeSource } from "@ksp-gonogo/sitrep-sdk";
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
import { resetPlanStoreCache, savePlan } from "./planStore";
import { applyHere, EDITOR_CRAFT, loadSave } from "./saveScene";
import { FlightPlanSection } from "./section";

const PAD_UT = 50_000;

/** A run that flew the first step and none after it, as the pilot leaves a plan it cannot follow past its first step. */
const run = {
  run: 0,
  weight: 0,
  draws: {},
  track: [],
  samples: [],
  stages: [],
  apex: { t: 20, altitude: 9_000 },
  outcome: { kind: "impact", t: 60, latitude: 0, longitude: 0, speed: 7 },
  steps: [
    { stepId: "up", covered: true, reachedAt: 20 },
    { stepId: "again", covered: false },
    { stepId: "orbit", covered: false },
  ],
  events: [],
  maxAngleOfAttack: 0,
};

const answering: NonNullable<Parameters<typeof setPredictionClient>[0]> = {
  predict: async ({ onPartial }) => {
    const prediction = {
      runs: [run],
      centre: 0,
      planned: 1,
      aeroModel: "stock",
      pilot: "plan",
      feasibility: [],
      gaps: [],
    };
    onPartial?.(prediction as never);
    return prediction as never;
  },
  balance: () => Promise.resolve(undefined),
  full: () => Promise.resolve(undefined),
  cancel: () => {},
  dispose: () => {},
};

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
  say("editor.launch", editor.launch);
  say("editor.physics", editor.physics);
  return stop;
}

describe("a plan the prediction cannot follow to its end", () => {
  let stop: (() => void) | undefined;

  beforeEach(() => {
    localStorage.clear();
    resetPlanStoreCache();
    for (const b of PerfBudget.getAll()) b.reset();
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

  it.each([
    ["at the start of the flight", 10],
    ["past the last step flown", 40],
  ])(
    "marks each step it never flew as not reached, with the timeline %s",
    async (_, cursor) => {
      act(() =>
        setModeLayer({
          mode: "planning",
          entry: 1,
          modelled: true,
          frames: [],
          steps: [{ id: "up", kind: "step", fromUt: 0, toUt: 20 }],
        }),
      );
      const steps: Parameters<typeof setPlanningSteps>[0] = [
        { id: "up", kind: "launch", inputs: {} },
        { id: "again", kind: "launch", inputs: {} },
        { id: "orbit", kind: "reach-orbit", inputs: { body: "Kerbin" } },
      ];
      savePlan({ id: "twice", name: "Twice", reserve: 0.1, steps });
      applyHere(EDITOR_CRAFT, "twice");
      const stream = setupStreamFixture({
        pinnedUt: cursor,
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
            <DashboardItemContext.Provider value={{ instanceId: "plan-twice" }}>
              <FlightPlanComponent config={{}} id="plan-twice" h={14} />
            </DashboardItemContext.Provider>
          </TelemetryOverlayProvider>
        </stream.Provider>,
      );
      await act(async () => {
        loadSave(stream.emit);
        stream.emit("spaceCenter.scene", { scene: "Editor" });
        setPredictionClient(answering);
        setPathSource(keplerSource);
        setPlanningSteps(steps);
        stop = startPlanning();
        await new Promise((r) => setTimeout(r, 0));
      });
      await waitFor(() => expect(visibleText()).toContain("Reach orbit"));
      /* Steps 2 and 3, in the pane's section and on the widget. */
      await waitFor(
        () => expect(screen.queryAllByText("Not reached")).toHaveLength(4),
        { timeout: 10_000 },
      );
      /* The plan's own badge, in the widget's header. */
      expect(screen.queryAllByText("Not known")).toHaveLength(1);
      await act(async () => {
        stop?.();
        stop = undefined;
      });
    },
    30_000,
  );
});
