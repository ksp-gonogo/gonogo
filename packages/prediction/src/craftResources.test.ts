import { readFileSync } from "node:fs";
import { beforeAll, describe, expect, it } from "vitest";
import { stockAero } from "./aero/stock";
import type { Pilot, PilotCommand, PilotRun, PilotState } from "./providers";
import { simulate } from "./simulate";
import type { PredictionInput, PredictionRun } from "./types";

/*
 * The usual launch script for a liquid lower stage under a solid upper one,
 * read off the whole craft's resources:
 *
 *     stage.
 *     wait until ship:liquidfuel < 0.01.
 *     stage.
 *     wait 1.
 *     stage.
 *     wait until ship:solidfuel < 0.01.
 *     stage.
 */
class ResourceScriptRun implements PilotRun {
  readonly reached = new Map<string, number>();
  readonly covers = new Set<string>();
  readonly events = [];
  readonly error = undefined;
  readonly finished = false;
  readonly seen: PilotState[] = [];
  /** The time each wait on a resource ended, and the stage number read straight after each stage press. */
  readonly ranOut: Record<string, number> = {};
  readonly stageAfter: number[] = [];
  private line = 0;
  private since = 0;
  private pressed = false;

  step(s: PilotState): PilotCommand {
    this.seen.push(s);
    if (this.pressed) {
      this.stageAfter.push(s.stage);
      this.pressed = false;
    }
    const stage = this.pressesNow(s) ? 1 : 0;
    if (stage === 1) {
      this.pressed = true;
      this.since = s.t;
      this.line += 1;
    }
    return {
      throttle: 1,
      attitude: { kind: "heading", heading: 90, pitch: 90 },
      stage,
    };
  }

  /** Whether the script's current line presses stage on this look, noting when a wait on a resource ended. */
  private pressesNow(s: PilotState): boolean {
    const left = (name: string) => s.craftResources?.[name] ?? 0;
    if (this.line === 0) return true;
    if (this.line === 2) return s.t - this.since >= 1;
    const fuel = WAITS_ON[this.line];
    if (fuel === undefined || left(fuel) >= 0.01) return false;
    this.ranOut[fuel] = s.t;
    return true;
  }
}

/** The resource each waiting line of the script waits to run out. */
const WAITS_ON: Record<number, string> = { 1: "LiquidFuel", 3: "SolidFuel" };

/** The height of the ground under the launch site, a little under the pad. */
const GROUND = 70;

describe("a script reading the whole craft's resources", () => {
  const fixture = JSON.parse(
    readFileSync(
      new URL("./__fixtures__/offset-upper-stage.input.json", import.meta.url),
      "utf8",
    ),
  );
  const input: PredictionInput = { ...fixture, plan: { steps: [] } };
  let script: ResourceScriptRun;
  let run: PredictionRun;

  beforeAll(async () => {
    const pilot: Pilot = {
      id: "test:resource-script",
      begin: () => {
        script = new ResourceScriptRun();
        return script;
      },
    };
    run = await simulate(input, {
      aero: stockAero,
      pilot,
      maxTime: 300,
      ground: GROUND,
    });
  });

  /* The first look after `from` at which the lit engines had nothing left to burn. */
  const burnoutAfter = (from: number) =>
    script.seen.find((s) => s.t > from && s.availableThrust < 1)?.t ??
    Number.NaN;

  it("counts every stage's resources, the unlit ones too", () => {
    const pad = script.seen[0];
    expect(pad.craftResources?.LiquidFuel).toBeCloseTo(225, 3);
    expect(pad.craftResources?.Oxidizer).toBeCloseTo(275, 3);
    expect(pad.craftResources?.SolidFuel).toBeCloseTo(37.5, 3);
    expect(pad.stageResources.SolidFuel).toBeUndefined();
  });

  it("stages on ship:liquidfuel when the lit tanks burn out", () => {
    const at = script.ranOut.LiquidFuel;
    expect(at).toBeGreaterThan(0);
    expect(Math.abs(at - burnoutAfter(0))).toBeLessThan(0.5);
  });

  it("stages on ship:solidfuel when the booster burns out", () => {
    const at = script.ranOut.SolidFuel;
    expect(at).toBeGreaterThan(script.ranOut.LiquidFuel);
    expect(
      Math.abs(at - burnoutAfter(script.ranOut.LiquidFuel + 1.5)),
    ).toBeLessThan(0.5);
  });

  it("reads the stage number the run staged to", () => {
    expect(run.stages.map((s) => s.stage)).toEqual(script.stageAfter);
  });

  it("gives the thrust flown, the dry mass and the height over the ground", () => {
    const climbing = script.seen.find(
      (s) => s.t > 5 && s.t < script.ranOut.LiquidFuel,
    );
    expect(climbing?.thrust).toBeGreaterThan(0);
    expect(climbing?.thrust).toBeLessThanOrEqual(
      (climbing?.availableThrust ?? 0) + 1e-6,
    );
    expect(climbing?.dryMass).toBeLessThan(climbing?.mass ?? 0);
    const pad = script.seen[0];
    expect(pad.heightAboveGround).toBeCloseTo(pad.altitude - GROUND, 6);
    expect(climbing?.heightAboveGround).toBeGreaterThan(0);
  });
});
