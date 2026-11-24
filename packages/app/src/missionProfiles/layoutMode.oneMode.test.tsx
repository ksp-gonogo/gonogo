import "@ksp-gonogo/core";
import { fireEvent, screen } from "@ksp-gonogo/sitrep-sdk/testing";
import { expectNoA11yViolations } from "@ksp-gonogo/ui-kit/testing";
import { describe, expect, it } from "vitest";
import { renderLayoutsWindow } from "./layoutModeHarness";

describe("a layout's mode setting, while one mode offers itself to layouts", () => {
  it("is a switch named for that mode, which sets and clears it on the layout", async () => {
    const { container, entersMode } = renderLayoutsWindow();
    const toggle = screen.getByRole("checkbox", { name: "Enter Planning" });
    fireEvent.click(toggle);
    expect(entersMode()).toBe("planning");
    fireEvent.click(toggle);
    expect(entersMode()).toBeUndefined();
    expect(screen.queryByRole("combobox", { name: "Enter mode" })).toBeNull();
    await expectNoA11yViolations(container);
  });
});
