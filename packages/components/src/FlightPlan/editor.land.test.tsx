import { act, fireEvent, render, screen } from "@ksp-gonogo/test-utils";
import { ModalProvider } from "@ksp-gonogo/ui-kit";
import { beforeEach, describe, expect, it } from "vitest";
import { setupStreamFixture } from "../test/setupStreamFixture";
import { landingBody } from "./editor";
import type { PlanStep } from "./plan";
import { resetPlanStoreCache, savePlan } from "./planStore";
import { applyHere, EDITOR_CRAFT, loadSave } from "./saveScene";
import { FlightPlanSection } from "./section";

const step = (
  id: string,
  kind: string,
  inputs: PlanStep["inputs"] = {},
): PlanStep => ({ id, kind, inputs });

describe("the body a new Land step comes down on", () => {
  it("is the body the last Transfer goes to", () => {
    expect(
      landingBody(
        [
          step("o", "reach-orbit", { body: "Kerbin" }),
          step("t1", "transfer", { to: "Mun" }),
          step("t2", "transfer", { to: "Minmus" }),
        ],
        "Kerbin",
      ),
    ).toBe("Minmus");
  });

  it("is the body of the last orbit when the plan has no Transfer", () => {
    expect(
      landingBody([step("o", "reach-orbit", { body: "Mun" })], "Kerbin"),
    ).toBe("Mun");
  });

  it("is the launch body when the plan names no other", () => {
    expect(landingBody([step("l", "launch")], "Kerbin")).toBe("Kerbin");
    expect(landingBody([], undefined)).toBeUndefined();
  });
});

const storedLand = () => {
  const plans: {
    id: string;
    steps: { kind: string; inputs: { on?: unknown }; needsDv?: unknown }[];
  }[] = JSON.parse(localStorage.getItem("gonogo.flightPlans") ?? "[]");
  return plans
    .find((p) => p.id === "landing")
    ?.steps.find((s) => s.kind === "land");
};

const addLand = async (steps: PlanStep[]) => {
  savePlan({ id: "landing", name: "Landing", reserve: 0.1, steps });
  applyHere(EDITOR_CRAFT, "landing");
  const fixture = setupStreamFixture({ pinnedUt: 0, suspendFrames: true });
  render(
    <fixture.Provider>
      <ModalProvider>
        <FlightPlanSection />
      </ModalProvider>
    </fixture.Provider>,
  );
  act(() => loadSave(fixture.emit));
  act(() => fixture.emit("spaceCenter.scene", { scene: "Editor" }));
  act(() => fixture.emit("editor.launch", { bodyName: "Kerbin" } as never));
  fireEvent.click(await screen.findByRole("button", { name: "+ Land" }));
  await act(async () => {});
  return storedLand();
};

describe("Add step's Land in the editor", () => {
  beforeEach(() => {
    localStorage.clear();
    resetPlanStoreCache();
  });

  it("lands where the plan's last Transfer goes, with that body's Δv", async () => {
    const land = await addLand([
      step("o", "reach-orbit", { body: "Kerbin" }),
      step("t", "transfer", { to: "Minmus" }),
    ]);
    expect(land?.inputs.on).toBe("Minmus");
    expect(land?.needsDv).toBeDefined();
  });

  it("lands on the launch body when the plan names none", async () => {
    const land = await addLand([step("l", "launch")]);
    expect(land?.inputs.on).toBe("Kerbin");
  });

  it("carries no Δv need for a body the table has no figure for", async () => {
    const land = await addLand([step("t", "transfer", { to: "Duna" })]);
    expect(land?.inputs.on).toBe("Duna");
    expect(land?.needsDv).toBeUndefined();
  });
});
