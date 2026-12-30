// @vitest-environment node

import { readFileSync } from "node:fs";
import {
  planPilot,
  predict,
  simulate,
  stockAero,
} from "@ksp-gonogo/prediction";
import { keplerSource } from "@ksp-gonogo/prediction/testing";
import { value } from "@ksp-gonogo/sitrep-sdk";
import { describe, expect, it } from "vitest";
import { massDisagreement, predictionInput } from "./editorAdapter";
import { editorReadings } from "./editorFixture";

const steps = [
  {
    id: "up",
    kind: "launch",
    inputs: { heading: value("°", 90), clearAltitude: value("m", 10_000) },
  },
];

/*
 * The four editor payloads exactly as a real game sent them from the Vehicle
 * Assembly Building, for a two-stage craft of 25 parts.
 */
describe("the adapter on a real game's editor data", () => {
  it("takes every part, with its drag cube, engine and attachments", () => {
    const { craft, parts, physics, launch, body } =
      editorReadings("editor-two-stage");
    const input = predictionInput(craft, parts, physics, launch, body, steps);
    if (typeof input === "string") throw new Error(input);
    expect(input.craft.parts).toHaveLength(25);
    expect(input.craft.parts.filter((p) => p.liftingSurface)).toHaveLength(16);
    for (const p of input.craft.parts.filter((x) => !x.liftingSurface)) {
      expect(p.dragCube?.area.every((a) => a > 0)).toBe(true);
    }
    const engines = input.craft.parts.filter((p) => p.engine);
    expect(engines.map((p) => p.engine?.maxThrust)).toEqual([60, 215]);
    expect(engines[1].engine?.thrustLimiter).toBeCloseTo(0.6, 6);
    /* The game's own slopes for a curve its part file writes without any. */
    expect(engines[1].engine?.isp.map((k) => k.out)).toEqual([
      -70,
      expect.closeTo(-60, 3),
      expect.closeTo(-50, 3),
    ]);
    const decoupler = input.craft.parts.find((p) => p.decoupler);
    expect(decoupler?.crossfeed).toBe(false);
    expect(decoupler?.stackAttachments).toHaveLength(2);
    expect(input.body.atmosphere?.table.altitude).toHaveLength(71);
    expect(input.body.atmosphere?.table.pressure[0]).toBeCloseTo(101.325, 3);
  });

  it("adds up to the game's own mass and centre of mass for the craft", () => {
    const { craft, parts, physics, launch, body } =
      editorReadings("editor-two-stage");
    const input = predictionInput(craft, parts, physics, launch, body, steps);
    if (typeof input === "string") throw new Error(input);
    const off = massDisagreement(craft, input);
    expect(off.mass).toBeLessThan(1e-6);
    expect(off.dryMass).toBeLessThan(1e-6);
    expect(off.centre).toBeLessThan(0.01);
  });

  it("stands the craft on the pad by its lowest part", () => {
    const { craft, parts, physics, launch, body } =
      editorReadings("editor-two-stage");
    const input = predictionInput(craft, parts, physics, launch, body, steps);
    if (typeof input === "string") throw new Error(input);
    /* The pad is at 72.6 m, and the craft's centre of mass stands 2.9 m above its engine bell. */
    expect(input.launch.altitude).toBeCloseTo(75.5, 0);
  });

  it("takes a part with no drag cube without failing, and the prediction says so", async () => {
    const { craft, parts, physics, launch, body } =
      editorReadings("editor-two-stage");
    const bare = {
      ...physics,
      parts: physics.parts.map((p) =>
        p.decoupler ? { ...p, dragCube: null } : p,
      ),
    };
    const input = predictionInput(craft, parts, bare, launch, body, steps);
    if (typeof input === "string") throw new Error(input);
    expect(
      input.craft.parts.find((p) => p.decoupler)?.dragCube,
    ).toBeUndefined();
    const prediction = await predict(input, {
      paths: keplerSource,
      batches: 1,
    });
    expect(prediction?.gaps).toContain("parts-without-drag");
    expect(prediction?.runs).toHaveLength(9);
  });
});

describe("the Δv of each stage of a recorded craft whose engines another mod replaced", () => {
  it("is the game's own figure, and counts the separation motors the game leaves out", async () => {
    const recorded = JSON.parse(
      readFileSync(
        new URL("./__fixtures__/editor-rig-rf-s.json", import.meta.url),
        "utf8",
      ),
    );
    const input = predictionInput(
      recorded.craft,
      recorded.parts,
      recorded.physics,
      recorded.launch,
      recorded.body,
      steps,
    );
    if (typeof input === "string") throw new Error(input);
    const run = await simulate(input, {
      paths: keplerSource,
      aero: stockAero,
      pilot: planPilot(input.body, input.system),
    });
    const [lower, upper] = run.samples[0].dv.stages;

    const [game] = recorded.craft.stages;
    expect(Math.abs(lower.dvVac - game.dvVac)).toBeLessThan(0.1);
    expect(lower.endMass).toBeCloseTo(game.endMass, 4);
    expect(lower.burnTime).toBeCloseTo(game.burnTime, 2);

    /*
     * The upper stage lights a 50 kN engine at 298.3 s and four Sepratrons of
     * 18 kN at 250 s together. The game gives 2,952.4 m/s, the engine alone
     * with the Sepratrons' 0.242 t carried unburnt. By hand all five give
     * 3,701.0: 387 m/s in the 8.24 s the Sepratrons burn, then 3,314.
     */
    expect(Math.abs(upper.dvVac - 3701)).toBeLessThan(1);
  });
});
