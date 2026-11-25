import { stockAero } from "./aero/stock";
import { holdPilot } from "./pilot/holdPilot";
import { simulate } from "./simulate";
import { twoStageCraft } from "./test/fixtures";
import { stockSystem } from "./test/system";
import { keplerPaths } from "./testing/keplerPaths";
import type { PredictionInput } from "./types";

const RADIUS = 600_000;
const MU = 3_531_600_000_000;

const flyingWith = (attitude?: {
  heading: number;
  pitch: number;
  roll: number;
}): PredictionInput => {
  const r = RADIUS + 100_000;
  return {
    ...twoStageCraft(),
    system: stockSystem(77_560),
    start: {
      position: [r, 0, 0],
      velocity: [0, Math.sqrt(MU / r), 0],
      stage: 2,
      throttle: 0,
      hold: { changes: [] },
      ...(attitude ? { attitude } : {}),
    },
    plan: { steps: [] },
  };
};

const first = async (input: PredictionInput) => {
  const run = await simulate(input, {
    paths: keplerPaths,
    aero: stockAero,
    pilot: holdPilot({ changes: [] }, 0),
    maxTime: 5,
  });
  return run.samples[0].attitude;
};

describe("a run from a craft whose own pointing is stated", () => {
  it.each([
    [{ heading: 90, pitch: 0, roll: 0 }],
    [{ heading: 45, pitch: 30, roll: 0 }],
    [{ heading: 270, pitch: -20, roll: 15 }],
    [{ heading: 0, pitch: 90, roll: 0 }],
  ])("starts the nose where the game says it points: %j", async (stated) => {
    const attitude = await first(flyingWith(stated));
    expect(attitude.pitch).toBeCloseTo(stated.pitch, 1);
    if (Math.abs(stated.pitch) < 89)
      expect(
        ((attitude.heading - stated.heading + 540) % 360) - 180,
      ).toBeCloseTo(0, 1);
  });

  it("starts along the path when the game states none", async () => {
    const attitude = await first(flyingWith());
    /* In a circular orbit the path is the horizon, eastward at the start. */
    expect(attitude.pitch).toBeCloseTo(0, 0);
    expect(attitude.heading).toBeCloseTo(90, 0);
  });
});
