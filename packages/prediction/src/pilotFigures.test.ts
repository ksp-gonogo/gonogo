import { readFileSync } from "node:fs";
import type {
  PilotOrbit,
  PilotPart,
  PilotStageDeltaV,
} from "@ksp-gonogo/sitrep-sdk";
import { beforeAll, describe, expect, it } from "vitest";
import { stockAero } from "./aero/stock";
import { DEG } from "./math";
import type { Pilot, PilotCommand, PilotRun, PilotState } from "./providers";
import { simulate } from "./simulate";
import { twoStageCraft } from "./test/fixtures";
import { stockSystem } from "./test/system";
import { keplerPaths } from "./testing/keplerPaths";
import type { PredictionInput } from "./types";

/* One look as a pilot saw it, with the figures it read during the look. */
interface Look {
  state: PilotState;
  parts?: readonly PilotPart[];
  stageDeltaV?: readonly PilotStageDeltaV[];
  orbit?: PilotOrbit;
  wetMass?: number;
}

/* Stages once on the pad and climbs straight up at full throttle, reading the craft's figures at every look but one. */
class ReadingRun implements PilotRun {
  readonly reached = new Map<string, number>();
  readonly covers = new Set<string>();
  readonly events = [];
  readonly error = undefined;
  readonly finished = false;
  readonly looks: Look[] = [];

  step(s: PilotState): PilotCommand {
    const look: Look = { state: s };
    if (this.looks.length !== UNREAD) {
      look.parts = s.parts;
      look.stageDeltaV = s.stageDeltaV;
      look.orbit = s.orbit;
      look.wetMass = s.wetMass;
    }
    this.looks.push(look);
    return {
      throttle: 1,
      attitude: { kind: "heading", heading: 90, pitch: 90 },
      stage: this.looks.length === 1 ? 1 : 0,
    };
  }
}

/** The look at which the pilot reads neither figure. */
const UNREAD = 3;

const SOLID_FUEL_DENSITY = 0.0075;

describe("the craft figures a pilot reads", () => {
  const fixture = JSON.parse(
    readFileSync(
      new URL("./__fixtures__/offset-upper-stage.input.json", import.meta.url),
      "utf8",
    ),
  );
  const input: PredictionInput = { ...fixture, plan: { steps: [] } };
  let script: ReadingRun;

  beforeAll(async () => {
    const pilot: Pilot = {
      id: "test:reading",
      begin: () => {
        script = new ReadingRun();
        return script;
      },
    };
    await simulate(input, { aero: stockAero, pilot, maxTime: 60, ground: 70 });
  });

  const climbing = () => {
    const look = script.looks.find((l) => l.state.t > 10 && l.parts);
    if (!look) throw new Error("no look while climbing");
    return look;
  };

  it("gives the wet mass with every tank full", () => {
    const pad = script.looks[0];
    /* The booster carries 37.5 of the 375 units of solid fuel it can hold. */
    expect(pad.wetMass).toBeCloseTo(
      pad.state.mass + (375 - 37.5) * SOLID_FUEL_DENSITY,
      4,
    );
  });

  it("gives every part on the craft, its masses adding up to the craft's", () => {
    const { state, parts, wetMass } = climbing();
    expect(parts).toHaveLength(input.craft.parts.length);
    expect(parts?.[0].id).toBe(input.craft.rootPartId);
    expect(parts?.[0].parentId).toBeUndefined();
    const sum = (pick: (p: PilotPart) => number) =>
      (parts ?? []).reduce((s, p) => s + pick(p), 0);
    expect(sum((p) => p.mass)).toBeCloseTo(state.mass, 6);
    expect(sum((p) => p.dryMass)).toBeCloseTo(state.dryMass ?? 0, 6);
    expect(sum((p) => p.wetMass)).toBeCloseTo(wetMass ?? 0, 6);
    const fuel = sum((p) => p.resources.LiquidFuel?.amount ?? 0);
    expect(fuel).toBeCloseTo(state.craftResources?.LiquidFuel ?? 0, 6);
    const booster = parts?.find((p) => p.name === "solidBooster.v2");
    expect(booster?.resources.SolidFuel).toEqual({
      amount: expect.closeTo(37.5, 3),
      capacity: 375,
    });
    expect(booster?.stage).toBe(1);
  });

  it("gives each engine's state and thrust, the lit ones adding up to the craft's", () => {
    const { state, parts } = climbing();
    const lower = parts?.find((p) => p.name === "liquidEngine2.v2")?.engine;
    const upper = parts?.find((p) => p.name === "solidBooster.v2")?.engine;
    expect(lower?.state).toBe("active");
    expect(upper?.state).toBe("inactive");
    expect(upper?.thrust).toBe(0);
    expect(lower?.thrust).toBeCloseTo(state.thrust ?? 0, 6);
    expect(lower?.availableThrust).toBeCloseTo(state.availableThrust, 6);
    expect(lower?.ispVacuum).toBeGreaterThan(lower?.isp ?? 0);
    expect(lower?.isp).toBeGreaterThan(lower?.ispSeaLevel ?? 0);
  });

  it("gives the Δv of each stage still to burn, in firing order", () => {
    const { state, stageDeltaV } = climbing();
    expect(stageDeltaV?.map((r) => r.stage)).toEqual([3, 1]);
    const [lower, upper] = stageDeltaV ?? [];
    expect(lower.stage).toBe(state.stage);
    expect(lower.vacuum).toBeGreaterThan(lower.current);
    expect(lower.current).toBeGreaterThan(lower.seaLevel);
    expect(lower.duration).toBeGreaterThan(0);
    expect(upper.vacuum).toBeGreaterThan(0);
  });

  it("gives the orbit the craft's position and velocity are on", () => {
    const { state, orbit } = climbing();
    if (!orbit) throw new Error("no orbit");
    const r = Math.hypot(...state.position);
    const v = Math.hypot(...state.velocity);
    expect(orbit.sma).toBeCloseTo(
      -state.bodyMu / (2 * ((v * v) / 2 - state.bodyMu / r)),
      3,
    );
    expect(orbit.sma * (1 + orbit.ecc) - state.bodyRadius).toBeCloseTo(
      state.apoapsis,
      3,
    );
    const nu = orbit.trueAnomaly * DEG;
    expect(
      (orbit.sma * (1 - orbit.ecc ** 2)) / (1 + orbit.ecc * Math.cos(nu)),
    ).toBeCloseTo(r, 3);
    /* Climbing, the craft is on its way from periapsis to apoapsis. */
    expect(orbit.trueAnomaly).toBeLessThan(180);
    expect(orbit.period).toBeCloseTo(
      2 * Math.PI * Math.sqrt(orbit.sma ** 3 / state.bodyMu),
      6,
    );
  });

  it("gives each part the charge it holds now while the craft coasts and nothing else about it changes", async () => {
    const seen: { total: number; parts: number }[] = [];
    const looking: Pilot = {
      id: "test:looking",
      begin: () => ({
        reached: new Map<string, number>(),
        covers: new Set<string>(),
        events: [],
        error: undefined,
        finished: false,
        step: (s: PilotState): PilotCommand => {
          seen.push({
            total: s.craftResources?.ElectricCharge ?? Number.NaN,
            parts: (s.parts ?? []).reduce(
              (sum, p) => sum + (p.resources.ElectricCharge?.amount ?? 0),
              0,
            ),
          });
          return {
            throttle: 0,
            attitude: { kind: "prograde", frame: "orbit" },
            stage: 0,
            holdFor: 5,
          };
        },
      }),
    };
    const base = twoStageCraft();
    const r = base.body.radius + 100_000;
    const holder = base.craft.parts.find((p) =>
      p.resources.some((q) => q.name === "ElectricCharge"),
    );
    if (!holder) throw new Error("nothing on the craft holds charge");
    await simulate(
      {
        ...base,
        system: stockSystem(77_560),
        start: {
          position: [r, 0, 0],
          velocity: [0, Math.sqrt(base.body.mu / r), 0],
          stage: 1,
          throttle: 0,
          hold: { changes: [] },
        },
        plan: { steps: [] },
        models: [
          {
            id: "test.draw",
            resources: [
              {
                partId: holder.id,
                resource: "ElectricCharge",
                perSecond: -0.1,
              },
            ],
          },
        ],
      },
      {
        aero: stockAero,
        pilot: looking,
        paths: keplerPaths,
        maxTime: 60,
        record: "full",
      },
    );
    expect(seen.length).toBeGreaterThan(5);
    expect(seen[seen.length - 1].total).toBeLessThan(seen[0].total - 1);
    for (const look of seen) expect(look.parts).toBeCloseTo(look.total, 6);
  });

  it("leaves a figure nobody read during its look absent", () => {
    const { state } = script.looks[UNREAD];
    expect(state.parts).toBeUndefined();
    expect(state.stageDeltaV).toBeUndefined();
    expect(state.orbit).toBeUndefined();
    expect(state.wetMass).toBeUndefined();
  });
});
