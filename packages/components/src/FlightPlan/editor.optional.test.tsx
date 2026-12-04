import { CORE_UPLINK_CLIENT } from "@ksp-gonogo/core";
import { act, fireEvent, render, screen, within } from "@ksp-gonogo/test-utils";
import { ModalProvider, NULL_DISPLAY } from "@ksp-gonogo/ui-kit";
import { describe, expect, it } from "vitest";
import { setupStreamFixture } from "../test/setupStreamFixture";
import { savePlan } from "./planStore";
import { applyHere, EDITOR_CRAFT, loadSave } from "./saveScene";
import { FlightPlanSection } from "./section";

CORE_UPLINK_CLIENT.registerContribution({
  id: "test-optional-pick",
  contributes: "flight-plan.steps",
  compute: () => [
    {
      id: "demo.pick",
      name: "Demo pick",
      inputs: {
        mode: {
          label: "Mode",
          default: "",
          optional: true,
          options: ["Fast", "Slow"],
        },
      },
    },
  ],
});

const storedInputs = () => {
  const plans: { id: string; steps: { inputs: unknown }[] }[] = JSON.parse(
    localStorage.getItem("gonogo.flightPlans") ?? "[]",
  );
  return plans.find((p) => p.id === "optional")?.steps[0]?.inputs;
};

describe("a step input the operator may leave empty, picked from names", () => {
  it("shows no name until one is picked, and can be emptied again", async () => {
    savePlan({
      id: "optional",
      name: "Optional",
      reserve: 0.1,
      steps: [{ id: "p1", kind: "demo.pick", inputs: {} }],
    });
    applyHere(EDITOR_CRAFT, "optional");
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
    const open = async () => {
      fireEvent.click(await screen.findByRole("button", { name: "Demo pick" }));
      return screen.findByRole("dialog", { name: "Demo pick" });
    };
    const pickAndSave = (dialog: HTMLElement, name: string) => {
      fireEvent.change(within(dialog).getByRole("combobox", { name: "Mode" }), {
        target: { value: name },
      });
      fireEvent.click(within(dialog).getByRole("button", { name: "Save" }));
    };

    const dialog = await open();
    const select = within(dialog).getByRole("combobox", {
      name: "Mode",
    }) as HTMLSelectElement;
    expect(select.value).toBe("");
    expect(select.selectedOptions[0]?.textContent).toBe(NULL_DISPLAY);

    pickAndSave(dialog, "Slow");
    expect(storedInputs()).toEqual({ mode: "Slow" });

    pickAndSave(await open(), "");
    expect(storedInputs()).toEqual({});
    await act(async () => {});
  });
});
