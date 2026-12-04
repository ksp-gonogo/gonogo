import { value } from "@ksp-gonogo/sitrep-sdk";
import { act, fireEvent, render, screen, within } from "@ksp-gonogo/test-utils";
import { ModalProvider } from "@ksp-gonogo/ui-kit";
import { describe, expect, it } from "vitest";
import { emitAt, KERBIN } from "../test/bodyEmits";
import { setupStreamFixture } from "../test/setupStreamFixture";
import type { FlightPlan } from "./plan";
import { savePlan } from "./planStore";
import { applyHere, EDITOR_CRAFT, loadSave } from "./saveScene";
import { FlightPlanSection } from "./section";

const planNamed = (id: string, name: string): FlightPlan => ({
  id,
  name,
  reserve: 0.1,
  steps: [{ id: "s1", kind: "launch", inputs: { heading: value("°", 90) } }],
});

describe("the Apply plan sheet", () => {
  it("lists the saved plans as buttons a keyboard reaches, the chosen one pressed", async () => {
    savePlan(planNamed("orbit", "Orbit"));
    savePlan(planNamed("hop", "Hop"));
    applyHere(EDITOR_CRAFT, "orbit");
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

    fireEvent.click(await screen.findByRole("button", { name: "Apply plan" }));
    const dialog = await screen.findByRole("dialog");
    const orbit = within(dialog).getByRole("button", { name: "Orbit" });
    const hop = within(dialog).getByRole("button", { name: "Hop" });
    expect(orbit).toHaveAttribute("aria-pressed", "true");
    expect(hop).toHaveAttribute("aria-pressed", "false");

    fireEvent.click(hop);
    expect(hop).toHaveAttribute("aria-pressed", "true");
    expect(orbit).toHaveAttribute("aria-pressed", "false");
    await act(async () => {});
  });
});
