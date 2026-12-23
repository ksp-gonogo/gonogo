import { describe, expect, it } from "vitest";
import { stockAero } from "./aero/stock";
import { predict } from "./predict";
import { parachuteHopCraft } from "./test/fixtures";
import { inOrbit } from "./test/inOrbit";
import { stockSystem } from "./test/system";
import { keplerPaths } from "./testing/keplerPaths";
import type { PredictionInput, PredictionRun } from "./types";

const KERBIN_RADIUS = 600_000;
const DAY = 21_549.425;
const ATMOSPHERE = 70_000;
/** Degrees Kerbin turns in a second. */
const TURN = 360 / DAY;

/** A craft flown from `start` with its engine at full throttle and SAS holding it steady where it points. */
async function held(
  input: Omit<PredictionInput, "plan">,
  start: NonNullable<PredictionInput["start"]>,
  pitch: number,
  maxTime: number,
): Promise<PredictionRun> {
  const answer = await predict(
    {
      ...input,
      system: stockSystem(0),
      plan: { steps: [] },
      start: {
        ...start,
        throttle: 1,
        attitude: { heading: 90, pitch, roll: 0 },
        sceneTurnsBelow: ATMOSPHERE,
        hold: {
          attitude: { kind: "heading", heading: 90, pitch },
          steady: true,
          changes: [],
        },
      },
    },
    { paths: keplerPaths, aero: stockAero, batches: 0, maxTime },
  );
  const run = answer?.runs[answer.centre];
  if (!run) throw new Error("cancelled");
  return run;
}

/** The last sample the engine burns in. */
const lastBurning = (run: PredictionRun) => {
  const sample = run.samples
    .filter((s) => s.propulsion.currentThrust > 0)
    .at(-1);
  if (!sample?.attitude) throw new Error("no burn");
  return { ...sample, pitch: sample.attitude.pitch };
};

describe("a craft SAS holds steady while its engine burns", () => {
  it("keeps its nose still against the stars above the air, so the nose rises over the horizon as the craft goes round", async () => {
    const base = inOrbit([]);
    // biome-ignore lint/style/noNonNullAssertion: the fixture starts in flight
    const run = await held(base, base.start!, 0, 60);
    const end = lastBurning(run);
    const travelled = end.flight.longitude + TURN * end.t;
    expect(travelled).toBeGreaterThan(10);
    expect(Math.abs(end.pitch - travelled)).toBeLessThan(0.5);
  });

  it("turns with the body in the air, so the nose rises by the ground it covers", async () => {
    const hop = parachuteHopCraft();
    const r = KERBIN_RADIUS + 40_000;
    const ground = ((2 * Math.PI) / DAY) * r;
    const run = await held(
      hop,
      { position: [r, 0, 0], velocity: [0, ground + 600, 0], stage: 1 },
      20,
      400,
    );
    const end = lastBurning(run);
    expect(end.flight.altitudeAsl).toBeLessThan(ATMOSPHERE);
    expect(end.flight.longitude).toBeGreaterThan(1);
    expect(Math.abs(end.pitch - (20 + end.flight.longitude))).toBeLessThan(0.2);
  });
});
