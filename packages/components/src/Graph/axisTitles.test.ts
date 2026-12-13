import { describe, expect, it } from "vitest";
import { yAxisTitle } from "./axisTitles";
import type { GraphSeries } from "./types";

function titleFor(...labels: string[]): string | undefined {
  const series: GraphSeries[] = labels.map((label, i) => ({
    id: String(i),
    source: { topic: "vessel.flight", field: "altitudeAsl" },
    label,
  }));
  return yAxisTitle({
    axis: "primary",
    series,
    axes: series.map(() => "primary" as const),
    metaMap: new Map(),
    name: undefined,
    unit: "m",
    derive: true,
  });
}

describe("yAxisTitle", () => {
  it("names two readings of one quantity by the quantity", () => {
    expect(titleFor("Altitude (above terrain)", "Altitude (sea level)")).toBe(
      "Altitude (m)",
    );
  });

  it("joins two different quantities", () => {
    expect(titleFor("Altitude (sea level)", "Vertical speed")).toBe(
      "Altitude (sea level) / Vertical speed (m)",
    );
  });

  it("keeps the qualifier of a lone series", () => {
    expect(titleFor("Altitude (sea level)")).toBe("Altitude (sea level) (m)");
  });
});
