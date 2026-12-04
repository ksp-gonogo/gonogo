import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@ksp-gonogo/test-utils";
import { ModalProvider } from "@ksp-gonogo/ui-kit";
import { beforeEach, describe, expect, it } from "vitest";
import { emitAt, KERBIN } from "../test/bodyEmits";
import { setupStreamFixture } from "../test/setupStreamFixture";
import {
  applyPlan,
  carryEditorPlan,
  EDITOR,
  readFlightPlanSet,
  resetPlanStoreCache,
  setRemoteFlightPlans,
} from "./planStore";
import { loadSave } from "./saveScene";
import { FlightPlanSection } from "./section";

const editorCraft = (name: string, revision: number) => ({
  revision,
  facility: 1,
  name,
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

function inEditor() {
  const fixture = setupStreamFixture({ pinnedUt: 0, suspendFrames: true });
  render(
    <fixture.Provider>
      <ModalProvider>
        <FlightPlanSection />
      </ModalProvider>
    </fixture.Provider>,
  );
  act(() => loadSave(fixture.emit));
  const load = (name: string, revision: number) =>
    act(() => {
      fixture.emit("spaceCenter.scene", { scene: "Editor" });
      emitAt(fixture, KERBIN);
      fixture.emit("dv.summary", {
        stageCount: 1,
        totalDvVac: 3_000,
        totalDvAsl: 3_000,
        totalDvActual: 3_000,
      });
      fixture.emit("editor.craft", editorCraft(name, revision));
    });
  return { load };
}

describe("a plan applied in the editor", () => {
  beforeEach(() => {
    localStorage.clear();
    resetPlanStoreCache();
    setRemoteFlightPlans(undefined);
  });

  it("belongs to the craft it was applied to, so another craft loaded in the editor neither shows nor edits it", async () => {
    const { load } = inEditor();
    load("Stock hop", 1);
    fireEvent.click(await screen.findByRole("button", { name: "New plan" }));
    expect(await screen.findByRole("button", { name: "+ Wait" })).toBeTruthy();
    const plan = readFlightPlanSet().plans[0];
    load("Mun lander", 2);
    expect(await screen.findByText("No plan applied")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "+ Wait" })).toBeNull();
    load("Stock hop", 3);
    fireEvent.click(await screen.findByRole("button", { name: "+ Wait" }));
    await waitFor(() =>
      expect(
        readFlightPlanSet().plans.find((p) => p.id === plan.id)?.steps,
      ).toHaveLength(plan.steps.length + 1),
    );
    await act(async () => {});
  });

  it.each([
    ["the plan's own craft was the last in the editor", "Stock hop"],
    ["another craft was loaded in the editor since", "Mun lander"],
  ])("passes at launch only to a vessel of its own craft's name, where %s", async (_when, last) => {
    const { load } = inEditor();
    load("Stock hop", 1);
    act(() =>
      applyPlan({ save: "Apollo", craft: EDITOR, name: "Stock hop" }, "p", 0),
    );
    load(last, 2);
    const launch = { save: "Apollo", onPad: true, launchUt: undefined };
    const carried = (vesselId: string, name: string) => {
      let passed: boolean | undefined;
      act(() => {
        passed = carryEditorPlan({ ...launch, vesselId, name });
      });
      return passed;
    };
    expect(carried("v1", "Stock hop Two")).toBe(false);
    expect(carried("v2", "Stock hop")).toBe(true);
    await act(async () => {});
  });
});
