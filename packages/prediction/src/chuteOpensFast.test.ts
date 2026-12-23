import { stockAero } from "./aero/stock";
import type { Pilot, PilotCommand, PilotRun, PilotState } from "./providers";
import { simulate } from "./simulate";
import { parachuteHopCraft } from "./test/fixtures";

/*
 * A parachute that opens fully at the speed of sound puts a drag on the craft
 * that, held for one whole step of the flight, takes off several times the
 * speed the craft has. A step that long leaves the craft going the other way
 * faster than it came, and within four steps its speed is not a number.
 */
describe("a parachute that opens while the craft is still fast", () => {
  /** Burns up to `apoapsis`, then opens the parachutes on the way down below `armBelow` metres. */
  const lateChutes = (apoapsis: number, armBelow: number): Pilot => ({
    id: "test:late-chutes.ks",
    begin: () => {
      let staged = false;
      let cut = false;
      return {
        reached: new Map(),
        covers: new Set(),
        events: [],
        error: undefined,
        finished: false,
        step(s: PilotState): PilotCommand {
          const stage = staged ? 0 : 1;
          staged = true;
          cut ||= s.apoapsis > apoapsis;
          return {
            throttle: cut ? 0 : 1,
            attitude:
              s.verticalSpeed > 0
                ? { kind: "heading", heading: 90, pitch: 80 }
                : undefined,
            stage,
            parachutes: s.verticalSpeed < -10 && s.altitude < armBelow,
          };
        },
      } satisfies PilotRun;
    },
  });

  /** The hop craft with each parachute set to open whatever the risk, the setting under which the game opens one this fast. */
  const openAtAnySpeed = () => {
    const input = parachuteHopCraft();
    return {
      ...input,
      craft: {
        ...input.craft,
        parts: input.craft.parts.map((part) =>
          part.parachute
            ? {
                ...part,
                parachute: {
                  ...part.parachute,
                  safeDeploy: {
                    maxTemperature: 650,
                    safeShare: 0.95,
                    machBase: 1,
                    machScalar: 1.75,
                    machPower: 1.5,
                    automatic: 2,
                  },
                },
              }
            : part,
        ),
      },
    };
  };

  it("slows the craft to its parachutes' speed and lands it", async () => {
    const run = await simulate(
      { ...openAtAnySpeed(), plan: { steps: [] } },
      { aero: stockAero, pilot: lateChutes(14_000, 900) },
    );
    const opened = run.parachutes?.find((p) => p.state === "deployed");
    expect(opened?.speed).toBeGreaterThan(340);
    expect(run.error).toBeUndefined();
    expect(run.outcome.kind).toBe("impact");
    expect((run.outcome as { speed: number }).speed).toBeLessThan(7);
    const after = run.samples.filter((s) => s.t > (opened?.t ?? 0));
    expect(after.length).toBeGreaterThan(100);
    for (const s of after) {
      expect(Number.isFinite(s.flight.surfaceSpeed)).toBe(true);
      expect(s.flight.surfaceSpeed).toBeLessThan(opened?.speed ?? 0);
    }
  });
});
