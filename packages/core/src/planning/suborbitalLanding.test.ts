// @vitest-environment node

import { type PlanStep, predict } from "@ksp-gonogo/prediction";
import { keplerSource } from "@ksp-gonogo/prediction/testing";
import { value } from "@ksp-gonogo/sitrep-sdk";
import { describe, expect, it } from "vitest";
import { predictionInput } from "./editorAdapter";
import { editorReadings } from "./editorFixture";
import { neverFlown } from "./planningRun";

const launch: PlanStep = {
  id: "up",
  kind: "launch",
  inputs: { heading: value("°", 90), clearAltitude: value("m", 5_000) },
};
const stage: PlanStep = { id: "drop", kind: "stage", inputs: {} };
const land: PlanStep = { id: "down", kind: "land", inputs: { on: "Kerbin" } };

/** The recorded two-stage craft with the single-stage craft's parachute on its probe core, staged last. Its pilot drops the first stage with propellant still in it before the parachute opens. */
function upperStageParachute(
  steps: PlanStep[],
): Exclude<ReturnType<typeof predictionInput>, string> {
  const input = inputFor("editor-two-stage", steps);
  const chute = inputFor("editor-scripted-launch", steps).craft.parts.find(
    (p) => p.parachute,
  );
  const root = input.craft.parts.find((p) => p.parentId === null);
  if (!chute || !root) throw new Error("no parachute or no root part");
  return {
    ...input,
    craft: {
      ...input.craft,
      parts: [
        ...input.craft.parts.map((p) =>
          p.stage < 0 ? p : { ...p, stage: p.stage + 1 },
        ),
        { ...chute, parentId: root.id, stage: 0 },
      ],
    },
  };
}

function inputFor(
  name: "editor-scripted-launch" | "editor-two-stage",
  steps: PlanStep[],
) {
  const { craft, parts, physics, launch: pad, body } = editorReadings(name);
  const input = predictionInput(craft, parts, physics, pad, body, steps);
  if (typeof input === "string") throw new Error(input);
  return input;
}

/** The plan flown from the editor, as Planning flies it, by a craft whose every part survives meeting the ground at 20 m/s. */
async function flown(
  steps: PlanStep[],
  input = inputFor("editor-scripted-launch", steps),
) {
  const craftThatSurvives = {
    ...input.craft,
    parts: input.craft.parts.map((p) => ({ ...p, crashTolerance: 20 })),
  };
  const prediction = await predict(
    { ...input, craft: craftThatSurvives },
    { paths: keplerSource, batches: 0 },
  );
  if (!prediction) throw new Error("cancelled");
  const run = prediction.runs[prediction.centre];
  return {
    run,
    cost: prediction.feasibility.find((f) => f.stepId === "down")?.dvUsed,
    at: (id: string) => run.steps.find((s) => s.stepId === id)?.reachedAt,
  };
}

describe("a landing on the launch body with no orbit before it", () => {
  it("is met when the craft comes down under the parachute a Stage step armed", async () => {
    const steps = [launch, stage, land];
    const { run, at } = await flown(steps);
    expect(neverFlown(run, steps)).toEqual([]);
    expect(at("drop")).toBe(at("up"));
    expect(run.outcome.kind).toBe("impact");
    expect(at("down")).toBe(run.outcome.t);
  }, 60_000);

  it("is met with no Stage step, under the parachute the pilot stages on to", async () => {
    const { run, at } = await flown([launch, land]);
    expect(at("down")).toBe(run.outcome.t);
  }, 60_000);

  it("uses no Δv, whatever propellant went with the stage dropped on the way down", async () => {
    const steps = [launch, land];
    const { run, at, cost } = await flown(steps, upperStageParachute(steps));
    expect(at("down")).toBe(run.outcome.t);
    expect(run.stages.length).toBeGreaterThan(2);
    const left = (id: string) =>
      run.steps.find((s) => s.stepId === id)?.dvLeft ?? Number.NaN;
    expect(left("up") - left("down")).toBeGreaterThan(100);
    expect(cost).toEqual({ median: 0, min: 0, max: 0 });
  }, 60_000);

  it("is flown and not met by a craft with no parachute", async () => {
    const steps = [launch, land];
    const { run, at } = await flown(steps, inputFor("editor-two-stage", steps));
    expect(neverFlown(run, steps)).toEqual([]);
    expect(at("down")).toBeUndefined();
  }, 60_000);
});
