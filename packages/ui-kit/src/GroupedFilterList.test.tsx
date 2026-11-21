import { fireEvent, render, screen } from "@ksp-gonogo/sitrep-sdk/testing";
import { expectNoA11yViolations } from "@ksp-gonogo/ui-kit/testing";
import { describe, expect, it, vi } from "vitest";
import { GroupedFilterList } from "./GroupedFilterList";

const groups = [
  {
    id: "core",
    label: "Steps",
    items: [
      { id: "launch", label: "Launch", onSelect: vi.fn() },
      { id: "land", label: "Land", onSelect: vi.fn() },
    ],
  },
  {
    id: "wait",
    label: "Wait",
    items: [
      { id: "phase", label: "Wait until a phase angle", onSelect: vi.fn() },
    ],
  },
];

describe("a grouped filter list", () => {
  it("draws an item's tags after its label, and the filter matches the tags", () => {
    const tagged = [
      {
        id: "g",
        label: "Contract objectives",
        items: [
          {
            id: "a",
            label: "+ Reach space",
            tags: ["Optional"],
            onSelect: vi.fn(),
          },
          { id: "b", label: "+ Land", onSelect: vi.fn() },
        ],
      },
    ];
    render(<GroupedFilterList groups={tagged} label="Add step" />);
    expect(screen.getByText("Optional")).toBeTruthy();
    fireEvent.change(screen.getByRole("searchbox", { name: "Add step" }), {
      target: { value: "optional" },
    });
    expect(screen.queryByRole("button", { name: /Land/ })).toBeNull();
    expect(screen.getByRole("button", { name: /Reach space/ })).toBeTruthy();
  });

  it("shows every choice under its group's heading, and presses one", async () => {
    const { container } = render(
      <GroupedFilterList groups={groups} label="Add step" />,
    );
    expect(screen.getByText("Steps")).toBeTruthy();
    expect(screen.getByText("Wait")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Land" }));
    expect(groups[0].items[1].onSelect).toHaveBeenCalled();
    await expectNoA11yViolations(container);
  });

  it("narrows to the choices the filter names, by their own words or their group's, and drops an emptied group", () => {
    render(<GroupedFilterList groups={groups} label="Add step" />);
    fireEvent.change(screen.getByRole("searchbox", { name: "Add step" }), {
      target: { value: "phase" },
    });
    expect(screen.queryByText("Steps")).toBeNull();
    expect(
      screen.getByRole("button", { name: "Wait until a phase angle" }),
    ).toBeTruthy();
    fireEvent.change(screen.getByRole("searchbox", { name: "Add step" }), {
      target: { value: "steps" },
    });
    expect(screen.getByRole("button", { name: "Launch" })).toBeTruthy();
    expect(screen.queryByText("Wait")).toBeNull();
  });
});
