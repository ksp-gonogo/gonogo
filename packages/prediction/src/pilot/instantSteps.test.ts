import { describe, expect, it } from "vitest";
import { stockAero } from "../aero/stock";
import type { Pilot, PilotRun, PilotState } from "../providers";
import { simulate } from "../simulate";
import { twoStageCraft } from "../test/fixtures";
import type { PlanStep } from "../types";
import { withInstantSteps } from "./instantSteps";

const step = (id: string, kind: string): PlanStep => ({ id, kind, inputs: {} });
const at = (t: number) => ({ t }) as PilotState;

describe("a plan step that takes no flying", () => {
  it("is left out of what the pilot flies and reached when the step before it is", () => {
    const given: string[] = [];
    const reached = new Map<string, number>();
    const inner: Pilot = {
      id: "core",
      begin: (plan) => {
        given.push(...plan.map((s) => s.id));
        return {
          reached,
          covers: new Set(plan.map((s) => s.id)),
          events: [],
          finished: false,
          error: undefined,
          step: (s: PilotState) => {
            if (s.t >= 5) reached.set("up", 5);
            return { throttle: 1 };
          },
        } satisfies PilotRun;
      },
    };
    const run = withInstantSteps(inner).begin([
      step("first", "target"),
      step("up", "launch"),
      step("pick", "target"),
    ]);
    run.step(at(0));
    expect(given).toEqual(["up"]);
    expect([...run.covers].sort()).toEqual(["first", "pick", "up"]);
    expect(run.reached.get("first")).toBe(0);
    expect(run.reached.has("pick")).toBe(false);
    run.step(at(5));
    expect(run.reached.get("pick")).toBe(5);
  });

  it("is not finished, with only instant steps to fly, until it has been asked once and reached them", () => {
    const done: Pilot = {
      id: "core",
      begin: () => ({
        reached: new Map(),
        covers: new Set(),
        events: [],
        finished: true,
        error: undefined,
        step: () => ({ throttle: 0 }),
      }),
    };
    const run = withInstantSteps(done).begin([step("pick", "target")]);
    expect(run.finished).toBe(false);
    run.step(at(63));
    expect(run.finished).toBe(true);
    expect(run.reached.get("pick")).toBe(63);
  });
});

describe("a pilot that cannot say what the craft does next", () => {
  it("ends the run there, with its reason", async () => {
    const pilot: Pilot = {
      id: "gap",
      begin: () => {
        let t = 0;
        return {
          reached: new Map(),
          covers: new Set(),
          events: [],
          finished: false,
          error: undefined,
          get cannotFollow() {
            return t >= 3 ? "TARGET is not in the prediction" : undefined;
          },
          step: (s: PilotState) => {
            t = s.t;
            return { throttle: 1, stage: s.t === 0 ? 1 : 0 };
          },
        };
      },
    };
    const run = await simulate(
      { ...twoStageCraft(), plan: { steps: [] } },
      { aero: stockAero, pilot },
    );
    expect(run.error).toBe("TARGET is not in the prediction");
    expect(run.outcome.kind).toBe("flying");
    expect(run.outcome.t).toBeGreaterThanOrEqual(3);
    expect(run.outcome.t).toBeLessThan(3.1);
  });
});

/** A pilot that stops at once without reaching any of its steps, as one does when it cannot carry out the first. */
const halts: Pilot = {
  id: "core",
  begin: () =>
    ({
      reached: new Map<string, number>(),
      covers: new Set(["up"]),
      events: [],
      finished: true,
      error: undefined,
      step: () => ({ throttle: 0 }),
    }) satisfies PilotRun,
};

describe("a step that takes no flying after a step the pilot stops before", () => {
  it("lets the run finish where the pilot stopped instead of keeping it flying", () => {
    const run = withInstantSteps(halts).begin([
      step("up", "launch"),
      step("pick", "target"),
    ]);
    run.step(at(0));
    expect(run.reached.has("pick")).toBe(false);
    expect(run.finished).toBe(true);
  });
});
