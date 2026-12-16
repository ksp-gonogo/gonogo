// @vitest-environment node

import { planningFrames, predictionInput } from "@ksp-gonogo/core";
import {
  buildPartStateByFlightId,
  buildResourcesByFlightId,
  deriveTopologyFromVesselParts,
} from "@ksp-gonogo/data";
import { type PlanStep, predict } from "@ksp-gonogo/prediction";
import { keplerSource } from "@ksp-gonogo/prediction/testing";
import {
  type EditorCraft,
  type EditorLaunch,
  type EditorParts,
  type EditorPhysics,
  type VesselParts,
  value,
  wrapTopicPayload,
} from "@ksp-gonogo/sitrep-sdk";
import { describe, expect, it } from "vitest";
import twoStage from "../../../core/src/planning/__fixtures__/editor-two-stage.json";

const steps: PlanStep[] = [
  {
    id: "up",
    kind: "launch",
    inputs: { heading: value("°", 90), clearAltitude: value("m", 10_000) },
  },
  {
    id: "orbit",
    kind: "reach-orbit",
    inputs: { body: "Kerbin", periapsis: value("m", 80_000) },
  },
];

/** The `vessel.parts` payloads a predicted flight of the two-stage craft sends, in order. */
async function predictedPartFrames() {
  const craft = wrapTopicPayload<EditorCraft>(
    "editor.craft",
    twoStage.craft as never,
  );
  const parts = wrapTopicPayload<EditorParts>(
    "editor.parts",
    twoStage.parts as never,
  );
  const input = predictionInput(
    craft,
    parts,
    wrapTopicPayload<EditorPhysics>(
      "editor.physics",
      twoStage.physics as never,
    ),
    wrapTopicPayload<EditorLaunch>("editor.launch", twoStage.launch as never),
    twoStage.body,
    steps,
  );
  if (typeof input === "string") throw new Error(input);
  const prediction = await predict(input, { paths: keplerSource, batches: 0 });
  if (!prediction) throw new Error("cancelled");
  const run = prediction.runs[prediction.centre];
  const frames: { topic: string; payload: never }[] = planningFrames({
    baseUt: 1_000,
    craft,
    parts,
    body: { name: "Kerbin", index: 1, atmosphereDepth: 70_000 },
    run,
    steps,
  }).frames.map((f) => JSON.parse(f));
  return frames
    .filter((f) => f.topic === "vessel.parts")
    .map((f) => wrapTopicPayload<VesselParts>("vessel.parts", f.payload));
}

describe("a predicted flight's vessel.parts through the parts adapter", () => {
  it("derives every part without throwing, and names the states of its engines alone", async () => {
    const frames = await predictedPartFrames();
    const inFlight = frames.slice(1);
    expect(inFlight.length).toBeGreaterThan(0);

    for (const frame of inFlight) {
      expect(() => deriveTopologyFromVesselParts(frame)).not.toThrow();
      expect(() => buildResourcesByFlightId(frame)).not.toThrow();
      expect(() => buildPartStateByFlightId(frame)).not.toThrow();
    }

    /* The model flies engines and parachutes, so a panel, an antenna or a leg has no state once the flight begins. */
    const engines = (frame: VesselParts) =>
      [...buildPartStateByFlightId(frame).values()].map((s) =>
        s.modules.map((m) => `${m.type} ${m.state}`).join(),
      );
    expect(engines(inFlight[0]).sort()).toEqual([
      "engine active",
      "engine inactive",
    ]);
    expect(engines(inFlight[inFlight.length - 1])).toEqual(["engine active"]);

    /* The craft on the pad is the editor's, whose module states are known. */
    expect(buildPartStateByFlightId(frames[0]).size).toBe(
      frames[0].parts.length,
    );
  });
});
