import { render, screen } from "@ksp-gonogo/sitrep-sdk/testing";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { installFixedSizeResizeObserver } from "../testing";
import { ChartMarks } from "./ChartMarksProvider";
import { type ChartMark, clusterMarks } from "./chartMarks";
import { Graph } from "./Graph";
import type { ChartSeries } from "./LineChart";

const mark = (x: number, n: number): ChartMark => ({
  id: `s${n}`,
  x,
  label: String(n),
  name: `Step ${n}`,
});

const pixels = (x: number) => x;

describe("clusterMarks", () => {
  it("leaves marks with room for a label each apart", () => {
    const out = clusterMarks([mark(10, 1), mark(60, 2)], pixels, [0, 100], 100);
    expect(out.map((c) => c.label)).toEqual(["1", "2"]);
  });

  it("gives marks too close for a label each one label naming them all", () => {
    const out = clusterMarks([mark(52, 3), mark(50, 2)], pixels, [0, 100], 100);
    expect(out).toHaveLength(1);
    expect(out[0].label).toBe("2, 3");
    expect(out[0].name).toBe("Step 2; Step 3");
    expect(out[0].lines).toEqual([50, 52]);
  });

  it("sets the label of a mark at the right edge to its left, clear of the one before", () => {
    const out = clusterMarks(
      [mark(88, 1), mark(100, 2)],
      pixels,
      [0, 100],
      100,
    );
    expect(out).toHaveLength(1);
    expect(out[0].to).toBeLessThanOrEqual(100);
  });

  it("leaves out a mark outside the x domain", () => {
    const out = clusterMarks(
      [mark(-1, 1), mark(101, 2)],
      pixels,
      [0, 100],
      100,
    );
    expect(out).toEqual([]);
  });
});

const LINE: ChartSeries = {
  id: "alt",
  label: "Altitude",
  axis: "primary",
  color: "var(--color-go-text)",
  data: { x: [0, 1, 2, 3], y: [0, 1, 4, 9] },
};

describe("a graph's marks", () => {
  let uninstall: () => void;
  beforeEach(() => {
    uninstall = installFixedSizeResizeObserver({ width: 400, height: 200 });
  });
  afterEach(() => uninstall());

  it("draws each as a line with its label, named and reachable from the keyboard", () => {
    const { container } = render(
      <ChartMarks marks={[mark(1, 1), mark(2, 2), mark(9, 3)]}>
        <Graph chrome="bare" series={[LINE]} xKind="value" xDomain={[0, 3]} />
      </ChartMarks>,
    );
    const first = screen.getByRole("img", { name: "Step 1" });
    expect(first.querySelector("line")).not.toBeNull();
    expect(first.querySelector("text")?.textContent).toBe("1");
    expect(first.getAttribute("tabindex")).toBe("0");
    expect(container.querySelectorAll("[data-chart-mark]")).toHaveLength(2);
  });
});
