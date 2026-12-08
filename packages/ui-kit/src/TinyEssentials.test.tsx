import {
  type ComponentDefinition,
  type Reading,
  type TinyEssential,
  type Value,
  value,
} from "@ksp-gonogo/sitrep-sdk";
import {
  act,
  createFakeCommand,
  render,
  screen,
} from "@ksp-gonogo/sitrep-sdk/testing";
import { expectNoA11yViolations } from "@ksp-gonogo/ui-kit/testing";
import { afterEach, describe, expect, it, vi } from "vitest";
import { NULL_DISPLAY } from "./NullValue";
import { gridFloor, showsTiny, TinyEssentials } from "./TinyEssentials";
import { TINY_SIZE } from "./widgetSize";

const held: Reading<Value<"m">> = {
  state: "held",
  reckoning: { status: "none" },
  value: value("m", 1200),
  asOfUt: value("ut", 100),
  grade: "held",
};

const ESSENTIALS: readonly TinyEssential[] = [
  { label: "Alt", value: value("m", 1200) },
  { label: "V/S", value: value("m/s", -12) },
];

function widget(tiny?: ComponentDefinition["tiny"]): ComponentDefinition {
  return {
    id: "tiny-test",
    name: "Tiny test",
    description: "",
    tags: [],
    component: () => <p>the body</p>,
    tiny,
  };
}

describe("showsTiny", () => {
  const tiny = {
    title: "TEST",
    useEssentials: () => ESSENTIALS,
  };

  it("switches at the widget's minSize, where its own body stops fitting", () => {
    const sized = widget(tiny);
    sized.minSize = { w: 4, h: 5 };
    expect(showsTiny(sized, 3, 3)).toBe(true);
    expect(showsTiny(sized, 3, 5)).toBe(true);
    expect(showsTiny(sized, 6, 4)).toBe(true);
    expect(showsTiny(sized, 4, 5)).toBe(false);
  });

  it("switches at the tiny bucket's edge when the widget sets no minSize", () => {
    expect(showsTiny(widget(tiny), 4, 6)).toBe(true);
    expect(showsTiny(widget(tiny), 5, 4)).toBe(false);
  });

  it("never switches for a widget without a tiny mode", () => {
    expect(showsTiny(widget(), 1, 1)).toBe(false);
  });
});

describe("gridFloor", () => {
  const tiny = { title: "T", useEssentials: () => [] };

  it("is the one kit-wide tiny size for a widget with a tiny mode, whatever its minSize", () => {
    expect(gridFloor({ tiny, minSize: { w: 7, h: 9 } })).toEqual(TINY_SIZE);
    expect(gridFloor({ tiny })).toEqual(TINY_SIZE);
  });

  it("is the minSize for a widget without one, and undefined when it sets none", () => {
    expect(gridFloor({ minSize: { w: 4, h: 5 } })).toEqual({ w: 4, h: 5 });
    expect(gridFloor({})).toBeUndefined();
  });
});

describe("TinyEssentials", () => {
  it("draws an arc gauge as a dial carrying the figure, with no bar", async () => {
    const { container } = render(
      <TinyEssentials
        title="TWR"
        essentials={[
          {
            label: "TWR",
            value: value("1", 1.4),
            gauge: {
              style: "arc",
              min: value("1", 0),
              max: value("1", 3),
              bands: [{ from: value("1", 0), to: value("1", 1), tone: "nogo" }],
            },
          },
        ]}
      />,
    );
    expect(screen.getByRole("meter", { name: /^TWR 1\.40/ })).toBeTruthy();
    expect(container.querySelector("[data-tiny-gauge]")).toBeNull();
    await expectNoA11yViolations(container);
  });

  it("pairs each figure with its label, the first as the hero", async () => {
    const { container } = render(
      <TinyEssentials title="LANDING" essentials={ESSENTIALS} />,
    );
    const terms = [...container.querySelectorAll("dt")].map(
      (d) => d.textContent,
    );
    expect(terms).toEqual(["Alt", "V/S"]);
    expect(container.querySelectorAll("[data-tiny-essential]")).toHaveLength(2);
    await expectNoA11yViolations(container);
  });

  it("draws a control as a toggle button in the figure's place and presses through it", async () => {
    const onPress = vi.fn();
    const { container } = render(
      <TinyEssentials
        title="SAS"
        essentials={[
          {
            label: "SAS",
            control: {
              label: "ON",
              active: true,
              title: "Toggle SAS",
              onPress,
            },
          },
        ]}
      />,
    );
    const button = screen.getByRole("button", { name: "Toggle SAS" });
    expect(button).toHaveAttribute("aria-pressed", "true");
    expect(button).toHaveTextContent("ON");
    button.click();
    expect(onPress).toHaveBeenCalledTimes(1);
    await expectNoA11yViolations(container);
  });

  it("draws a plain command as a button that sends it and shows the refusal", async () => {
    const fake = createFakeCommand<{ index: number }>({ answer: "hold" });
    render(
      <TinyEssentials
        title="Warp"
        essentials={[
          {
            label: "RESET",
            control: {
              label: "▶ 1×",
              active: false,
              title: "Reset time warp",
              command: fake.handle.with({ index: 0 }, { label: "Reset warp" }),
            },
          },
        ]}
      />,
    );
    const button = screen.getByRole("button", { name: "Reset time warp" });
    await act(async () => button.click());
    expect(fake.sent).toHaveLength(1);
    expect(fake.sent[0].args).toEqual({ index: 0 });
    await act(async () => {
      fake.refuse();
    });
    expect(screen.getByRole("button")).toHaveTextContent(/refused/i);
  });

  it("draws a paddle whose sides each send their own command, lighting the state", async () => {
    const fake = createFakeCommand<{ enabled: boolean }>({ answer: "hold" });
    const { container } = render(
      <TinyEssentials
        title="SAS"
        essentials={[
          {
            label: "SAS",
            control: {
              label: "ON",
              active: true,
              title: "Toggle SAS",
              paddle: {
                on: fake.handle.with(
                  { enabled: true },
                  { label: "Toggle SAS" },
                ),
                off: fake.handle.with(
                  { enabled: false },
                  { label: "Toggle SAS" },
                ),
                state: true,
              },
            },
          },
        ]}
      />,
    );
    const paddle = screen.getByRole("group", { name: "Toggle SAS" });
    const [on, off] = Array.from(paddle.querySelectorAll("button"));
    expect(on).toHaveAttribute("aria-pressed", "true");
    expect(off).toHaveAttribute("aria-pressed", "false");
    await act(async () => off.click());
    await act(async () => on.click());
    expect(fake.sent.map((s) => s.args)).toEqual([
      { enabled: false },
      { enabled: true },
    ]);
    await expectNoA11yViolations(container);
  });

  it("lights neither side of a paddle whose state is not read, and sends nothing", async () => {
    const fake = createFakeCommand<{ enabled: boolean }>({ answer: "hold" });
    render(
      <TinyEssentials
        title="SAS"
        essentials={[
          {
            label: "SAS",
            control: {
              label: "ON",
              active: false,
              title: "Toggle SAS",
              paddle: {
                on: fake.handle.with({ enabled: true }),
                off: fake.handle.with({ enabled: false }),
                state: null,
              },
            },
          },
        ]}
      />,
    );
    const paddle = screen.getByRole("group", { name: "Toggle SAS" });
    const sides = Array.from(paddle.querySelectorAll("button"));
    for (const side of sides) {
      expect(side).not.toHaveAttribute("aria-pressed");
    }
    await act(async () => sides[0].click());
    expect(fake.sent).toHaveLength(0);
  });

  it("draws a disabled control that does not press", () => {
    const onPress = vi.fn();
    render(
      <TinyEssentials
        title="SAS"
        essentials={[
          {
            label: "SAS",
            control: {
              label: "OFF",
              active: false,
              disabled: true,
              title: "Toggle SAS",
              onPress,
            },
          },
        ]}
      />,
    );
    const button = screen.getByRole("button", { name: "Toggle SAS" });
    expect(button).toBeDisabled();
    button.click();
    expect(onPress).not.toHaveBeenCalled();
  });

  it("writes a balance too long for the tile in its compact form", () => {
    render(
      <TinyEssentials
        title="KSC"
        essentials={[{ label: "Funds", value: value("funds", 1_289_848) }]}
      />,
    );
    expect(screen.getByText("1.29M")).toBeInTheDocument();
    expect(screen.queryByText(/1,289,848/)).toBeNull();
  });

  it("wires the D2 tiny header: a focusable group named by its own sr-only heading", () => {
    render(<TinyEssentials title="LANDING" essentials={ESSENTIALS} />);
    const panel = screen.getByRole("group", { name: "LANDING" });
    expect(panel).toHaveAttribute("tabindex", "0");
    const heading = screen.getByRole("heading", { level: 3, name: "LANDING" });
    expect(panel.getAttribute("aria-labelledby")).toBe(heading.id);
  });

  it("keeps a lone figure's caption for the ear only when the heading already names it", () => {
    const { container, unmount } = render(
      <TinyEssentials
        title="TWR"
        essentials={[{ label: "TWR", value: value("1", 1.4) }]}
      />,
    );
    const term = container.querySelector("dt");
    expect(term?.textContent).toBe("TWR");
    expect(getComputedStyle(term as Element).position).toBe("absolute");
    unmount();

    const { container: named } = render(
      <TinyEssentials
        title="CREW"
        essentials={[{ label: "Aboard", value: value("count", 3) }]}
      />,
    );
    expect(
      getComputedStyle(named.querySelector("dt") as Element).position,
    ).not.toBe("absolute");
  });

  it("marks a held reading and draws the null token for a missing one", () => {
    const { container } = render(
      <TinyEssentials
        title="T"
        essentials={[
          { label: "Alt", value: held },
          { label: "V/S", value: null },
        ]}
      />,
    );
    expect(container.querySelectorAll("[data-held]")).toHaveLength(1);
    expect(screen.getByText(NULL_DISPLAY)).toBeInTheDocument();
  });

  it("draws a declared level glyph beside the figure, named by its label", () => {
    render(
      <TinyEssentials
        title="COMMNET"
        essentials={[
          {
            label: "Signal",
            value: value("ratio", 0.62),
            level: { lit: 3, of: 4 },
            tone: "go",
          },
        ]}
      />,
    );
    expect(
      screen.getByRole("img", { name: "Signal 3 of 4" }),
    ).toBeInTheDocument();
  });

  describe("a hero's trend", () => {
    it("lays a trend strip along the bottom edge when the hero carries one", () => {
      const { container } = render(
        <TinyEssentials
          title="SMA"
          essentials={[
            { label: "SMA", value: value("m", 700_000), trend: [1, 2, 3] },
          ]}
        />,
      );
      expect(container.querySelector("[data-panel-trend]")).not.toBeNull();
    });

    it("draws no strip for a hero without one, nor for a row", () => {
      const { container } = render(
        <TinyEssentials
          title="Alt"
          essentials={[
            { label: "Alt", value: value("m", 1500) },
            { label: "V/S", value: value("m/s", 2), trend: [1, 2, 3] },
          ]}
        />,
      );
      expect(container.querySelector("[data-panel-trend]")).toBeNull();
    });
  });

  describe("a hero's gauge bar", () => {
    const gauge = {
      min: value("m", 0),
      max: value("m", 2000),
      bands: [
        { from: value("m", 0), to: value("m", 500), tone: "nogo" as const },
      ],
    };
    const fill = (container: HTMLElement) =>
      container.querySelector("[data-tiny-gauge-fill]");

    it("fills to the value's share of the scale, pinned at either end, hidden from the ear", async () => {
      const { container, rerender } = render(
        <TinyEssentials
          title="T"
          essentials={[{ label: "Alt", value: value("m", 1500), gauge }]}
        />,
      );
      expect(container.querySelector("[data-tiny-gauge]")).toHaveAttribute(
        "aria-hidden",
        "true",
      );
      expect(fill(container)).toHaveAttribute("width", "75");
      rerender(
        <TinyEssentials
          title="T"
          essentials={[{ label: "Alt", value: value("m", 9000), gauge }]}
        />,
      );
      expect(fill(container)).toHaveAttribute("width", "100");
      await expectNoA11yViolations(container);
    });

    it("dims its fill once the reading stops arriving, and draws no fill with no value", () => {
      const { container, rerender } = render(
        <TinyEssentials
          title="T"
          essentials={[{ label: "Alt", value: held, gauge }]}
        />,
      );
      expect(container.querySelector("[data-tiny-gauge]")).toHaveAttribute(
        "data-held",
      );
      expect(fill(container)).toHaveAttribute("opacity", "0.55");
      rerender(
        <TinyEssentials
          title="T"
          essentials={[{ label: "Alt", value: null, gauge }]}
        />,
      );
      expect(fill(container)).toBeNull();
      expect(container.querySelector("[data-tiny-gauge] rect")).not.toBeNull();
    });

    it("is drawn by the hero alone", () => {
      const { container } = render(
        <TinyEssentials
          title="T"
          essentials={[
            { label: "Alt", value: value("m", 1500) },
            { label: "Apo", value: value("m", 1500), gauge },
          ]}
        />,
      );
      expect(container.querySelector("[data-tiny-gauge]")).toBeNull();
    });
  });

  describe("in a tile too short for every row", () => {
    afterEach(() => {
      vi.restoreAllMocks();
    });

    /** Each drawn essential is 20px tall, stacked, in a fit box `room` px tall. */
    function stubLayout(room: number) {
      vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockImplementation(
        function (this: HTMLElement) {
          return this.hasAttribute("data-panel-fit-body") ? room : 0;
        },
      );
      vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(
        function (this: Element) {
          const drawn = Array.from(
            document.querySelectorAll("[data-tiny-essential]"),
          );
          const top = Math.max(0, drawn.indexOf(this)) * 20;
          return DOMRect.fromRect({ x: 0, y: top, width: 80, height: 20 });
        },
      );
    }

    const THREE: readonly TinyEssential[] = [
      { label: "Alt", value: value("m", 1200) },
      { label: "V/S", value: value("m/s", -12) },
      { label: "Hdg", value: value("°", 90) },
    ];

    it("draws the rows that fit, in order, and keeps the rest for a screen reader", async () => {
      stubLayout(45);
      const { container } = render(
        <TinyEssentials title="LANDING" essentials={THREE} />,
      );
      expect(
        [...container.querySelectorAll("[data-tiny-essential]")].map(
          (e) => e.querySelector("dt")?.textContent,
        ),
      ).toEqual(["Alt", "V/S"]);
      expect(
        screen.getByText("Hdg").closest("[data-tiny-essential]"),
      ).toBeNull();
      expect(screen.getByText("Hdg").tagName).toBe("DT");
      await expectNoA11yViolations(container);
    });

    it("draws every row when they all fit", () => {
      stubLayout(60);
      const { container } = render(
        <TinyEssentials title="LANDING" essentials={THREE} />,
      );
      expect(container.querySelectorAll("[data-tiny-essential]")).toHaveLength(
        3,
      );
    });

    it("still says the word of a row it had no room to draw", () => {
      stubLayout(25);
      const { container } = render(
        <TinyEssentials
          title="KSC"
          essentials={[
            { label: "Funds", value: value("funds", 1200) },
            { label: "Pad", word: "ACTIVE", tone: "go" },
          ]}
        />,
      );
      expect(
        screen.getByText("ACTIVE").closest("[data-tiny-essential]"),
      ).toBeNull();
      const spoken = [...container.querySelectorAll("[aria-live]")]
        .map((r) => r.textContent)
        .filter((t) => t !== "");
      expect(spoken).toEqual(["Pad ACTIVE"]);
    });
  });

  it("draws a state word in the figure's place, in its tone, beside any level glyph", async () => {
    const { container } = render(
      <TinyEssentials
        title="COMMNET"
        essentials={[
          {
            label: "Signal",
            word: "LOS",
            value: value("ratio", 0.62),
            level: { lit: 0, of: 4 },
            tone: "nogo",
          },
        ]}
      />,
    );
    const figure = container.querySelector("dd") as HTMLElement;
    expect(figure.textContent).toContain("LOS");
    expect(figure.textContent).not.toContain("62");
    expect(figure.querySelector("[data-level-bars]")).not.toBeNull();
    expect(getComputedStyle(figure).color).toBe("var(--color-nogo-text)");
    await expectNoA11yViolations(container);
  });

  it("says each state word through one polite region that is there before any word is", () => {
    const essentials = (pad?: string): readonly TinyEssential[] => [
      { label: "Funds", value: value("funds", 1200) },
      { label: "Pad", word: pad, value: null },
    ];
    const { container, rerender } = render(
      <TinyEssentials title="KSC" essentials={essentials()} />,
    );
    const before = [...container.querySelectorAll("[aria-live]")];
    expect(before.every((r) => r.textContent === "")).toBe(true);

    rerender(<TinyEssentials title="KSC" essentials={essentials("ACTIVE")} />);
    const after = [...container.querySelectorAll("[aria-live]")];
    expect(after).toEqual(before);
    const speaking = after.filter((r) => r.textContent !== "");
    expect(speaking.map((r) => r.textContent)).toEqual(["Pad ACTIVE"]);
    expect(speaking[0]?.getAttribute("aria-live")).toBe("polite");
  });
});

describe("an urgent state word", () => {
  const thermal = (
    word: string | undefined,
    urgent: boolean,
    engine = "COOL",
  ): readonly TinyEssential[] => [
    { label: "Thermal", word, urgent, tone: urgent ? "nogo" : "warn" },
    { label: "Engine", word: engine },
  ];

  function regions(container: HTMLElement) {
    const polite = container.querySelector("[aria-live=polite]");
    const assertive = container.querySelector("[aria-live=assertive]");
    if (polite === null || assertive === null) {
      throw new Error("the tile is missing a live region");
    }
    return { polite, assertive };
  }

  /** Every node added under the region from here on, as the screen reader would be told of it. */
  function watchAdditions(region: Element): () => string[] {
    const added: string[] = [];
    const read = (records: MutationRecord[]) => {
      for (const record of records) {
        for (const node of Array.from(record.addedNodes)) {
          added.push(node.textContent ?? "");
        }
        if (record.type === "characterData") {
          added.push(record.target.textContent ?? "");
        }
      }
    };
    const observer = new MutationObserver(read);
    observer.observe(region, {
      childList: true,
      subtree: true,
      characterData: true,
    });
    return () => {
      read(observer.takeRecords());
      observer.disconnect();
      return added;
    };
  }

  it("is mounted empty and assertive before the word turns urgent, beside the polite region", async () => {
    const { container } = render(
      <TinyEssentials title="THERMAL" essentials={thermal("HOT", false)} />,
    );
    const { polite, assertive } = regions(container);
    expect(assertive.textContent).toBe("");
    expect(polite.textContent).toBe("Thermal HOT, Engine COOL");
    await expectNoA11yViolations(container);
  });

  it("is said through the assertive region and nowhere politely, while ordinary words stay polite", async () => {
    const { container, rerender } = render(
      <TinyEssentials title="THERMAL" essentials={thermal("HOT", false)} />,
    );
    const { polite, assertive } = regions(container);
    rerender(
      <TinyEssentials title="THERMAL" essentials={thermal("CRITICAL", true)} />,
    );
    expect(assertive.textContent).toBe("Thermal CRITICAL. ");
    expect(polite.textContent).toBe("Engine COOL");
    expect(regions(container)).toEqual({ polite, assertive });
    await expectNoA11yViolations(container);
  });

  it("is not said again while it stays urgent and unchanged, whatever else the tile says", () => {
    const { container, rerender } = render(
      <TinyEssentials title="THERMAL" essentials={thermal("CRITICAL", true)} />,
    );
    const { assertive } = regions(container);
    const additions = watchAdditions(assertive);

    rerender(
      <TinyEssentials title="THERMAL" essentials={thermal("CRITICAL", true)} />,
    );
    rerender(
      <TinyEssentials
        title="THERMAL"
        essentials={thermal("CRITICAL", true, "WARM")}
      />,
    );
    expect(additions()).toEqual([]);
    expect(assertive.textContent).toBe("Thermal CRITICAL. ");
  });

  it("is said once more when it changes while urgent, or turns urgent again", () => {
    const { container, rerender } = render(
      <TinyEssentials title="THERMAL" essentials={thermal("CRITICAL", true)} />,
    );
    const { assertive } = regions(container);
    const additions = watchAdditions(assertive);

    rerender(
      <TinyEssentials title="THERMAL" essentials={thermal("MELTING", true)} />,
    );
    rerender(
      <TinyEssentials title="THERMAL" essentials={thermal("HOT", false)} />,
    );
    rerender(
      <TinyEssentials title="THERMAL" essentials={thermal("CRITICAL", true)} />,
    );
    expect(additions()).toEqual(["Thermal MELTING. ", "Thermal CRITICAL. "]);
  });

  it("has no assertive region on a tile where no essential declares one", () => {
    const { container } = render(
      <TinyEssentials
        title="COMMNET"
        essentials={[{ label: "Signal", word: "LOS", tone: "nogo" }]}
      />,
    );
    expect(container.querySelector("[aria-live=assertive]")).toBeNull();
  });
});

describe("TinyEssentials equal rows", () => {
  const ANGLES: readonly TinyEssential[] = [
    { label: "HDG", value: value("°", 90), decimals: 0 },
    { label: "PCH", value: value("°", 45), decimals: 0, signed: true },
    { label: "RLL", value: value("°", -10), decimals: 0, signed: true },
  ];

  it("draws every essential as a row of the same weight, with no large first figure", () => {
    render(<TinyEssentials title="NAV" essentials={ANGLES} equalRows />);
    const rows = [...document.querySelectorAll("[data-tiny-essential]")];
    expect(rows).toHaveLength(3);
    expect(rows.map((r) => r.tagName)).toEqual(["DIV", "DIV", "DIV"]);
    expect(rows[0].textContent).toContain("HDG");
  });

  it("draws the first essential large when the rows are not equal", () => {
    render(<TinyEssentials title="NAV" essentials={ANGLES} />);
    const [hero] = [...document.querySelectorAll("[data-tiny-essential]")];
    expect(hero.tagName).toBe("DL");
  });

  it("puts a plus before a signed figure that is zero or above, and leaves a negative its own minus", () => {
    render(<TinyEssentials title="NAV" essentials={ANGLES} equalRows />);
    const [heading, pitch, roll] = [
      ...document.querySelectorAll("[data-tiny-essential]"),
    ].map((r) => r.textContent ?? "");
    expect(heading).not.toContain("+");
    expect(pitch).toMatch(/\+\s*45/);
    expect(roll).not.toContain("+");
    expect(roll).toMatch(/[-−]\s*10/);
  });

  it("draws no plus before a figure that is not finite, and a figure that rounds to zero the same as zero", () => {
    render(
      <TinyEssentials
        title="NAV"
        equalRows
        essentials={[
          {
            label: "PCH",
            value: value("°", Number.NaN),
            decimals: 0,
            signed: true,
          },
          { label: "RLL", value: value("°", -0.2), decimals: 0, signed: true },
          { label: "HDG", value: value("°", 0), decimals: 0, signed: true },
        ]}
      />,
    );
    const [pitch, roll, heading] = [
      ...document.querySelectorAll("[data-tiny-essential]"),
    ].map((r) => r.textContent ?? "");
    expect(pitch).not.toContain("+");
    expect(roll).not.toMatch(/[-−]/);
    expect(roll).toMatch(/\+\s*0/);
    expect(heading).toMatch(/\+\s*0/);
  });

  it("never draws a plus beside a minus for a held figure that rounds to zero", () => {
    const heldRoll: Reading<Value<"°">> = {
      state: "held",
      reckoning: { status: "none" },
      value: value("°", -0.2),
      asOfUt: value("ut", 100),
      grade: "held",
    };
    render(
      <TinyEssentials
        title="NAV"
        equalRows
        essentials={[
          { label: "RLL", value: heldRoll, decimals: 0, signed: true },
        ]}
      />,
    );
    const [roll] = [...document.querySelectorAll("[data-tiny-essential]")].map(
      (r) => r.textContent ?? "",
    );
    expect(roll).not.toMatch(/[-−]/);
    expect(roll).toMatch(/\+\s*0/);
    expect(roll).toContain("HELD");
  });

  it("has no accessibility violations", async () => {
    const { container } = render(
      <TinyEssentials title="NAV" essentials={ANGLES} equalRows />,
    );
    await expectNoA11yViolations(container);
  });
});
