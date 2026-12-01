import { stockAero } from "./aero/stock";
import { planPilot } from "./pilot/planPilot";
import type { Pilot } from "./providers";
import { simulate } from "./simulate";
import { munCraft, twoStageCraft } from "./test/fixtures";
import { plane } from "./test/plane";
import { remoteOf } from "./test/remotePilot";
import { stockSystem } from "./test/system";
import { twoStagePilot } from "./test/twoStagePilot";
import { keplerPaths } from "./testing/keplerPaths";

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

  it("is shown every tick of a coast, and lights on the tick it asks to", async () => {
    const shown: number[] = [];
    const lightAt = 30.34;
    const script: Pilot = {
      id: "script",
      begin: () => ({
        covers: new Set<string>(),
        reached: new Map(),
        events: [],
        error: undefined,
        get finished() {
          return (shown.at(-1) ?? 0) > 40;
        },
        step: (s) => {
          shown.push(s.t);
          if (s.t < lightAt - 1e-6) return { throttle: 0 };
          return { throttle: 1 };
        },
      }),
    };
    const base = munCraft();
    const run = await simulate(
      {
        ...base,
        system: stockSystem(77_560),
        start: {
          position: [700_000, 0, 0],
          velocity: [0, Math.sqrt(3_531_600_000_000 / 700_000), 0],
          stage: 1,
        },
        plan: { steps: [] },
      },
      {
        aero: stockAero,
        paths: keplerPaths,
        pilot: remoteOf(script, 3).pilot,
        sampleInterval: 0.02,
      },
    );
    const gaps = shown.slice(1).map((t, i) => t - shown[i]);
    expect(Math.max(...gaps)).toBeLessThan(0.021);
    /* The last sample at the mass the coast began with is the moment the burn starts. */
    const whole = run.samples[0].propulsion.totalMass;
    const unburnt = run.samples.filter((s) => s.propulsion.totalMass === whole);
    expect(unburnt.at(-1)?.t).toBeCloseTo(lightAt, 6);
  });
});
