import { setModeLayer } from "@ksp-gonogo/sitrep-client";
import { setPlanningResources } from "@ksp-gonogo/sitrep-sdk/registry";
import { act, render, screen, waitFor } from "@ksp-gonogo/test-utils";
import {
  expectNoA11yViolations,
  installFixedSizeResizeObserver,
} from "@ksp-gonogo/ui-kit/testing";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { GraphComponent } from "../Graph";
import { setupStreamFixture } from "../test/setupStreamFixture";
import { FigureChart, type MergedFigure } from "./figures";
import type { FlightPlan } from "./plan";
import { resetPlanStoreCache, savePlan } from "./planStore";
import { applyHere, EDITOR_CRAFT, loadSave } from "./saveScene";
import { planStepMarks } from "./stepMarks";

const START = 1_000;

const plan: FlightPlan = {
  id: "marks",
  name: "Marks",
  reserve: 0.1,
  steps: [
    { id: "up", kind: "launch", inputs: {} },
    { id: "orbit", kind: "reach-orbit", inputs: {} },
    { id: "wait", kind: "wait", inputs: {} },
  ],
};

/* The prediction starts the first two steps and never reaches the third. */
const reached = [
  { id: "up", kind: "launch", fromUt: START, toUt: START + 40 },
  { id: "orbit", kind: "reach-orbit", fromUt: START + 40, toUt: START + 80 },
];

const charge: MergedFigure = {
  subject: "charge",
  unit: "EC",
  series: [
    {
      id: "charge",
      label: "Electric charge",
      source: {
        topic: "vessel.resources",
        field: "resources.ElectricCharge.current",
      },
    },
  ],
};

const planning = () =>
  setModeLayer({
    mode: "planning",
    entry: 1,
    modelled: true,
    frames: [],
    steps: reached,
  });

const marks = () =>
  screen
    .queryAllByRole("img")
    .filter((el) => el.hasAttribute("data-chart-mark"))
    .map((el) => el.getAttribute("aria-label"));

let restore: () => void;
/* The shared state is cleared before a test, once the last one's tree is unmounted. */
beforeEach(() => {
  setModeLayer(undefined);
  setPlanningResources(undefined);
  restore = installFixedSizeResizeObserver({ width: 400, height: 200 });
  localStorage.clear();
  resetPlanStoreCache();
});
afterEach(() => restore());

/** A craft in the editor with the plan applied to it, its charge falling over the flight. */
function editorWithPlan() {
  const fixture = setupStreamFixture({
    pinnedUt: START + 80,
    suspendFrames: true,
  });
  savePlan(plan);
  applyHere(EDITOR_CRAFT, plan.id);
  return fixture;
}

function say(fixture: ReturnType<typeof setupStreamFixture>) {
  act(() => {
    loadSave((topic, payload) => fixture.emit(topic, payload));
    fixture.emit("spaceCenter.scene", { scene: "Editor" });
    for (const [t, current] of [
      [0, 815],
      [40, 400],
      [80, 100],
    ]) {
      fixture.emit(
        "vessel.resources",
        {
          resources: {
            ElectricCharge: { current, max: 815, active: true },
          },
        },
        { validAt: START + t },
      );
    }
    fixture.store.beginFrame();
  });
}

describe("the plan's step marks", () => {
  it("numbers each started step by its place in the plan and leaves out one never reached", () => {
    expect(
      planStepMarks(plan.steps, reached).map((m) => [m.ut, m.label, m.name]),
    ).toEqual([
      [START, "1", "Step 1: Launch"],
      [START + 40, "2", "Step 2: Reach orbit"],
    ]);
    expect(planStepMarks(plan.steps, [reached[1]]).map((m) => m.label)).toEqual(
      ["2"],
    );
  });

  it("stand on a Flight Plan figure in Planning, named by number and name", async () => {
    const fixture = editorWithPlan();
    planning();
    const { container } = render(
      <fixture.Provider>
        <FigureChart
          figure={charge}
          from={START}
          to={START + 80}
          startUt={START}
        />
      </fixture.Provider>,
    );
    say(fixture);
    await waitFor(() =>
      expect(marks()).toEqual(["Step 1: Launch", "Step 2: Reach orbit"]),
    );
    await expectNoA11yViolations(container);
  });

  it("stand on a Graph the operator added, only while Planning is on", async () => {
    const fixture = editorWithPlan();
    render(
      <fixture.Provider>
        <GraphComponent
          config={{
            series: [
              {
                id: "charge",
                key: "vessel.resources.resources.ElectricCharge.current",
                axis: "auto",
              },
            ],
            windowSec: 100,
          }}
          id="graph-marks"
          w={10}
          h={8}
        />
      </fixture.Provider>,
    );
    say(fixture);
    expect(marks()).toEqual([]);
    act(() => planning());
    /* The fixture delivers only what is subscribed, and the plan is read from Planning's start on. */
    say(fixture);
    await waitFor(() =>
      expect(marks()).toEqual(["Step 1: Launch", "Step 2: Reach orbit"]),
    );
    act(() => setModeLayer(undefined));
    expect(marks()).toEqual([]);
  });
});
