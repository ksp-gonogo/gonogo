import { stockAero } from "./aero/stock";
import type { Pilot, PilotCommand, PilotRun, PilotState } from "./providers";
import { simulate } from "./simulate";
import { recordedCraft } from "./test/fixtures";
import type { PilotEvent } from "./types";

/**
 * Lights the engine on the pad, holds full throttle straight up, and fires
 * the parachute's stage once the craft climbs past `armAt` metres when
 * `armChute` is set.
 */
function climbing(armChute: boolean, armAt = 2_000): Pilot {
  class Run implements PilotRun {
    readonly reached = new Map<string, number>();
    readonly covers = new Set<string>();
    readonly events: PilotEvent[] = [];
    readonly error = undefined;
    finished = false;
    private line = 0;
    step(s: PilotState): PilotCommand {
      return {
        throttle: 1,
        attitude: { kind: "heading", heading: 90, pitch: 90 },
        stage: this.stageNow(s),
      };
    }
    /** Stages the engine on the first step, then the chute once the craft is past `armAt`. */
    private stageNow(s: PilotState): number {
      if (this.line === 0) {
        this.line = 1;
        return 1;
      }
      if (this.line !== 1 || s.altitude <= armAt) return 0;
      this.line = 2;
      return armChute ? 1 : 0;
    }
  }
  return { id: "climbing", begin: () => new Run() };
}

/* A short, hard burn like a small solid booster's, so the craft is still climbing fast when the chute arms. */
function lightCraft() {
  const base = recordedCraft();
  return {
    ...base,
    craft: {
      ...base.craft,
      parts: base.craft.parts.map((part) => ({
        ...part,
        resources: part.resources.map((r) =>
          r.name === "LiquidFuel" || r.name === "Oxidizer"
            ? { ...r, amount: r.amount * 0.17 }
            : r,
        ),
      })),
    },
    plan: { steps: [] },
  };
}

describe("a parachute armed on the climb", () => {
  it("stays shut while the craft is faster than a canopy may open at, and opens once it has slowed, as the game opens it", async () => {
    const input = lightCraft();
    const without = await simulate(input, {
      aero: stockAero,
      pilot: climbing(false),
    });
    const armed = await simulate(input, {
      aero: stockAero,
      pilot: climbing(true),
    });

    const fastest = Math.max(
      ...armed.samples.map((s) => s.flight.surfaceSpeed),
    );
    expect(fastest).toBeGreaterThan(250);
    const marks = armed.parachutes ?? [];
    expect(marks.length).toBeGreaterThan(0);
    for (const mark of marks) expect(mark.speed).toBeLessThanOrEqual(250);
    expect(marks[0].t).toBeLessThan(armed.apex.t);
    expect(armed.apex.altitude).toBeGreaterThan(3_000);
    expect(armed.apex.altitude).toBeLessThan(without.apex.altitude);
  });
});
