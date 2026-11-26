import { value } from "@ksp-gonogo/sitrep-sdk";
import { renderHook } from "@ksp-gonogo/sitrep-sdk/testing";
import { beforeEach, describe, expect, it } from "vitest";
import { quantityOf } from "./inputs";
import type { FlightPlan } from "./plan";
import { resetPlanStoreCache, savePlan, useFlightPlans } from "./planStore";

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
});
