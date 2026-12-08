import type { ChartSeries } from "@ksp-gonogo/ui-kit";
import { describe, expect, it } from "vitest";
import { cutAtLeftEdge } from "./leftEdge";

const line = (
  data: ChartSeries["data"],
  type: ChartSeries["type"] = "line",
): ChartSeries => ({
  id: "a",
  label: "a",
  axis: "primary",
  color: "red",
  type,
  data,
});

const cut = (series: ChartSeries, edge: number) =>
  cutAtLeftEdge([series], edge)[0].data;

describe("cutAtLeftEdge", () => {
  it("moves the sample before the edge onto it, at the line's value there", () => {
    const data = cut(line({ x: [0, 10, 20], y: [100, 200, 300] }), 5);

    expect(data.x).toEqual([5, 10, 20]);
    expect(data.y).toEqual([150, 200, 300]);
  });

  it("holds a step's value to the edge", () => {
    const data = cut(line({ x: [0, 10], y: [1, 2] }, "step"), 5);

    expect(data.y).toEqual([1, 2]);
  });

  it("draws nothing across a hole in the record", () => {
    const data = cut(line({ x: [0, 10], y: [1, 2], breaks: [1] }), 5);

    expect(data.y).toEqual([Number.NaN, 2]);
  });

  it("draws nothing across a gap that holds more than one orbit", () => {
    const data = cut(
      line({
        x: [0, 10],
        y: [1, 2],
        bridges: [
          {
            to: 1,
            t: [5],
            v: [3],
            basis: "live-run",
            swing: { lo: 0, hi: 4 },
          },
        ],
      }),
      5,
    );

    expect(data.x).toEqual([5, 10]);
    expect(data.y).toEqual([Number.NaN, 2]);
  });

  it("follows the model's path where one bridges the pair", () => {
    const data = cut(
      line({
        x: [0, 10],
        y: [0, 0],
        bridges: [{ to: 1, t: [2, 8], v: [20, 80], basis: "conic" as never }],
      }),
      5,
    );

    expect(data.y[0]).toBe(50);
    expect(data.bridges?.[0]).toMatchObject({ t: [8], v: [80] });
  });

  it("leaves a series that starts inside the plot alone", () => {
    const series = line({ x: [10, 20], y: [1, 2] });

    expect(cutAtLeftEdge([series], 5)[0]).toBe(series);
  });
});
