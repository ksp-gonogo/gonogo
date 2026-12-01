import { value } from "@ksp-gonogo/sitrep-sdk";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SolarSystem } from "../conic";
import type { Pilot, PilotRun } from "../providers";
import { munCraft } from "../test/fixtures";
import { stockSystem } from "../test/system";
import type { PlanStep } from "../types";
import { handOver } from "./handOver";
import { planPilot } from "./planPilot";

/** A script flying alongside the plan that covers one step and is looked over at each review. */
const reviewed: Pilot = {
  id: "script",
  alongside: true,
  begin: (plan) => {
    const run: PilotRun = {
      covers: new Set(plan.filter((s) => s.kind === "script").map((s) => s.id)),
      reached: new Map(),
      events: [],
      error: undefined,
      finished: false,
      step: () => ({ throttle: 0, leaves: ["throttle", "attitude"] }),
      review: async () => ({ held: 0 }),
      snapshot: () => run,
    };
    return run;
  },
};

afterEach(() => {
  vi.restoreAllMocks();
});

describe("a run handed over between a script and the plan", () => {
  it("shares the solar system when it is kept for a review, rather than copying every body each time", () => {
    const steps: PlanStep[] = [
      { id: "script", kind: "script", inputs: {} },
      { id: "up", kind: "launch", inputs: { heading: value("°", 90) } },
    ];
    const base = munCraft();
    const run = handOver(
      reviewed,
      planPilot(base.body, stockSystem(77_560)),
    ).begin(steps);
    const walked = vi.spyOn(Reflect, "ownKeys");
    run.snapshot?.();
    expect(walked.mock.calls.some(([o]) => o instanceof SolarSystem)).toBe(
      false,
    );
  });
});
