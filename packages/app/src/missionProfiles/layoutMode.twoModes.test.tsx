import "@ksp-gonogo/core";
import { registerMode } from "@ksp-gonogo/sitrep-sdk";
import { fireEvent, screen } from "@ksp-gonogo/sitrep-sdk/testing";
import { expectNoA11yViolations } from "@ksp-gonogo/ui-kit/testing";
import { describe, expect, it } from "vitest";
import { renderLayoutsWindow } from "./layoutModeHarness";

declare module "@ksp-gonogo/sitrep-sdk" {
  interface ModeRegistry {
    /** A stand-in second mode that offers itself to layouts. */
    rehearsal: true;
  }
}

/* A second mode offering itself to layouts exists only here, to show the setting's shape for more than one. */
registerMode({
  id: "rehearsal",
  name: "Rehearsal",
  useActive: () => false,
  screenEntry: {
    answers: "nothing",
    modelled: false,
    scenes: ["Flight"],
    layout: true,
  },
});

describe("a layout's mode setting, while two modes offer themselves to layouts", () => {
  it("is one choice of which mode, or none", async () => {
    const { container, entersMode } = renderLayoutsWindow();
    expect(
      screen.queryByRole("checkbox", { name: "Enter Planning" }),
    ).toBeNull();
    const choice = screen.getByRole("combobox", { name: "Enter mode" });
    expect(
      [...choice.querySelectorAll("option")].map((o) => o.textContent),
    ).toEqual(["None", "Planning", "Rehearsal"]);
    fireEvent.change(choice, { target: { value: "rehearsal" } });
    expect(entersMode()).toBe("rehearsal");
    fireEvent.change(choice, { target: { value: "" } });
    expect(entersMode()).toBeUndefined();
    await expectNoA11yViolations(container);
  });
});
