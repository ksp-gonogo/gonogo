import { render, screen } from "@ksp-gonogo/sitrep-sdk/testing";
import { expectNoA11yViolations } from "@ksp-gonogo/ui-kit/testing";
import { describe, expect, it } from "vitest";
import { HoverAction, NoHoverOnly } from "./HoverAction";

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

  it("stands what rests there in the action's place, to give way when the action is drawn", () => {
    render(
      <HoverAction
        action={<button type="button">Remove</button>}
        resting={<span>3</span>}
      >
        <span>Card</span>
      </HoverAction>,
    );
    const button = screen.getByRole("button", { name: "Remove" });
    const number = screen.getByText("3");
    const control = button.parentElement as HTMLElement;
    const rest = number.parentElement as HTMLElement;
    expect(rest.parentElement).toBe(control.parentElement);
    expect(getComputedStyle(rest).opacity || "1").toBe("1");
    expect(getComputedStyle(control).opacity).toBe("0");
    expect(rest.hasAttribute("data-gives-way")).toBe(true);
  });

  it("draws a second control under the action, hidden until the action is", () => {
    render(
      <HoverAction
        action={<button type="button">Remove</button>}
        below={<button type="button">Edit</button>}
      >
        <span>Card</span>
      </HoverAction>,
    );
    const edit = screen.getByRole("button", { name: "Edit" });
    const gutter = screen.getByRole("button", { name: "Remove" }).parentElement
      ?.parentElement as HTMLElement;
    expect(edit.parentElement?.parentElement).toBe(gutter);
    expect(getComputedStyle(edit.parentElement as HTMLElement).opacity).toBe(
      "0",
    );
  });

  it("keeps what rests there in a row with no action", () => {
    render(
      <HoverAction action={null} resting={<span>1</span>} data-testid="row">
        <button type="button">Edit</button>
      </HoverAction>,
    );
    const rest = screen.getByText("1").parentElement as HTMLElement;
    expect(rest.hasAttribute("data-gives-way")).toBe(false);
  });

  it("keeps what is for a screen with no pointer undrawn where there is one", () => {
    render(<NoHoverOnly data-testid="touch">3</NoHoverOnly>);
    expect(getComputedStyle(screen.getByTestId("touch")).display).toBe("none");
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
