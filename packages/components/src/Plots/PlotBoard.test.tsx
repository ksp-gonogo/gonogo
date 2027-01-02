import {
  ContributionsProvider,
  clearContributions,
  registerContribution,
  WidgetMetaContext,
} from "@ksp-gonogo/core";
import type { PlotEntry } from "@ksp-gonogo/sitrep-sdk";
import { act, render, screen, waitFor } from "@ksp-gonogo/test-utils";
import { heldWord } from "@ksp-gonogo/ui-kit";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { GraphView } from "../Graph";
import { drawnProps } from "../test/drawnProps";
import {
  DrawnPlots,
  fittedBoardSize,
  plotRowWidth,
  useContributedPlots,
} from "./PlotBoard";

/**
 * What the arranger does with what it is handed, through the real registry,
 * since slot globality and empty entries are the registry's and aggregation's
 * answers, not this component's alone.
 */

const FRAME: PlotEntry["frame"] = {
  xDomain: [0, 100],
  xUnit: "m/s",
  yDomain: [0, 1000],
  yUnit: "m",
};

const ONE_MARK: PlotEntry["layers"] = [
  { kind: "rule", id: "ceiling", along: "y", value: 500, label: "ceiling" },
];

/** What a widget that draws contributed plots does with them. */
function PlotBoard({ wide }: { wide?: string }) {
  return <DrawnPlots plots={[...useContributedPlots()]} wide={wide} />;
}

function Host({
  componentId = "host-widget",
  wide,
}: {
  componentId?: string;
  wide?: string;
}) {
  return (
    <WidgetMetaContext.Provider
      value={{ componentId, contributionSlots: ["plots"] }}
    >
      <ContributionsProvider>
        <PlotBoard wide={wide} />
      </ContributionsProvider>
    </WidgetMetaContext.Provider>
  );
}

/** Two plots, each from an author of its own. */
function contributeTwo() {
  for (const title of ["First", "Second"])
    registerContribution({
      id: `${title}-plot`,
      contributes: "plots",
      compute: () => [
        {
          subject: title.toLowerCase(),
          title,
          frame: FRAME,
          layers: ONE_MARK,
        },
      ],
    });
}

// `beforeEach` only: two tests register the same id, and an `afterEach` clear would notify a still-mounted tree outside `act`.
beforeEach(() => {
  clearContributions();
});

describe("PlotBoard", () => {
  it("draws a plot contributed to the app-wide slot, which names no host", async () => {
    registerContribution({
      id: "guest-plot",
      contributes: "plots",
      compute: () => [
        {
          subject: "guest",
          title: "Guest plot",
          frame: FRAME,
          layers: ONE_MARK,
        },
      ],
    });

    render(<Host />);

    // The contributor wrote `plots`, and the hosting widget is one it has never heard of.
    await waitFor(() => expect(screen.getByText("Guest plot")).toBeTruthy());
    await act(async () => {});
  });

  it("leaves its plots undrawn when the board renders with the same things to show", async () => {
    contributeTwo();
    const { container, rerender } = render(<Host />);
    await act(async () => {});
    const [host] = drawnProps(container, DrawnPlots);
    const charts = drawnProps(container, GraphView);
    expect(charts).toHaveLength(2);

    rerender(<Host />);
    await act(async () => {});
    expect(drawnProps(container, DrawnPlots)[0]).not.toBe(host);
    drawnProps(container, GraphView).forEach((props, i) => {
      expect(props).toBe(charts[i]);
    });
  });

  // A layerless plot would render a framed, captioned instrument saying nothing, which reads as "nothing is happening" rather than "nothing is known".
  it("renders nothing at all for a plot with no layers", async () => {
    registerContribution({
      id: "silent-plot",
      contributes: "plots",
      compute: () => [
        { subject: "silent", title: "Silent plot", frame: FRAME, layers: [] },
      ],
    });

    const { container } = render(<Host />);

    await act(async () => {});
    expect(screen.queryByText("Silent plot")).toBeNull();
    expect(container.textContent).toBe("");
  });

  it("keeps the drawable plots when a sibling contributes nothing to draw", async () => {
    registerContribution({
      id: "silent-plot",
      contributes: "plots",
      compute: () => [
        { subject: "silent", title: "Silent plot", frame: FRAME, layers: [] },
      ],
    });
    registerContribution({
      id: "loud-plot",
      contributes: "plots",
      compute: () => [
        { subject: "loud", title: "Loud plot", frame: FRAME, layers: ONE_MARK },
      ],
    });

    render(<Host />);

    await waitFor(() => expect(screen.getByText("Loud plot")).toBeTruthy());
    expect(screen.queryByText("Silent plot")).toBeNull();
    await act(async () => {});
  });

  it("renders nothing when the plot declines to contribute itself", async () => {
    registerContribution({
      id: "irrelevant-plot",
      contributes: "plots",
      // Not relevant now: the only route to no plot.
      compute: () => null,
    });

    const { container } = render(<Host />);

    await act(async () => {});
    expect(container.textContent).toBe("");
  });

  it("marks a plot held while any contribution to its subject is drawn from a held reading", async () => {
    registerContribution({
      id: "framer",
      contributes: "plots",
      compute: () => [
        {
          subject: "shared",
          title: "Shared plot",
          frame: FRAME,
          layers: ONE_MARK,
          held: {
            state: "observed" as const,
            value: undefined,
            reckoning: { status: "none" as const },
          },
        },
      ],
    });
    registerContribution({
      id: "enricher",
      contributes: "plots",
      compute: () => [
        { subject: "shared", layers: ONE_MARK, held: "disconnected" as const },
      ],
    });

    render(<Host />);

    await waitFor(() => expect(screen.getByText("Shared plot")).toBeTruthy());
    expect(
      screen.getByText("Shared plot").querySelector("[data-held-mark]"),
    ).not.toBeNull();
    // The title carries the mark; the grade's word is never drawn as a badge of its own.
    expect(screen.queryByText(heldWord("disconnected"))).toBeNull();
    await act(async () => {});
  });

  it("wraps a heading too long for its plot rather than shortening it", async () => {
    registerContribution({
      id: "held-plot",
      contributes: "plots",
      compute: () => [
        {
          subject: "held",
          title: "Side view, looking 000°",
          frame: FRAME,
          layers: ONE_MARK,
          held: "disconnected" as const,
        },
      ],
    });

    render(<Host />);

    const title = (await screen.findByText("Side view, looking 000°")).closest(
      '[data-tooltip="Side view, looking 000°"]',
    ) as HTMLElement;
    expect(title.style.whiteSpace).not.toBe("nowrap");
    expect(title.style.textOverflow).not.toBe("ellipsis");
    await act(async () => {});
  });

  it("draws a plot smaller by what its heading takes over one line, so the two stay inside the cell", async () => {
    const measures: (() => void)[] = [];
    vi.stubGlobal(
      "ResizeObserver",
      class {
        constructor(private readonly measure: () => void) {}
        observe(el: Element) {
          if (el.hasAttribute("data-plot-heading")) measures.push(this.measure);
        }
        unobserve() {}
        disconnect() {}
      },
    );
    contributeTwo();
    const { container } = render(<Host />);
    await act(async () => {});
    const [first, second] = Array.from(
      container.querySelectorAll<HTMLElement>("[data-plot-heading]"),
    );
    Object.defineProperty(first, "offsetHeight", { value: 31 });
    Object.defineProperty(second, "offsetHeight", { value: 17 });

    act(() => {
      for (const measure of measures) measure();
    });

    expect(first.parentElement?.style.width).toContain("- 14px");
    expect(second.parentElement?.style.width).toContain("- 0px");
    vi.unstubAllGlobals();
    await act(async () => {});
  });

  it("draws no held mark on a plot every contribution draws from current readings", async () => {
    registerContribution({
      id: "current-plot",
      contributes: "plots",
      compute: () => [
        {
          subject: "current",
          title: "Current plot",
          frame: FRAME,
          layers: ONE_MARK,
          held: {
            state: "observed" as const,
            value: undefined,
            reckoning: { status: "none" as const },
          },
        },
      ],
    });

    render(<Host />);

    await waitFor(() => expect(screen.getByText("Current plot")).toBeTruthy());
    expect(
      screen.getByText("Current plot").querySelector("[data-held-mark]"),
    ).toBeNull();
    expect(screen.queryByText(heldWord("disconnected"))).toBeNull();
    expect(screen.queryByText(heldWord("held"))).toBeNull();
    await act(async () => {});
  });
});

describe("the board's layout", () => {
  it("draws every plot in a square cell of one grid, its heading above the square", async () => {
    contributeTwo();
    const { container } = render(<Host />);

    await act(async () => {});
    const board = container.querySelector<HTMLElement>("[data-plot-board]");
    const cells = board?.querySelectorAll("[data-plot-cell]") ?? [];
    expect(cells).toHaveLength(2);
    for (const cell of cells) {
      expect(cell.querySelector("[data-plot-heading]")).not.toBeNull();
      expect(cell.querySelector("[data-plot-square]")?.childElementCount).toBe(
        1,
      );
    }
  });

  it("keeps the heading's height out of the plot, so a cell measured at another size restyles no mark", async () => {
    contributeTwo();
    const { container } = render(<Host />);

    await act(async () => {});
    const squares =
      container.querySelectorAll<HTMLElement>("[data-plot-square]");
    expect(squares).toHaveLength(2);
    for (const square of squares)
      expect(square.style.getPropertyValue("--grid-square-heading")).toBe(
        "initial",
      );
  });

  it("sizes a single row of plots from the height of the size container it sits in", () => {
    expect(plotRowWidth(3)).toBe("calc(3 * 100cqh + 2 * var(--gap-related))");
  });

  it("gives a wide plot two squares of that row", () => {
    expect(plotRowWidth(3, true)).toBe(plotRowWidth(4));
  });

  describe("a board fitted to a height, one of its plots twice as wide as tall", () => {
    const fitted = (width: number, room: number) =>
      fittedBoardSize(3, width, room, false, true);

    it("sets the two squares over the wide plot when the room is about as tall as wide", () => {
      const { width, height } = fitted(400, 460);
      expect(width).toBe(400);
      // 196 px squares and a wide plot half a gap taller than one, each row under its heading.
      expect(height).toBe(2 * (196 + 25) + 8 + 4 + 4);
    });

    it("sets all three in one row when the room is short, the wide one in two places", () => {
      const { width, height } = fitted(1000, 160);
      expect(height).toBeLessThanOrEqual(160);
      expect(width).toBeGreaterThan(4 * 120);
    });

    it("stands the wide plot half as tall as the squares in a single column", () => {
      expect(fitted(160, 2000).height).toBe(2.5 * 160 + 3 * 25 + 2 * 8);
    });

    it("never takes more than the width and the room, however they are shaped", () => {
      for (let width = 300; width <= 1400; width += 100)
        for (let room = 200; room <= 900; room += 100) {
          const size = fitted(width, room);
          expect(size.width).toBeLessThanOrEqual(width);
          expect(size.height).toBeLessThanOrEqual(room);
        }
    });
  });

  describe("the wide place", () => {
    const show = async (yDomain: [number, number]) => {
      const frame: PlotEntry["frame"] = {
        kind: "spatial",
        xDomain: [0, 200],
        xUnit: "m",
        yDomain,
        yUnit: "m",
      };
      registerContribution({
        id: "wide-plot",
        contributes: "plots",
        compute: () => [
          {
            subject: "wide",
            title: "Wide",
            frame,
            layers: ONE_MARK,
          },
        ],
      });
      const { container } = render(<Host wide="wide" />);
      await act(async () => {});
      const drawn = container.querySelector<HTMLElement>("[data-plot-square]");
      return drawn?.style.aspectRatio;
    };

    it.each([
      100, 200,
    ])("draws its plot twice as wide as tall whatever the frame's own shape, so a reading that changes the frame moves nothing (200 by %i)", async (tall) => {
      expect(await show([0, tall])).toBe("2 / 1");
    });
  });

  describe("a board fitted to a height", () => {
    it("sets four plots in one row under a short room, and asks for no more than that row", () => {
      // 4 across 400 px: 94 px squares, untitled; two rows in 120 px would give 56.
      expect(fittedBoardSize(4, 400, 120)).toEqual({ width: 400, height: 94 });
    });

    it("stacks plots in a tall, narrow room at the width's size, with no gaps between them", () => {
      // One column 140 wide: 140 px squares, titled (140 + 25 a row), well short of the 1000 px room.
      expect(fittedBoardSize(3, 140, 1000).height).toBe(3 * 165 + 2 * 8);
    });

    it("keeps every heading row while a plot is held", () => {
      expect(fittedBoardSize(4, 400, 120, true).height).toBe(94 + 25);
    });

    it("packs its columns when the room runs out before the width, leaving the spare width to the host", () => {
      // 2 by 2 in a 400 px room: 171 px titled squares, 350 px across of the 600; four in a row would be 144.
      expect(fittedBoardSize(4, 600, 400)).toEqual({ width: 350, height: 400 });
    });
  });

  it("gives each plot's heading row to the square when the square is too small for a title", async () => {
    registerContribution({
      id: "titled-plot",
      contributes: "plots",
      compute: () => [
        { subject: "titled", title: "Titled", frame: FRAME, layers: ONE_MARK },
      ],
    });
    const { container } = render(<Host />);
    await waitFor(() =>
      expect(container.querySelector("[data-plot-heading]")).not.toBeNull(),
    );
    expect(
      container
        .querySelector("[data-plot-heading]")
        ?.hasAttribute("data-grid-square-heading"),
    ).toBe(true);
    const css = Array.from(document.querySelectorAll("style"))
      .map((el) => el.textContent)
      .join("\n");
    expect(css).toContain("@container (width < 128px)");
  });
});
