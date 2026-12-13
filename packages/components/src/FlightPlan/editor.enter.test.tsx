import { act, fireEvent, render, screen, within } from "@ksp-gonogo/test-utils";
import { ModalProvider } from "@ksp-gonogo/ui-kit";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { setupStreamFixture } from "../test/setupStreamFixture";
import { savePlan } from "./planStore";
import { applyHere, EDITOR_CRAFT, loadSave } from "./saveScene";
import { FlightPlanSection } from "./section";

const storedInputs = () => {
  const plans: { id: string; steps: { inputs: unknown }[] }[] = JSON.parse(
    localStorage.getItem("gonogo.flightPlans") ?? "[]",
  );
  return plans.find((p) => p.id === "enter")?.steps[0]?.inputs;
};

async function openManualStep() {
  savePlan({
    id: "enter",
    name: "Enter",
    reserve: 0.1,
    steps: [{ id: "m1", kind: "manual", inputs: { label: "Deploy" } }],
  });
  applyHere(EDITOR_CRAFT, "enter");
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
  fireEvent.click(await screen.findByRole("button", { name: "Manual" }));
  return screen.findByRole("dialog", { name: "Manual" });
}

describe("Enter in a step dialog", () => {
  it("saves what is in the field and closes, as Save does", async () => {
    const user = userEvent.setup();
    const dialog = await openManualStep();
    const label = within(dialog).getByRole("textbox", { name: "Label" });

    await user.clear(label);
    await user.type(label, "Stage the fairing{Enter}");

    expect(storedInputs()).toMatchObject({ label: "Stage the fairing" });
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("saves nothing while Save is refused", async () => {
    const user = userEvent.setup();
    const dialog = await openManualStep();
    const label = within(dialog).getByRole("textbox", { name: "Label" });

    await user.clear(label);
    await user.type(label, "{Enter}");

    expect(storedInputs()).toMatchObject({ label: "Deploy" });
    expect(screen.getByRole("dialog", { name: "Manual" })).toBeTruthy();
  });
});
