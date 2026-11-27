import { value } from "@ksp-gonogo/sitrep-sdk";
import { act, renderHook } from "@ksp-gonogo/sitrep-sdk/testing";
import { beforeEach, describe, expect, it } from "vitest";
import { quantityOf } from "./inputs";
import type { FlightPlan } from "./plan";
import {
  applyPlan,
  resetPlanStoreCache,
  savePlan,
  sendPlan,
  useFlightPlans,
  useSentPlan,
} from "./planStore";

const plan: FlightPlan = {
  id: "p",
  name: "Plan",
  reserve: 0.1,
  steps: [
    {
      id: "s",
      kind: "reach-orbit",
      inputs: { body: "Kerbin", periapsis: value("km", 80) },
      needsDv: value("m/s", 3_400),
    },
  ],
};

describe("the saved plans", () => {
  beforeEach(() => {
    localStorage.clear();
    resetPlanStoreCache();
  });

  it("keep each input with its unit and its methods across a reload", () => {
    savePlan(plan);
    resetPlanStoreCache();
    const { result } = renderHook(() => useFlightPlans());
    const step = result.current[0].steps[0];
    expect(quantityOf(step, "periapsis")?.in("m").valueOf()).toBe(80_000);
    expect(step.needsDv?.in("km/s").valueOf()).toBe(3.4);
  });

  it("keep every readable plan when one stored beside them is unreadable, and a save keeps them", () => {
    localStorage.setItem(
      "gonogo.flightPlans",
      JSON.stringify([plan, null, { id: "broken", name: "Broken" }]),
    );
    resetPlanStoreCache();
    savePlan({ ...plan, id: "q", name: "Other" });
    resetPlanStoreCache();
    const { result } = renderHook(() => useFlightPlans());
    expect(result.current.map((p) => p.id)).toEqual(["p", "q"]);
  });

  it("drop a stored plan whose step keeps its Δv need as a bare number, keeping the rest", () => {
    const bare = {
      ...plan,
      id: "bare",
      steps: [{ ...plan.steps[0], needsDv: 3_400 }],
    };
    localStorage.setItem("gonogo.flightPlans", JSON.stringify([bare, plan]));
    resetPlanStoreCache();
    const { result } = renderHook(() => useFlightPlans());
    expect(result.current.map((p) => p.id)).toEqual(["p"]);
    expect(
      result.current[0].steps[0].needsDv
        ?.min(value("m/s", 1))
        .in("m/s")
        .valueOf(),
    ).toBe(1);
  });
});

describe("the plan a craft is sent", () => {
  const craft = { save: "Apollo", craft: "v1" };
  const plan = (label: string): FlightPlan => ({
    id: "p",
    name: "Plan",
    reserve: 0.1,
    steps: [{ id: "g", kind: "action-group", inputs: { group: 1, label } }],
  });
  beforeEach(() => {
    localStorage.clear();
    resetPlanStoreCache();
  });

  it("is the plan as applied, and an edit since does not reach the craft until it is sent", () => {
    savePlan(plan("Fairing"));
    applyPlan(craft, "p");
    const sent = renderHook(() => useSentPlan(craft));
    expect(sent.result.current?.steps[0].inputs.label).toBe("Fairing");

    act(() => savePlan(plan("Chutes")));
    sent.rerender();
    expect(sent.result.current?.steps[0].inputs.label).toBe("Fairing");

    act(() => sendPlan(craft));
    sent.rerender();
    expect(sent.result.current?.steps[0].inputs.label).toBe("Chutes");
  });

  it("is nothing once the plan is taken off the craft", () => {
    savePlan(plan("Fairing"));
    applyPlan(craft, "p");
    applyPlan(craft, undefined);
    expect(renderHook(() => useSentPlan(craft)).result.current).toBeUndefined();
  });
});
