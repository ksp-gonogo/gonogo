import {
  DashboardItemContext,
  PerfBudget,
  registerStockBodies,
  resetPlanningRun,
  setPathSource,
  setPredictionClient,
  usePlanningFeasibility,
} from "@ksp-gonogo/core";
import { asTheWorkerHandsOn } from "@ksp-gonogo/core/test";
import {
  type FramedRequest,
  type PredictionInput,
  predict,
} from "@ksp-gonogo/prediction";
import { keplerPaths, keplerSource } from "@ksp-gonogo/prediction/testing";
import { getModeSource, value } from "@ksp-gonogo/sitrep-sdk";
import {
  enterScreenMode,
  resetScreenModeForTests,
} from "@ksp-gonogo/sitrep-sdk/spine";
import { act, render, screen, waitFor } from "@ksp-gonogo/test-utils";
import { ModalProvider } from "@ksp-gonogo/ui-kit";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import twoStage from "../../../core/src/planning/__fixtures__/editor-two-stage.json";
import { padWire } from "../../../core/src/planning/padFixture";
import kerbalX from "../../../prediction/src/__fixtures__/kerbal-x-mun.input.json";
import { stockSystem } from "../../../prediction/src/test/system";
import { setupStreamFixture } from "../test/setupStreamFixture";
import "../FlightPlan";
import { FlightPlanComponent } from "./index";
import type { FlightPlan, PlanStep } from "./plan";
import {
  readFlightPlanSet,
  resetPlanStoreCache,
  savePlan,
  updatePlan,
} from "./planStore";
import { applyHere, loadSave } from "./saveScene";
import { FlightPlanSection } from "./section";

const LAUNCH: PlanStep = {
  id: "up",
  kind: "launch",
  inputs: { heading: value("°", 90), clearAltitude: value("km", 10) },
};
const ORBIT: PlanStep = {
  id: "orbit",
  kind: "reach-orbit",
  inputs: { body: "Kerbin", periapsis: value("km", 80) },
};
const TRANSFER: PlanStep = {
  id: "mun",
  kind: "transfer",
  inputs: { to: "Mun", arrivalPeriapsis: value("km", 15) },
};
const planOf = (...steps: PlanStep[]): FlightPlan => ({
  id: "to-the-mun",
  name: "To the Mun",
  reserve: 0.1,
  steps,
});

/** The Δv the game gives the Kerbal X on the pad, in vacuum. */
const PAD_DV = 4_401;

type Say = (topic: string, payload: unknown) => void;
type Client = NonNullable<Parameters<typeof setPredictionClient>[0]>;

/** Flies the steps it is asked to with the real prediction and the Kerbal X the game described, main run alone. */
function kerbalXClient() {
  const { ut, plan: _, ...craft } = JSON.parse(JSON.stringify(kerbalX));
  let newest = 0;
  const flown: string[][] = [];
  const client: Client = {
    predict: ((request: FramedRequest) => {
      const mine = ++newest;
      const input: PredictionInput = {
        ...craft,
        system: stockSystem(ut),
        plan: request.input.plan,
      };
      const hand = asTheWorkerHandsOn(request);
      return predict(input, {
        batches: 0,
        paths: keplerPaths,
        cancelled: () => mine !== newest,
      }).then((p) => {
        if (p) flown.push(request.input.plan.steps.map((s) => s.id));
        return hand.each(p);
      });
    }) as Client["predict"],
    balance: () => Promise.resolve(undefined),
    full: () => Promise.resolve(undefined),
    cancel: () => {
      newest += 1;
    },
    dispose: () => undefined,
  };
  return { client, flown };
}

const bodies = {
  bodies: (stockSystem(0)?.bodies ?? []).map((b) => ({
    name: b.name,
    index: b.index,
    radius: b.radius,
    gravParameter: b.mu,
    rotationPeriod: b.rotationPeriod,
  })),
};

describe("a plan to the Mun made for a craft standing on the pad", () => {
  let stream: ReturnType<typeof setupStreamFixture>;
  let stop: (() => void) | undefined;
  let runs: ReturnType<typeof usePlanningFeasibility>;

  beforeEach(() => {
    for (const b of PerfBudget.getAll()) b.reset();
    registerStockBodies();
    resetPlanningRun();
    resetPlanStoreCache();
    localStorage.clear();
    setPathSource(keplerSource);
  });

  afterEach(async () => {
    act(() => stop?.());
    stop = undefined;
    await act(async () => resetScreenModeForTests());
  });

  function Runs() {
    runs = usePlanningFeasibility();
    return null;
  }

  async function open(plan: FlightPlan, unanswered = false) {
    const { ut, wire } = padWire(twoStage as never);
    stream = setupStreamFixture({ pinnedUt: ut, suspendFrames: true });
    enterScreenMode({
      mode: "planning",
      name: "Planning",
      answers: "craft",
      modelled: true,
    });
    savePlan(plan);
    applyHere(String(wire["vessel.identity"].vesselId), plan.id);
    render(
      <stream.Provider>
        <ModalProvider>
          <DashboardItemContext.Provider value={{ instanceId: "plan-tile" }}>
            <Runs />
            <FlightPlanComponent config={{}} id="plan-tile" h={12} />
            <FlightPlanSection />
          </DashboardItemContext.Provider>
        </ModalProvider>
      </stream.Provider>,
    );
    act(() => loadSave(stream.emit));
    const { client, flown } = kerbalXClient();
    await act(async () => {
      stream.emit("spaceCenter.scene", { scene: "Flight" });
      for (const topic of [
        "vessel.identity",
        "vessel.orbit",
        "vessel.structure",
        "vessel.control",
        "vessel.flight",
      ] as const)
        stream.emit(topic, wire[topic]);
      stream.emit("dv.summary", {
        stageCount: 1,
        totalDvVac: PAD_DV,
        totalDvAsl: PAD_DV,
        totalDvActual: PAD_DV,
      });
      setPredictionClient(
        unanswered
          ? {
              ...client,
              predict: (() =>
                new Promise(() => undefined)) as Client["predict"],
            }
          : client,
      );
      const watchers = new Map<
        string,
        (p: unknown, v: number, c: boolean) => void
      >();
      const source = getModeSource("planning");
      if (!source) throw new Error("no planning source is registered");
      stop = source.start({
        inputs: {},
        watch: (topic, onValue) => {
          watchers.set(topic, onValue);
          return () => watchers.delete(topic);
        },
        publish: () => undefined,
      });
      const say: Say = (topic, payload) =>
        watchers.get(topic)?.(payload, ut, true);
      say("spaceCenter.scene", { scene: "Flight" });
      say("trackingStation.bodies", bodies);
      for (const [topic, payload] of Object.entries(wire)) say(topic, payload);
      await new Promise((r) => setTimeout(r, 0));
    });
    return flown;
  }

  /* Adds steps to the end of the plan as an edit on the screen does, on top of what the plan holds by then. */
  const addSteps = (...steps: PlanStep[]) =>
    updatePlan("to-the-mun", (p) => ({
      ...p,
      steps: [
        ...p.steps,
        ...steps.filter((s) => !p.steps.some((h) => h.id === s.id)),
      ],
    }));

  const settled = async (flown: string[][], ...steps: PlanStep[]) => {
    await waitFor(() => expect(flown.at(-1)).toEqual(steps.map((s) => s.id)), {
      timeout: 200_000,
      interval: 200,
    });
    await waitFor(() => expect(screen.queryByText(/Simulating/)).toBeNull(), {
      timeout: 60_000,
    });
  };

  /** The figure kept on each step, in m/s. */
  const kept = () =>
    readFlightPlanSet().plans[0].steps.map((s) =>
      s.needsDv?.in("m/s").valueOf(),
    );

  /** What the predicted run used on each step, in m/s. */
  const used = (...steps: PlanStep[]) =>
    steps.map((s) => runs?.get(s.id)?.dvUsed?.median);

  async function expectVerdict(...steps: PlanStep[]) {
    const measured = used(...steps);
    for (const dv of measured) expect(dv).toBeGreaterThan(0);
    await waitFor(() => expect(kept()).toEqual(measured));
    const margin = Math.round(
      PAD_DV - measured.reduce<number>((sum, dv) => sum + (dv ?? 0), 0),
    );
    expect(margin).toBeGreaterThan(0);
    await waitFor(() =>
      expect(document.body).toHaveTextContent(`Margin+${margin} m/s`),
    );
    expect(screen.queryByText("Not known")).toBeNull();
    /* The section gives a row per step, each with its own badge. */
    expect(
      screen.getAllByText(/^(On plan|Met|Marginal)$/).length,
    ).toBeGreaterThanOrEqual(steps.length);
  }

  it("says its margin and a verdict on each step, with the steps added while the one before was still being predicted", async () => {
    const flown = await open(planOf(LAUNCH));
    await act(async () => addSteps(LAUNCH, ORBIT));
    await act(async () => addSteps(LAUNCH, ORBIT, TRANSFER));
    await settled(flown, LAUNCH, ORBIT, TRANSFER);
    await expectVerdict(LAUNCH, ORBIT, TRANSFER);
    /* Keeping the figures asks for no run of its own. */
    const flights = flown.length;
    await act(async () => new Promise((r) => setTimeout(r, 1_000)));
    expect(flown.length).toBe(flights);
    await act(async () => {});
  }, 300_000);

  it("says the same with each prediction left to finish before the next step is added", async () => {
    const flown = await open(planOf(LAUNCH));
    await settled(flown, LAUNCH);
    await act(async () => addSteps(LAUNCH, ORBIT));
    await settled(flown, LAUNCH, ORBIT);
    await expectVerdict(LAUNCH, ORBIT);
    await act(async () => addSteps(LAUNCH, ORBIT, TRANSFER));
    await settled(flown, LAUNCH, ORBIT, TRANSFER);
    await expectVerdict(LAUNCH, ORBIT, TRANSFER);
    /* Keeping the figures asks for no run of its own. */
    const flights = flown.length;
    await act(async () => new Promise((r) => setTimeout(r, 1_000)));
    expect(flown.length).toBe(flights);
    await act(async () => {});
  }, 600_000);

  it("reads Simulating, with no margin and no verdict on a step, until the first prediction is back", async () => {
    const flown = await open(planOf(LAUNCH, ORBIT, TRANSFER), true);
    await waitFor(() =>
      expect(document.body).toHaveTextContent(/Simulating.*Margin\u2014/),
    );
    expect(flown).toHaveLength(0);
    expect(screen.queryByText(/^(Not known|On plan|Met|Marginal)$/)).toBeNull();
    await act(async () => {});
  });
});
