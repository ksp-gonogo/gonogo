import {
  followPlanning,
  getPlanningShared,
  hostPlanning,
  resetPlanningRun,
  takePlanningShared,
} from "@ksp-gonogo/core";
import { value } from "@ksp-gonogo/sitrep-sdk";
import { act, render, waitFor } from "@ksp-gonogo/test-utils";
import { ModalProvider } from "@ksp-gonogo/ui-kit";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { setupStreamFixture } from "../test/setupStreamFixture";
import { withFlownCosts } from "./flownCost";
import type { FlightPlan } from "./plan";
import {
  type FlightPlanSet,
  readFlightPlanSet,
  resetPlanStoreCache,
  savePlan,
  setFlightPlanWriter,
  setRemoteFlightPlans,
} from "./planStore";
import { applyHere, EDITOR_CRAFT, loadSave, SAVE } from "./saveScene";
import type { PredictedStep } from "./scoring";
import { FlightPlanSection } from "./section";

const plan: FlightPlan = {
  id: "ascent",
  name: "Ascent",
  reserve: 0.1,
  steps: [
    { id: "up", kind: "launch", inputs: { heading: value("°", 90) } },
    {
      id: "orbit",
      kind: "reach-orbit",
      inputs: { body: "Kerbin", periapsis: value("m", 80_000) },
    },
  ],
};

/** What a prediction's runs used on each step, as `usePlanningFeasibility` reads it. */
function ranWith(used: number) {
  return [
    {
      stepId: "orbit",
      met: 3,
      of: 3,
      dvUsed: { median: used, min: used, max: used },
    },
  ];
}

/** Gives the page a ready prediction whose runs used `used` m/s on the orbit step. */
function predicted(used: number) {
  takePlanningShared({
    state: {
      ...getPlanningShared().state,
      run: {
        status: "ready",
        prediction: { feasibility: ranWith(used), runs: [] },
      } as never,
    },
    output: undefined,
    resources: undefined,
    pilotEvents: undefined,
  });
}

const byStep = (used: number): ReadonlyMap<string, PredictedStep> =>
  new Map(ranWith(used).map((f) => [f.stepId, f]));

function inTheEditor() {
  const fixture = setupStreamFixture({ pinnedUt: 0, suspendFrames: true });
  render(
    <fixture.Provider>
      <ModalProvider>
        <FlightPlanSection />
      </ModalProvider>
    </fixture.Provider>,
  );
  act(() => loadSave(fixture.emit));
  act(() => {
    fixture.emit("spaceCenter.scene", { scene: "Editor" });
    fixture.emit("dv.summary", {
      stageCount: 2,
      totalDvVac: 5_000,
      totalDvAsl: 5_000,
      totalDvActual: 5_000,
    });
  });
  return fixture;
}

const orbitFigure = (p: FlightPlan | undefined) =>
  p?.steps
    .find((s) => s.id === "orbit")
    ?.needsDv?.in("m/s")
    .valueOf();

beforeEach(() => {
  localStorage.clear();
  resetPlanStoreCache();
  resetPlanningRun();
});

afterEach(() => {
  act(() => {
    setFlightPlanWriter(undefined);
    setRemoteFlightPlans(undefined);
    resetPlanningRun();
  });
});

describe("the Δv a prediction measured on each step", () => {
  it("is kept with the plan by the screen that flies the prediction", async () => {
    savePlan(plan);
    applyHere(EDITOR_CRAFT, plan.id);
    const unhost = hostPlanning();
    inTheEditor();
    act(() => predicted(3_300));
    await waitFor(() =>
      expect(orbitFigure(readFlightPlanSet().plans[0])).toBe(3_300),
    );
    unhost();
  });

  it("is never sent to the main screen by a screen joined to it, so the two never trade figures", async () => {
    /*
     * The main screen keeps the figures of its own run with the plan and tells
     * every screen the plan each time they change. A joined screen holding
     * another run, as one does while the main screen's latest result is on its
     * way, measured different figures from it.
     */
    let hostSet: FlightPlanSet = {
      plans: [plan],
      applied: { [`${SAVE}/${EDITOR_CRAFT}`]: plan.id },
      applies: {},
      fired: {},
    };
    const hostRun = byStep(3_300);
    let saves = 0;
    let told = 0;
    setRemoteFlightPlans(hostSet);
    setFlightPlanWriter({
      save: (p) => {
        saves += 1;
        if (saves > 50) return;
        /* The main screen stores it, then keeps its own run's figures with it, and tells every screen each change. */
        queueMicrotask(() => {
          const stored = { ...hostSet, plans: [p] };
          told += 1;
          const mine = withFlownCosts(p.steps, hostRun);
          hostSet = mine
            ? { ...stored, plans: [{ ...p, steps: mine }] }
            : stored;
          if (mine) told += 1;
          act(() => setRemoteFlightPlans(hostSet));
        });
      },
      remove: () => {},
      apply: () => {},
      send: () => {},
      carry: () => {},
      launch: () => {},
      blocked: () => undefined,
      onBlockedChange: () => () => {},
    });
    followPlanning(() => {});
    inTheEditor();
    await act(async () => predicted(3_600));
    await act(async () => {
      await new Promise((r) => setTimeout(r, 100));
    });
    console.info(
      `[flight-plans] joined screen sent ${saves} plan saves, main screen told ${told} plan sets`,
    );
    expect(saves).toBe(0);
    expect(told).toBe(0);
  });
});
