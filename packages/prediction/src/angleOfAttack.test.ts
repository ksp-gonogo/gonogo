import { stockAero } from "./aero/stock";
import { holdPilot } from "./pilot/holdPilot";
import { simulate } from "./simulate";
import { twoStageCraft } from "./test/fixtures";

describe("the angle of attack of a craft started from the game's own pointing", () => {
  const flownAt = async (pitch: number) => {
    const craft = twoStageCraft();
    const r = craft.body.radius + 12_000;
    const run = await simulate(
      {
        ...craft,
        plan: { steps: [] },
        start: {
          position: [r, 0, 0],
          velocity: [0, 600, 0],
          stage: 1,
          throttle: 0,
          attitude: { heading: 90, pitch, roll: 0 },
        },
      },
      { aero: stockAero, pilot: holdPilot({ changes: [] }, 0), maxTime: 1 },
    );
    return run.samples[0].attitude.angleOfAttack;
  };

  it.each([
    10, -10,
  ])("is the degrees the nose is above the airflow, for a level path and a nose at %i°", async (pitch) => {
    expect(await flownAt(pitch)).toBeCloseTo(pitch, 6);
  });
});
