import { readFileSync } from "node:fs";
import { stockAero } from "./aero/stock";
import type { Pilot, PilotRun } from "./providers";
import { simulate } from "./simulate";
import type { PredictionInput } from "./types";

const load = (name: string) =>
  JSON.parse(
    readFileSync(new URL(`./__fixtures__/${name}`, import.meta.url), "utf8"),
  );

/*
 * Kerbal X flown by a game with FAR, from the engines lighting to 25 km, as
 * the game's own propulsion Topic reported it: the thrust the craft could make
 * fell in three steps, a pair of its six radial engines out each time, while
 * the stock craft burned on (propulsion.json, a frame a second). The radial
 * tanks hold six tonnes a stack, three stacks to an engine pair's two, and
 * the fuel lines feed every engine from the outermost stack first, so a pair
 * stops when the stacks it and the others have been drawing on are empty.
 *
 * Mass flow does not depend on the air, so the steps and the mass are held to
 * the game with stock aerodynamics and a craft held upright and at full
 * throttle.
 */
interface Frame {
  t: number;
  currentThrust: number;
  availableThrust: number;
  totalMass: number;
}

const upright: Pilot = {
  id: "test:upright",
  begin: () => {
    let staged = false;
    return {
      reached: new Map(),
      covers: new Set(),
      events: [],
      error: undefined,
      finished: false,
      step() {
        const stage = staged ? 0 : 1;
        staged = true;
        return {
          throttle: 1,
          attitude: { kind: "heading" as const, heading: 0, pitch: 90 },
          stage,
        };
      },
    } satisfies Partial<PilotRun> as PilotRun;
  },
};

describe("a craft with fuel lines burns the way the game drains it", () => {
  const input: PredictionInput = {
    ...load("kerbal-x.input.json"),
    plan: { steps: [] },
  };
  const flight: Frame[] = load("kerbal-x.propulsion.json");
  let samples: { t: number; available: number; mass: number }[] = [];

  beforeAll(async () => {
    const run = await simulate(input, { aero: stockAero, pilot: upright });
    const t0 = run.stages[0]?.t ?? 0;
    samples = run.samples
      .map((s) => ({
        t: s.t - t0,
        available: s.propulsion.availableThrust,
        mass: s.propulsion.totalMass,
      }))
      .filter((s) => s.t >= 0 && s.t <= 81);
  }, 60_000);

  const massAt = (t: number) => {
    const after = samples.findIndex((s) => s.t >= t);
    const a = samples[Math.max(0, after - 1)];
    const b = samples[after];
    return a.mass + ((b.mass - a.mass) * (t - a.t)) / (b.t - a.t);
  };

  /** The times the thrust the craft could make fell by a tenth or more from the level it had held. */
  const stepsOf = (rows: readonly { t: number; v: number }[]) => {
    const out: number[] = [];
    let level = rows.find((r) => r.v > 0)?.v ?? 0;
    for (const r of rows) {
      if (r.v > 0 && r.v < level * 0.9) {
        out.push(r.t);
        level = r.v;
      }
    }
    return out;
  };

  it("stops a pair of radial engines at each of the three times the game did, to within one frame", () => {
    const game = stepsOf(flight.map((f) => ({ t: f.t, v: f.availableThrust })));
    expect(game).toHaveLength(3);
    const run = stepsOf(samples.map((s) => ({ t: s.t, v: s.available })));
    expect(run).toHaveLength(3);
    /* The game reports a frame a second, so a step is somewhere in the second before the frame that shows it. The run lifts off 0.19 s after the game did, which is the quarter second of slack after. */
    run.forEach((t, i) => {
      expect(t).toBeGreaterThan(game[i] - 1);
      expect(t).toBeLessThanOrEqual(game[i] + 0.25);
    });
  });

  it("weighs the craft as the game did, to a tenth of a percent, through the three steps and at 80 s", () => {
    for (const f of flight.filter((x) =>
      [14, 30, 50, 80].includes(Math.round(x.t)),
    ))
      expect(Math.abs(massAt(f.t) - f.totalMass) / f.totalMass).toBeLessThan(
        0.001,
      );
  });
});
