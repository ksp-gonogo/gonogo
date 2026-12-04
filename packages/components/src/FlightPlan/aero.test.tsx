import {
  DashboardItemContext,
  PerfBudget,
  registerStockBodies,
  resetPlanningRun,
  setPathSource,
  setPredictionClient,
} from "@ksp-gonogo/core";
import type { FramedRequest } from "@ksp-gonogo/prediction";
import { keplerSource } from "@ksp-gonogo/prediction/testing";
import {
  clearAeroModels,
  getModeSource,
  registerAeroModel,
  value,
} from "@ksp-gonogo/sitrep-sdk";
import { act, render, screen, waitFor } from "@ksp-gonogo/test-utils";
import { ModalProvider } from "@ksp-gonogo/ui-kit";
import { expectNoA11yViolations } from "@ksp-gonogo/ui-kit/testing";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import plane from "../../../core/src/planning/__fixtures__/editor-plane.json";
import { setupStreamFixture } from "../test/setupStreamFixture";
import "../FlightPlan";
import { FlightPlanComponent } from "./index";
import type { FlightPlan } from "./plan";
import { resetPlanStoreCache, savePlan } from "./planStore";
import { applyHere, EDITOR_CRAFT, loadSave } from "./saveScene";
import { FlightPlanSection } from "./section";

type Predict = NonNullable<
  Parameters<typeof setPredictionClient>[0]
>["predict"];

const UT = 50_000;

/** A client that is asked and never answers: the craft the model cannot fly never reaches it. */
const silent: NonNullable<Parameters<typeof setPredictionClient>[0]> = {
  predict: (() => new Promise(() => undefined)) as Predict,
  balance: () => Promise.resolve(undefined),
  full: () => Promise.resolve(undefined),
  cancel: () => undefined,
  dispose: () => undefined,
};

const takeOff: FlightPlan = {
  id: "plane-up",
  name: "Plane take-off",
  reserve: 0.1,
  steps: [
    {
      id: "up",
      kind: "take-off",
      inputs: { pitch: value("°", 12), until: value("m", 150) },
    },
  ],
};

type Wire = typeof plane;
type Say = (topic: string, payload: unknown) => void;

const kerbin = (body: Wire["body"]) => ({
  bodies: [
    {
      name: "Kerbin",
      index: 1,
      radius: body.radius,
      gravParameter: body.mu,
      rotationPeriod: body.rotationPeriod,
    },
  ],
});

function startPlanning(scene: string): { say: Say; stop: () => void } {
  const watchers = new Map<
    string,
    (p: unknown, v: number, c: boolean) => void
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
  const say: Say = (topic, payload) => watchers.get(topic)?.(payload, UT, true);
  say("spaceCenter.scene", { scene });
  return { say, stop };
}

/** A hangar craft's readings, changed by `edit` before they are said. */
const hangar = (edit: (w: Wire) => void = () => undefined): Wire => {
  const w = structuredClone(plane) as Wire;
  edit(w);
  return w;
};

const sayEditor = (say: Say, w: Wire) => {
  say("trackingStation.bodies", kerbin(w.body));
  say("editor.craft", w.craft);
  say("editor.parts", w.parts);
  say("editor.launch", w.launch);
  say("editor.physics", w.physics);
};

const asked: Array<{ aero?: unknown }> = [];
const recording: NonNullable<Parameters<typeof setPredictionClient>[0]> = {
  predict: ((request: FramedRequest) => {
    asked.push({ aero: request.aero });
    return new Promise(() => undefined);
  }) as Predict,
  balance: () => Promise.resolve(undefined),
  full: () => Promise.resolve(undefined),
  cancel: () => undefined,
  dispose: () => undefined,
};

describe("the Flight Plan section for a craft the game flies with a mod's aerodynamics", () => {
  let stream: ReturnType<typeof setupStreamFixture>;
  let stop: (() => void) | undefined;
  let ready = false;

  beforeEach(() => {
    for (const b of PerfBudget.getAll()) b.reset();
    registerStockBodies();
    resetPlanningRun();
    resetPlanStoreCache();
    clearAeroModels();
    localStorage.clear();
    asked.length = 0;
    ready = false;
    stream = setupStreamFixture({ pinnedUt: 10, suspendFrames: true });
    setPredictionClient(recording);
    setPathSource(keplerSource);
  });

  afterEach(() => {
    act(() => stop?.());
    stop = undefined;
    clearAeroModels();
  });

  const farCraft = () =>
    hangar((w) => {
      (w.physics as { aerodynamics: string }).aerodynamics = "far";
    });

  const model = () =>
    registerAeroModel({
      id: "far",
      module: { url: "data:text/javascript,", export: "far" },
      deps: [],
      data: () => (ready ? { value: { table: 1 } } : null),
    });

  const open = async (w: Wire, report?: () => void) => {
    savePlan(takeOff);
    applyHere(EDITOR_CRAFT, takeOff.id);
    const { container } = render(
      <stream.Provider>
        <ModalProvider>
          <FlightPlanSection reportStatus={report} />
          <DashboardItemContext.Provider value={{ instanceId: "plan-tile" }}>
            <FlightPlanComponent config={{}} id="plan-tile" h={12} />
          </DashboardItemContext.Provider>
        </ModalProvider>
      </stream.Provider>,
    );
    act(() => loadSave(stream.emit));
    let say: Say = () => undefined;
    await act(async () => {
      stream.emit("spaceCenter.scene", { scene: "Editor" });
      const started = startPlanning("Editor");
      stop = started.stop;
      say = started.say;
      sayEditor(say, w);
      await new Promise((r) => setTimeout(r, 0));
    });
    return { container, say };
  };

  it("says there is no aero model, once on the header and once on the tile, and flies nothing", async () => {
    const report = vi.fn();
    const { container } = await open(farCraft(), report as never);
    await waitFor(() =>
      expect(report).toHaveBeenLastCalledWith(
        expect.objectContaining({
          label: "No aero model for this craft",
          tone: "caution",
        }),
      ),
    );
    expect(screen.getAllByText("No aero model for this craft")).toHaveLength(1);
    expect(screen.queryByText(/On plan/i)).toBeNull();
    expect(screen.queryByText(/Less accurate/)).toBeNull();
    expect(asked).toHaveLength(0);
    await expectNoA11yViolations(container);
  });

  it("says there is no aero model for a craft whose stock drag the game switched off, and flies nothing", async () => {
    const report = vi.fn();
    const { container } = await open(
      hangar((w) => {
        (w.physics as { aerodynamics: string }).aerodynamics = "unmodelled";
      }),
      report as never,
    );
    await waitFor(() =>
      expect(report).toHaveBeenLastCalledWith(
        expect.objectContaining({
          label: "No aero model for this craft",
          tone: "caution",
        }),
      ),
    );
    expect(screen.queryByText(/On plan/i)).toBeNull();
    expect(asked).toHaveLength(0);
    await expectNoA11yViolations(container);
  });

  it("waits for the model's data, then flies the craft by it once it arrives", async () => {
    model();
    const report = vi.fn();
    const { say } = await open(farCraft(), report as never);
    await waitFor(() =>
      expect(report).toHaveBeenLastCalledWith(
        expect.objectContaining({
          label: "Waiting for aero data",
          tone: "caution",
        }),
      ),
    );
    expect(screen.getAllByText("Waiting for aero data")).toHaveLength(1);
    expect(asked).toHaveLength(0);

    ready = true;
    await act(async () => {
      sayEditor(say, farCraft());
      await new Promise((r) => setTimeout(r, 0));
    });
    await waitFor(() => expect(asked).toHaveLength(1));
    expect(asked[0].aero).toEqual({
      module: { url: "data:text/javascript,", export: "far" },
      data: { table: 1 },
    });
    expect(screen.queryByText("Waiting for aero data")).toBeNull();
  });

  it("does not ask for the data of another revision of the craft", async () => {
    registerAeroModel({
      id: "far",
      module: { url: "data:text/javascript,", export: "far" },
      deps: [],
      data: () => ({ forRevision: -1, value: {} }),
    });
    await open(farCraft());
    await waitFor(() =>
      expect(
        screen.getAllByText("Waiting for aero data").length,
      ).toBeGreaterThan(0),
    );
    expect(asked).toHaveLength(0);
  });

  it("flies a stock craft by the stock model with no aero model registered", async () => {
    await open(hangar());
    await waitFor(() => expect(asked).toHaveLength(1));
    expect(asked[0].aero).toBeUndefined();
  });
});
