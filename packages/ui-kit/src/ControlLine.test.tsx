import { render, screen } from "@ksp-gonogo/sitrep-sdk/testing";
import { expectNoA11yViolations } from "@ksp-gonogo/ui-kit/testing";
import { describe, expect, it } from "vitest";
import { ControlLine, ControlLineGroup } from "./ControlLine";

describe("ControlLine", () => {
  it("puts each name and each control in its own cell, so the group's columns line them up", async () => {
    const { container } = render(
      <ControlLineGroup>
        <ControlLine label="SAS">
          <button type="button">SAS on</button>
        </ControlLine>
        <ControlLine label="Precision">
          <button type="button">Precision on</button>
        </ControlLine>
        <p>Vessel not controllable.</p>
      </ControlLineGroup>,
    );
    const lines = container.querySelectorAll("[data-control-line]");
    expect(lines).toHaveLength(2);
    for (const line of lines) expect(line.children).toHaveLength(2);
    expect(lines[0]?.children[0]?.textContent).toBe("SAS");
    expect(
      lines[1]?.children[1]?.contains(
        screen.getByRole("button", { name: "Precision on" }),
      ),
    ).toBe(true);
    expect(screen.getByText("Vessel not controllable.")).toBeTruthy();
    await expectNoA11yViolations(container);
  });
});
