import {
  PerfBudget,
  registerStockBodies,
  resetPlanningRun,
  setPathSource,
  setPlanningSteps,
  setPredictionClient,
} from "@ksp-gonogo/core";
import { keplerSource } from "@ksp-gonogo/prediction/testing";
import { getModeSource } from "@ksp-gonogo/sitrep-sdk";
import { resetScreenModeForTests } from "@ksp-gonogo/sitrep-sdk/spine";
import { act, render, screen, waitFor } from "@ksp-gonogo/test-utils";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import editor from "../../../core/src/planning/__fixtures__/editor-scripted-launch.json";
import { setupStreamFixture } from "../test/setupStreamFixture";
import "./coreFigures";
import { PlanFiguresTab, usePlanAxis } from "./planFigures";
import { resetPlanStoreCache, savePlan } from "./planStore";
import { applyHere, EDITOR_CRAFT, loadSave } from "./saveScene";

const PAD_UT = 50_000;

/** The steps along the whole-plan axis, by name. */
function AxisSteps() {
  const { phases } = usePlanAxis();
  return (
    <ul aria-label="Axis steps">
      {phases.map((p) => (
        <li key={p.stepId}>{p.label}</li>
      ))}
    </ul>
  );
}

/** A sample with every group the frames are built from, holding the height and speed given. */
const flightAt = (t: number, altitudeAsl: number, surfaceSpeed: number) => ({
  t,
  flight: {
    latitude: 0,
    longitude: -74,
    altitudeAsl,
    verticalSpeed: 0,
    surfaceSpeed,
    orbitalSpeed: surfaceSpeed,
    gForce: 1,
    dynamicPressureKPa: 0,
    mach: 0,
    atmDensity: 1,
  },
  orbit: {
    sma: 700_000,
    ecc: 0.1,
    inc: 0,
    lan: 0,
    argPe: 0,
    meanAnomalyAtEpoch: 0,
    apoapsis: 100_000,
    periapsis: 0,
    mu: 3.5e12,
  },
  propulsion: {
    totalMass: 1,
    dryMass: 1,
    currentThrust: 0,
    availableThrust: 0,
    massFlow: 0,
  },
  control: { throttle: 0, pitch: 0, yaw: 0, roll: 0 },
  attitude: { heading: 90, pitch: 0, roll: 0, angleOfAttack: 0 },
  structure: { currentStage: 0, partCount: 1 },
  resources: {},
  tanks: {},
  dv: {
    stages: [],
    summary: { stageCount: 0, totalDvVac: 0, totalDvActual: 0 },
  },
});

/** A flight that goes up and comes down, as the prediction's runs carry it. */
const downRun = (run: number, speed: number) => ({
  run,
  weight: run === 0 ? 0 : 1,
  draws: {},
  track: [],
  samples: [flightAt(0, 0, 0), flightAt(20, 9_000, 100), flightAt(50, 800, 20)],
  stages: [{ t: 2, stage: 1, activated: [], dropped: [] }],
  apex: { t: 20, altitude: 9_000 },
  outcome: {
    kind: "impact",
    t: 60,
    latitude: -0.1,
    longitude: -74,
    speed,
  },
  steps: [],
  events: [],
  maxAngleOfAttack: 0,
});

/** A prediction client that answers with one main run and two drawn runs at once. */
const answering: NonNullable<Parameters<typeof setPredictionClient>[0]> = {
  predict: async ({ onPartial }) => {
    const prediction = {
      runs: [downRun(0, 7), downRun(1, 6), downRun(2, 9)],
      centre: 0,
      planned: 3,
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

/** The planning source started as the hosting screen starts it, hearing the editor's craft and bodies. */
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

describe("the Flight Plan's whole-plan figures tab", () => {
  let stream: ReturnType<typeof setupStreamFixture>;
  let stop: (() => void) | undefined;

  beforeEach(() => {
    localStorage.clear();
    resetPlanStoreCache();
    for (const b of PerfBudget.getAll()) b.reset();
    registerStockBodies();
    resetPlanningRun();
    stream = setupStreamFixture({ pinnedUt: 10, suspendFrames: true });
  });

  afterEach(() => {
    act(() => resetScreenModeForTests());
    stop?.();
    stop = undefined;
  });

  it("stops saying there is no prediction once a run is ready, though the run met no plan step", async () => {
    render(
      <stream.Provider>
        <PlanFiguresTab category="Resources" />
      </stream.Provider>,
    );
    expect(screen.getByText("No prediction yet")).toBeTruthy();
    await act(async () => {
      setPredictionClient(answering);
      setPathSource(keplerSource);
      setPlanningSteps([
        {
          id: "up",
          kind: "launch",
          inputs: { heading: 90, clearAltitude: 10_000 },
        },
      ]);
      stop = startPlanning();
      await new Promise((r) => setTimeout(r, 0));
    });
    await waitFor(
      () => expect(screen.queryByText("No prediction yet")).toBeNull(),
      {
        timeout: 20_000,
      },
    );
    await act(async () => {
      stop?.();
      stop = undefined;
    });
  }, 30_000);

  it("draws the step the run ended in without meeting along the axis", async () => {
    const launch = {
      id: "up",
      kind: "launch",
      inputs: { heading: 90, clearAltitude: 10_000 },
    };
    savePlan({
      id: "hop",
      name: "Hop",
      reserve: 0.1,
      steps: [{ ...launch, inputs: {} }],
    });
    applyHere(EDITOR_CRAFT, "hop");
    render(
      <stream.Provider>
        <AxisSteps />
      </stream.Provider>,
    );
    await act(async () => {
      loadSave(stream.emit);
      stream.emit("spaceCenter.scene", { scene: "Editor" });
      setPredictionClient(answering);
      setPathSource(keplerSource);
      setPlanningSteps([launch]);
      stop = startPlanning();
      await new Promise((r) => setTimeout(r, 0));
    });
    await waitFor(
      () =>
        expect(
          screen.getByRole("list", { name: "Axis steps" }).textContent,
        ).toMatch(/Launch/),
      { timeout: 20_000 },
    );
    await act(async () => {
      stop?.();
      stop = undefined;
    });
  }, 30_000);
});
