// @vitest-environment node
import { readFileSync } from "node:fs";
import {
  type PredictionInput,
  simulate,
  stockAero,
} from "@ksp-gonogo/prediction";
import { KspEditorFacility } from "@ksp-gonogo/sitrep-sdk";
import { describe, expect, it } from "vitest";
import { massDisagreement, predictionInput } from "./editorAdapter";
import { editorReadings } from "./editorFixture";

const steps = [
  { id: "up", kind: "launch", inputs: { heading: 180, clearAltitude: 10_000 } },
];

/** The flight model's own fixture for the same craft, built from the game's files rather than through the editor Topics. */
const direct: Omit<PredictionInput, "plan"> = JSON.parse(
  readFileSync(
    new URL(
      "../../../prediction/src/__fixtures__/scripted-launch.input.json",
      import.meta.url,
    ),
    "utf8",
  ),
);

describe("the editor Topics as the flight model's input", () => {
  it("gives the model the same craft, body and pad as its own fixture of that craft", () => {
    const { craft, parts, physics, launch, body } = editorReadings();
    const input = predictionInput(craft, parts, physics, launch, body, steps);
    if (typeof input === "string") throw new Error(input);
    expect(input.plan.steps).toEqual(steps);
    expect(input.launch.latitude).toBe(direct.launch.latitude);
    expect(input.launch.longitude).toBe(direct.launch.longitude);
    /* The pad's own altitude plus the height the craft's centre of mass stands above its lowest part. */
    expect(input.launch.altitude).toBeCloseTo(direct.launch.altitude, 0);
    expect(input.body).toEqual(direct.body);
    expect(input.craft.rootPartId).toBe(direct.craft.rootPartId);
    expect(input.craft.aerodynamics).toBe("stock");
    for (const want of direct.craft.parts) {
      const got = input.craft.parts.find((p) => p.id === want.id);
      expect(got?.name).toBe(want.name);
      expect(got?.parentId).toBe(want.parentId);
      expect(got?.stage).toBe(want.stage);
      expect(got?.dryMass).toBeCloseTo(want.dryMass, 6);
      expect(got?.dragCube).toEqual(want.dragCube);
      expect(got?.stackAttachments).toEqual(want.stackAttachments);
      expect(got?.liftingSurface?.normal).toEqual(want.liftingSurface?.normal);
      expect(got?.engine?.maxThrust).toBe(want.engine?.maxThrust);
      expect(
        got?.resources
          .filter((r) => r.maxAmount > 0)
          .map((r) => [r.name, r.amount, r.density]),
      ).toEqual(
        want.resources
          .filter((r) => r.maxAmount > 0)
          .map((r) => [r.name, r.amount, r.density]),
      );
      for (let i = 0; i < 3; i++)
        expect(got?.position[i]).toBeCloseTo(want.position[i], 3);
      for (let i = 0; i < 4; i++)
        expect(Math.abs(got?.rotation[i] ?? 9)).toBeCloseTo(
          Math.abs(want.rotation[i]),
          5,
        );
    }
  });

  it("flies to the same place as the model's own fixture", async () => {
    const { craft, parts, physics, launch, body } = editorReadings();
    const input = predictionInput(craft, parts, physics, launch, body, steps);
    if (typeof input === "string") throw new Error(input);
    const { planPilot } = await import("@ksp-gonogo/prediction");
    const options = { aero: stockAero, pilot: planPilot(input.body) };
    const viaEditor = await simulate(input, options);
    const viaFixture = await simulate({ ...direct, plan: { steps } }, options);
    /* The climb before the craft leaves its path does not depend on the tumble's detail. */
    const at = (run: typeof viaEditor) =>
      run.samples.find((s) => s.t >= 15)?.flight.altitudeAsl ?? 0;
    expect(at(viaEditor)).toBeCloseTo(at(viaFixture), -1);
    expect(viaEditor.departedAt).toBeCloseTo(viaFixture.departedAt ?? 0, 0);
  });

  it("agrees with the game's own mass and centre of mass for the craft", () => {
    const { craft, parts, physics, launch, body } = editorReadings();
    const input = predictionInput(craft, parts, physics, launch, body, steps);
    if (typeof input === "string") throw new Error(input);
    const off = massDisagreement(craft, input);
    expect(off.mass).toBeLessThan(0.001);
    expect(off.dryMass).toBeLessThan(0.001);
    expect(off.centre).toBeLessThan(0.01);
  });

  it("waits when the three Topics describe different edits", () => {
    const { craft, parts, physics, launch, body } = editorReadings();
    expect(
      predictionInput(
        { ...craft, revision: parts.revision.plus(1) },
        parts,
        physics,
        launch,
        body,
        steps,
      ),
    ).toBe("revisions-differ");
  });

  it("predicts nothing for a craft in the Spaceplane Hangar", () => {
    const { craft, parts, physics, launch, body } = editorReadings();
    expect(
      predictionInput(
        { ...craft, facility: KspEditorFacility.SPH },
        parts,
        physics,
        launch,
        body,
        steps,
      ),
    ).toBe("runway");
  });

  it("predicts nothing while a part has no flight-model figures", () => {
    const { craft, parts, physics, launch, body } = editorReadings();
    expect(
      predictionInput(
        craft,
        parts,
        { ...physics, parts: physics.parts.slice(1) },
        launch,
        body,
        steps,
      ),
    ).toBe("part-missing");
  });
});
