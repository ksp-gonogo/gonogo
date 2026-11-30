import { act, render, screen } from "@ksp-gonogo/sitrep-sdk/testing";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { ReservedLines } from "./ReservedLines";

describe("ReservedLines", () => {
  it("holds the same height whether it has words or none", () => {
    const empty = render(<ReservedLines lines={2} />);
    const emptyHeight = getComputedStyle(
      empty.container.firstElementChild as Element,
    ).height;
    empty.unmount();
    const filled = render(<ReservedLines lines={2}>Words</ReservedLines>);
    const filledHeight = getComputedStyle(
      filled.container.firstElementChild as Element,
    ).height;

    expect(emptyHeight).toBe(filledHeight);
    expect(emptyHeight).not.toBe("");
  });

  it("gives the full words in a tooltip on hover", async () => {
    const user = userEvent.setup();
    const { container } = render(
      <ReservedLines lines={1} title="The whole sentence">
        Cut
      </ReservedLines>,
    );

    await user.hover(container.firstElementChild as Element);
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 650));
    });

    expect(screen.getByText("The whole sentence")).toBeTruthy();
    expect(container.querySelector("[title]")).toBeNull();
  });
});
