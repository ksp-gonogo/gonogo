import { CORE_UPLINK_CLIENT, registerStockBodies } from "@ksp-gonogo/core";
import { value } from "@ksp-gonogo/sitrep-sdk";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@ksp-gonogo/test-utils";
import { ModalProvider } from "@ksp-gonogo/ui-kit";
import { visibleText } from "@ksp-gonogo/ui-kit/testing";
import { beforeAll, describe, expect, it } from "vitest";
import { emitAt, KERBIN } from "../test/bodyEmits";
import { setupStreamFixture } from "../test/setupStreamFixture";
import { AddStep, addObjectiveStep } from "./editor";
import type { PlanObjective } from "./objectives";
import { savePlan } from "./planStore";
import { applyHere, EDITOR_CRAFT, loadSave } from "./saveScene";
import type { PlanLive, ScoredStep } from "./scoring";
import { FlightPlanSection } from "./section";
import { StepCard } from "./steps";
import "./coreSteps";
import "./index";

beforeAll(() => registerStockBodies());

/* The manual step kind comes from the manual step's own branch; this stands in for it until it is on this base. */
CORE_UPLINK_CLIENT.registerContribution({
  id: "test-manual-step",
  contributes: "flight-plan.steps",
  compute: () => [
    {
      id: "manual",
      name: "Manual step",
      inputs: { label: { label: "Label", default: "" } },
    },
  ],
});

const live: PlanLive = {
  missionTime: undefined,
  altitude: undefined,
  apoapsis: undefined,
  periapsis: undefined,
  body: undefined,
  landed: undefined,
  dvLeft: undefined,
  dvVacuum: undefined,
  firedAt: new Map(),
};

const scored: ScoredStep = {
  step: { id: "s1", kind: "reach-orbit", inputs: {} },
  status: { kind: "unscored" },
  flagged: false,
};

describe("a step card's contract objective rows", () => {
  it("shows an objective the prediction meets with the time it is met", () => {
    render(
      <StepCard
        index={0}
        scored={scored}
        current={false}
        live={live}
        planning
        objective={{
          key: "1:0",
          optional: false,
          mark: "pending",
          title: "Reach an altitude of 70 km",
          result: { kind: "met", at: value("s", 754) },
        }}
      />,
    );
    expect(screen.getByText("Reach an altitude of 70 km")).toBeTruthy();
    expect(visibleText()).toMatch(/T\+/);
    expect(screen.queryByText("expected to fail")).toBeNull();
  });

  it("shows an objective the prediction misses as a mark expected to fail", () => {
    render(
      <StepCard
        index={0}
        scored={scored}
        current={false}
        live={live}
        planning
        objective={{
          key: "1:1",
          optional: true,
          mark: "pending",
          title: "Enter orbit of Kerbin",
          result: { kind: "missed" },
        }}
      />,
    );
    expect(screen.getByText("Enter orbit of Kerbin")).toBeTruthy();
    expect(screen.getByText("expected to fail")).toBeTruthy();
    expect(screen.getByText("Optional objective")).toBeTruthy();
  });

  it("shows an objective the game already has complete or failed as the game has it, one objective to a card", () => {
    render(
      <>
        <StepCard
          index={0}
          scored={scored}
          current={false}
          live={live}
          planning
          objective={{
            key: "1:2",
            optional: false,
            mark: "reached",
            title: "Done one",
            result: { kind: "complete" },
          }}
        />
        <StepCard
          index={1}
          scored={scored}
          current={false}
          live={live}
          planning
          objective={{
            key: "1:3",
            optional: false,
            mark: "failed",
            title: "Lost one",
            result: { kind: "failed" },
          }}
        />
      </>,
    );
    expect(screen.getAllByText("Objective")).toHaveLength(2);
    expect(screen.getByText("reached")).toBeTruthy();
    expect(screen.getByText("failed")).toBeTruthy();
  });
});

const objective: PlanObjective = {
  key: "1:0",
  title: "Get to the Mun",
  group: "Reach the Mun",
  source: {
    kind: "contract",
    contract: { id: "1", title: "Reach the Mun", parameters: [] },
    objective: { title: "Get to the Mun", children: [] },
  },
  state: "incomplete",
  mark: "pending",
  optional: false,
  mapping: {
    condition: { kind: "body", body: "Mun" },
    step: { kind: "wait", inputs: { until: "sphere change" } },
  },
};

describe("Add step's Contract objectives group", () => {
  it("lists an objective by its contract and title, and adds the step it maps to", () => {
    const added: unknown[] = [];
    render(
      <AddStep
        kinds={[]}
        objectives={[
          {
            objective,
            step: { kind: "wait", inputs: { until: "sphere change" } },
            manual: false,
          },
        ]}
        onAdd={() => {}}
        onAddObjective={(o, step) => added.push([o.key, step.kind])}
      />,
    );
    expect(screen.getByText("Contract objectives")).toBeTruthy();
    fireEvent.click(
      screen.getByRole("button", { name: "+ Reach the Mun: Get to the Mun" }),
    );
    expect(added).toEqual([["1:0", "wait"]]);
  });

  it("lists a mission objective in its own group, by its mission and title", () => {
    const added: unknown[] = [];
    const mission: PlanObjective = {
      key: "mh:a",
      title: "Reach Altitude 5000",
      group: "Dawn of the Space Age",
      source: {
        kind: "mission",
        mission: "Dawn of the Space Age",
        node: "a",
        test: undefined,
      },
      state: "incomplete",
      mark: "pending",
      optional: false,
      mapping: undefined,
    };
    render(
      <AddStep
        kinds={[]}
        objectives={[
          {
            objective,
            step: { kind: "wait", inputs: { until: "sphere change" } },
            manual: false,
          },
          {
            objective: mission,
            step: { kind: "manual", inputs: { label: "Reach Altitude 5000" } },
            manual: true,
          },
        ]}
        onAdd={() => {}}
        onAddObjective={(o) => added.push(o.key)}
      />,
    );
    expect(screen.getByText("Contract objectives")).toBeTruthy();
    expect(screen.getByText("Mission objectives")).toBeTruthy();
    fireEvent.click(
      screen.getByRole("button", {
        name: /\+ Dawn of the Space Age: Reach Altitude 5000/,
      }),
    );
    expect(added).toEqual(["mh:a"]);
  });

  it("is absent with no objective to offer", () => {
    render(
      <AddStep
        kinds={[]}
        objectives={[]}
        onAdd={() => {}}
        onAddObjective={() => {}}
      />,
    );
    expect(screen.queryByText("Contract objectives")).toBeNull();
  });
});

describe("the editor's Add step with a contract active", () => {
  it("offers the active contract's predictable objectives and adds a step filled in from one", async () => {
    savePlan({
      id: "objectives-plan",
      name: "Objectives",
      reserve: 0.1,
      steps: [{ id: "s1", kind: "launch", inputs: { heading: 90 } }],
    });
    applyHere(EDITOR_CRAFT, "objectives-plan");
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
      emitAt(fixture, KERBIN);
    });
    await screen.findByRole("button", { name: "+ Launch" });
    act(() => {
      fixture.emit("career.status", {
        balances: null,
        facilities: null,
        contracts: {
          active: [
            {
              id: "7",
              title: "Fly high",
              agent: "Kerbin Space Program",
              state: "Active",
              parameters: [
                {
                  title: "Reach 70 km",
                  state: "Incomplete",
                  stateOrdinal: 0,
                  parameterType: "ReachAltitudeEnvelope",
                  requiredMinAltitude: 70_000,
                  requiredMaxAltitude: 100_000,
                },
                {
                  title: "Collect science",
                  state: "Incomplete",
                  stateOrdinal: 0,
                  optional: true,
                  parameterType: "CollectScience",
                },
              ],
            },
          ],
          offered: [],
          completedRecent: [],
          failedRecent: [],
        },
      });
      fixture.store.beginFrame();
    });
    const add = await screen.findByRole("button", {
      name: "+ Fly high: Reach 70 km",
    });
    const manual = screen.getByRole("button", {
      name: /^\+ Fly high: Collect science/,
    });
    expect(within(manual).getByText("Manual")).toBeTruthy();
    expect(within(manual).getByText("Optional")).toBeTruthy();
    expect(within(add).queryByText("Manual")).toBeNull();
    fireEvent.click(manual);
    await waitFor(() =>
      expect(visibleText()).toContain("ManualCollect science"),
    );
    const reopen = () =>
      fireEvent.click(screen.getByRole("button", { name: "Add step" }));
    reopen();
    fireEvent.click(
      screen.getByRole("button", { name: "+ Fly high: Reach 70 km" }),
    );
    await waitFor(() => expect(visibleText()).toContain("Wait70.0 km rising"));
    reopen();
    expect(
      screen.queryByRole("button", { name: "+ Fly high: Reach 70 km" }),
    ).toBeNull();
    expect(visibleText()).toContain("rising");
    await act(async () => {});
  });
});

describe("a step added for an objective", () => {
  const plan = {
    id: "p",
    name: "Plan",
    reserve: 0.1,
    steps: [{ id: "s1", kind: "launch", inputs: { heading: 90 } }],
  };
  const waitStep = { kind: "wait", inputs: { until: "sphere change" } };

  it("carries that one objective's key", () => {
    const next = addObjectiveStep(plan, objective, waitStep);
    expect(next.steps).toHaveLength(2);
    expect(next.steps[1]?.objective).toBe("1:0");
  });

  it("cannot be added a second time: no second step claims the objective", () => {
    const once = addObjectiveStep(plan, objective, waitStep);
    const twice = addObjectiveStep(once, objective, waitStep);
    expect(twice).toBe(once);
    expect(twice.steps.filter((s) => s.objective === "1:0")).toHaveLength(1);
  });

  it("is not added for a kind the plan does not know", () => {
    expect(
      addObjectiveStep(plan, objective, { kind: "nonesuch", inputs: {} }),
    ).toBe(plan);
  });
});
