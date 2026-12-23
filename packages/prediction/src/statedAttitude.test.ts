import { stockAero } from "./aero/stock";
import { holdPilot } from "./pilot/holdPilot";
import { simulate } from "./simulate";
import { twoStageCraft } from "./test/fixtures";
import { stockSystem } from "./test/system";
import { keplerPaths } from "./testing/keplerPaths";
import type { PredictionInput } from "./types";

const RADIUS = 600_000;
const MU = 3_531_600_000_000;

const flyingWith = (
  attitude?: {
    heading: number;
    pitch: number;
    roll: number;
  },
  turn?: { pitch: number; yaw: number; roll: number },
): PredictionInput => {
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
      ...(turn ? { turn } : {}),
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

describe("a run from a craft stated to be turning", () => {
  const level = { heading: 90, pitch: 0, roll: 0 };
  const RATE = 0.01;
  const SECONDS = 20;
  const last = async (
    turn: { pitch: number; yaw: number; roll: number },
    hold: Parameters<typeof holdPilot>[0] = { changes: [] },
  ) => {
    const run = await simulate(flyingWith(level, turn), {
      paths: keplerPaths,
      aero: stockAero,
      pilot: holdPilot(hold, 0),
      maxTime: SECONDS,
    });
    const end = run.samples.at(-1);
    if (!end) throw new Error("no samples");
    return {
      ...end.attitude,
      turned: (RATE * end.t * 180) / Math.PI,
      t: end.t,
    };
  };
  /* The horizon ahead drops away under a craft that holds still against the stars. */
  const horizon = (t: number) =>
    (Math.sqrt(MU / (RADIUS + 100_000) ** 3) * t * 180) / Math.PI;

  it("raises the nose for a positive pitch", async () => {
    const end = await last({ pitch: RATE, yaw: 0, roll: 0 });
    expect(end.t).toBeGreaterThan(5);
    expect(end.pitch).toBeCloseTo(end.turned + horizon(end.t), 0);
  });

  it("takes the nose right, which is south flying east, for a positive yaw", async () => {
    const end = await last({ pitch: 0, yaw: RATE, roll: 0 });
    expect(end.heading).toBeCloseTo(90 + end.turned, 0);
  });

  it("is held to the pointing where something points it", async () => {
    const end = await last(
      { pitch: RATE, yaw: 0, roll: 0 },
      { attitude: { kind: "heading", heading: 90, pitch: 0 }, changes: [] },
    );
    expect(Math.abs(end.pitch)).toBeLessThan(end.turned / 2);
  });
});
