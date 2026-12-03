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

/** A script flying alongside the plan that covers one step, reached the moment the plan gets to it, and notes each node it is shown. */
function watcher(seen: { t: number; at: number }[]): Pilot {
  return {
    id: "script",
    alongside: true,
    begin: (plan) => {
      const reached = new Map<string, number>();
      return {
        covers: new Set(
          plan.filter((s) => s.kind === "script").map((s) => s.id),
        ),
        reached,
        events: [],
        error: undefined,
        finished: false,
        step: (s: PilotState) => {
          if (s.step === "script" && !reached.has("script"))
            reached.set("script", s.t);
          if (s.nodes?.[0]) seen.push({ t: s.t, at: s.nodes[0].at });
          return { throttle: 0, leaves: ["throttle", "attitude"] };
        },
      } satisfies PilotRun;
    },
  };
}

describe("a script step after the plan reaches orbit", () => {
  it("is reached as the orbit is made, so a Maneuver step's time after it is still ahead when its node is shown", async () => {
    const steps: PlanStep[] = [
      { id: "up", kind: "launch", inputs: { heading: value("°", 90) } },
      {
        id: "orbit",
        kind: "reach-orbit",
        inputs: { body: "Kerbin", periapsis: value("km", 80) },
      },
      { id: "script", kind: "script", inputs: {} },
      {
        id: "wait",
        kind: "wait",
        inputs: { until: "time elapsed", duration: value("s", 600) },
      },
      {
        id: "burn",
        kind: "burn",
        inputs: {
          at: value("s", 1500),
          prograde: value("m/s", 50),
          normal: value("m/s", 0),
          radial: value("m/s", 0),
        },
      },
    ];
    const seen: { t: number; at: number }[] = [];
    const base = munCraft();
    const system = stockSystem(77_560);
    const run = await simulate(
      { ...base, system, plan: { steps } },
      {
        paths: keplerPaths,
        aero: stockAero,
        pilot: handOver(watcher(seen), planPilot(base.body, system)),
        maxTime: 1_000,
      },
    );
    const at = (id: string) =>
      run.steps.find((s) => s.stepId === id)?.reachedAt ?? Number.NaN;
    expect(at("script") - at("orbit")).toBeLessThan(5);
    expect(Math.abs(at("wait") - at("script") - 600)).toBeLessThan(1);
    expect(seen[0]?.at).toBe(1500);
    expect(seen[0]?.t).toBeLessThan(1500);
  }, 120_000);
});
