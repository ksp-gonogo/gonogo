import { stockAero } from "./aero/stock";
import { simulate } from "./simulate";
import { twoStageCraft } from "./test/fixtures";
import { twoStagePilot } from "./test/twoStagePilot";

/*
 * The angle of attack on a sample is the angle in the plane of the craft's nose
 * and its up, positive when the nose is above the airflow, and absent while the
 * craft is not moving through the air.
 */
describe("the angle of attack on a sample", () => {
  it("is absent on the pad, and a signed angle once the craft is flying", async () => {
    const run = await simulate(
      { ...twoStageCraft(), plan: { steps: [] } },
      { aero: stockAero, pilot: twoStagePilot },
    );
    expect(run.samples[0].attitude.angleOfAttack).toBeNull();
    const flying = run.samples.filter((s) => s.t >= 10 && s.t <= 40);
    expect(flying.length).toBeGreaterThan(0);
    for (const s of flying) {
      const a = s.attitude.angleOfAttack;
      expect(a).not.toBeNull();
      expect(Math.abs(a ?? 0)).toBeLessThanOrEqual(180);
    }
  }, 60_000);
});
