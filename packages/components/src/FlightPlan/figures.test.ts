import { value } from "@ksp-gonogo/sitrep-sdk";
import { describe, expect, it } from "vitest";
import { foldPhases, isFlat, mergeFigures } from "./figures";
import { type PlanPhase, planPhases } from "./phases";
import type { PlanStep } from "./plan";

const line = (id: string) => ({
  id,
  label: id,
  source: { topic: "vessel.flight", field: id },
});

describe("figures of one subject", () => {
  it("draw one chart, with the unit the first entry that names one gives", () => {
    const merged = mergeFigures([
      { subject: "charge", series: [line("charge")] },
      {
        subject: "charge",
        source: "Life support",
        series: [line("net")],
        unit: "EC",
      },
      { subject: "speed", series: [line("speed")], unit: "m/s" },
    ]);
    expect(merged.map((m) => m.subject)).toEqual(["charge", "speed"]);
    expect(merged[0].series.map((s) => s.id)).toEqual(["charge", "net"]);
    expect(merged[0].unit).toBe("EC");
    // The chart is the first entry's, so a mod adding a line to it does not take the heading.
    expect(merged[0].source).toBeUndefined();
  });
});

describe("a figure asked for only in the row", () => {
  it("keeps its readout and its mark of being row-only through the merge", () => {
    const [figure] = mergeFigures([
      {
        subject: "twr",
        series: [line("twr")],
        row: { label: "TWR", readout: "first", only: true },
      },
    ]);
    expect(figure.row).toEqual({ label: "TWR", readout: "first", only: true });
  });
});

const phase = (label: string, from: number, to: number): PlanPhase => ({
  stepId: label,
  kind: label,
  label,
  from,
  to,
});

describe("the strip of steps over a chart", () => {
  it("gives each step its own label while each is wide enough", () => {
    const segments = foldPhases(
      [phase("Launch", 0, 50), phase("Land", 50, 100)],
      [0, 100],
      600,
    );
    expect(segments.map((s) => s.labels)).toEqual([["Launch"], ["Land"]]);
  });

  it("folds a step too thin to hold its name into the step after it", () => {
    const segments = foldPhases(
      [
        phase("Launch", 0, 1),
        phase("Reach orbit", 1, 5),
        phase("Transfer", 5, 260),
      ],
      [0, 260],
      400,
    );
    expect(segments).toHaveLength(1);
    expect(segments[0].labels).toEqual(["Launch", "Reach orbit", "Transfer"]);
    expect(segments[0].from).toBe(0);
    expect(segments[0].to).toBe(260);
  });

  it("folds a thin step at the end into the step before it", () => {
    const segments = foldPhases(
      [phase("Transfer", 0, 250), phase("Land", 250, 251)],
      [0, 251],
      400,
    );
    expect(segments.map((s) => s.labels)).toEqual([["Transfer", "Land"]]);
    expect(segments[0].to).toBe(251);
  });

  it("draws nothing before the strip has a width", () => {
    expect(foldPhases([phase("Launch", 0, 10)], [0, 10], 0)).toEqual([]);
  });
});

describe("each step as a stretch of the prediction", () => {
  const steps: PlanStep[] = [
    { id: "a", kind: "launch", inputs: {}, intents: [] },
    {
      id: "b",
      kind: "reach-orbit",
      inputs: { periapsis: value("m", 80_000) },
      intents: [],
    },
    { id: "c", kind: "transfer", inputs: {}, intents: [] },
  ];

  it("begins each step when the one before it was met, counted from the prediction's start", () => {
    const phases = planPhases(
      steps,
      new Map([
        ["a", 50],
        ["b", 280],
        ["c", 900],
      ]),
      1_000,
    );
    expect(phases.map((p) => [p.stepId, p.from, p.to])).toEqual([
      ["a", 1_000, 1_050],
      ["b", 1_050, 1_280],
      ["c", 1_280, 1_900],
    ]);
  });

  it("leaves out a step the run did not reach", () => {
    const phases = planPhases(
      steps,
      new Map([
        ["a", 50],
        ["b", undefined],
      ]),
      0,
    );
    expect(phases.map((p) => p.stepId)).toEqual(["a"]);
  });
});

describe("a line with nothing to read", () => {
  const of = (y: number[]) => ({ data: { x: y.map((_, i) => i), y } });

  it("is one that holds a single figure throughout", () => {
    expect(isFlat(of([215, 215, 215, 215]))).toBe(true);
    expect(isFlat(of([0, 0, 0]))).toBe(true);
  });

  it("is not one that moves, or one with a single sample", () => {
    expect(isFlat(of([215, 214, 212]))).toBe(false);
    expect(isFlat(of([215]))).toBe(false);
  });
});
