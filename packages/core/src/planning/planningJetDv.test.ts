// @vitest-environment node

import { type PlanStep, predict } from "@ksp-gonogo/prediction";
import { keplerSource } from "@ksp-gonogo/prediction/testing";
import { value } from "@ksp-gonogo/sitrep-sdk";
import { describe, expect, it } from "vitest";
import { padDvInSpace, predictionInput } from "./editorAdapter";
import { editorReadings } from "./editorFixture";
import { withRapiers } from "./jetFixture";
import { planningFrames } from "./predictedFrames";

const steps: PlanStep[] = [
  {
    id: "up",
    kind: "launch",
    inputs: { heading: value("°", 90), clearAltitude: value("m", 150) },
  },
];

const none = value("m/s", 0);

interface DvFrame {
  topic: string;
  payload: { totalDvVac?: number; dvVac?: number }[] & { totalDvVac?: number };
  meta: { validAt: number };
}

/* A RAPIER craft on the pad in jet mode, for which the game states 0 m/s of vacuum Δv. */
function rapierOnThePad() {
  const readings = editorReadings("editor-two-stage");
  const physics = withRapiers(readings.physics, "jet");
  const craft = {
    ...readings.craft,
    stages: readings.craft.stages.map((s) => ({ ...s, dvVac: none })),
    deltaV: readings.craft.deltaV && {
      ...readings.craft.deltaV,
      totalDvVac: none,
    },
  };
  return { ...readings, physics, craft };
}

async function plannedRapier() {
  const { craft, parts, physics, launch, body } = rapierOnThePad();
  const input = predictionInput(craft, parts, physics, launch, body, steps);
  if (typeof input === "string") throw new Error(input);
  const prediction = await predict(input, { paths: keplerSource, batches: 0 });
  if (!prediction) throw new Error("cancelled");
  const frames: DvFrame[] = planningFrames({
    baseUt: 1_000,
    craft,
    parts,
    body: { name: "Kerbin", index: 1, atmosphereDepth: 70_000 },
    run: prediction.runs[prediction.centre],
    steps,
  }).frames.map((f) => JSON.parse(f));
  return frames;
}

describe("the vacuum Δv of a predicted flight on an engine breathing air", () => {
  it("is what the craft would have in space at each moment, never the jet's 0", async () => {
    const frames = await plannedRapier();
    const totals = frames
      .filter((f) => f.topic === "dv.summary")
      .map((f) => f.payload.totalDvVac ?? 0);
    expect(totals.length).toBeGreaterThan(1);
    expect(Math.min(...totals)).toBeGreaterThan(0);
    /* The jet burns liquid fuel on the way, which the rockets then do not have. */
    expect(totals[totals.length - 1]).toBeLessThan(totals[0]);
  });

  it("is stated on the pad before any flight has been predicted", async () => {
    const { craft, parts, physics } = rapierOnThePad();
    const frames: DvFrame[] = planningFrames({
      baseUt: 1_000,
      craft,
      parts,
      padDvInSpace: padDvInSpace(parts, physics),
    }).frames.map((f) => JSON.parse(f));
    const total = frames.find((f) => f.topic === "dv.summary");
    const flown = (await plannedRapier()).find((f) => f.topic === "dv.summary");
    expect(total?.payload.totalDvVac).toBeGreaterThan(0);
    expect(total?.payload.totalDvVac).toBeCloseTo(
      flown?.payload.totalDvVac ?? 0,
      0,
    );
  });

  it("states the same figure stage by stage, from the pad on", async () => {
    const frames = await plannedRapier();
    const at = (topic: string) => frames.filter((f) => f.topic === topic);
    const totals = at("dv.summary");
    at("dv.stages").forEach((f, i) => {
      const sum = f.payload.reduce((n, row) => n + (row.dvVac ?? 0), 0);
      expect(sum).toBeCloseTo(totals[i].payload.totalDvVac ?? Number.NaN, 3);
    });
  });
});
