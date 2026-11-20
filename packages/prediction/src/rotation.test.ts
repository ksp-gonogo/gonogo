import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { stockAero } from "./aero/stock";
import {
  advanceRate,
  dot,
  invertSymmetric,
  length,
  type Mat3,
  mulMatVec,
  type Vec3,
} from "./math";
import { planPilot } from "./pilot/planPilot";
import { simulate } from "./simulate";
import type { PredictionInput } from "./types";

/* The upper stage of the craft in `offset-upper-stage.input.json`, in t·m²: long and thin, and not quite symmetric. */
const INERTIA: Mat3 = [1.1853, -0.031, 0, -0.031, 0.3507, 0, 0, 0, 1.2319];
const energy = (rate: Vec3) => dot(rate, mulMatVec(INERTIA, rate)) / 2;
const momentum = (rate: Vec3) => length(mulMatVec(INERTIA, rate));

describe("a body's turn rate, advanced a step at a time", () => {
  it("keeps the energy and momentum of a body spinning free of any torque", () => {
    const inverse = invertSymmetric(INERTIA);
    const start: Vec3 = [20, 3, 5];
    let rate = start;
    /* Two minutes at the flight step, about 400 turns. */
    for (let i = 0; i < 6_000; i++)
      rate = advanceRate(rate, INERTIA, inverse, [0, 0, 0], 0.02);
    expect(energy(rate) / energy(start)).toBeCloseTo(1, 3);
    expect(momentum(rate) / momentum(start)).toBeCloseTo(1, 3);
  });

  it("spins a body up by its torque over the step", () => {
    const inverse = invertSymmetric(INERTIA);
    const rate = advanceRate([0, 0, 0], INERTIA, inverse, [0, 0, 2.4638], 0.5);
    expect(rate[2]).toBeCloseTo(1, 6);
    expect(Math.abs(rate[0]) + Math.abs(rate[1])).toBeLessThan(1e-9);
  });
});

/*
 * A two-stage craft as a real game sent it from the editor, whose upper
 * stage has no fins, no gimbal and four parachutes on one side. Its solid
 * motor pushes 0.12 m off the centre of mass and spins the stage to about
 * 38 rad/s, six turns a second, which it then carries up through thin air.
 */
describe("a stage its own motor spins fast", () => {
  const input: PredictionInput = JSON.parse(
    readFileSync(
      new URL("./__fixtures__/offset-upper-stage.input.json", import.meta.url),
      "utf8",
    ),
  );

  it("comes down under its parachutes at a parachute's speed", async () => {
    const run = await simulate(input, {
      aero: stockAero,
      pilot: planPilot(input.body, input.system),
      record: "track",
      conditions: { aero: 0.956531226576999 },
      hand: {
        pitchError: 0.48727909649869616,
        headingError: -0.7963258339418644,
        throttleDelay: 0.3265972877388133,
        stageDelay: 0,
      },
    });
    expect(run.outcome.kind).toBe("impact");
    if (run.outcome.kind !== "impact") return;
    expect(run.outcome.speed).toBeLessThan(10);
    expect(run.apex.altitude).toBeLessThan(15_000);
    /* It lands within a few kilometres of the pad it left at 0.097° S. */
    expect(Math.abs(run.outcome.latitude)).toBeLessThan(1);
  });
});
