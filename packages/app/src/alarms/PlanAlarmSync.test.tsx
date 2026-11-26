import { value } from "@ksp-gonogo/sitrep-sdk";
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
        when: "threshold",
        reading: "vessel.flight.altitudeAsl",
        op: ">=",
        limit: value("m", 55_000),
        sustain: value("s", 0),
        vantage: "scet",
      },
    },
    {
      id: "g2",
      kind: "action-group",
      inputs: {
        group: 3,
        label: "Chutes",
        when: "time",
        after: value("s", 30),
      },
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
  const identity = (vesselId: string, launchUt: number | null) =>
    act(() =>
      fixture.emit("vessel.identity", {
        vesselId,
        name: vesselId,
        vesselType: 0,
        situation: 8,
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
  beforeEach(() => localStorage.clear());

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
      ["g1", 2],
      ["g2", 3],
    ]);
  });

  it("arms no time after lift-off for a craft still on the pad", () => {
    apply("craft-1", "p1");
    const { calls, identity } = setup();

    identity("craft-1", null);

    expect(calls.at(-1)?.wanted.map((w) => w.step)).toEqual(["g1"]);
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
