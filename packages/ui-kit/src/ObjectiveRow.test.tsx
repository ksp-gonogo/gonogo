import { render, screen } from "@ksp-gonogo/sitrep-sdk/testing";
import { expectNoA11yViolations } from "@ksp-gonogo/ui-kit/testing";
import { describe, expect, it } from "vitest";
import { ObjectiveRow } from "./ObjectiveRow";

describe("an objective row", () => {
  it("words its state for a screen reader beside the mark", async () => {
    const { container } = render(
      <ul>
        <ObjectiveRow state="reached" title="Leave the pad" />
      </ul>,
    );
    expect(screen.getByText("reached")).toBeTruthy();
    await expectNoA11yViolations(container);
  });

  it("words an open objective expected to fail as such, and leaves a settled one alone", () => {
    render(
      <>
        <ObjectiveRow as="div" state="pending" expectedToFail title="Open" />
        <ObjectiveRow as="div" state="failed" expectedToFail title="Lost" />
      </>,
    );
    expect(screen.getByText("expected to fail")).toBeTruthy();
    expect(screen.getByText("failed")).toBeTruthy();
  });

  it("puts a lead before the mark and a trailing value after the title", () => {
    render(
      <ObjectiveRow
        as="div"
        state="pending"
        title="Reach orbit"
        lead={<b>LEAD</b>}
        trailing={<i>VALUE</i>}
      />,
    );
    const text = document.body.textContent ?? "";
    expect(text.indexOf("LEAD")).toBeLessThan(text.indexOf("Reach orbit"));
    expect(text.indexOf("Reach orbit")).toBeLessThan(text.indexOf("VALUE"));
  });
});
