import { value } from "@ksp-gonogo/sitrep-sdk";
import { describe, expect, it } from "vitest";
import { stockAero } from "./aero/stock";
import { planPilot } from "./pilot/planPilot";
import { simulate } from "./simulate";
import { munCraft } from "./test/fixtures";
import { stockSystem } from "./test/system";
import { keplerPaths } from "./testing/keplerPaths";
import type { PlanStep, PredictionInput } from "./types";

const toOrbit: PlanStep[] = [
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
];

const flown = (steps: PlanStep[]) => {
  const input: PredictionInput = {
    ...munCraft(),
    system: stockSystem(77_560),
    plan: { steps },
  };
  return simulate(input, {
    paths: keplerPaths,
    aero: stockAero,
    pilot: planPilot(input.body, input.system),
  });
};

describe("a plan that opens with a wait for a time", () => {
  it("holds the craft on the pad for the wait, then flies the launch and the orbit as the same plan does without it", async () => {
    const without = await flown(toOrbit);
    const run = await flown([
      { id: "wait", kind: "wait-time", inputs: { duration: value("s", 60) } },
      ...toOrbit,
    ]);
    /* Before the wait ends the craft has not moved. The wait is carried in hops, sampled at most every COAST_SAMPLE_LIMIT seconds. */
    const before = run.samples.filter((s) => s.t < 59);
    expect(before.length).toBeGreaterThanOrEqual(1);
    expect(Math.max(...before.map((s) => s.flight.altitudeAsl))).toBeCloseTo(
      before[0].flight.altitudeAsl,
      3,
    );
    const reached = new Map(run.steps.map((s) => [s.stepId, s.reachedAt]));
    expect(reached.get("wait")).toBeCloseTo(60, 0);
    expect(reached.get("up")).toBeGreaterThan(60);
    expect(reached.get("orbit")).toBeGreaterThan(reached.get("up") ?? 0);
    /* The flight after the wait is the plan without it, held back by the wait. */
    const asReached = new Map(
      without.steps.map((s) => [s.stepId, s.reachedAt]),
    );
    expect(
      (reached.get("orbit") ?? 0) - 60 - (asReached.get("orbit") ?? 0),
    ).toBeLessThan(2);
    expect(run.outcome.kind).toBe(without.outcome.kind);
  }, 60_000);
});

describe("a pad wait longer than the hour the run is otherwise given", () => {
  it("runs to the end of the wait, and the resource series covers it", async () => {
    const run = await flown([
      {
        id: "wait",
        kind: "wait-time",
        inputs: { duration: value("s", 7_200) },
      },
      ...toOrbit,
    ]);
    const reached = new Map(run.steps.map((s) => [s.stepId, s.reachedAt]));
    expect(reached.get("wait")).toBeCloseTo(7_200, 0);
    expect(reached.get("orbit")).toBeGreaterThan(7_200);
    expect(run.samples.at(-1)?.t).toBeGreaterThan(7_200);
    const series = run.resources;
    if (series) expect(series.at(-1)?.t).toBeGreaterThan(7_200);
  }, 120_000);
});

describe("a plan of waits alone", () => {
  it("holds the craft on the pad for the length of the waits and then ends", async () => {
    const run = await flown([
      { id: "w1", kind: "wait-time", inputs: { duration: value("s", 120) } },
      { id: "w2", kind: "wait-time", inputs: { duration: value("s", 180) } },
    ]);
    const last = run.samples[run.samples.length - 1];
    expect(last.t).toBeGreaterThanOrEqual(299);
    expect(last.t).toBeLessThan(310);
    const reached = new Map(run.steps.map((s) => [s.stepId, s.reachedAt]));
    expect(reached.get("w1")).toBeCloseTo(120, 0);
    expect(reached.get("w2")).toBeCloseTo(300, 0);
    expect(
      Math.max(...run.samples.map((s) => s.flight.altitudeAsl)),
    ).toBeCloseTo(run.samples[0].flight.altitudeAsl, 3);
  }, 60_000);
});
