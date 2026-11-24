import { stockAero } from "./aero/stock";
import { planPilot } from "./pilot/planPilot";
import type { Pilot } from "./providers";
import { simulate } from "./simulate";
import { twoStageCraft } from "./test/fixtures";
import { stockSystem } from "./test/system";
import { keplerPaths } from "./testing/keplerPaths";
import type { PredictionInput } from "./types";

const RADIUS = 600_000;
const DAY = 21_549.425;
/** Metres a second the ground turns at the equator of Kerbin. */
const SPIN = (2 * Math.PI * RADIUS) / DAY;

const resting = (throttle: number): PredictionInput => ({
  ...twoStageCraft(),
  system: stockSystem(77_560),
  start: {
    position: [RADIUS + 0.5, 0, 0],
    velocity: [0, SPIN, 0],
    stage: 2,
    throttle,
    resting: true,
  },
  plan: { steps: [] },
});

const holding = (throttle: number, input: PredictionInput): Pilot => {
  const base = planPilot(input.body, input.system);
  return {
    ...base,
    begin: (...args) => ({
      ...base.begin(...args),
      step: () => ({ throttle }),
    }),
  };
};

const fly = (input: PredictionInput, pilot: Pilot, maxTime: number) =>
  simulate(input, {
    paths: keplerPaths,
    aero: stockAero,
    pilot,
    maxTime,
    ground: 0,
  });

describe("a run from a craft the game reports at rest", () => {
  it("holds it where it is and ends resting, not as an impact", async () => {
    const input = resting(0);
    const run = await fly(input, planPilot(input.body, input.system), 120);
    expect(run.outcome.kind).toBe("resting");
    expect(run.outcome.t).toBeGreaterThanOrEqual(120);
  });

  it("stays over the same ground while it rests", async () => {
    const input = resting(0);
    const run = await fly(input, planPilot(input.body, input.system), 60);
    for (const p of run.track) {
      expect(p.altitude).toBeCloseTo(0.5, 3);
      expect(p.longitude).toBeCloseTo(run.track[0].longitude, 6);
    }
  });

  it("lifts off when the held thrust beats its weight", async () => {
    const input = resting(1);
    const run = await fly(input, holding(1, input), 30);
    expect(run.outcome.kind).not.toBe("resting");
    expect(Math.max(...run.track.map((p) => p.altitude))).toBeGreaterThan(100);
  });
});
