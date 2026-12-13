import { value } from "@ksp-gonogo/sitrep-sdk";
import { act, renderHook } from "@ksp-gonogo/sitrep-sdk/testing";
import { beforeEach, describe, expect, it } from "vitest";
import { quantityOf } from "./inputs";
import type { FlightPlan } from "./plan";
import {
  applyPlan,
  applyPlanUnsent,
  discardUnreadablePlans,
  resetPlanStoreCache,
  savePlan,
  sendPlan,
  unusedPlanId,
  useFlightPlans,
  useSentPlan,
  useUnreadablePlans,
  useUnsentPlanId,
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
      flown: true,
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

describe("a stored plan that cannot be read", () => {
  const bare = {
    ...plan,
    id: "bare",
    name: "Old ascent",
    steps: [{ ...plan.steps[0], needsDv: 3_400 }],
  };
  const stored = (): { id: string }[] =>
    JSON.parse(localStorage.getItem("gonogo.flightPlans") ?? "[]");

  beforeEach(() => {
    localStorage.clear();
    localStorage.setItem("gonogo.flightPlans", JSON.stringify([bare, plan]));
    resetPlanStoreCache();
  });

  it("is named, and stays stored through a later save, until it is discarded", () => {
    const { result } = renderHook(() => useUnreadablePlans());
    expect(result.current.map((p) => p.name)).toEqual(["Old ascent"]);

    act(() => savePlan({ ...plan, id: "q", name: "Other" }));
    act(() => resetPlanStoreCache());
    expect(stored().map((p) => p.id)).toEqual(["p", "q", "bare"]);

    act(() => discardUnreadablePlans());
    expect(result.current).toEqual([]);
    expect(stored().map((p) => p.id)).toEqual(["p", "q"]);
  });

  it("keeps its id taken, so a new plan does not share it", () => {
    localStorage.setItem(
      "gonogo.flightPlans",
      JSON.stringify([{ ...bare, id: "plan-1" }]),
    );
    resetPlanStoreCache();
    expect(unusedPlanId(1)).toBe("plan-2");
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

  it("stays as it was for a plan applied unsent, which is named as unsent until it is sent", () => {
    savePlan(plan("Fairing"));
    applyPlan(craft, "p");
    savePlan({ ...plan("Chutes"), id: "q" });
    const sent = renderHook(() => useSentPlan(craft));
    const unsent = renderHook(() => useUnsentPlanId(craft));
    expect(unsent.result.current).toBeUndefined();

    act(() => applyPlanUnsent(craft, "q"));
    expect(sent.result.current?.id).toBe("p");
    expect(unsent.result.current).toBe("q");

    act(() => sendPlan(craft));
    expect(sent.result.current?.id).toBe("q");
    expect(unsent.result.current).toBeUndefined();
  });

  it("names no plan as unsent once another is applied in its place", () => {
    savePlan(plan("Fairing"));
    applyPlanUnsent(craft, "p");
    applyPlan(craft, "p");
    expect(
      renderHook(() => useUnsentPlanId(craft)).result.current,
    ).toBeUndefined();
  });
});
