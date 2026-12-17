import { stockAero } from "./aero/stock";
import { predict } from "./predict";
import { simulate } from "./simulate";
import { kmBetween, twoStageCraft, twoStageFlight } from "./test/fixtures";
import { twoStagePilot } from "./test/twoStagePilot";
import type { Prediction, PredictionRun } from "./types";

/*
 * A second real flight, of a craft the model was never shaped against: two
 * stages with a decoupler, flown by a script, which held its path through
 * Mach 1 and reached Mach 2.25. The bounds are what the unchanged model does
 * on it, so they hold the model to its present accuracy and are no claim that
 * it is better.
 */
describe("the held-out two-stage flight", () => {
  const input = { ...twoStageCraft(), plan: { steps: [] } };
  const flight = twoStageFlight();
  const realApex = Math.max(...flight.samples.map((s) => s.altitude));
  let run: PredictionRun;
  let prediction: Prediction;

  beforeAll(async () => {
    run = await simulate(input, { aero: stockAero, pilot: twoStagePilot });
    const all = await predict(input, { pilot: twoStagePilot, batches: 2 });
    if (!all) throw new Error("the prediction was cancelled");
    prediction = all;
  });

  const at = (t: number) =>
    run.samples.reduce((best, s) =>
      Math.abs(s.t - t) < Math.abs(best.t - t) ? s : best,
    );

  it("weighs what the game weighed on the pad", () => {
    /* The game's own stage readout started the lower stage at 5.479 t a moment after ignition. */
    expect(run.samples[0].propulsion.totalMass).toBeCloseTo(5.507, 2);
  });

  it("burns the lower stage out and stages when the real craft did", () => {
    /* The real craft staged 48.0 s after its engine lit. */
    expect(run.stages.map((s) => s.stage)).toEqual([2, 1]);
    expect(run.stages[1].t).toBeGreaterThan(47);
    expect(run.stages[1].t).toBeLessThan(49.5);
    expect(run.stages[1].dropped).toHaveLength(15);
  });

  it("climbs as the real craft did up to Mach 1", () => {
    /* The model's climb runs about half a second behind the real one from ignition, which is most of the altitude gap early on. */
    for (const real of flight.samples.filter((s) => s.t >= 20 && s.t <= 40)) {
      const model = at(real.t);
      expect(
        Math.abs(model.flight.altitudeAsl - real.altitude) / real.altitude,
      ).toBeLessThan(0.07);
      expect(
        Math.abs(model.flight.surfaceSpeed - real.surfaceSpeed) /
          real.surfaceSpeed,
      ).toBeLessThan(0.04);
    }
  });

  it("climbs along the real craft's path through every turn its script made", () => {
    /* The model's clock runs 0.74 s ahead of the recording's. */
    const climb = (s: { verticalSpeed: number; surfaceSpeed: number }) =>
      (Math.asin(s.verticalSpeed / s.surfaceSpeed) * 180) / Math.PI;
    for (const real of flight.samples.filter((s) => s.t >= 15 && s.t <= 80))
      expect(
        Math.abs(climb(at(real.t + 0.74).flight) - climb(real)),
      ).toBeLessThan(0.5);
    expect(Math.abs(run.apex.altitude / realApex - 1)).toBeLessThan(0.02);
  });

  it("holds its path, as the real craft did", () => {
    expect(run.departedAt).toBeUndefined();
    expect(run.maxAngleOfAttack).toBeLessThan(15);
  });

  it("flies higher and farther than the real craft, by the margin it has today", () => {
    /* Real: Mach 2.25, an apex of 24.6 km, the sea 36.1 km downrange at 240.9 s. */
    const mach = Math.max(...run.samples.map((s) => s.flight.mach));
    expect(mach).toBeGreaterThan(2.1);
    expect(mach).toBeLessThan(2.5);
    expect(run.apex.altitude / realApex).toBeGreaterThan(1);
    expect(run.apex.altitude / realApex).toBeLessThan(1.25);
    expect(run.outcome.kind).toBe("impact");
    if (run.outcome.kind !== "impact") return;
    expect(kmBetween(run.outcome, flight.impact)).toBeLessThan(8);
    expect(run.outcome.t / flight.impact.t).toBeLessThan(1.15);
  });

  it("flies runs whose spread takes in the real downrange distance", () => {
    const ranges = prediction.runs.map((r) =>
      r.outcome.kind === "impact" ? kmBetween(r.outcome, input.launch) : NaN,
    );
    const real = kmBetween(flight.impact, input.launch);
    expect(Math.min(...ranges)).toBeLessThan(real);
    expect(Math.max(...ranges)).toBeGreaterThan(real);
  });
});
