import {
  applyPlan,
  applyPlanUnsent,
  craftId,
  type FlightPlan,
  resetPlanStoreCache,
  savePlan,
  sendPlan,
} from "@ksp-gonogo/components";
import {
  act,
  render,
  screen,
  setupStreamFixture,
} from "@ksp-gonogo/sitrep-sdk/testing";
import { beforeEach, describe, expect, it } from "vitest";
import { PlanFlightButton } from "./PlanFlightButton";

const CRAFT = { save: "Apollo", craft: craftId("VAB", "Hopper") };
const PLAN: FlightPlan = { id: "p1", name: "Mun", reserve: 0.1, steps: [] };
const APPLIED = "A Flight Plan is applied to this craft";

async function inEditor() {
  const fixture = setupStreamFixture({ pinnedUt: 10 });
  render(
    <fixture.Provider>
      <PlanFlightButton />
    </fixture.Provider>,
  );
  await act(async () => {
    fixture.emit("spaceCenter.scene", { scene: "Editor" });
    fixture.emit("editor.craft", {
      revision: 1,
      facility: 1,
      name: "Hopper",
      mass: 10,
      dryMass: 8,
      centreOfMass: null,
      dvReady: true,
      dvBody: "Kerbin",
      dvAltitude: 0,
      stages: [],
      deltaV: null,
      actionGroups: [],
      customGroups: [],
    });
    fixture.emit("ksp.saves", {
      save: "Apollo",
      quicksave: null,
      previousQuicksave: null,
    });
  });
  await screen.findByRole("button");
}

describe("PlanFlightButton: the applied mark", () => {
  beforeEach(() => {
    localStorage.clear();
    resetPlanStoreCache();
  });

  it("marks the button while a plan is applied to the craft", async () => {
    savePlan({ ...PLAN, save: "Apollo" });
    applyPlan(CRAFT, PLAN.id);

    await inEditor();

    expect(screen.getByText(APPLIED, { exact: false })).toBeTruthy();
  });

  it("carries no mark for a plan opened on the craft and not sent to it, and marks it once sent", async () => {
    savePlan({ ...PLAN, save: "Apollo" });
    applyPlanUnsent(CRAFT, PLAN.id);

    await inEditor();

    expect(screen.queryByText(APPLIED, { exact: false })).toBeNull();

    act(() => sendPlan(CRAFT));

    expect(screen.getByText(APPLIED, { exact: false })).toBeTruthy();
  });

  it("carries no mark where the applied plan is not among the saved ones", async () => {
    applyPlan(CRAFT, "gone");

    await inEditor();

    expect(screen.queryByText(APPLIED, { exact: false })).toBeNull();
    expect(
      screen.queryByRole("button", { name: new RegExp(APPLIED) }),
    ).toBeNull();
  });
});
