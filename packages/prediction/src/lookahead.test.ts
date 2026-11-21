import { stockAero } from "./aero/stock";
import { planPilot } from "./pilot/planPilot";
import { simulate } from "./simulate";
import { twoStageCraft } from "./test/fixtures";
import { plane } from "./test/plane";
import { remoteOf } from "./test/remotePilot";
import { twoStagePilot } from "./test/twoStagePilot";

const input = () => ({ ...twoStageCraft(), plan: { steps: [] } });

describe("a pilot whose answers are reviewed after the prediction flies ahead", () => {
  it("flies exactly the run the same pilot flies when asked every step", async () => {
    const asked = await simulate(input(), {
      aero: stockAero,
      pilot: twoStagePilot,
    });
    for (const ahead of [0.5, 3, 30]) {
      const remote = remoteOf(twoStagePilot, ahead);
      const windowed = await simulate(input(), {
        aero: stockAero,
        pilot: remote.pilot,
      });
      expect(windowed).toEqual(asked);
    }
  });

  it("flies a take-off from a runway exactly as when asked every step", async () => {
    const craft = plane();
    const pilot = planPilot(craft.body, craft.system);
    const asked = await simulate(plane(), { aero: stockAero, pilot });
    expect(asked.takeoff?.rotated).toBe(true);
    for (const ahead of [0.5, 3, 30]) {
      const remote = remoteOf(pilot, ahead);
      const windowed = await simulate(plane(), {
        aero: stockAero,
        pilot: remote.pilot,
      });
      expect(windowed).toEqual(asked);
    }
  });

  it("is asked for far fewer reviews than the run has steps", async () => {
    const remote = remoteOf(twoStagePilot, 30);
    const run = await simulate(input(), {
      aero: stockAero,
      pilot: remote.pilot,
    });
    const steps = run.outcome.t / 0.02;
    expect(remote.runs[0].reviews).toBeGreaterThan(0);
    expect(remote.runs[0].reviews).toBeLessThan(steps / 50);
  });
});
