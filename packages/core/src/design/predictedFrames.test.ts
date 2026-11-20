// @vitest-environment node
import { type PlanStep, predict } from "@ksp-gonogo/prediction";
import { describe, expect, it } from "vitest";
import { predictionInput } from "./editorAdapter";
import { editorReadings } from "./editorFixture";
import { designFrames } from "./predictedFrames";

const steps: PlanStep[] = [
  { id: "up", kind: "launch", inputs: { heading: 90, clearAltitude: 10_000 } },
  {
    id: "orbit",
    kind: "reach-orbit",
    inputs: { body: "Kerbin", periapsis: 80_000 },
  },
];

interface Frame {
  topic: string;
  payload: {
    parts?: Array<{
      id: string;
      resources?: Record<string, { amount: number }>;
    }>;
    currentStage?: number;
  };
  meta: { validAt: number };
}

describe("a predicted flight as Topic frames", () => {
  it("drops a stage's parts from vessel.parts when it fires, and drains the tanks as the model does", async () => {
    const { craft, parts, physics, launch, body } =
      editorReadings("editor-two-stage");
    const input = predictionInput(craft, parts, physics, launch, body, steps);
    if (typeof input === "string") throw new Error(input);
    const prediction = await predict(input, { batches: 0 });
    if (!prediction) throw new Error("cancelled");
    const run = prediction.runs[prediction.centre];
    const frames: Frame[] = designFrames({
      baseUt: 1_000,
      craft,
      parts,
      body: { name: "Kerbin", index: 1, atmosphereDepth: 70_000 },
      run,
      steps,
    }).frames.map((f) => JSON.parse(f));

    const partFrames = frames.filter((f) => f.topic === "vessel.parts");
    const staged = run.stages[1];
    const before = partFrames.filter((f) => f.meta.validAt < 1_000 + staged.t);
    const after = partFrames.filter((f) => f.meta.validAt >= 1_000 + staged.t);
    expect(before.every((f) => f.payload.parts?.length === 25)).toBe(true);
    /* The decoupler takes the lower tank, its engine and twelve fins: fifteen parts. */
    expect(after.length).toBeGreaterThan(0);
    expect(after.every((f) => f.payload.parts?.length === 10)).toBe(true);
    /* The first frame after the stage fires arrives with it, not seconds later. */
    expect(after[0].meta.validAt - (1_000 + staged.t)).toBeLessThan(0.6);

    const lowerTank = (f: Frame) =>
      f.payload.parts?.find((p) => (p.resources?.LiquidFuel?.amount ?? 0) > 100)
        ?.resources?.LiquidFuel?.amount;
    expect(lowerTank(before[0])).toBe(180);
    const fuel = (f: Frame) =>
      (f.payload.parts ?? []).reduce(
        (sum, p) => sum + (p.resources?.LiquidFuel?.amount ?? 0),
        0,
      );
    expect(fuel(before[before.length - 1])).toBeLessThan(fuel(before[0]) / 2);
    expect(fuel(after[after.length - 1])).toBeCloseTo(0, 3);
  });
});
