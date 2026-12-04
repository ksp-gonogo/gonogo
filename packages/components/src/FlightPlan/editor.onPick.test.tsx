import { CORE_UPLINK_CLIENT } from "@ksp-gonogo/core";
import type { PlanStepValue } from "@ksp-gonogo/sitrep-sdk";
import { act, fireEvent, render, screen, within } from "@ksp-gonogo/test-utils";
import { ModalProvider } from "@ksp-gonogo/ui-kit";
import { describe, expect, it, vi } from "vitest";
import { setupStreamFixture } from "../test/setupStreamFixture";
import { savePlan } from "./planStore";
import { applyHere, EDITOR_CRAFT, loadSave } from "./saveScene";
import { FlightPlanSection } from "./section";

/* What the Uplink's reading says each CPU carries, which the test changes as the game would. */
const carried = new Map<string, readonly string[]>([["flight", ["boot.ks"]]]);
const picks = vi.fn();

CORE_UPLINK_CLIENT.registerContribution({
  id: "test-pick-reply",
  contributes: "flight-plan.steps",
  compute: () => [
    {
      id: "demo.picked",
      name: "Demo picked",
      inputs: {
        cpu: { label: "CPU", default: "", options: ["flight", "lander"] },
        file: {
          label: "File",
          default: "",
          options: ["boot.ks", "launch.ks"],
          onPick: (value, inputs, actions) => {
            picks(value, inputs);
            const cpu = String(inputs.cpu ?? "");
            if (carried.get(cpu)?.includes(value) !== false) return;
            actions.openDialog(
              (close) => (
                <button
                  type="button"
                  onClick={() => {
                    carried.set(cpu, [...(carried.get(cpu) ?? []), value]);
                    close();
                  }}
                >
                  Copy
                </button>
              ),
              { title: `Copy ${value}?` },
            );
          },
          faultFor: (inputs: Readonly<Record<string, PlanStepValue>>) => {
            const files = carried.get(String(inputs.cpu ?? ""));
            const file = String(inputs.file ?? "");
            return files && file && !files.includes(file)
              ? "Not carried"
              : undefined;
          },
        },
      },
    },
  ],
});

function show(file: string) {
  savePlan({
    id: "picked",
    name: "Picked",
    reserve: 0.1,
    steps: [{ id: "s1", kind: "demo.picked", inputs: { cpu: "flight", file } }],
  });
  applyHere(EDITOR_CRAFT, "picked");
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
}

async function openStep() {
  fireEvent.click(await screen.findByRole("button", { name: "Demo picked" }));
  return screen.findByRole("dialog", { name: "Demo picked" });
}

describe("a step input that answers the operator's pick", () => {
  it("hears the pick with the step's inputs and may open a dialog, and the fault beside the input follows it", async () => {
    carried.set("flight", ["boot.ks"]);
    picks.mockClear();
    show("boot.ks");
    const dialog = await openStep();
    const file = within(dialog).getByRole("combobox", { name: "File" });
    expect(file).not.toHaveAccessibleDescription();

    fireEvent.change(file, { target: { value: "launch.ks" } });

    expect(picks).toHaveBeenCalledWith("launch.ks", {
      cpu: "flight",
      file: "launch.ks",
    });
    expect(file).toHaveAccessibleDescription("Not carried");
    const ask = await screen.findByRole("dialog", { name: "Copy launch.ks?" });

    fireEvent.click(within(ask).getByRole("button", { name: "Copy" }));

    expect(
      screen.queryByRole("dialog", { name: "Copy launch.ks?" }),
    ).toBeNull();
    expect(file).not.toHaveAccessibleDescription();
    await act(async () => {});
  });

  it("keeps the fault when the dialog is closed without the change, and still saves the step", async () => {
    carried.set("flight", ["boot.ks"]);
    show("boot.ks");
    const dialog = await openStep();
    const file = within(dialog).getByRole("combobox", { name: "File" });

    fireEvent.change(file, { target: { value: "launch.ks" } });
    const ask = await screen.findByRole("dialog", { name: "Copy launch.ks?" });
    fireEvent.click(within(ask).getByRole("button", { name: "Close" }));

    expect(
      screen.queryByRole("dialog", { name: "Copy launch.ks?" }),
    ).toBeNull();
    expect(file).toHaveAccessibleDescription("Not carried");
    expect(
      within(dialog).getByRole("button", { name: "Save" }),
    ).not.toHaveAttribute("aria-disabled", "true");
    await act(async () => {});
  });

  it("shows no fault while what it reads is not known", async () => {
    carried.delete("lander");
    show("launch.ks");
    const dialog = await openStep();
    fireEvent.change(within(dialog).getByRole("combobox", { name: "CPU" }), {
      target: { value: "lander" },
    });

    expect(
      within(dialog).getByRole("combobox", { name: "File" }),
    ).not.toHaveAccessibleDescription();
    await act(async () => {});
  });
});
