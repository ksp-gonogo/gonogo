import { value } from "@ksp-gonogo/sitrep-sdk";
import { describe, expect, it } from "vitest";
import { stockAero } from "./aero/stock";
import { handOver } from "./pilot/handOver";
import { planPilot } from "./pilot/planPilot";
import type { Pilot, PilotRun } from "./providers";
import { refusedBeforeLastStep } from "./runsFlown";
import { simulate } from "./simulate";
import { munCraft } from "./test/fixtures";
import { stockSystem } from "./test/system";
import { keplerPaths } from "./testing/keplerPaths";
import type { PlanStep, PredictionInput } from "./types";

const STOP = "launch.ks, line 14: SHIP:SENSORS is not in the prediction";

const steps: PlanStep[] = [
  {
    id: "up",
    kind: "launch",
    inputs: { heading: value("°", 90), clearAltitude: value("m", 10_000) },
  },
  {
    id: "orbit",
    kind: "reach-orbit",
    inputs: { body: "Kerbin", periapsis: value("m", 80_000) },
  },
  { id: "script", kind: "script-wait", inputs: {} },
];

const input = (): PredictionInput => ({
  ...munCraft(),
  system: stockSystem(77_560),
  plan: { steps },
});

/*
 * A script flying beside the plan that reads, `at` seconds in, a value the
 * prediction does not carry. `says` picks which of the two signals it gives:
 * the one for a read that cannot be predicted, the one for a refused path, or
 * both, as a pilot that also speaks to an app reading only the second does.
 */
const stopsAt = (
  at: number,
  says: "not-predicted" | "cannot-follow" | "both",
): Pilot => ({
  id: "script",
  alongside: true,
  begin: () => {
    const run: PilotRun & { notPredicted?: string } = {
      covers: new Set(["script"]),
      reached: new Map(),
      events: [],
      error: undefined,
      finished: false,
      step: (s) => {
        if (s.t >= at && run.events.length === 0) {
          (run.events as unknown[]).push({
            t: s.t,
            kind: "error",
            text: STOP,
            source: "launch.ks",
            line: 14,
            unknown: true,
          });
          if (says !== "cannot-follow") run.notPredicted = STOP;
          if (says !== "not-predicted")
            (run as { cannotFollow?: string }).cannotFollow = STOP;
        }
        return { throttle: 0, leaves: ["throttle", "attitude"] };
      },
    };
    return run;
  },
});

const fly = (lead: Pilot) => {
  const flight = input();
  return simulate(flight, {
    aero: stockAero,
    paths: keplerPaths,
    pilot: handOver(lead, planPilot(flight.body, flight.system)),
  });
};

describe("a script that reads what the prediction does not carry", () => {
  it("ends the run where it read it, flown and drawn up to there, and is no refusal", async () => {
    const run = await fly(stopsAt(60, "both"));
    expect(run.refused).toBeUndefined();
    expect(run.error).toBeUndefined();
    expect(refusedBeforeLastStep(run)).toBe(false);
    expect(run.notPredicted?.text).toBe(STOP);
    expect(run.notPredicted?.t).toBeGreaterThanOrEqual(60);
    expect(run.notPredicted?.t).toBeLessThan(62);
    expect(run.outcome.t).toBeCloseTo(run.notPredicted?.t ?? Number.NaN, 6);
    expect(run.samples.at(-1)?.t).toBeGreaterThan(59);
    expect(run.samples.at(-1)?.flight.altitudeAsl).toBeGreaterThan(1_000);
  });

  it("leaves each step it had not reached not known, the steps before it as flown", async () => {
    const run = await fly(stopsAt(60, "not-predicted"));
    const step = (id: string) => run.steps.find((s) => s.stepId === id);
    expect(step("up")?.reachedAt).toBeDefined();
    expect(step("up")?.unknown).toBeUndefined();
    expect(step("orbit")).toMatchObject({
      reachedAt: undefined,
      unknown: true,
    });
    expect(step("script")).toMatchObject({
      reachedAt: undefined,
      unknown: true,
    });
  });

  it("carries no models past where the script stopped being predicted", async () => {
    const run = await fly(stopsAt(60, "not-predicted"));
    expect(run.coast).toBeUndefined();
  });

  it("is still a refusal from a pilot that says only that it cannot follow", async () => {
    const run = await fly(stopsAt(60, "cannot-follow"));
    expect(run.refused).toBe(STOP);
    expect(run.notPredicted).toBeUndefined();
  });
});
