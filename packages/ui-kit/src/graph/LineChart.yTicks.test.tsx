import { render } from "@ksp-gonogo/sitrep-sdk/testing";
import { describe, expect, it } from "vitest";
import { LineChart } from "./LineChart";

function yLabels(
  low: number,
  height: number,
  high = 80_000,
): { labels: string[]; lines: number } {
  const x = Array.from({ length: 40 }, (_, i) => i);
  const y = x.map((i) => low + (i / 39) * (high - low));
  const { container } = render(
    <LineChart
      series={[
        {
          id: "a",
          label: "A",
          axis: "primary",
          color: "#4fb3ff",
          data: { x, y },
        },
      ]}
      xKind="value"
      xDomain={[0, 39]}
      width={400}
      height={height}
      crosshair={false}
    />,
  );
  const texts = [...container.querySelectorAll("text")]
    .map((t) => t.textContent ?? "")
    .filter((t) => /^-?\d[\d.]*k?$/.test(t));
  return { labels: texts, lines: container.querySelectorAll("line").length };
}

describe("the y axis of a chart", () => {
  it("is drawn from zero, with its 0 tick, when the values begin a hair above it", () => {
    const { labels } = yLabels(30, 200);
    expect(labels).toContain("0");
  });

  it("labels the ticks at an even stride from the floor when they cannot all be", () => {
    const { labels } = yLabels(0, 90);
    // The floor and every second rung: never a gap on one side and a pair on the other.
    expect(labels[0]).toBe("0");
    const values = labels.map((l) => (l === "0" ? 0 : Number.parseFloat(l)));
    const steps = values.slice(1).map((v, i) => v - values[i]);
    expect(new Set(steps).size).toBe(1);
  });

  it("keeps about as many ticks as its height suits when it starts at zero", () => {
    // A floor and one rung is what the coarsest even step gives at this height.
    expect(yLabels(5, 200, 950).labels).toEqual([
      "0",
      "200",
      "400",
      "600",
      "800",
    ]);
    expect(yLabels(5, 240, 950).labels).toEqual(["0", "250", "500", "750"]);
  });
});
