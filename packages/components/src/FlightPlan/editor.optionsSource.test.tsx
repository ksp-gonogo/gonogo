import { CORE_UPLINK_CLIENT } from "@ksp-gonogo/core";
import type { PlanStepOptionSource } from "@ksp-gonogo/sitrep-sdk";
import { act, fireEvent, render, screen, within } from "@ksp-gonogo/test-utils";
import { ModalProvider } from "@ksp-gonogo/ui-kit";
import { describe, expect, it } from "vitest";
import { setupStreamFixture } from "../test/setupStreamFixture";
import { savePlan } from "./planStore";
import { applyHere, EDITOR_CRAFT, loadSave } from "./saveScene";
import { FlightPlanSection } from "./section";

/** A source the test sets, as an Uplink's own reading of the game would change. */
function testSource() {
  let names: readonly string[] | undefined;
  const listeners = new Set<() => void>();
  const source: PlanStepOptionSource = {
    read: () => names,
    subscribe: (onChange) => {
      listeners.add(onChange);
      return () => listeners.delete(onChange);
    },
  };
  return {
    source,
    set(next: readonly string[] | undefined) {
      names = next;
      for (const l of listeners) l();
    },
  };
}

const cpus = testSource();

CORE_UPLINK_CLIENT.registerContribution({
  id: "test-sourced-pick",
  contributes: "flight-plan.steps",
  compute: () => [
    {
      id: "demo.sourced",
      name: "Demo sourced",
      inputs: {
        cpu: { label: "CPU", default: "", optionsSource: cpus.source },
      },
    },
  ],
});

const storedInputs = () => {
  const plans: { id: string; steps: { inputs: unknown }[] }[] = JSON.parse(
    localStorage.getItem("gonogo.flightPlans") ?? "[]",
  );
  return plans.find((p) => p.id === "sourced")?.steps[0]?.inputs;
};

function show(cpu: string) {
  savePlan({
    id: "sourced",
    name: "Sourced",
    reserve: 0.1,
    steps: [{ id: "s1", kind: "demo.sourced", inputs: { cpu } }],
  });
  applyHere(EDITOR_CRAFT, "sourced");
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
  fireEvent.click(await screen.findByRole("button", { name: "Demo sourced" }));
  return screen.findByRole("dialog", { name: "Demo sourced" });
}

describe("a step input whose names an Uplink reads itself", () => {
  it("is picked from the names, keeps a name no longer offered on show and will not save it", async () => {
    cpus.set(["flight", "lander"]);
    show("gone");
    const dialog = await openStep();

    const select = within(dialog).getByRole("combobox", {
      name: "CPU",
    }) as HTMLSelectElement;
    expect(select.value).toBe("gone");
    expect([...select.options].map((o) => o.value)).toEqual([
      "gone",
      "flight",
      "lander",
    ]);
    const save = within(dialog).getByRole("button", { name: "Save" });
    expect(save).toHaveAttribute("aria-disabled", "true");
    expect(save).toHaveAccessibleDescription(
      'CPU "gone" is not one of its choices',
    );

    fireEvent.change(select, { target: { value: "lander" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Save" }));
    expect(storedInputs()).toEqual({ cpu: "lander" });
    await act(async () => {});
  });

  it("asks for a value, rather than calling an empty one not a choice, while nothing is picked", async () => {
    cpus.set(["flight"]);
    show("");
    const dialog = await openStep();

    const save = within(dialog).getByRole("button", { name: "Save" });
    expect(save).toHaveAttribute("aria-disabled", "true");
    expect(save).toHaveAccessibleDescription("Every input needs a value");
    await act(async () => {});
  });

  it("offers a name the source gains while the step is open", async () => {
    cpus.set(["flight"]);
    show("flight");
    const dialog = await openStep();

    act(() => cpus.set(["flight", "probe"]));

    const select = within(dialog).getByRole("combobox", {
      name: "CPU",
    }) as HTMLSelectElement;
    expect([...select.options].map((o) => o.value)).toEqual([
      "flight",
      "probe",
    ]);
    await act(async () => {});
  });

  it("takes any name while the source has none to offer", async () => {
    cpus.set(undefined);
    show("flight");
    const dialog = await openStep();

    const field = within(dialog).getByRole("textbox", { name: "CPU" });
    fireEvent.change(field, { target: { value: "anything" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Save" }));
    expect(storedInputs()).toEqual({ cpu: "anything" });
    await act(async () => {});
  });

  it("takes any name while the source is known to offer no names", async () => {
    cpus.set([]);
    show("flight");
    const dialog = await openStep();

    const field = within(dialog).getByRole("textbox", { name: "CPU" });
    fireEvent.change(field, { target: { value: "anything" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Save" }));
    expect(storedInputs()).toEqual({ cpu: "anything" });
    await act(async () => {});
  });
});
