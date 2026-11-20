// @vitest-environment node
import { type PlanStep, predict } from "@ksp-gonogo/prediction";
import { describe, expect, it } from "vitest";
import { predictionInput } from "./editorAdapter";
import { editorReadings } from "./editorFixture";

const steps: PlanStep[] = [
  { id: "up", kind: "launch", inputs: { heading: 90, clearAltitude: 10_000 } },
];

async function flown(name: "editor-scripted-launch" | "editor-two-stage") {
  const { craft, parts, physics, launch, body } = editorReadings(name);
  const input = predictionInput(craft, parts, physics, launch, body, steps);
  if (typeof input === "string") throw new Error(input);
  const prediction = await predict(input, { batches: 0 });
  if (!prediction) throw new Error("cancelled");
  return {
    chutes: input.craft.parts.filter((p) => p.parachute),
    run: prediction.runs[prediction.centre],
  };
}

describe("a plan flown from the vehicle editor, on the way down", () => {
  it("stages on to the parachute of the one-stage craft, which comes down under it", async () => {
    const { chutes, run } = await flown("editor-scripted-launch");
    expect(chutes).toHaveLength(1);
    const after = run.stages.filter((m) => m.t > run.apex.t);
    expect(after.flatMap((m) => m.activated)).toContain(chutes[0].id);
    expect(run.outcome.kind).toBe("impact");
    if (run.outcome.kind !== "impact") return;
    // Under one canopy with most of its propellant unburnt.
    expect(run.outcome.speed).toBeLessThan(20);
  }, 60_000);

  it("stages nothing on the two-stage craft, which carries no parachute", async () => {
    const { chutes, run } = await flown("editor-two-stage");
    expect(chutes).toHaveLength(0);
    expect(run.stages.filter((m) => m.t > run.apex.t)).toHaveLength(0);
    expect(run.outcome.kind).toBe("impact");
  }, 60_000);
});
