import {
  applyPlan,
  applyPlanUnsent,
  resetPlanStoreCache,
  savePlan,
  sendPlan,
} from "@ksp-gonogo/components";
import { Situation, value } from "@ksp-gonogo/sitrep-sdk";
import { act, render } from "@ksp-gonogo/sitrep-sdk/testing";
import { beforeEach, describe, expect, it } from "vitest";
import { setupStreamFixture } from "../test/setupStreamFixture";
import { NO_ALARM_SERVICE } from "./AlarmHostContext";
import { PlanAlarmSync } from "./PlanAlarmSync";
import type { PlanAlarmScope, PlanAlarmWant } from "./types";

const PLAN = {
  id: "p1",
  name: "Fairing",
  reserve: 0.1,
  steps: [
    { id: "s1", kind: "launch", inputs: { heading: 90 } },
    {
      id: "g1",
      kind: "action-group",
      inputs: {
        group: 2,
        label: "Fairing",
        armed: "yes",
        when: "threshold",
        reading: "vessel.flight.altitudeAsl",
        op: ">=",
        limit: value("m", 55_000),
        sustain: value("s", 0),
      },
    },
    {
      id: "g2",
      kind: "action-group",
      inputs: { group: 3, label: "Chutes", armed: "yes", when: "none" },
    },
  ],
};

interface Call {
  scope: PlanAlarmScope;
  wanted: readonly PlanAlarmWant[];
}

function setup() {
  const calls: Call[] = [];
  const service = {
    ...NO_ALARM_SERVICE,
    syncPlanAlarms: (scope: PlanAlarmScope, wanted: readonly PlanAlarmWant[]) =>
      calls.push({ scope, wanted }),
  };
  const fixture = setupStreamFixture({ pinnedUt: 5_000, suspendFrames: true });
  const view = render(
    <fixture.Provider>
      <PlanAlarmSync service={service} />
    </fixture.Provider>,
  );
  const loadSave = (save: string | null) =>
    act(() =>
      fixture.emit(
        "ksp.saves",
        save === null
          ? null
          : { save, quicksave: null, previousQuicksave: null },
      ),
    );
  const identity = (
    vesselId: string,
    launchUt: number | null,
    situation: Situation = launchUt === null
      ? Situation.PreLaunch
      : Situation.Flying,
  ) =>
    act(() =>
      fixture.emit("vessel.identity", {
        vesselId,
        name: vesselId,
        vesselType: 0,
        situation,
        parentBodyIndex: 1,
        launchUt,
      }),
    );
  loadSave("Apollo");
  return { calls, fixture, identity, loadSave, view };
}

const apply = (craft: string, plan: string | null) => {
  localStorage.setItem(
    "gonogo.flightPlans",
    JSON.stringify([{ ...PLAN, save: "Apollo" }]),
  );
  localStorage.setItem(
    "gonogo.flightPlans.applied",
    JSON.stringify(plan === null ? {} : { [`Apollo/${craft}`]: plan }),
  );
};

describe("the alarms a plan arms on its own", () => {
  beforeEach(() => {
    localStorage.clear();
    resetPlanStoreCache();
  });

  it("arms the plan applied to the craft being flown, with no step from the operator, on that craft and its flight", () => {
    apply("craft-1", "p1");
    const { calls, identity } = setup();
    expect(calls).toEqual([]);

    identity("craft-1", 1_000);

    const last = calls.at(-1);
    expect(last?.scope).toEqual({
      vessel: "craft-1",
      plan: "p1",
      flight: 1_000,
      apply: 0,
      save: "Apollo",
    });
    expect(last?.wanted.map((w) => [w.step, w.group])).toEqual([
      ["s1", undefined],
      ["g1", 2],
      ["g2", 3],
    ]);
  });

  it("sends the whole plan to a craft still on the pad, with no flight named", () => {
    apply("craft-1", "p1");
    const { calls, identity } = setup();

    identity("craft-1", null);

    expect(calls.at(-1)?.wanted.map((w) => w.step)).toEqual(["s1", "g1", "g2"]);
    expect(calls.at(-1)?.scope).not.toHaveProperty("flight", 0);
    expect(calls.at(-1)?.scope.flight).toBeUndefined();
  });

  it("arms nothing for a launched craft whose launch time cannot be read, until it can be", () => {
    apply("craft-1", "p1");
    const { calls, identity } = setup();

    identity("craft-1", null, Situation.Flying);
    expect(calls).toEqual([]);

    identity("craft-1", 1_000);
    expect(calls.map((c) => c.scope.flight)).toEqual([1_000]);
  });

  it("removes nothing, even for a plan taken off, while the launch time cannot be read", () => {
    apply("craft-1", "p1");
    const { calls, identity } = setup();
    identity("craft-1", 1_000);
    const before = calls.length;

    identity("craft-1", null, Situation.Flying);
    act(() => applyPlan({ save: "Apollo", craft: "craft-1" }, undefined));
    expect(calls).toHaveLength(before);

    identity("craft-1", 1_000);
    expect(calls.slice(before).map((c) => c.wanted)).toEqual([[]]);
  });

  it("sends the craft an edit to its plan only once the plan is sent", () => {
    apply("craft-1", "p1");
    act(() => applyPlan({ save: "Apollo", craft: "craft-1" }, "p1"));
    const { calls, identity } = setup();
    identity("craft-1", 1_000);
    const sentSteps = () => calls.at(-1)?.wanted.map((w) => w.step);
    expect(sentSteps()).toEqual(["s1", "g1", "g2"]);

    act(() =>
      savePlan({
        ...PLAN,
        save: "Apollo",
        steps: PLAN.steps.filter((s) => s.id !== "g2"),
      } as never),
    );
    expect(sentSteps()).toEqual(["s1", "g1", "g2"]);

    act(() => sendPlan({ save: "Apollo", craft: "craft-1" }));
    expect(sentSteps()).toEqual(["s1", "g1"]);
  });

  it("arms nothing of a plan applied to the craft without being sent, until it is sent", () => {
    localStorage.setItem(
      "gonogo.flightPlans",
      JSON.stringify([{ ...PLAN, save: "Apollo" }]),
    );
    act(() => applyPlanUnsent({ save: "Apollo", craft: "craft-1" }, "p1"));
    const { calls, identity } = setup();
    identity("craft-1", 1_000);
    expect(calls.flatMap((c) => c.wanted)).toEqual([]);

    act(() => sendPlan({ save: "Apollo", craft: "craft-1" }));
    expect(calls.at(-1)?.wanted.map((w) => w.step)).toEqual(["s1", "g1", "g2"]);
  });

  it("arms nothing for a craft the plan was not applied to", () => {
    apply("craft-1", "p1");
    const { calls, identity } = setup();

    identity("craft-2", 1_000);

    expect(calls).toEqual([]);
  });

  it.each([
    ["no save is loaded", null],
    ["a copy of the save, with the same craft, is loaded", "Gemini"],
  ])("takes no alarm off when %s", (_when, save) => {
    apply("craft-1", "p1");
    const { calls, identity, loadSave } = setup();
    identity("craft-1", 1_000);

    loadSave(save);

    expect(calls.every((c) => c.wanted.length > 0)).toBe(true);
  });

  it("arms a craft launched again from the same plan as a new flight", () => {
    apply("craft-1", "p1");
    const { calls, identity } = setup();
    identity("craft-1", 1_000);
    identity("craft-1", 9_000);
    expect(calls.map((c) => c.scope.flight)).toEqual([1_000, 9_000]);
  });
});
