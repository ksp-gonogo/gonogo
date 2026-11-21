import { render } from "@ksp-gonogo/sitrep-sdk/testing";
import { describe, expect, it } from "vitest";
import { type ChartSeries, LineChart } from "./LineChart";

const band = (low: number, high: number): ChartSeries => ({
  id: `row-${low}`,
  label: `Row ${low}`,
  axis: "primary",
  color: "#4af",
  type: "band",
  data: { x: [0, 10], y: [low, low], y2: [high, high] },
});

const chart = (props: Partial<Parameters<typeof LineChart>[0]>) =>
  render(
    <LineChart
      series={[band(0.15, 0.85), band(1.15, 1.85)]}
      xDomain={[0, 10]}
      xKind="value"
      yDomainPrimary={[0, 2]}
      width={400}
      height={160}
      {...props}
    />,
  ).container;

const labels = (container: HTMLElement) =>
  [...container.querySelectorAll("text")].map((t) => t.textContent);

describe("a chart of rows", () => {
  it("puts the y ticks where it is told and writes each with the caller's own words", () => {
    const container = chart({
      yTickValues: [0.5, 1.5],
      yTickFormat: (v) => (v === 0.5 ? "Lower row" : "Upper row"),
    });
    expect(labels(container)).toEqual(
      expect.arrayContaining(["Lower row", "Upper row"]),
    );
  });

  it("gives two charts the same plot left edge when both ask for the same label gutter", () => {
    const left = (c: HTMLElement) =>
      Math.min(
        ...[...c.querySelectorAll("line")]
          .map((l) => Number(l.getAttribute("x1")))
          .filter((x) => x > 0),
      );
    const a = chart({ yGutter: 90, yTickFormat: () => "1" });
    const b = chart({ yGutter: 90, yTickFormat: () => "Row B" });
    expect(left(a)).toBe(left(b));
  });
});
