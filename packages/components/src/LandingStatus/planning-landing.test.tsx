import {
  DashboardItemContext,
  PerfBudget,
  type PlanningRun,
  registerStockBodies,
  resetPlanningRun,
  setPathSource,
  setPlanningSteps,
  setPredictionClient,
} from "@ksp-gonogo/core";
import { keplerSource } from "@ksp-gonogo/prediction/testing";
import { getModeSource } from "@ksp-gonogo/sitrep-sdk";
import {
  enterScreenMode,
  resetScreenModeForTests,
} from "@ksp-gonogo/sitrep-sdk/spine";
import { act, render, screen, waitFor } from "@ksp-gonogo/test-utils";
import { NULL_DISPLAY } from "@ksp-gonogo/ui-kit";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import editor from "../../../core/src/planning/__fixtures__/editor-scripted-launch.json";
import { setupStreamFixture } from "../test/setupStreamFixture";
import {
  installSizedResizeObserver,
  WidgetContributions,
} from "../test/widgetDomSnapshot";
import { LandingStatusComponent } from "./index";
import { planningLandingReason } from "./PlanningLanding";

const PAD_UT = 50_000;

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
const downRun = (run: number, speed: number, touchdownLimit?: number) => ({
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
    ...(touchdownLimit === undefined ? {} : { touchdownLimit }),
  },
  steps: [],
  events: [],
  maxAngleOfAttack: 0,
});

/** A prediction client that answers with one main run and two drawn runs at once. */
const answering: NonNullable<Parameters<typeof setPredictionClient>[0]> = {
  predict: async ({ onPartial }) => {
    const prediction = {
      runs: [downRun(0, 7, 5), downRun(1, 6), downRun(2, 9)],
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

describe("why Landing in planning mode has no landing to show", () => {
  const ready = { status: "ready" } as PlanningRun;
  const held = (resting: "pad" | "ground") => ({
    run: 0,
    resting,
    landed: 0,
    of: 3,
    descent: [],
  });

  it("says a landed craft with nothing left to fly is landed with no flight ahead", () => {
    expect(planningLandingReason(ready, held("ground"))).toBe(
      "Landed: no flight ahead",
    );
  });

  it("says a craft on the pad with nothing to fly has no flight planned", () => {
    expect(planningLandingReason(ready, held("pad"))).toBe(
      "On the pad: no flight planned",
    );
  });

  it("says no run comes down for a flight that stays up", () => {
    expect(
      planningLandingReason(ready, { run: 0, landed: 0, of: 3, descent: [] }),
    ).toBe("No predicted run lands");
    expect(
      planningLandingReason(ready, {
        run: 0,
        landed: 0,
        of: 1,
        descent: [],
        cut: true,
      }),
    ).toBe("Run cut at the time limit before landing");
  });
});

describe("LandingStatus in planning mode", () => {
  let stream: ReturnType<typeof setupStreamFixture>;
  let restoreResizeObserver: () => void;
  let stop: (() => void) | undefined;

  beforeEach(() => {
    for (const b of PerfBudget.getAll()) b.reset();
    registerStockBodies();
    resetPlanningRun();
    stream = setupStreamFixture({ pinnedUt: 10, suspendFrames: true });
    restoreResizeObserver = installSizedResizeObserver({ w: 720, h: 640 });
  });

  afterEach(() => {
    act(() => resetScreenModeForTests());
    stop?.();
    stop = undefined;
    restoreResizeObserver();
  });

  const mount = async () => {
    render(
      <stream.Provider>
        <DashboardItemContext.Provider value={{ instanceId: "land-plan" }}>
          <WidgetContributions Widget={LandingStatusComponent}>
            <LandingStatusComponent config={{}} id="land-plan" w={14} h={24} />
          </WidgetContributions>
        </DashboardItemContext.Provider>
      </stream.Provider>,
    );
    await act(async () => {
      stream.emit("spaceCenter.scene", { scene: "Editor" });
      enterScreenMode({
        mode: "planning",
        name: "Planning",
        answers: "craft",
        modelled: true,
      });
    });
  };

  it("names no run to land when nothing is predicted, and draws no part of a live descent", async () => {
    await mount();
    expect(screen.getByText("No simulated run")).toBeTruthy();
    for (const absent of [
      /touchdown view/i,
      /touchdown site/i,
      /side view/i,
      /cross-section/i,
      /descent profile/i,
      /no link/i,
      /landing prediction/i,
      /best burn|suicide/i,
    ]) {
      expect(screen.queryByText(absent)).toBeNull();
    }
    await act(async () => {});
  });

  it("keeps its readouts in their places, each with no value, until the first prediction is back", async () => {
    await mount();
    await act(async () => {
      setPredictionClient({
        ...answering,
        predict: (() => new Promise(() => undefined)) as never,
      });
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
    for (const label of ["Latitude", "Longitude", "Time", "Speed"])
      expect(screen.getByText(label)).toBeTruthy();
    expect(screen.getAllByText(NULL_DISPLAY).length).toBeGreaterThanOrEqual(4);
    expect(screen.queryByText("No simulated run")).toBeNull();
    await act(async () => {
      stop?.();
      stop = undefined;
    });
  });

  it("shows where, when and how fast the predicted flight comes down, with the spread, and no terrain", async () => {
    await mount();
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
    await waitFor(() => expect(screen.getByText("Latitude")).toBeTruthy(), {
      timeout: 20_000,
    });
    for (const label of [
      "Longitude",
      "Time",
      "Speed",
      "Craft limit",
      "Runs landing",
      "Speed spread",
    ]) {
      expect(screen.getByText(label)).toBeTruthy();
    }
    expect(screen.getByText("Parachutes")).toBeTruthy();
    expect(screen.queryByText("Descent profile")).toBeNull();
    expect(screen.queryByText(/touchdown site/i)).toBeNull();
    expect(screen.queryByText(/slope|terrain|biome/i)).toBeNull();
    await act(async () => {
      stop?.();
      stop = undefined;
    });
  }, 30_000);

  it("says a craft that stays at rest on the pad has no flight planned", async () => {
    await mount();
    const atRest = (run: number) => ({
      ...downRun(run, 0),
      outcome: { kind: "resting", t: 60 },
    });
    await act(async () => {
      setPredictionClient({
        ...answering,
        predict: async ({ onPartial }) => {
          const prediction = {
            runs: [atRest(0), atRest(1), atRest(2)],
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
      });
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
      () =>
        expect(screen.getByText("On the pad: no flight planned")).toBeTruthy(),
      { timeout: 20_000 },
    );
    expect(screen.queryByText("No predicted run lands")).toBeNull();
    expect(screen.queryByText("Landed: no flight ahead")).toBeNull();
    await act(async () => {
      stop?.();
      stop = undefined;
    });
  }, 30_000);
});
