import { stockAero } from "./aero/stock";
import { flyRun, predict } from "./predict";
import { simulate } from "./simulate";
import { kmBetween, recordedCraft, recordedFlight } from "./test/fixtures";
import { splashPilot } from "./test/splashPilot";
import type { Prediction, PredictionRun } from "./types";

/*
 * A real flight of a scripted craft, flown again by the model from the same
 * craft, the same air and the same script. Nothing in the model was fitted
 * to it: every constant is the game's own.
 *
 * The craft lost control near Mach 1 and tumbled for the rest of its burn,
 * so what follows that moment differs from run to run in the detail. The
 * bounds after it are wide for that reason.
 */
describe("the recorded flight", () => {
  const input = { ...recordedCraft(), plan: { steps: [] } };
  const flight = recordedFlight();
  const realApex = Math.max(...flight.samples.map((s) => s.altitude));
  let run: PredictionRun;
  let prediction: Prediction;

  beforeAll(async () => {
    run = await simulate(input, { aero: stockAero, pilot: splashPilot });
    const all = await predict(input, { pilot: splashPilot, batches: 2 });
    if (!all) throw new Error("the prediction was cancelled");
    prediction = all;
  });

  const at = (t: number) =>
    run.samples.reduce((best, s) =>
      Math.abs(s.t - t) < Math.abs(best.t - t) ? s : best,
    );

  it("climbs as the real craft did while it flew straight", () => {
    for (const real of flight.samples.filter((s) => s.t > 3 && s.t < 20)) {
      const model = at(real.t);
      expect(
        Math.abs(model.flight.altitudeAsl - real.altitude) / real.altitude,
      ).toBeLessThan(0.04);
      expect(
        Math.abs(model.flight.surfaceSpeed - real.surfaceSpeed) /
          real.surfaceSpeed,
      ).toBeLessThan(0.04);
    }
  });

  it("burns the propellant at the real rate", () => {
    for (const real of flight.samples) {
      if (real.mass === undefined || real.t > 57) continue;
      expect(at(real.t).propulsion.totalMass).toBeCloseTo(real.mass, 1);
    }
    const dry = run.samples.find(
      (s) => s.t > 5 && s.propulsion.currentThrust === 0,
    );
    /* The real engine's last thrusting sample was at 57.6 s and its first dry one at 58.6 s. */
    expect(dry?.t).toBeGreaterThan(57.5);
    expect(dry?.t).toBeLessThan(59.2);
  });

  it("loses control where the real craft did, near Mach 1", () => {
    /* The real craft's controls hit their stops at 21.6 s, at Mach 1.05. */
    expect(run.departedAt).toBeGreaterThan(19);
    expect(run.departedAt).toBeLessThan(25);
    expect(at(run.departedAt ?? 0).flight.mach).toBeGreaterThan(0.95);
    expect(at(run.departedAt ?? 0).flight.mach).toBeLessThan(1.15);
  });

  it("tops out, and comes down, close to where the real craft did", () => {
    /* Real: an apex of 11.59 km and the sea at 128.9 s, 14.3 km downrange. */
    expect(Math.abs(run.apex.altitude - realApex) / realApex).toBeLessThan(0.2);
    expect(run.outcome.kind).toBe("impact");
    if (run.outcome.kind !== "impact") return;
    expect(
      Math.abs(run.outcome.t - flight.impact.t) / flight.impact.t,
    ).toBeLessThan(0.12);
    expect(kmBetween(run.outcome, flight.impact)).toBeLessThan(10);
  });

  it("falls at the real craft's terminal speed", () => {
    const real = flight.samples.find((s) => s.altitude < 4_000 && s.t > 100);
    const model = run.samples.find(
      (s) => s.flight.altitudeAsl < 4_000 && s.t > 100,
    );
    if (!real || !model) throw new Error("no descent sample");
    expect(
      Math.abs(model.flight.surfaceSpeed - real.surfaceSpeed) /
        real.surfaceSpeed,
    ).toBeLessThan(0.06);
  });

  it("overshoots when the craft is taken to point wherever it is asked", () => {
    return simulate(input, {
      aero: stockAero,
      pilot: splashPilot,
      attitude: "commanded",
    }).then((ideal) => {
      expect(ideal.apex.altitude).toBeGreaterThan(realApex * 1.4);
      /* It turns off its path only as far as it is asked to. */
      expect(ideal.maxAngleOfAttack).toBeGreaterThan(30);
      expect(ideal.departedAt).toBeUndefined();
    });
  });

  it("flies runs whose spread takes in the real downrange distance", () => {
    expect(prediction.runs).toHaveLength(17);
    expect(prediction.runs[0].draws).toEqual({});
    /* A script flies every run the same, so the air's forces are all that is drawn. */
    for (const r of prediction.runs.slice(1))
      expect(Object.keys(r.draws)).toEqual(["aero"]);
    expect(prediction.aeroModel).toBe("stock");
    const ranges = prediction.runs.map((r) =>
      r.outcome.kind === "impact" ? kmBetween(r.outcome, input.launch) : NaN,
    );
    const real = kmBetween(flight.impact, input.launch);
    expect(Math.min(...ranges)).toBeLessThan(real);
    expect(Math.max(...ranges)).toBeGreaterThan(real);
    /* Every run of this craft leaves its path: the craft, not one roll of the dice. */
    for (const r of prediction.runs) expect(r.departedAt).toBeDefined();
  });

  it("flies any run again in full to exactly the flight the prediction flew", async () => {
    for (const number of [0, 3, 11, 16]) {
      const before = prediction.runs[number];
      const again = await flyRun(input, number, {
        pilot: splashPilot,
        batches: 2,
      });
      expect(again?.run).toBe(number);
      expect(again?.weight).toBe(before.weight);
      expect(again?.draws).toEqual(before.draws);
      expect(again?.track).toEqual(before.track);
      expect(again?.outcome).toEqual(before.outcome);
      expect(again?.stages).toEqual(before.stages);
      expect(again?.events).toEqual(before.events);
      expect(again?.samples.length).toBeGreaterThan(100);
    }
    /* Twice over, the samples are the same too. */
    const once = await flyRun(input, 3, { pilot: splashPilot, batches: 2 });
    const twice = await flyRun(input, 3, { pilot: splashPilot, batches: 2 });
    expect(twice?.samples).toEqual(once?.samples);
    expect(
      await flyRun(input, 17, { pilot: splashPilot, batches: 2 }),
    ).toBeUndefined();
  });

  it("gives each sample the vessel and Δv fields, and leaves the script's unset parachute shut", () => {
    const pad = run.samples[0];
    expect(pad.propulsion.totalMass).toBeCloseTo(6.3696, 3);
    expect(pad.dv.summary.totalDvVac).toBeCloseTo(3103, -1);
    /* The script stages on its first line, so the first sample already has the engine lit. */
    expect(pad.structure).toEqual({ currentStage: 1, partCount: 9 });
    expect(pad.resources.LiquidFuel).toEqual({ current: 360, max: 360 });
    expect(
      run.samples[run.samples.length - 1].resources.LiquidFuel.current,
    ).toBeCloseTo(0, 3);
    expect(run.stages.map((s) => s.stage)).toEqual([1]);
    expect(run.events.some((e) => e.text === "CHUTES ON")).toBe(false);
    if (run.outcome.kind !== "impact") throw new Error("did not come down");
    /* The real craft hit the sea at 245 m/s. */
    expect(run.outcome.speed).toBeGreaterThan(200);
  });
});
