import { fireEvent, render, screen } from "@ksp-gonogo/sitrep-sdk/testing";
import { expectNoA11yViolations } from "@ksp-gonogo/ui-kit/testing";
import { useState } from "react";
import { describe, expect, it } from "vitest";
import { SuggestField } from "./SuggestField";

const SUGGESTIONS = [
  { key: "Mun", group: "Bodies" },
  { key: "Minmus", group: "Bodies" },
  { key: "Kerbin Station", group: "Craft" },
];

function Harness({ start = "" }: { start?: string }) {
  const [value, setValue] = useState(start);
  return (
    <>
      <SuggestField
        label="Target"
        value={value}
        onChange={setValue}
        suggestions={SUGGESTIONS}
      />
      <output data-testid="value">{value}</output>
    </>
  );
}

describe("SuggestField", () => {
  it("lists the values under their groups when focused, narrowed to what is typed", () => {
    render(<Harness />);
    const field = screen.getByRole("combobox", { name: "Target" });
    fireEvent.focus(field);
    expect(screen.getAllByRole("option").map((o) => o.textContent)).toEqual([
      "Mun",
      "Minmus",
      "Kerbin Station",
    ]);
    fireEvent.change(field, { target: { value: "station" } });
    expect(screen.getAllByRole("option").map((o) => o.textContent)).toEqual([
      "Kerbin Station",
    ]);
  });

  it("takes a picked value, by click or by the keyboard", () => {
    render(<Harness />);
    const field = screen.getByRole("combobox", { name: "Target" });
    fireEvent.focus(field);
    fireEvent.pointerDown(
      screen.getByRole("option", { name: "Kerbin Station" }),
    );
    expect(screen.getByTestId("value").textContent).toBe("Kerbin Station");
    expect(screen.queryByRole("listbox")).toBeNull();

    fireEvent.change(field, { target: { value: "Mi" } });
    fireEvent.keyDown(field, { key: "ArrowDown" });
    fireEvent.keyDown(field, { key: "Enter" });
    expect(screen.getByTestId("value").textContent).toBe("Minmus");
  });

  it("keeps a typed name that is not among the values", () => {
    render(<Harness />);
    const field = screen.getByRole("combobox", { name: "Target" });
    fireEvent.focus(field);
    fireEvent.change(field, { target: { value: "Jeb's Junk" } });
    fireEvent.keyDown(field, { key: "Enter" });
    expect(screen.getByTestId("value").textContent).toBe("Jeb's Junk");
    expect(screen.queryByRole("listbox")).toBeNull();
  });

  it("has no accessibility violations while open", async () => {
    const { container } = render(<Harness start="Mun" />);
    fireEvent.focus(screen.getByRole("combobox", { name: "Target" }));
    await expectNoA11yViolations(container);
  });
});
