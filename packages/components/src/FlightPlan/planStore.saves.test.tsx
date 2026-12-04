import { act, renderHook } from "@ksp-gonogo/test-utils";
import { beforeEach, describe, expect, it } from "vitest";
import { setupStreamFixture } from "../test/setupStreamFixture";
import type { FlightPlan } from "./plan";
import {
  applyPlan,
  carryEditorPlan,
  readFlightPlanSet,
  resetPlanStoreCache,
  savePlan,
  setFlightPlanWriter,
  setLoadedSave,
  setRemoteFlightPlans,
  useFlightPlans,
} from "./planStore";

const plan = (id: string, save?: string): FlightPlan => ({
  id,
  name: id,
  reserve: 0.1,
  steps: [],
  ...(save === undefined ? {} : { save }),
});

const stored = (): FlightPlan[] =>
  JSON.parse(localStorage.getItem("gonogo.flightPlans") ?? "[]");

function listed() {
  const fixture = setupStreamFixture({ pinnedUt: 0, suspendFrames: true });
  const hook = renderHook(() => useFlightPlans().map((p) => p.id), {
    wrapper: fixture.Provider,
  });
  const load = (save: string | null) =>
    act(() =>
      fixture.emit(
        "ksp.saves",
        save === null
          ? null
          : { save, quicksave: null, previousQuicksave: null },
      ),
    );
  return { hook, load };
}

describe("the saved plans of each game save", () => {
  beforeEach(() => {
    localStorage.clear();
    resetPlanStoreCache();
    setRemoteFlightPlans(undefined);
  });

  it("lists only the loaded save's plans", () => {
    savePlan(plan("apollo-1", "Apollo"));
    savePlan(plan("gemini-1", "Gemini"));
    const { hook, load } = listed();
    load("Apollo");
    expect(hook.result.current).toEqual(["apollo-1"]);
    load("Gemini");
    expect(hook.result.current).toEqual(["gemini-1"]);
  });

  it("lists every plan while the loaded save is not known", () => {
    savePlan(plan("apollo-1", "Apollo"));
    savePlan(plan("gemini-1", "Gemini"));
    const { hook, load } = listed();
    expect(hook.result.current).toEqual(["apollo-1", "gemini-1"]);
    load(null);
    expect(hook.result.current).toEqual(["apollo-1", "gemini-1"]);
  });

  it("gives a plan saved while a save is loaded to that save", () => {
    setLoadedSave("Apollo");
    savePlan(plan("p"));
    expect(stored().map((p) => p.save)).toEqual(["Apollo"]);
  });

  it("has the first save seen adopt the plans stored with no save, and no later save", () => {
    savePlan(plan("old-1"));
    savePlan(plan("old-2"));
    const { hook, load } = listed();
    expect(hook.result.current).toEqual(["old-1", "old-2"]);
    load("Apollo");
    expect(hook.result.current).toEqual(["old-1", "old-2"]);
    expect(stored().map((p) => p.save)).toEqual(["Apollo", "Apollo"]);
    load("Gemini");
    expect(hook.result.current).toEqual([]);
    expect(stored().map((p) => p.save)).toEqual(["Apollo", "Apollo"]);
  });

  it("moves an applied entry that names no save to the save its plan is in", () => {
    savePlan(plan("old"));
    localStorage.setItem(
      "gonogo.flightPlans.applied",
      JSON.stringify({ editor: "old", v1: "old", v2: "gone" }),
    );
    localStorage.setItem("gonogo.flightPlans.editorAppliedAt", "500");

    setLoadedSave("Apollo");

    expect(readFlightPlanSet().applied).toEqual({
      "Apollo/editor": "old",
      "Apollo/v1": "old",
    });
    expect(
      carryEditorPlan({
        save: "Apollo",
        vesselId: "v3",
        name: "Hopper",
        onPad: false,
        launchUt: 600,
      }),
    ).toBe(true);
  });

  it("gives a craft the plan applied in its own save's editor and no other", () => {
    savePlan(plan("a", "Apollo"));
    applyPlan({ save: "Apollo", craft: "editor" }, "a", 100);
    const pad = {
      vesselId: "pad",
      name: "Hopper",
      onPad: true,
      launchUt: undefined,
    };

    expect(carryEditorPlan({ ...pad, save: "Gemini" })).toBe(false);
    expect(carryEditorPlan({ ...pad, save: "Apollo" })).toBe(true);
  });

  it("leaves adoption to the main screen on a joined screen", () => {
    setRemoteFlightPlans({
      plans: [plan("old")],
      applied: {},
      applies: {},
      fired: {},
    });
    setLoadedSave("Apollo");
    expect(stored()).toEqual([]);
  });

  it("adopts nothing on a joined screen the main screen has not told the plans yet", () => {
    savePlan(plan("old"));
    setFlightPlanWriter({
      save: () => {},
      remove: () => {},
      apply: () => {},
      send: () => {},
      carry: () => {},
      blocked: () => undefined,
      onBlockedChange: () => () => {},
    });
    setLoadedSave("Apollo");
    expect(stored().map((p) => p.save)).toEqual([undefined]);
    setFlightPlanWriter(undefined);
  });
});
