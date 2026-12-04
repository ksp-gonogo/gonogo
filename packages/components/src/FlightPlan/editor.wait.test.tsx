import { act, fireEvent, render, screen, within } from "@ksp-gonogo/test-utils";
import { ModalProvider } from "@ksp-gonogo/ui-kit";
import { describe, expect, it } from "vitest";
import { setupStreamFixture } from "../test/setupStreamFixture";
import { savePlan } from "./planStore";
import { applyHere, EDITOR_CRAFT, loadSave } from "./saveScene";
import { FlightPlanSection } from "./section";

const storedInputs = () => {
  const plans: { id: string; steps: { inputs: unknown }[] }[] = JSON.parse(
    localStorage.getItem("gonogo.flightPlans") ?? "[]",
  );
  return plans.find((p) => p.id === "waits")?.steps[0]?.inputs;
};

describe("a Wait step's editor", () => {
  it("shows only the inputs its Until reads, and keeps only those when it changes", async () => {
    savePlan({
      id: "waits",
      name: "Waits",
      reserve: 0.1,
      steps: [
        {
          id: "w1",
          kind: "wait",
          inputs: { until: "time elapsed", duration: 600 as never },
        },
      ],
    });
    applyHere(EDITOR_CRAFT, "waits");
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
    fireEvent.click(await screen.findByRole("button", { name: "Wait" }));
    const dialog = await screen.findByRole("dialog", { name: "Wait" });

    expect(within(dialog).queryByText("Altitude")).toBeNull();
    fireEvent.change(within(dialog).getByRole("combobox", { name: "Until" }), {
      target: { value: "altitude" },
    });
    expect(within(dialog).getByText("Altitude")).toBeTruthy();
    expect(
      within(dialog).getByRole("combobox", { name: "Crossing" }),
    ).toBeTruthy();
    fireEvent.click(within(dialog).getByRole("button", { name: "Save" }));

    expect(Object.keys(storedInputs() ?? {}).sort()).toEqual([
      "altitude",
      "direction",
      "until",
    ]);
    expect(storedInputs()).toMatchObject({
      until: "altitude",
      direction: "either",
    });
    await act(async () => {});
  });
});
