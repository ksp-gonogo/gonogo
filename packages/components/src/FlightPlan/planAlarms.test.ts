import { ScetAlarmActionKind, value } from "@ksp-gonogo/sitrep-sdk";
import { describe, expect, it } from "vitest";
import type { FlightPlan, PlanStep } from "./plan";
import { planAlarmRequests } from "./planAlarms";

const ctx = { indexOfBody: () => undefined };
const planOf = (...steps: PlanStep[]): FlightPlan => ({
  id: "p",
  name: "P",
  reserve: 0.1,
  steps,
});
const launch: PlanStep = {
  id: "up",
  kind: "launch",
  inputs: { clearAltitude: value("km", 10) },
};
const fairing = (armed: "yes" | "no"): PlanStep => ({
  id: "g",
  kind: "action-group",
  inputs: { group: 2, label: "Fairing", armed, when: "none" },
});

describe("the plan a craft is sent", () => {
  it("sends every step up to the last Action group step, the gate before it firing nothing", () => {
    const requests = planAlarmRequests(planOf(launch, fairing("yes")), ctx);
    expect(requests.map((r) => r.step)).toEqual(["up", "g"]);
    expect(requests[0]).toMatchObject({ name: "Step 1" });
    expect(requests[0].group).toBeUndefined();
    expect(requests[0].aboard).toMatchObject({ onFire: [], stopsWarp: false });
    expect(requests[1]).toMatchObject({
      name: "Fairing",
      group: 2,
      aboard: {
        onFire: [{ kind: ScetAlarmActionKind.ActionGroup, group: 2 }],
        stopsWarp: true,
      },
    });
  });

  it("sends an Advisory step as a gate, so the plan moves on without firing it aboard", () => {
    const [, advisory] = planAlarmRequests(planOf(launch, fairing("no")), ctx);
    expect(advisory.group).toBeUndefined();
    expect(advisory.aboard.onFire).toEqual([]);
  });

  it("sends nothing for a plan with no Action group step", () => {
    expect(planAlarmRequests(planOf(launch), ctx)).toEqual([]);
  });
});
