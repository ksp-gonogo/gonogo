import { type Value, value } from "@ksp-gonogo/sitrep-sdk";
import { act, renderHook } from "@ksp-gonogo/test-utils";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { FlightPlan } from "./plan";
import {
  applyPlan,
  readFlightPlanSet,
  removePlan,
  resetPlanStoreCache,
  savePlan,
  setFlightPlanWriter,
  setRemoteFlightPlans,
  useAppliedPlanId,
  useFlightPlan,
} from "./planStore";

const PLAN: FlightPlan = {
  id: "p1",
  name: "Mun landing",
  reserve: 0.1,
  steps: [{ id: "s1", kind: "launch", inputs: { heading: 90 } }],
};

const CRAFT_1 = { save: "Apollo", craft: "craft-1" };

describe("the plan a joined screen is told of", () => {
  beforeEach(() => {
    localStorage.clear();
    resetPlanStoreCache();
  });
  afterEach(() => {
    setFlightPlanWriter(undefined);
    setRemoteFlightPlans(undefined);
  });

  it("gives a plan's quantities their methods back after the peer link, on the main screen and on a joined one", () => {
    const sent: FlightPlan = {
      ...PLAN,
      steps: [
        {
          id: "s1",
          kind: "reach-orbit",
          inputs: { periapsis: value("km", 80) },
          needsDv: value("m/s", 3_400),
        },
      ],
    };
    const received: FlightPlan = JSON.parse(JSON.stringify(sent));
    const metres = (plan: FlightPlan | undefined) =>
      (plan?.steps[0].inputs.periapsis as Value<"km">).in("m").valueOf();

    savePlan(received);
    expect(metres(readFlightPlanSet().plans[0])).toBe(80_000);
    expect(
      readFlightPlanSet().plans[0].steps[0].needsDv?.in("m/s").valueOf(),
    ).toBe(3_400);

    act(() =>
      setRemoteFlightPlans({
        plans: [received],
        applied: {},
        applies: {},
        fired: {},
      }),
    );
    expect(metres(readFlightPlanSet().plans[0])).toBe(80_000);
  });

  it("is the plan the widget reads, in place of this screen's own, and goes when the screen is not joined", () => {
    const { result } = renderHook(() => ({
      applied: useAppliedPlanId(CRAFT_1),
      plan: useFlightPlan(useAppliedPlanId(CRAFT_1)),
    }));
    expect(result.current.plan).toBeUndefined();

    act(() =>
      setRemoteFlightPlans({
        plans: [PLAN],
        applied: { "Apollo/craft-1": "p1" },
        applies: {},
        fired: {},
      }),
    );
    expect(result.current.applied).toBe("p1");
    expect(result.current.plan?.name).toBe("Mun landing");

    act(() => setRemoteFlightPlans(undefined));
    expect(result.current.plan).toBeUndefined();
  });

  it("cannot be changed from the joined screen: saving, removing and applying do nothing", () => {
    setRemoteFlightPlans({
      plans: [PLAN],
      applied: { "Apollo/craft-1": "p1" },
      applies: {},
      fired: {},
    });

    savePlan({ ...PLAN, id: "mine" });
    removePlan("p1");
    applyPlan(CRAFT_1, undefined);

    const set = readFlightPlanSet();
    expect(set.plans.map((p) => p.id)).toEqual(["p1"]);
    expect(set.applied).toEqual({ "Apollo/craft-1": "p1" });
    /* Nothing reached this screen's own storage either. */
    expect(localStorage.getItem("gonogo.flightPlans")).toBeNull();
  });

  it("sends a change to the main screen when it has a writer, and leaves what it shows to the set it is told", () => {
    setRemoteFlightPlans({ plans: [], applied: {}, applies: {}, fired: {} });
    const calls: unknown[][] = [];
    setFlightPlanWriter({
      save: (p) => calls.push(["save", p.id]),
      remove: (id) => calls.push(["remove", id]),
      apply: (target, id) => calls.push(["apply", target, id]),
      send: () => {},
      carry: (c) => calls.push(["carry", c.vesselId]),
      launch: () => {},
      blocked: () => undefined,
      onBlockedChange: () => () => {},
    });

    savePlan(PLAN);
    applyPlan(CRAFT_1, "p1");
    removePlan("p1");

    expect(calls).toEqual([
      ["save", "p1"],
      ["apply", CRAFT_1, "p1"],
      ["remove", "p1"],
    ]);
    expect(readFlightPlanSet().plans).toEqual([]);
  });
});
