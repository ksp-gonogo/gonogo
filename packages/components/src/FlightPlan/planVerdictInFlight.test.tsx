import {
  DashboardItemContext,
  PerfBudget,
  registerStockBodies,
  resetPlanningRun,
  setPathSource,
  setPredictionClient,
} from "@ksp-gonogo/core";
import { asTheWorkerHandsOn } from "@ksp-gonogo/core/test";
import type { FramedRequest, Prediction } from "@ksp-gonogo/prediction";
import { keplerSource } from "@ksp-gonogo/prediction/testing";
import { getModeSource, value } from "@ksp-gonogo/sitrep-sdk";
import {
  enterScreenMode,
  resetScreenModeForTests,
} from "@ksp-gonogo/sitrep-sdk/spine";
import { act, render, screen, waitFor } from "@ksp-gonogo/test-utils";
import { ModalProvider } from "@ksp-gonogo/ui-kit";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import twoStage from "../../../core/src/planning/__fixtures__/editor-two-stage.json";
import { flightWire } from "../../../core/src/planning/flightFixture";
import { setupStreamFixture } from "../test/setupStreamFixture";
import "../FlightPlan";
import { FlightPlanComponent } from "./index";
import type { FlightPlan, PlanStep } from "./plan";
import {
  readFlightPlanSet,
  resetPlanStoreCache,
  savePlan,
  setFlightPlanWriter,
  setRemoteFlightPlans,
} from "./planStore";
import { applyHere, loadSave, SAVE } from "./saveScene";
import { FlightPlanSection } from "./section";

const UT = 50_000;

/** The Transfer step alone, so it is the step the craft is flying. */
const TRANSFER_ONLY: FlightPlan = {
  id: "mun-only",
  name: "Mun only",
  reserve: 0.1,
  steps: [
    {
      id: "out",
      kind: "transfer",
      inputs: { to: "Mun", arrivalPeriapsis: value("km", 15) },
      needsDv: value("m/s", 860),
    },
  ],
};

const PLAN: FlightPlan = {
  id: "to-the-mun",
  name: "To the Mun",
  reserve: 0.1,
  steps: [
    {
      id: "up",
      kind: "reach-orbit",
      inputs: { body: "Kerbin", periapsis: value("km", 80) },
      needsDv: value("m/s", 3_400),
    },
    {
      id: "out",
      kind: "transfer",
      inputs: { to: "Mun", arrivalPeriapsis: value("km", 15) },
      needsDv: value("m/s", 860),
    },
  ],
};

type Say = (topic: string, payload: unknown) => void;
type Client = NonNullable<Parameters<typeof setPredictionClient>[0]>;
type Fly = (request: FramedRequest) => Promise<Prediction | undefined>;

/** A prediction whose one run never reaches the Transfer step: it lands back on Kerbin. */
const missing: Fly = async () =>
  ({
    runs: [
      {
        run: 0,
        weight: 0,
        draws: {},
        track: [],
        samples: [],
        stages: [],
        apex: { t: 0, altitude: 100_000 },
        outcome: {
          kind: "impact",
          t: 7_800,
          latitude: 0,
          longitude: 0,
          speed: 200,
        },
        steps: [{ stepId: "out", covered: true }],
        events: [],
        maxAngleOfAttack: 0,
      },
    ],
    centre: 0,
    planned: 0,
    aeroModel: "stock",
    pilot: "plan",
    feasibility: [{ stepId: "out", met: 0, of: 1 }],
    gaps: [],
  }) as never;

/** A prediction whose first batch reaches the Transfer step and whose later batches never come back. */
const firstBatchOnly: Fly = (() => {
  let asked = 0;
  return async (request) => {
    asked += 1;
    if (asked > 1) return new Promise<Prediction | undefined>(() => undefined);
    const prediction = await missing(request);
    if (!prediction) return prediction;
    return {
      ...prediction,
      runs: prediction.runs.map((run) => ({
        ...run,
        steps: [{ stepId: "out", covered: true }],
      })),
      feasibility: [{ stepId: "out", met: 1, of: 1 }],
    };
  };
})();

/** A prediction whose one run meets the Transfer step. */
const meeting: Fly = async (request) => {
  const prediction = await missing(request);
  if (!prediction) return prediction;
  return { ...prediction, feasibility: [{ stepId: "out", met: 1, of: 1 }] };
};

/** A prediction that is asked and has not answered. */
const unanswered: Fly = () => new Promise(() => undefined);

const client = (fly: Fly): Client => ({
  predict: ((request: FramedRequest) =>
    fly(request).then(asTheWorkerHandsOn(request).each)) as Client["predict"],
  balance: () => Promise.resolve(undefined),
  full: () => Promise.resolve(undefined),
  cancel: () => undefined,
  dispose: () => undefined,
});

const kerbin = {
  bodies: [
    {
      name: "Kerbin",
      index: 1,
      radius: twoStage.body.radius,
      gravParameter: twoStage.body.mu,
      rotationPeriod: twoStage.body.rotationPeriod,
    },
  ],
};

function startPlanning(): { say: Say; stop: () => void } {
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
  say("spaceCenter.scene", { scene: "Flight" });
  return { say, stop };
}

describe("a Transfer step's verdict beside a prediction in flight", () => {
  let stream: ReturnType<typeof setupStreamFixture>;
  let stop: (() => void) | undefined;

  beforeEach(() => {
    for (const b of PerfBudget.getAll()) b.reset();
    registerStockBodies();
    resetPlanningRun();
    resetPlanStoreCache();
    localStorage.clear();
    stream = setupStreamFixture({ pinnedUt: UT, suspendFrames: true });
    setPathSource(keplerSource);
  });

  afterEach(async () => {
    act(() => stop?.());
    stop = undefined;
    await act(async () => resetScreenModeForTests());
  });

  async function open(fly: Fly, plan: FlightPlan = PLAN, dvLeft = 5_000) {
    enterScreenMode({
      mode: "planning",
      name: "Planning",
      answers: "craft",
      modelled: true,
    });
    const wire = flightWire(twoStage as never, kerbin as never, UT);
    savePlan(plan);
    applyHere("fixture", plan.id);
    render(
      <stream.Provider>
        <ModalProvider>
          <DashboardItemContext.Provider value={{ instanceId: "plan-tile" }}>
            <FlightPlanComponent config={{}} id="plan-tile" h={12} />
            <FlightPlanSection />
          </DashboardItemContext.Provider>
        </ModalProvider>
      </stream.Provider>,
    );
    act(() => loadSave(stream.emit));
    await act(async () => {
      stream.emit("spaceCenter.scene", { scene: "Flight" });
      stream.emit("vessel.identity", wire["vessel.identity"]);
      stream.emit("vessel.orbit", wire["vessel.orbit"]);
      /* By default Δv enough for the whole plan, so the budget alone reads the step as met. */
      stream.emit("dv.summary", {
        stageCount: 1,
        totalDvVac: dvLeft,
        totalDvAsl: dvLeft,
        totalDvActual: dvLeft,
      });
      setPredictionClient(client(fly));
      const started = startPlanning();
      stop = started.stop;
      started.say("trackingStation.bodies", kerbin);
      for (const [topic, payload] of Object.entries(wire))
        started.say(topic, payload);
      await new Promise((r) => setTimeout(r, 0));
    });
  }

  it("does not read Met while the prediction has flown no run", async () => {
    await open(unanswered);
    await screen.findByText("Simulating");
    expect(screen.queryByText("Met")).toBeNull();
    await act(async () => {});
  });

  it("does not read On plan on the step being flown while the prediction has flown no run", async () => {
    await open(unanswered, TRANSFER_ONLY);
    await screen.findByText("Simulating");
    expect(screen.queryByText("On plan")).toBeNull();
    await act(async () => {});
  });

  it("reads Likely to fail, not On plan, on the step being flown once the runs miss its target", async () => {
    await open(missing, TRANSFER_ONLY);
    await waitFor(
      () =>
        expect(screen.getAllByText("Likely to fail").length).toBeGreaterThan(0),
      { timeout: 20_000 },
    );
    expect(screen.queryByText("On plan")).toBeNull();
    await act(async () => {});
  }, 30_000);

  it("does not read Met when the runs in never reach the target", async () => {
    await open(missing);
    await waitFor(() => expect(screen.queryByText("Simulating")).toBeNull(), {
      timeout: 20_000,
    });
    expect(screen.queryByText("Met")).toBeNull();
    await act(async () => {});
  }, 30_000);

  it("shows no verdict on the step being flown while later runs are still out", async () => {
    await open(firstBatchOnly, TRANSFER_ONLY);
    await screen.findAllByText(/Simulating/);
    await act(async () => {
      await new Promise((r) => setTimeout(r, 1_000));
    });
    expect(screen.queryAllByText(/Simulating/).length).toBeGreaterThan(0);
    expect(screen.queryByText("On plan")).toBeNull();
    expect(screen.queryByText("Met")).toBeNull();
    await act(async () => {});
  }, 30_000);

  it("reads Short, not On plan, on the step being flown when the plan fails at it for want of Δv", async () => {
    /* 500 m/s in hand for a step that needs 860 m/s, whose run meets it all the same. */
    await open(meeting, TRANSFER_ONLY, 500);
    await waitFor(
      () =>
        expect(
          screen.getAllByText("Exp. fail at step 1").length,
        ).toBeGreaterThan(0),
      { timeout: 20_000 },
    );
    await waitFor(() => expect(screen.queryByText("Simulating")).toBeNull(), {
      timeout: 20_000,
    });
    expect(screen.queryByText("On plan")).toBeNull();
    /* The pane's step and the tile's card both say it. */
    expect(screen.getAllByText("Short")).toHaveLength(2);
    await act(async () => {});
  }, 30_000);

  describe("the Δv each step has to be judged by", () => {
    const [OUT] = TRANSFER_ONLY.steps;
    const { needsDv: _, ...UNMEASURED } = OUT;
    const LAND: PlanStep = { id: "down", kind: "land", inputs: { on: "Mun" } };

    /** A prediction whose one run meets every step, using on each what `used` gives it. */
    const using =
      (used: Record<string, number>): Fly =>
      async (request) => {
        const prediction = await missing(request);
        if (!prediction) return prediction;
        return {
          ...prediction,
          feasibility: Object.entries(used).map(([stepId, dv]) => ({
            stepId,
            met: 1,
            of: 1,
            dvUsed: { median: dv, min: dv, max: dv },
          })),
        };
      };

    const kept = () =>
      readFlightPlanSet().plans[0].steps.map((s) =>
        s.needsDv?.in("m/s").valueOf(),
      );
    const shows = (text: string) =>
      waitFor(() => expect(document.body).toHaveTextContent(text));

    it("is what the run used, on a plan made for a craft already in orbit", async () => {
      await open(using({ out: 850, down: 600 }), {
        ...TRANSFER_ONLY,
        steps: [UNMEASURED, LAND],
      });
      await shows("Margin+3550 m/s");
      expect(kept()).toEqual([850, 600]);
      expect(screen.queryByText("Not known")).toBeNull();
    });

    it("stays as it was on the step being flown, which a run in flight measures only the rest of", async () => {
      await open(using({ out: 400, down: 600 }), {
        ...TRANSFER_ONLY,
        steps: [OUT, LAND],
      });
      await shows("Margin+3540 m/s");
      expect(kept()).toEqual([860, 600]);
    });

    it("is read from the run on a joined screen that may not change the plan, which saves nothing", async () => {
      let saves = 0;
      const plan = { ...TRANSFER_ONLY, steps: [UNMEASURED, LAND] };
      setRemoteFlightPlans({
        plans: [plan],
        applied: { [`${SAVE}/fixture`]: plan.id },
        applies: {},
        fired: {},
      });
      setFlightPlanWriter({
        save: () => {
          saves += 1;
        },
        remove: () => {},
        apply: () => {},
        send: () => {},
        carry: () => {},
        launch: () => {},
        blocked: () => "Only the main screen changes plans",
        onBlockedChange: () => () => {},
      });
      try {
        await open(using({ out: 850, down: 600 }), plan);
        await shows("Margin+3550 m/s");
        await act(async () => new Promise((r) => setTimeout(r, 100)));
        /* The one save is the test putting the plan there. */
        expect(saves).toBe(1);
        expect(kept()).toEqual([undefined, undefined]);
        expect(screen.queryByText("Not known")).toBeNull();
      } finally {
        act(() => {
          setFlightPlanWriter(undefined);
          setRemoteFlightPlans(undefined);
        });
      }
    });
  });
});
