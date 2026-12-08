import { render, screen } from "@ksp-gonogo/sitrep-sdk/testing";
import { expectNoA11yViolations } from "@ksp-gonogo/ui-kit/testing";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";
import { Paddle } from "./Paddle";

const OPTIONS = [
  { value: "advisory", label: "Advisory" },
  { value: "armed", label: "Armed", tone: "nogo" },
] as const;

function Held({ onChange }: { onChange?: (v: string) => void }) {
  const [value, setValue] = useState<"advisory" | "armed">("advisory");
  return (
    <Paddle
      aria-label="Fires"
      options={OPTIONS}
      value={value}
      onChange={(v) => {
        setValue(v);
        onChange?.(v);
      }}
    />
  );
}

describe("Paddle", () => {
  it("shows both settings, the chosen one checked, and changes on a click", async () => {
    const onChange = vi.fn();
    const { container } = render(<Held onChange={onChange} />);
    const group = screen.getByRole("radiogroup", { name: "Fires" });
    expect(group).toHaveTextContent("Advisory");
    expect(group).toHaveTextContent("Armed");
    expect(screen.getByRole("radio", { name: "Advisory" })).toHaveAttribute(
      "aria-checked",
      "true",
    );
    await userEvent.click(screen.getByRole("radio", { name: "Armed" }));
    expect(onChange).toHaveBeenCalledWith("armed");
    expect(screen.getByRole("radio", { name: "Armed" })).toHaveAttribute(
      "aria-checked",
      "true",
    );
    await expectNoA11yViolations(container);
  });

  it("draws the chosen side as a filled button is, its tone's status fill under its on-status words", () => {
    render(
      <Paddle
        aria-label="Motor"
        options={[
          { value: "on", label: "On", tone: "go" },
          { value: "off", label: "Off" },
        ]}
        value="on"
        onChange={() => {}}
      />,
    );
    const color = getComputedStyle(
      screen.getByRole("radio", { name: "On" }),
    ).color;
    expect(color).toBe("var(--color-go-on-status)");
  });

  it("is one tab stop, the chosen side, and the arrow keys throw it", async () => {
    render(<Held />);
    await userEvent.tab();
    expect(screen.getByRole("radio", { name: "Advisory" })).toHaveFocus();
    await userEvent.keyboard("{ArrowRight}");
    expect(screen.getByRole("radio", { name: "Armed" })).toHaveFocus();
    expect(screen.getByRole("radio", { name: "Armed" })).toHaveAttribute(
      "aria-checked",
      "true",
    );
  });

  it("cannot be moved while it says why", async () => {
    const onChange = vi.fn();
    render(
      <Paddle
        aria-label="Fires"
        options={OPTIONS}
        value="advisory"
        onChange={onChange}
        disabledReason="Follows step 2, which the craft cannot see"
      />,
    );
    await userEvent.click(screen.getByRole("radio", { name: "Armed" }));
    expect(onChange).not.toHaveBeenCalled();
    expect(screen.getByRole("radiogroup")).toHaveAttribute(
      "aria-disabled",
      "true",
    );
  });
});
