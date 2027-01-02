import { act, render, screen } from "@ksp-gonogo/sitrep-sdk/testing";
import { describe, expect, it } from "vitest";
import { Grid } from "./Grid";
import {
  squareAreaRules,
  squareColumnChoices,
  squareHeadingAllowance,
  squareHeadingRules,
} from "./gridSquares";

/**
 * jsdom lays nothing out, so the two widths the grid compares are stated. Calls
 * `during` with them in place, and with a list that fills with "read" for each
 * width read and "write" for each change to a grid's own attributes.
 */
async function withStatedWidths(
  contentWidth: number,
  boxWidth: number,
  during: (steps: string[]) => Promise<void> | void,
) {
  const proto = HTMLElement.prototype;
  const steps: string[] = [];
  const stated = (width: number) => ({
    configurable: true,
    get: () => {
      steps.push("read");
      return width;
    },
  });
  Object.defineProperty(proto, "offsetWidth", stated(contentWidth));
  Object.defineProperty(proto, "clientWidth", stated(boxWidth));
  const { removeAttribute, setAttribute } = proto;
  proto.removeAttribute = function (name) {
    steps.push("write");
    removeAttribute.call(this, name);
  };
  proto.setAttribute = function (name, value) {
    steps.push("write");
    setAttribute.call(this, name, value);
  };
  try {
    await during(steps);
  } finally {
    proto.removeAttribute = removeAttribute;
    proto.setAttribute = setAttribute;
    Reflect.deleteProperty(proto, "offsetWidth");
    Reflect.deleteProperty(proto, "clientWidth");
  }
}

/** The grids are measured together once the pass that drew them is over. */
const measured = () => act(async () => {});

async function renderLabelValue(contentWidth: number, boxWidth: number) {
  await withStatedWidths(contentWidth, boxWidth, async () => {
    render(
      <Grid data-testid="grid" cols="auto 1fr">
        <span>Margin</span>
        <span>9.4 dB</span>
      </Grid>,
    );
    await measured();
  });
  return screen.getByTestId("grid");
}

describe("Grid", () => {
  it("stacks a label and value grid whose two columns overflow it", async () => {
    expect(await renderLabelValue(120, 80)).toHaveAttribute(
      "data-grid-stacked",
    );
  });

  it("keeps a label and value grid in two columns where both fit, or only just run into the gutter", async () => {
    expect(await renderLabelValue(86, 80)).not.toHaveAttribute(
      "data-grid-stacked",
    );
  });

  it("keeps a marked figure on one line beside its label, and lets it wrap once stacked", async () => {
    const figure = (
      <Grid cols="auto 1fr" data-grid-clipped="">
        <span>Peak heat</span>
        <span>
          <span data-grid-whole="">1358 °C, 49% of limit</span>
        </span>
      </Grid>
    );
    const space = async (needed: number) => {
      let found = "";
      await withStatedWidths(needed, 80, async () => {
        const { unmount } = render(figure);
        await measured();
        found = getComputedStyle(
          screen.getByText("1358 °C, 49% of limit"),
        ).whiteSpace;
        unmount();
      });
      return found;
    };
    expect(await space(60)).toBe("nowrap");
    expect(await space(120)).toBe("normal");
  });

  it("measures every label and value grid drawn in one pass in two layouts, however many there are", async () => {
    const rows = (value: string) =>
      ["a", "b", "c", "d", "e"].map((name) => (
        <Grid key={name} cols="auto 1fr">
          <span>Margin</span>
          <span>{value}</span>
        </Grid>
      ));
    await withStatedWidths(120, 80, async (steps) => {
      const { rerender } = render(<div>{rows("9.4 dB")}</div>);
      await measured();
      /* A read that follows a write lays the page out again, so the runs of reads are the layouts forced. */
      const layouts = (from: number) =>
        steps
          .slice(from)
          .filter(
            (step, index, all) => step === "read" && all[index - 1] !== "read",
          ).length;
      expect(layouts(0)).toBe(2);

      const afterFirst = steps.length;
      rerender(<div>{rows("9.4 dB")}</div>);
      await measured();
      expect(steps.slice(afterFirst)).not.toContain("read");

      const afterSame = steps.length;
      rerender(<div>{rows("12.8 dB")}</div>);
      await measured();
      expect(layouts(afterSame)).toBe(2);
    });
  });

  it("is not measured again for a figure that only changed digits, and is once the figure is longer or drawn another way", async () => {
    const row = (value: string, width?: number) => (
      <Grid cols="auto 1fr">
        <span>Height</span>
        <span style={{ minWidth: width }}>{value}</span>
      </Grid>
    );
    await withStatedWidths(60, 80, async (steps) => {
      const { rerender } = render(row("724 m", 10));
      const readsFor = async (next: ReturnType<typeof row>) => {
        const from = steps.length;
        rerender(next);
        await measured();
        return steps.slice(from).includes("read");
      };
      await measured();
      expect(await readsFor(row("698 m", 10))).toBe(false);
      expect(await readsFor(row("1698 m", 10))).toBe(true);
      expect(await readsFor(row("1698 m", 90))).toBe(true);
    });
  });

  it("is not measured again when only the words of a tooltip or a spoken label changed", async () => {
    const row = (bands: string) => (
      <Grid cols="auto 1fr">
        <span>Prediction</span>
        <span role="img" data-tooltip={`bands at ${bands}`} aria-label={bands}>
          1.2 km
        </span>
      </Grid>
    );
    await withStatedWidths(60, 80, async (steps) => {
      const { rerender } = render(row("640 metres"));
      await measured();
      const from = steps.length;
      rerender(row("1,738 metres > 2 km"));
      await measured();
      expect(steps.slice(from)).not.toContain("read");
    });
  });

  it("measures each length of a figure once, however often it goes back and forth between them", async () => {
    const row = (value: string) => (
      <Grid data-testid="grid" cols="auto 1fr">
        <span>Time to impact</span>
        <span>{value}</span>
      </Grid>
    );
    await withStatedWidths(60, 80, async (steps) => {
      const { rerender } = render(row("1.25 km"));
      await measured();
      rerender(row("1.2 km"));
      await measured();
      const afterBoth = steps.length;
      for (const value of ["1.19 km", "1.1 km", "1.09 km", "1 km", "0.9 km"]) {
        rerender(row(value));
        await measured();
      }
      /* Only "1 km" is a length not drawn before. */
      const read = steps.slice(afterBoth).filter((step) => step === "read");
      expect(read).toHaveLength(2);
    });
  });

  it("stacks and unstacks with a figure whose lengths were measured before", async () => {
    const row = (value: string) => (
      <Grid data-testid="grid" cols="auto 1fr">
        <span>Time to impact</span>
        <span>{value}</span>
      </Grid>
    );
    const { rerender } = render(<div />);
    await withStatedWidths(60, 80, async () => {
      rerender(row("9 km"));
      await measured();
    });
    await withStatedWidths(120, 80, async () => {
      rerender(row("9.25 km"));
      await measured();
    });
    expect(screen.getByTestId("grid")).toHaveAttribute("data-grid-stacked");
    rerender(row("8 km"));
    await measured();
    expect(screen.getByTestId("grid")).not.toHaveAttribute("data-grid-stacked");
    rerender(row("8.75 km"));
    await measured();
    expect(screen.getByTestId("grid")).toHaveAttribute("data-grid-stacked");
  });

  it("keeps each cell at its own width at its column's start with justify start, and stretches by default", () => {
    const { rerender } = render(
      <Grid data-testid="grid" cols="1fr 1fr">
        <span>a</span>
      </Grid>,
    );
    expect(screen.getByTestId("grid")).toHaveStyle({ justifyItems: "stretch" });
    rerender(
      <Grid data-testid="grid" cols="1fr 1fr" justify="start">
        <span>a</span>
      </Grid>,
    );
    expect(screen.getByTestId("grid")).toHaveStyle({ justifyItems: "start" });
  });

  it("renders its children", () => {
    render(
      <Grid cols="120px 1fr 60px">
        <span>Altimetry</span>
      </Grid>,
    );
    expect(screen.getByText("Altimetry")).toBeInTheDocument();
  });

  it("applies a fixed column template when cols is set", () => {
    render(
      <Grid cols="120px 1fr 60px" data-testid="grid">
        <span>a</span>
      </Grid>,
    );
    expect(screen.getByTestId("grid")).toHaveStyle({
      gridTemplateColumns: "120px 1fr 60px",
    });
  });

  it("applies an auto-fill template, capped at the container, when minColWidth is set", () => {
    render(
      <Grid minColWidth="200px" data-testid="grid">
        <span>a</span>
      </Grid>,
    );
    expect(screen.getByTestId("grid")).toHaveStyle({
      gridTemplateColumns: "repeat(auto-fill, minmax(min(200px, 100%), 1fr))",
    });
  });

  it("auto-fits where fit is set, so a lone cell takes the row", () => {
    render(
      <Grid minColWidth="7rem" fit data-testid="grid">
        <span>a</span>
      </Grid>,
    );
    expect(screen.getByTestId("grid")).toHaveStyle({
      gridTemplateColumns: "repeat(auto-fit, minmax(min(7rem, 100%), 1fr))",
    });
  });

  it("stretches its cells to a row's height on align=stretch", () => {
    render(
      <Grid align="stretch" data-testid="grid">
        <span>a</span>
      </Grid>,
    );
    expect(screen.getByTestId("grid")).toHaveStyle({ alignItems: "stretch" });
  });

  describe("squares", () => {
    /** Every styled-components rule the render injected, as one string. */
    const injectedCss = () =>
      Array.from(document.querySelectorAll("style"))
        .map((el) => el.textContent)
        .join("\n");

    it("offers only the column counts that save a row", () => {
      expect(squareColumnChoices(3).map((c) => c.cols)).toEqual([1, 2, 3]);
      expect(squareColumnChoices(4).map((c) => c.cols)).toEqual([1, 2, 4]);
    });

    it("makes every cell a size container its child can draw a square in", () => {
      const { container } = render(
        <Grid squares minColWidth="200px">
          <span>a</span>
          <span>b</span>
        </Grid>,
      );
      const grid = container.querySelector("[data-grid-squares]");
      expect(grid?.children).toHaveLength(2);
      expect(injectedCss()).toMatch(/>\*\{container-type:size;/);
    });

    it("keeps its own counts out of its cells, so a change of size restyles no cell's content", () => {
      const { container } = render(
        <Grid squares minColWidth="200px">
          <span>a</span>
        </Grid>,
      );
      const cell = container.querySelector("[data-grid-squares] > *");
      if (!cell) throw new Error("the grid drew no cell");
      const style = getComputedStyle(cell);
      for (const name of ["--cell", "--cols", "--rows"])
        expect(style.getPropertyValue(name)).toBe("");
    });

    it("picks its columns from the shape of the space it is given", () => {
      render(
        <Grid squares minColWidth="200px" squareHeadingPx={17}>
          <span>a</span>
          <span>b</span>
          <span>c</span>
        </Grid>,
      );
      expect(injectedCss()).toContain(
        "@container grid-squares (aspect-ratio >= 1.32) and ((width >= calc(3 * 200px + 16px)) or (height < calc(2 * (200px + 25px) + 8px)))",
      );
    });

    it("sets four cells in one row when the area is too short for two rows of minimum squares, however narrow the columns", () => {
      render(
        <Grid squares minColWidth="200px" squareHeadingPx={17}>
          <span>a</span>
          <span>b</span>
          <span>c</span>
          <span>d</span>
        </Grid>,
      );
      expect(injectedCss()).toContain(
        "@container grid-squares (aspect-ratio >= 1.76) and ((width >= calc(4 * 200px + 24px)) or (height < calc(2 * (200px + 25px) + 8px)))",
      );
    });

    it("lets a container replace the height it asks for, and never asks for a square taller than its size container", () => {
      render(
        <Grid squares minColWidth="200px">
          <span>a</span>
        </Grid>,
      );
      expect(injectedCss()).toContain("min-height:var(--grid-squares-height,");
      expect(injectedCss()).toMatch(/min\(var\(--cell\),\s*200px,\s*100cqh/);
    });
    it("asks only for rows at minRowHeight when its cells fill the grid, and scrolls them in the room it is given", () => {
      render(
        <Grid squares minColWidth="88px" minRowHeight="48px" data-testid="grid">
          <span>a</span>
          <span>b</span>
          <span>c</span>
        </Grid>,
      );
      expect(injectedCss()).toContain(
        "min-height:var(--grid-squares-height, calc(var(--rows) * (48px + 0px)",
      );
      expect(squareAreaRules(3, "88px", 0, "8px", "48px")).not.toContain(
        "100cqh",
      );
      expect(injectedCss()).toContain(
        "(height < calc(1 * (48px + 8px) + 0px))",
      );
      const root = screen.getByTestId("grid");
      expect(root).toHaveStyle({ minHeight: "48px" });
      expect(
        root.querySelector("[data-scroll-area-inner] [data-grid-squares]"),
      ).not.toBeNull();
    });

    describe("with one cell two squares wide", () => {
      it("counts it as two places in a row and as about half a row in a single column", () => {
        expect(squareColumnChoices(3, true)).toEqual([
          { cols: 1, rows: 2.56 },
          { cols: 2, rows: 2 },
          { cols: 4, rows: 1 },
        ]);
        expect(squareColumnChoices(3).map((c) => c.rows)).toEqual([3, 2, 1]);
      });

      it("spans that cell alone, and lets a later one fill a place left beside it", () => {
        render(
          <Grid squares minColWidth="200px" doubleSquareIndex={2}>
            <span>a</span>
            <span>b</span>
            <span>c</span>
          </Grid>,
        );
        const css = injectedCss();
        expect(css).toMatch(/:nth-child\(3\)\{grid-column:span 2;\}/);
        expect(css).not.toMatch(/:nth-child\([12]\)\{grid-column/);
        expect(css).toContain("grid-auto-flow:dense");
        expect(css).toMatch(
          /grid-template-rows:minmax\(0,\s*1fr\) minmax\(0,\s*1fr\) minmax\(0,\s*0\.56fr\)/,
        );
      });

      it("spans nothing when no child has the place named", () => {
        render(
          <Grid squares minColWidth="210px" doubleSquareIndex={5}>
            <span>a</span>
            <span>b</span>
          </Grid>,
        );
        const own = injectedCss().split("2 * 210px")[1] ?? "";
        expect(own.split("}")[0]).not.toContain("span 2");
      });

      it("has the whole height when it is the only cell", () => {
        render(
          <Grid
            squares
            minColWidth="220px"
            squareHeadingPx={17}
            squareHeadingMinPx={128}
            doubleSquareIndex={0}
          >
            <span>a</span>
          </Grid>,
        );
        expect(squareColumnChoices(1, true)).toHaveLength(1);
        expect(injectedCss()).toMatch(/grid-template-rows:minmax\(0,\s*1fr\);/);
      });

      it("keeps its heading in a single column until the squares lose theirs", () => {
        const rules = squareHeadingRules(17, 128, {
          index: 2,
          count: 3,
          min: "200px",
        });
        // Half a square's height is enough for it, and only where there are two columns does it need a square's.
        expect(rules).toContain("(width < 128px) or (height < 89px)");
        expect(rules).toContain("(width < 256px) or (height < 153px)");
      });
    });

    it("has no scroller of its own without minRowHeight", () => {
      render(
        <Grid squares data-testid="grid">
          <span>a</span>
        </Grid>,
      );
      const root = screen.getByTestId("grid");
      expect(root.querySelector("[data-scroll-area-inner]")).toBeNull();
      expect(root.querySelector("[data-grid-squares]")).not.toBeNull();
    });

    it("gives a cell's content the room its heading takes", () => {
      render(
        <Grid squares squareHeadingPx={17}>
          <span>a</span>
        </Grid>,
      );
      expect(injectedCss()).toContain(
        "--grid-square-heading:calc(17px + var(--gap-related));",
      );
    });

    it("gives the heading band to the square in a cell too small for squareHeadingMinPx, and hides what is marked as the heading", () => {
      render(
        <Grid squares squareHeadingPx={17} squareHeadingMinPx={128}>
          <span>a</span>
        </Grid>,
      );
      const css = injectedCss();
      expect(css).toContain("@container (width < 128px) or (height < 153px)");
      expect(css).toMatch(
        /@container \(width < 128px\) or \(height < 153px\)\{[^@]*--grid-square-heading:0px;[^@]*\[data-grid-square-heading\]\{display:none;\}/,
      );
    });

    it("allows no heading band on a cell that has none", () => {
      expect(squareHeadingAllowance(0)).toBe("0px");
      expect(squareHeadingAllowance(17)).toBe("(17px + var(--gap-related))");
    });
  });
});
