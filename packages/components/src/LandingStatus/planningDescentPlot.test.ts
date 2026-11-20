import type { PlanningLanding } from "@ksp-gonogo/core";
import { describe, expect, it } from "vitest";
import { planningDescentPlot } from "./planningDescentPlot";

const landing = (over: Partial<PlanningLanding> = {}): PlanningLanding => ({
  run: 0,
  touchdown: { latitude: 0, longitude: 0, t: 60, speed: 8 },
  landed: 1,
  of: 1,
  descent: [
    { altitude: 9_000, speed: 100 },
    { altitude: 4_000, speed: 140 },
    { altitude: 0, speed: 8 },
  ],
  ...over,
});

describe("planningDescentPlot", () => {
  it("draws the descent as speed across and height up, with the touchdown speed", () => {
    const plot = planningDescentPlot(landing());
    expect(plot?.title).toBe("Descent profile");
    expect(plot?.frame.kind).toBe("spatial");
    const series = plot?.layers.find((l) => l.kind === "series");
    expect(series && "points" in series && series.points[1]).toEqual({
      x: 140,
      y: 4_000,
    });
    expect(plot?.layers.some((l) => l.kind === "caption")).toBe(true);
  });

  it("marks each canopy opening on the path", () => {
    const plot = planningDescentPlot(
      landing({
        chutes: {
          count: 1,
          semiDeployed: { t: 30, altitude: 4_000, speed: 140 },
          deployed: { t: 40, altitude: 900, speed: 30 },
        },
      }),
    );
    const marks = plot?.layers.filter((l) => l.kind === "annotation");
    expect(marks?.map((m) => m.id)).toEqual(["part-open", "full-open"]);
  });

  it("draws nothing for a run with no descent", () => {
    expect(planningDescentPlot(landing({ descent: [] }))).toBeUndefined();
    expect(
      planningDescentPlot(landing({ touchdown: undefined })),
    ).toBeUndefined();
  });
});
