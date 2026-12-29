import { readFileSync } from "node:fs";
import { stockAero } from "./aero/stock";
import { type AttitudeFollowed, followAttitude } from "./attitudeLoss";
import type { Vec3 } from "./math";
import type { Pilot, PilotCommand, PilotRun, PilotState } from "./providers";
import { simulate } from "./simulate";
import type { PilotEvent, PredictionInput } from "./types";

const at = (degrees: number): Vec3 => [
  Math.sin((degrees * Math.PI) / 180),
  Math.cos((degrees * Math.PI) / 180),
  0,
];

/** Whether the craft had strayed at each look, from the angle asked for and the angle the nose is at. */
function looks(steps: readonly (readonly [asked: number, nose: number])[]) {
  let followed: AttitudeFollowed | undefined;
  return steps.map(([asked, nose]) => {
    followed = followAttitude(followed, at(asked), at(nose));
    return followed.strayed;
  });
}

describe("whether a craft holds the attitude asked for", () => {
  it("is holding it through a turn asked for all at once, and as it swings past", () => {
    expect(
      looks([
        [0, 0],
        [90, 0],
        [90, 50],
        [90, 90],
        [90, 125],
        [90, 90],
      ]),
    ).toEqual([false, false, false, false, false, false]);
  });

  it("has strayed once the nose goes back away from it", () => {
    expect(
      looks([
        [45, 0],
        [45, 40],
        [45, 80],
        [45, 91],
      ]),
    ).toEqual([false, false, false, true]);
  });

  it("has strayed from an attitude that moves a little at a time", () => {
    const steps = Array.from(
      { length: 12 },
      (_, i) => [i * 5, 0] as [number, number],
    );
    expect(looks(steps).at(-1)).toBe(true);
  });

  /* Each large step is a new turn to the craft, so a tumble under a script that keeps re-aiming is told only between its steps. */
  it("starts afresh at each large step of a script that keeps re-aiming", () => {
    expect(
      looks([
        [0, 0],
        [20, 60],
        [0, 120],
        [20, 180],
      ]),
    ).toEqual([false, false, false, false]);
    expect(
      looks([
        [0, 0],
        [20, 60],
        [20, 120],
      ]),
    ).toEqual([false, false, true]);
  });
});

/*
 * A solid-fuelled first stage under an upper stage whose engine is never
 * throttled up, steered by its reaction wheels alone. Two boot scripts flew it.
 * One turns it 45° off its path as the boosters drop, in thick air. The other
 * holds it straight up until it has fallen back below 12 km.
 */
const input = (shroud = true): PredictionInput => {
  const read: Omit<PredictionInput, "plan"> = JSON.parse(
    readFileSync(
      new URL("./__fixtures__/turning-upper-stage.input.json", import.meta.url),
      "utf8",
    ),
  );
  return {
    ...read,
    plan: { steps: [] },
    craft: {
      ...read.craft,
      parts: read.craft.parts.map((p) =>
        shroud ? p : { ...p, shroud: undefined },
      ),
    },
  };
};

class Script implements PilotRun {
  readonly reached = new Map<string, number>();
  readonly covers = new Set<string>();
  readonly events: PilotEvent[] = [];
  readonly error = undefined;
  readonly finished = false;
  private line = 0;

  constructor(private readonly turns: boolean) {}

  private due(s: PilotState): boolean {
    if (this.line === 0) return true;
    if (this.line === 1)
      return this.turns
        ? s.t > 5 && s.availableThrust < 1
        : s.verticalSpeed < 0 && s.altitude < 12_000 && s.t > 5;
    return this.line === 2 && !this.turns && s.altitude < 5_000;
  }

  step(s: PilotState): PilotCommand {
    const due = this.due(s);
    if (due) this.line += 1;
    const up = { kind: "heading" as const, heading: 90, pitch: 90 };
    const over = { kind: "heading" as const, heading: 45, pitch: 45 };
    const after = this.turns ? over : undefined;
    return {
      throttle: 0,
      attitude: this.line < 2 ? up : after,
      steeringSet: this.line,
      stage: due ? 1 : 0,
    };
  }
}

const script = (turns: boolean): Pilot => ({
  id: "test:turning-upper-stage",
  begin: () => new Script(turns),
});

const AIR = [0.85, 1, 1.15];

describe("a craft turned off its path in thick air", () => {
  const fly = (turns: boolean, aero: number, shroud?: boolean) =>
    simulate(input(shroud), {
      aero: stockAero,
      pilot: script(turns),
      conditions: { aero },
    });

  it.each(
    AIR,
  )("has lost control when it tumbles instead of turning, with the air's forces at %f", async (aero) => {
    const run = await fly(true, aero);
    const staged = run.stages[1].t;
    expect(run.departedAt).toBeGreaterThan(staged);
    expect(run.departedAt).toBeLessThan(staged + 3);
  });

  it.each(
    AIR,
  )("has not when it turns to where it is asked, with the air's forces at %f", async (aero) => {
    const run = await fly(true, aero, false);
    expect(run.maxAngleOfAttack).toBeGreaterThan(30);
    expect(run.departedAt).toBeUndefined();
  });

  it.each(
    AIR,
  )("has not when it falls still pointing up as asked, with the air's forces at %f", async (aero) => {
    expect((await fly(false, aero)).departedAt).toBeUndefined();
  });

  it("tops out where the real craft did on each script", async () => {
    const turning = await fly(true, 1);
    const holding = await fly(false, 1);
    expect(Math.abs(turning.apex.altitude / 14_872 - 1)).toBeLessThan(0.01);
    expect(Math.abs(holding.apex.altitude / 13_561 - 1)).toBeLessThan(0.01);
  });
});
