import { value } from "@ksp-gonogo/sitrep-sdk";
import { describe, expect, it } from "vitest";
import { stockAero } from "../aero/stock";
import { predict } from "../predict";
import type { Pilot, PilotRun, PilotState } from "../providers";
import { simulate } from "../simulate";
import { twoStageCraft } from "../test/fixtures";
import type { PlanStep } from "../types";
import type { AlongsideState } from "./handOver";
import { planPilot } from "./planPilot";
import { withStageSteps } from "./stageSteps";

const launch: PlanStep = {
  id: "up",
  kind: "launch",
  inputs: { heading: value("°", 90), clearAltitude: value("m", 2_000) },
};
const stage: PlanStep = { id: "drop", kind: "stage", inputs: {} };

const fly = (steps: readonly PlanStep[]) => {
  const base = twoStageCraft();
  return simulate(
    { ...base, plan: { steps } },
    {
      aero: stockAero,
      pilot: withStageSteps(planPilot(base.body, base.system)),
    },
  );
};

describe("a Stage step", () => {
  it("fires the next stage the moment the step before it is reached, while the lit engines still burn", async () => {
    const without = await fly([launch]);
    const run = await fly([launch, stage]);
    const launched = run.steps.find((s) => s.stepId === "up")?.reachedAt;
    const staged = run.steps.find((s) => s.stepId === "drop")?.reachedAt;
    expect(launched).toBeDefined();
    expect(staged).toBe(launched);
    const near = (r: typeof run) =>
      r.stages.filter((m) => Math.abs(m.t - (launched ?? 0)) < 0.5);
    expect(near(without)).toHaveLength(0);
    expect(near(run)).toHaveLength(1);
    expect(
      run.events.some(
        (e) => e.kind === "stage" && e.step === "drop" && e.text === "Stage",
      ),
    ).toBe(true);
  });

  it("is flown by the prediction's own pilot", async () => {
    const base = twoStageCraft();
    const prediction = await predict(
      { ...base, plan: { steps: [launch, stage] } },
      { aero: stockAero, batches: 0 },
    );
    const main = prediction?.runs[0];
    const staged = main?.steps.find((s) => s.stepId === "drop");
    expect(staged?.covered).toBe(true);
    expect(staged?.reachedAt).toBe(
      main?.steps.find((s) => s.stepId === "up")?.reachedAt,
    );
  });

  it("fires after a Wait that follows a suborbital Launch, the Wait flown as a coast", async () => {
    const wait: PlanStep = {
      id: "coast",
      kind: "wait",
      inputs: { until: "time elapsed", duration: value("s", 10) },
    };
    const run = await fly([launch, wait, stage]);
    const reachedAt = (id: string) =>
      run.steps.find((s) => s.stepId === id)?.reachedAt;
    const launched = reachedAt("up");
    const waited = reachedAt("coast");
    expect(launched).toBeDefined();
    expect(run.steps.find((s) => s.stepId === "coast")?.covered).toBe(true);
    expect(waited).toBeDefined();
    expect(waited ?? 0).toBeGreaterThanOrEqual((launched ?? 0) + 10);
    expect(reachedAt("drop")).toBe(waited);
  });

  it("adds its stage to one the pilot fires on the same tick, and keeps the run going until it has fired", () => {
    const reached = new Map<string, number>();
    let done = false;
    const inner: Pilot = {
      id: "core",
      begin: () =>
        ({
          reached,
          covers: new Set(["up"]),
          events: [],
          get finished() {
            return done;
          },
          error: undefined,
          step: (s: PilotState) => {
            if (s.t >= 5) {
              reached.set("up", 5);
              done = true;
            }
            return { throttle: 1, stage: s.t === 5 ? 1 : 0 };
          },
        }) satisfies PilotRun,
    };
    const run = withStageSteps(inner).begin([launch, stage]);
    expect(run.step({ t: 0 } as PilotState)).toMatchObject({ stage: 0 });
    expect(run.finished).toBe(false);
    expect(run.step({ t: 5 } as PilotState)).toMatchObject({ stage: 2 });
    expect(run.reached.get("drop")).toBe(5);
    expect(run.finished).toBe(true);
  });

  it("says once, and fires nothing, where a script stopped on an error with a control held and nobody is to fly", () => {
    const reached = new Map<string, number>();
    const inner: Pilot = {
      id: "core",
      begin: () =>
        ({
          reached,
          covers: new Set(["up"]),
          events: [],
          finished: false,
          error: undefined,
          step: () => ({ throttle: 1 }),
        }) satisfies PilotRun,
    };
    const run = withStageSteps(inner).begin([stage, launch]);
    const held = (t: number): PilotState => {
      const state: Partial<AlongsideState> = {
        t,
        alongsideHolds: ["attitude"],
        alongsideAbandoned: true,
        alongsideSource: "boot/tester.ks",
      };
      return state as PilotState;
    };
    expect(run.step(held(1))).not.toHaveProperty("stage");
    expect(run.step(held(2))).not.toHaveProperty("stage");
    expect(run.reached.get("drop")).toBeUndefined();
    expect(run.events).toEqual([
      {
        t: 1,
        kind: "note",
        tone: "caution",
        text: "Controls held by boot/tester.ks",
        step: "drop",
      },
    ]);
  });
});
