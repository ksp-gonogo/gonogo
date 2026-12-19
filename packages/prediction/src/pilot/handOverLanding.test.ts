import { value } from "@ksp-gonogo/sitrep-sdk";
import { describe, expect, it } from "vitest";
import { stockAero } from "../aero/stock";
import type { Pilot, PilotRun, PilotState } from "../providers";
import { simulate } from "../simulate";
import { parachuteHopCraft } from "../test/fixtures";
import type { PlanStep } from "../types";
import { handOver } from "./handOver";
import { planPilot } from "./planPilot";
import { withStageSteps } from "./stageSteps";

/** A boot script flying alongside the plan, which covers the plan's first step and holds nothing. */
const bootScript: Pilot = {
  id: "script",
  alongside: true,
  begin: () => {
    const reached = new Map<string, number>();
    return {
      covers: new Set(["boot"]),
      reached,
      events: [],
      error: undefined,
      finished: false,
      step: (s: PilotState) => {
        if (!reached.has("boot")) reached.set("boot", s.t);
        return { throttle: 0, leaves: ["throttle", "attitude"] };
      },
    } satisfies PilotRun;
  },
};

describe("a landing under parachutes with a script flying alongside", () => {
  it.each([
    ["alone", false],
    ["beside a boot script", true],
  ])("is reached by the plan flown %s", async (_, scripted) => {
    const steps: PlanStep[] = [
      { id: "boot", kind: "script", inputs: {} },
      {
        id: "up",
        kind: "launch",
        inputs: { heading: value("°", 90), clearAltitude: value("km", 2) },
      },
      { id: "chute", kind: "stage", inputs: {} },
      { id: "down", kind: "land", inputs: { on: "Kerbin" } },
    ];
    const craft = parachuteHopCraft();
    const plain = withStageSteps(planPilot(craft.body));
    const run = await simulate(
      { ...craft, plan: { steps: scripted ? steps : steps.slice(1) } },
      {
        aero: stockAero,
        pilot: scripted ? handOver(bootScript, plain) : plain,
      },
    );

    expect(run.outcome.kind).toBe("impact");
    expect(run.steps.find((s) => s.stepId === "down")?.reachedAt).toBeDefined();
  });
});
