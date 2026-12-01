import { fireEvent, render, screen } from "@ksp-gonogo/sitrep-sdk/testing";
import { expectNoA11yViolations } from "@ksp-gonogo/ui-kit/testing";
import { afterEach, describe, expect, it, vi } from "vitest";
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

  it("names its filter box without drawing the name when the label is hidden", async () => {
    const { container } = render(
      <GroupedFilterList groups={groups} label="Add step" labelHidden />,
    );
    const box = screen.getByRole("searchbox", { name: "Add step" });
    const label = (box as HTMLInputElement).labels?.[0];
    expect(label?.textContent).toBe("Add step");
    expect(container.querySelectorAll("label")).toHaveLength(1);
    expect(getComputedStyle(label as Element).position).toBe("absolute");
    expect(getComputedStyle(label as Element).clip).toMatch(
      /^rect\(0(px)?, 0(px)?, 0(px)?, 0(px)?\)$/,
    );
    await expectNoA11yViolations(container);
  });

  it("draws its filter box's name by default", () => {
    render(<GroupedFilterList groups={groups} label="Add step" />);
    const box = screen.getByRole("searchbox", { name: "Add step" });
    const label = (box as HTMLInputElement).labels?.[0];
    expect(getComputedStyle(label as Element).position).not.toBe("absolute");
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

describe("a group longer than its line limit", () => {
  const many = [
    {
      id: "g",
      label: "Mission objectives",
      items: Array.from({ length: 14 }, (_, i) => ({
        id: `i${i}`,
        label: `Item ${i}`,
        onSelect: vi.fn(),
      })),
    },
  ];

  /* jsdom lays nothing out: put three buttons on each line, as a narrow list would wrap them. */
  const original = Object.getOwnPropertyDescriptor(
    HTMLElement.prototype,
    "offsetTop",
  );
  function wrapThreeAcross() {
    Object.defineProperty(HTMLElement.prototype, "clientWidth", {
      configurable: true,
      get: () => 300,
    });
    Object.defineProperty(HTMLElement.prototype, "offsetTop", {
      configurable: true,
      get(this: HTMLElement) {
        const at = Array.from(this.parentElement?.children ?? []).indexOf(this);
        return Math.floor(at / 3) * 10;
      },
    });
  }
  afterEach(() => {
    Reflect.deleteProperty(HTMLElement.prototype, "clientWidth");
    if (original) {
      Object.defineProperty(HTMLElement.prototype, "offsetTop", original);
    } else {
      Reflect.deleteProperty(HTMLElement.prototype, "offsetTop");
    }
  });

  it("ends its fourth line in a Show more button that opens the rest in place", () => {
    wrapThreeAcross();
    render(<GroupedFilterList groups={many} label="Add step" />);
    expect(screen.queryByRole("button", { name: "Item 13" })).toBeNull();
    expect(screen.getByRole("button", { name: "Item 10" })).toBeTruthy();
    const more = screen.getByRole("button", { name: "Show 3 more" });
    fireEvent.click(more);
    expect(screen.getByRole("button", { name: "Item 13" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Show \d+ more/ })).toBeNull();
    expect(document.activeElement?.textContent).toBe("Item 11");
  });

  it("shows every match while the filter is narrowing the list", () => {
    wrapThreeAcross();
    render(<GroupedFilterList groups={many} label="Add step" />);
    fireEvent.change(screen.getByRole("searchbox", { name: "Add step" }), {
      target: { value: "item" },
    });
    expect(screen.getByRole("button", { name: "Item 13" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Show \d+ more/ })).toBeNull();
  });

  it("shows no button for a group that fits", () => {
    wrapThreeAcross();
    const few = [{ ...many[0], items: many[0].items.slice(0, 6) }];
    render(<GroupedFilterList groups={few} label="Add step" />);
    expect(screen.queryByRole("button", { name: /Show \d+ more/ })).toBeNull();
  });
});
