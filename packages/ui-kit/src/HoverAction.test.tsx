import { render, screen } from "@ksp-gonogo/sitrep-sdk/testing";
import { expectNoA11yViolations } from "@ksp-gonogo/ui-kit/testing";
import { describe, expect, it } from "vitest";
import { HoverAction } from "./HoverAction";

describe("HoverAction", () => {
  it("draws the row's content and its action, the action first", async () => {
    const { container } = render(
      <HoverAction action={<button type="button">Remove</button>}>
        <span>Card</span>
      </HoverAction>,
    );
    const button = screen.getByRole("button", { name: "Remove" });
    const card = screen.getByText("Card");
    expect(
      button.compareDocumentPosition(card) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    await expectNoA11yViolations(container);
  });

  it("passes other attributes to the row", () => {
    render(
      <HoverAction action={null} data-testid="row">
        x
      </HoverAction>,
    );
    expect(screen.getByTestId("row")).toBeTruthy();
  });
});
