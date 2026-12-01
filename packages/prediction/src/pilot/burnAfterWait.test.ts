import { value } from "@ksp-gonogo/sitrep-sdk";
import { describe, expect, it } from "vitest";
import { stockAero } from "../aero/stock";
import type { Pilot, PilotRun, PilotState } from "../providers";
import { simulate } from "../simulate";
import { munCraft } from "../test/fixtures";
import { stockSystem } from "../test/system";
import { keplerPaths } from "../testing/keplerPaths";
import type { PlanStep } from "../types";
import { handOver } from "./handOver";
import { planPilot } from "./planPilot";

/** A script flying alongside the plan that covers its script step, reached the moment the plan gets to it. */
const script: Pilot = {
  id: "script",
  alongside: true,
  begin: (plan) => {
    const reached = new Map<string, number>();
    return {
      covers: new Set(plan.filter((s) => s.kind === "script").map((s) => s.id)),
      reached,
      events: [],
      error: undefined,
      finished: false,
      step: (s: PilotState) => {
        if (s.step === "script" && !reached.has("script"))
          reached.set("script", s.t);
        return { throttle: 0, leaves: ["throttle", "attitude"] };
      },
    } satisfies PilotRun;
  },
};

const LAUNCH: PlanStep = {
  id: "up",
  kind: "launch",
  inputs: { heading: value("°", 90) },
};
const ORBIT: PlanStep = {
  id: "orbit",
  kind: "reach-orbit",
  inputs: { body: "Kerbin", periapsis: value("km", 80) },
};
const SCRIPT: PlanStep = { id: "script", kind: "script", inputs: {} };
const wait = (id: string, seconds: number): PlanStep => ({
  id,
  kind: "wait",
  inputs: { until: "time elapsed", duration: value("s", seconds) },
});
const BURN: PlanStep = {
  id: "burn",
  kind: "burn",
  inputs: {
    at: value("s", 1500),
    prograde: value("m/s", 50),
    normal: value("m/s", 0),
    radial: value("m/s", 0),
  },
};

async function fly(steps: PlanStep[], withScript: boolean) {
  const base = munCraft();
  const system = stockSystem(77_560);
  const core = planPilot(base.body, system);
  const run = await simulate(
    { ...base, system, plan: { steps } },
    {
      paths: keplerPaths,
      aero: stockAero,
      pilot: withScript ? handOver(script, core) : core,
      maxTime: 2_000,
    },
  );
  return (id: string) =>
    run.steps.find((s) => s.stepId === id)?.reachedAt ?? Number.NaN;
}

describe("a Maneuver step after a Wait", () => {
  for (const withScript of [true, false])
    it(`is flown at its own time, and the Wait after it counts from its burn, ${withScript ? "after a script step" : "with no script"}`, async () => {
      const steps = [
        LAUNCH,
        ORBIT,
        ...(withScript ? [SCRIPT] : []),
        wait("first", 600),
        BURN,
        wait("last", 30),
      ];
      const at = await fly(steps, withScript);
      const from = withScript ? at("script") : at("orbit");
      expect(Math.abs(at("first") - from - 600)).toBeLessThan(1);
      expect(Math.abs(at("burn") - 1500)).toBeLessThan(60);
      /* A plan's steps are flown in order, so the wait after the Maneuver counts from the end of its burn. */
      expect(Math.abs(at("last") - at("burn") - 30)).toBeLessThan(1);
    }, 120_000);

  it("is flown from the pad, straight after the orbit is made", async () => {
    const at = await fly([LAUNCH, ORBIT, BURN], false);
    expect(at("orbit")).toBeLessThan(1500);
    expect(Math.abs(at("burn") - 1500)).toBeLessThan(60);
  }, 120_000);
});
