import { value } from "@ksp-gonogo/sitrep-sdk";
import { describe, expect, it } from "vitest";
import { stockAero } from "../aero/stock";
import { predict } from "../predict";
import type { Pilot, PilotRun } from "../providers";
import { twoStageCraft } from "../test/fixtures";
import type { PlanStep } from "../types";

/** A boot script flying alongside the plan: it holds the throttle open until action group 1 is on, then stages, as `lock throttle to 1. wait until ag1. stage.` does. */
const agwait: Pilot = {
  id: "agwait",
  alongside: true,
  begin(plan) {
    let seen: number | undefined;
    const reached = new Map<string, number>();
    const events: { t: number; kind: "note"; text: string }[] = [];
    return {
      reached,
      covers: new Set(plan.filter((s) => s.kind === "boot").map((s) => s.id)),
      events,
      error: undefined,
      get finished() {
        return seen !== undefined;
      },
      step(s) {
        if (!reached.has("boot")) reached.set("boot", s.t);
        if (s.actionGroups?.includes(1) && seen === undefined) {
          seen = s.t;
          events.push({ t: s.t, kind: "note", text: "AG1 seen" });
          return { throttle: 1, stage: 1, leaves: ["attitude"] };
        }
        return { throttle: 1, leaves: ["attitude"] };
      },
    } as PilotRun;
  },
};

describe("an Action group step after a suborbital Launch and a Wait", () => {
  it("fires when the Wait ends while a script holds the throttle, so the script waiting on the group goes on", async () => {
    const steps: PlanStep[] = [
      { id: "boot", kind: "boot", inputs: {} },
      {
        id: "up",
        kind: "launch",
        inputs: { heading: value("°", 90), clearAltitude: value("m", 2_000) },
      },
      {
        id: "w1",
        kind: "wait",
        inputs: { until: "time elapsed", duration: value("s", 30) },
      },
      {
        id: "ag",
        kind: "action-group",
        inputs: { group: 1, label: "", armed: "yes", when: "none" },
      },
      {
        id: "w2",
        kind: "wait",
        inputs: { until: "time elapsed", duration: value("s", 30) },
      },
    ];
    const base = twoStageCraft();
    const p = await predict(
      { ...base, plan: { steps } },
      { aero: stockAero, batches: 0, pilot: agwait },
    );
    const main = p?.runs[0];
    const at = (id: string) =>
      main?.steps.find((s) => s.stepId === id)?.reachedAt;
    const launched = at("up") ?? Number.NaN;
    expect(at("w1")).toBeCloseTo(launched + 30, 0);
    expect(at("ag")).toBe(at("w1"));
    expect(
      main?.events.some(
        (e) => e.kind === "action" && e.text === "Action group 1",
      ),
    ).toBe(true);
    const seen =
      main?.events.find((e) => e.text === "AG1 seen")?.t ?? Number.NaN;
    expect(seen).toBeGreaterThanOrEqual(at("ag") ?? Number.POSITIVE_INFINITY);
    expect(at("w2")).toBeCloseTo((at("ag") ?? Number.NaN) + 30, 0);
  }, 60_000);
});
