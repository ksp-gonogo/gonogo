import {
  DashboardItemContext,
  PerfBudget,
  registerStockBodies,
  resetPlanningRun,
  setPathSource,
  setPredictionClient,
} from "@ksp-gonogo/core";
import { keplerSource } from "@ksp-gonogo/prediction/testing";
import {
  clearPredictionModels,
  getModeSource,
  registerPredictionModel,
  value,
} from "@ksp-gonogo/sitrep-sdk";
import { resetScreenModeForTests } from "@ksp-gonogo/sitrep-sdk/spine";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@ksp-gonogo/test-utils";
import { ModalProvider } from "@ksp-gonogo/ui-kit";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import editor from "../../../core/src/planning/__fixtures__/editor-scripted-launch.json";
import { setupStreamFixture } from "../test/setupStreamFixture";
import "../FlightPlan";
import { FlightPlanComponent } from "./index";
import type { FlightPlan } from "./plan";
import { readFlightPlanSet, resetPlanStoreCache, savePlan } from "./planStore";
import { applyHere, loadSave } from "./saveScene";
import { FlightPlanSection } from "./section";

const PAD_UT = 50_000;

type Client = NonNullable<Parameters<typeof setPredictionClient>[0]>;
type Predict = Client["predict"];

/** A client that is asked and never answers. */
const silent: Client = {
  predict: (() => new Promise(() => undefined)) as Predict,
  balance: () => Promise.resolve(undefined),
  full: () => Promise.resolve(undefined),
  cancel: () => undefined,
  dispose: () => undefined,
};

const launch: FlightPlan = {
  id: "pad-up",
  name: "Pad launch",
  reserve: 0.1,
  steps: [
    {
      id: "go",
      kind: "launch",
      inputs: { heading: value("°", 90), clearAltitude: value("m", 10_000) },
    },
  ],
};

/** The planning source started as the hosting screen starts it, hearing the editor's craft and bodies. */
function startPlanning(): () => void {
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

/** A model whose engine rules say how the first engine's propellant settles, as an engine mod's model does. */
function registerUllageModel(): void {
  registerPredictionModel({
    id: "test.ullage",
    deps: ["editor.parts"],
    build: () => ({
      id: "test.ullage",
      engines: [
        {
          partId: editor.parts.parts[0].id,
          ullage: {
            settings: {
              stabilityPower: 0.5,
              naturalDiffusionAccThreshold: 0.005,
              naturalDiffusionRateX: 0.05,
              naturalDiffusionRateY: 0.06,
              translateAxialCoefficientX: 0.3,
              translateAxialCoefficientY: 1.5,
              translateSidewayCoefficientX: 0.05,
              translateSidewayCoefficientY: 0.03,
              rotateYawPitchCoefficientX: 0.018,
              rotateYawPitchCoefficientY: 0.012,
              rotateRollCoefficientX: 0.018,
              rotateRollCoefficientY: 0.024,
            },
          },
        },
      ],
    }),
  });
}

describe("the Flight Plan's planning pane", () => {
  let stream: ReturnType<typeof setupStreamFixture>;
  let stop: (() => void) | undefined;

  beforeEach(() => {
    for (const b of PerfBudget.getAll()) b.reset();
    registerStockBodies();
    resetPlanningRun();
    resetPlanStoreCache();
    clearPredictionModels();
    localStorage.clear();
    stream = setupStreamFixture({ pinnedUt: 10, suspendFrames: true });
    setPathSource(keplerSource);
  });

  afterEach(() => {
    act(() => {
      stop?.();
      resetScreenModeForTests();
    });
    stop = undefined;
    clearPredictionModels();
  });

  const open = async (plan: FlightPlan, client: Client = silent) => {
    setPredictionClient(client);
    savePlan(plan);
    applyHere("editor", plan.id);
    const view = render(
      <stream.Provider>
        <ModalProvider>
          <FlightPlanSection />
          <DashboardItemContext.Provider value={{ instanceId: "plan-tile" }}>
            <FlightPlanComponent config={{}} id="plan-tile" h={12} />
          </DashboardItemContext.Provider>
        </ModalProvider>
      </stream.Provider>,
    );
    act(() => loadSave(stream.emit));
    await act(async () => {
      stream.emit("spaceCenter.scene", { scene: "Editor" });
      stop = startPlanning();
      await new Promise((r) => setTimeout(r, 0));
    });
    return view;
  };

  describe("Add step", () => {
    it("leaves out settling propellant where no model in force settles it", async () => {
      await open(launch);
      await waitFor(() =>
        expect(screen.getByRole("button", { name: "+ Launch" })).toBeTruthy(),
      );
      expect(
        screen.queryByRole("button", { name: "+ Settle propellant" }),
      ).toBeNull();
      await act(async () => {});
    });

    it("offers settling propellant where a model in force settles it", async () => {
      registerUllageModel();
      await open(launch);
      await waitFor(() =>
        expect(
          screen.getByRole("button", { name: "+ Settle propellant" }),
        ).toBeTruthy(),
      );
      await act(async () => {});
    });

    it("keeps a settle step a plan already holds", async () => {
      await open({
        ...launch,
        steps: [
          ...launch.steps,
          {
            id: "settle-propellant-2",
            kind: "settle-propellant",
            inputs: {
              source: "RCS",
              duration: value("s", 5),
              count: 1,
            },
          },
        ],
      });
      await waitFor(() =>
        expect(
          screen.getAllByRole("button", { name: /Settle propellant/ }).length,
        ).toBeGreaterThan(0),
      );
      expect(
        screen.queryByRole("button", { name: "+ Settle propellant" }),
      ).toBeNull();
      await act(async () => {});
    });
  });

  describe("an input that names a body", () => {
    const toOrbit = (body: string): FlightPlan => ({
      ...launch,
      steps: [
        ...launch.steps,
        {
          id: "reach-orbit-2",
          kind: "reach-orbit",
          inputs: { body, periapsis: value("km", 80) },
        },
      ],
    });

    it("says a body no body is named for is not known, rather than leaving the step out", async () => {
      await open(toOrbit("kerbin"));
      await screen.findByText('No body named "kerbin"');
      expect(screen.getAllByText("Not known").length).toBeGreaterThan(0);
      await act(async () => {});
    });

    it("says nothing of a body the tracking station knows", async () => {
      await open(toOrbit("Kerbin"));
      await waitFor(() =>
        expect(screen.getByRole("button", { name: "+ Launch" })).toBeTruthy(),
      );
      expect(screen.queryByText(/No body named/)).toBeNull();
      await act(async () => {});
    });

    it("offers the known bodies and keeps a body typed in another case in the body's own spelling", async () => {
      await open(toOrbit("Kerbin"));
      fireEvent.click(
        await screen.findByRole("button", { name: "Reach orbit" }),
      );
      const dialog = await screen.findByRole("dialog");
      const field = within(dialog).getByRole("combobox", { name: "Body" });
      fireEvent.focus(field);
      expect(
        within(dialog).getByRole("option", { name: "Kerbin" }),
      ).toBeTruthy();
      fireEvent.change(field, { target: { value: "kerbin" } });
      fireEvent.click(within(dialog).getByRole("button", { name: "Save" }));
      await waitFor(() =>
        expect(
          readFlightPlanSet().plans.find((p) => p.id === launch.id)?.steps[1]
            ?.inputs.body,
        ).toBe("Kerbin"),
      );
      await act(async () => {});
    });
  });
});
