import { value } from "@ksp-gonogo/sitrep-sdk";
import { describe, expect, it } from "vitest";
import { stockAero } from "./aero/stock";
import { handOver } from "./pilot/handOver";
import { planPilot } from "./pilot/planPilot";
import type { Pilot, PilotRun } from "./providers";
import { SCRIPT_WAIT_LIMIT, simulate } from "./simulate";
import { munCraft } from "./test/fixtures";
import { stockSystem } from "./test/system";
import { keplerPaths } from "./testing/keplerPaths";
import type { PlanStep, PredictionInput } from "./types";

const MU = 3_531_600_000_000;
const RADIUS = 700_000;
const PERIOD = 2 * Math.PI * Math.sqrt(RADIUS ** 3 / MU);
const script: PlanStep = { id: "script", kind: "script", inputs: {} };
const wait = (seconds: number): PlanStep => ({
  id: `wait-${seconds}`,
  kind: "wait",
  inputs: { until: "time elapsed", duration: value("s", seconds) },
});

const inOrbit = (steps: PlanStep[], periapsis = 0): PredictionInput => ({
  ...munCraft(),
  system: stockSystem(77_560),
  start: {
    position: [RADIUS, 0, 0],
    velocity: [0, Math.sqrt(MU / RADIUS) - periapsis, 0],
    stage: 1,
  },
  plan: { steps },
});

/* A script that flies beside the plan and never ends: its own step is reached at once, or never with `keeps`, and it can go no further from `stalls`. */
const endless = (keeps: boolean, stalls = Number.POSITIVE_INFINITY): Pilot => ({
  id: "script",
  alongside: true,
  begin: () => {
    let now = 0;
    const reached = new Map<string, number>();
    return {
      covers: new Set(["script"]),
      reached,
      events: [],
      error: undefined,
      finished: false,
      get stalled() {
        return now >= stalls;
      },
      step: (s) => {
        now = s.t;
        if (!keeps && s.step === "script") reached.set("script", s.t);
        return { throttle: 0, leaves: ["throttle", "attitude"] };
      },
    } satisfies PilotRun;
  },
});

const fly = (input: PredictionInput, lead: Pilot, maxTime?: number) =>
  simulate(input, {
    aero: stockAero,
    paths: keplerPaths,
    pilot: handOver(lead, planPilot(input.body, input.system)),
    maxTime,
  });

describe("a script that never ends", () => {
  it("is flown one orbit past the plan's last step, and no further", async () => {
    const run = await fly(inOrbit([script, wait(600)]), endless(false), 8_000);
    expect(run.steps.every((s) => s.reachedAt !== undefined)).toBe(true);
    expect(run.outcome.kind).toBe("orbit");
    expect(run.outcome.t).toBeGreaterThan(600 + PERIOD - 1);
    expect(run.outcome.t).toBeLessThan(600 + PERIOD + 5);
  });

  it("is flown one orbit past the moment the plan stalls on it", async () => {
    const run = await fly(
      inOrbit([script, wait(600)]),
      endless(true, 500),
      8_000,
    );
    expect(run.steps[0].reachedAt).toBeUndefined();
    expect(run.outcome.kind).toBe("orbit");
    expect(run.outcome.t).toBeGreaterThan(500 + PERIOD - 1);
    expect(run.outcome.t).toBeLessThan(500 + PERIOD + 5);
  });

  it("holds its step for longer than an orbit while it may still go on", async () => {
    const run = await fly(inOrbit([script, wait(600)]), endless(true), 8_000);
    expect(run.outcome).toMatchObject({
      kind: "flying",
      scriptRunning: true,
      timeCapped: true,
    });
    expect(run.outcome.t).toBeGreaterThan(3 * PERIOD);
  });

  it("is not said to be cut where the run ends before the time limit", async () => {
    const run = await fly(inOrbit([script, wait(600)]), endless(false), 8_000);
    expect(run.outcome).not.toHaveProperty("timeCapped");
  });

  it("is not cut short on a path that comes down", async () => {
    const run = await fly(
      inOrbit([script, wait(60)], 300),
      endless(false),
      8_000,
    );
    expect(run.outcome.kind).toBe("impact");
  });

  it("ends the run six hours into a coast its step is still waited on", async () => {
    const run = await fly(inOrbit([script, wait(600)]), endless(true));
    expect(run.outcome).toMatchObject({ kind: "flying", scriptRunning: true });
    expect(run.outcome.t).toBeGreaterThanOrEqual(SCRIPT_WAIT_LIMIT);
    expect(run.outcome.t).toBeLessThan(SCRIPT_WAIT_LIMIT + 5);
    expect(run.steps[0].reachedAt).toBeUndefined();
  }, 60_000);

  it("waits a whole orbit where that is longer than six hours", async () => {
    /* From a 100 km periapsis, a speed that gives an orbit of about eight and a half hours */
    const long = inOrbit([script, wait(600)], -798);
    const run = await fly(long, endless(true));
    expect(run.outcome).toMatchObject({ kind: "flying", scriptRunning: true });
    expect(run.outcome.t).toBeGreaterThan(SCRIPT_WAIT_LIMIT + 5_000);
    expect(run.outcome.t).toBeLessThan(2 * SCRIPT_WAIT_LIMIT);
  }, 60_000);

  it("says nothing of a script where no step waits on it", async () => {
    const run = await fly(inOrbit([wait(600)]), endless(false), 300);
    expect(run.outcome).toEqual({
      kind: "flying",
      t: expect.any(Number),
      timeCapped: true,
    });
  });
});
