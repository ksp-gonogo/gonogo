import { defineUplinkClient } from "@ksp-gonogo/core";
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
import { describe, expect, it } from "vitest";
import { emitAt, KERBIN } from "../test/bodyEmits";
import { setupStreamFixture } from "../test/setupStreamFixture";
import type { FlightPlan } from "./plan";
import { savePlan } from "./planStore";
import { applyHere, EDITOR_CRAFT, loadSave } from "./saveScene";
import { FlightPlanSection } from "./section";

const plan: FlightPlan = {
  id: "orbit",
  name: "Orbit",
  reserve: 0.1,
  steps: [
    {
      id: "s1",
      kind: "launch",
      inputs: { heading: value("°", 90) },
    },
  ],
};

function emitCraft(fixture: ReturnType<typeof setupStreamFixture>) {
  emitAt(fixture, KERBIN);
  fixture.emit("dv.summary", {
    stageCount: 3,
    totalDvVac: 5_030,
    totalDvAsl: 5_030,
    totalDvActual: 5_030,
  });
}

describe("a step pinned to the head of the plan by an Uplink", () => {
  const pinnedUplink = defineUplinkClient({
    id: "pin-test",
    version: "0.0.0-dev",
    name: "Pin Test",
    description: "A test Uplink.",
  });
  pinnedUplink.registerContribution({
    id: "pin-test-kind",
    contributes: "flight-plan.steps",
    compute: () => [
      {
        id: "pin-test.boot",
        name: "Boot files",
        group: "Pin test",
        pinned: true,
        inputs: { cpu: { label: "CPU", default: "" } },
        target: (inputs) => `${inputs.cpu} · boot.ks`,
      },
    ],
  });
  pinnedUplink.registerContribution({
    id: "pin-test-step",
    contributes: "flight-plan.pinned-steps",
    compute: () => [
      {
        id: "pin-test.boot.1",
        kind: "pin-test.boot",
        inputs: { cpu: "flight" },
        reason: "Remove it where it was set",
      },
    ],
  });

  it("heads the plan, is not offered under Add step, cannot be removed and is never saved", async () => {
    savePlan(plan);
    applyHere(EDITOR_CRAFT, plan.id);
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
      emitCraft(fixture);
    });
    const name = await screen.findByRole("button", { name: "Boot files" });
    expect(visibleText()).toMatch(/1\s*Boot files\s*flight · boot\.ks/);
    expect(screen.queryByRole("button", { name: "+ Boot files" })).toBeNull();

    fireEvent.click(name);
    const dialog = await screen.findByRole("dialog");
    expect(
      within(dialog).getByRole("button", { name: "Remove step" }),
    ).toHaveAttribute("aria-disabled", "true");
    expect(within(dialog).queryByRole("button", { name: "Save" })).toBeNull();
    fireEvent.click(within(dialog).getByRole("button", { name: "Close" }));
    /* A pinned step's card carries no tag of its group. */
    expect(screen.queryByText("Pin test", { selector: "span" })).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "+ Land" }));
    await waitFor(() =>
      expect(screen.getAllByRole("button", { name: "Land" }).length).toBe(1),
    );
    expect(localStorage.getItem("gonogo.flightPlans")).not.toContain(
      "pin-test",
    );
    await act(async () => {});
  });

  it("is listed at the head of the Save and Apply sheets, with no tag of its group, and never saved", async () => {
    savePlan(plan);
    applyHere(EDITOR_CRAFT, plan.id);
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
      emitCraft(fixture);
    });
    await screen.findByRole("button", { name: "Boot files" });

    for (const [open, confirm] of [
      ["Save plan", "Save"],
      ["Apply plan", "Apply"],
    ] as const) {
      fireEvent.click(screen.getByRole("button", { name: open }));
      const dialog = await screen.findByRole("dialog");
      const text = visibleText(dialog);
      expect(text).toMatch(/1\s*Boot files\s*flight · boot\.ks/);
      expect(text).not.toContain("Pin test");
      expect(text).toMatch(/2\s*Launch/);
      fireEvent.click(within(dialog).getByRole("button", { name: confirm }));
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    }
    expect(localStorage.getItem("gonogo.flightPlans")).not.toContain(
      "pin-test",
    );
    await act(async () => {});
  });
});
