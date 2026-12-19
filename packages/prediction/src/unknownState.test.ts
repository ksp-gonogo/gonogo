import { stockAero } from "./aero/stock";
import type { Pilot } from "./providers";
import { simulate } from "./simulate";
import { parachuteHopCraft } from "./test/fixtures";
import { hopPilot } from "./test/hopPilot";

/*
 * A position, speed or mass that is not a number can never meet the ground,
 * so a run that carried one on would fly to the end of its time with a
 * sample of nothing every step.
 */
describe("a flight whose state stops being a number", () => {
  /** The hop, with a throttle that is not a number from `from` seconds on. */
  const unknownThrottle = (from: number): Pilot => {
    const hop = hopPilot({ heading: 90, pitch: 80, apoapsis: 20_000 });
    return {
      ...hop,
      begin(...args) {
        const run = hop.begin(...args);
        const step = run.step.bind(run);
        return Object.assign(run, {
          step: (s: Parameters<typeof step>[0]) => {
            const command = step(s);
            return s.t >= from ? { ...command, throttle: Number.NaN } : command;
          },
        });
      },
    };
  };

  it("ends where it stops being a number, and says why", async () => {
    const run = await simulate(
      { ...parachuteHopCraft(), plan: { steps: [] } },
      { aero: stockAero, pilot: unknownThrottle(10) },
    );
    expect(run.outcome).toEqual({ kind: "flying", t: expect.any(Number) });
    expect(run.outcome.t).toBeLessThan(11);
    expect(run.error).toBe(
      "the craft's position, speed or mass could not be worked out",
    );
    expect(
      run.samples.every(
        (s) =>
          Number.isFinite(s.flight.altitudeAsl) &&
          Number.isFinite(s.propulsion.totalMass),
      ),
    ).toBe(true);
  });
});
