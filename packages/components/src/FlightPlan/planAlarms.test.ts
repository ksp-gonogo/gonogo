import { value } from "@ksp-gonogo/sitrep-sdk";
import { describe, expect, it } from "vitest";
import type { FlightPlan, PlanStep } from "./plan";
import { planAlarmRequests } from "./planAlarms";

const group = (inputs: PlanStep["inputs"]): PlanStep => ({
  id: "g",
  kind: "action-group",
  inputs,
});
const planOf = (...steps: PlanStep[]): FlightPlan => ({
  id: "p",
  name: "P",
  reserve: 0.1,
  steps,
});

describe("the alarms a plan asks for", () => {
  it("asks for the published threshold trigger of a step that waits on a reading, at the vantage it chose", () => {
    const requests = planAlarmRequests(
      planOf(
        group({
          group: 2,
          label: "Fairing",
          when: "threshold",
          reading: "vessel.flight.altitudeAsl",
          op: ">=",
          limit: value("m", 55_000),
          sustain: value("s", 2),
          vantage: "command",
        }),
      ),
      undefined,
    );
    expect(requests).toEqual([
      {
        plan: "p",
        step: "g",
        name: "Fairing",
        group: 2,
        trigger: {
          kind: "threshold",
          topic: "vessel.flight",
          fieldPath: "altitudeAsl",
          op: ">=",
          value: 55_000,
          sustainSeconds: 2,
          vantage: "command",
        },
      },
    ]);
  });

  it("asks for no alarm for a step set to fire at a time that has no time", () => {
    expect(
      planAlarmRequests(planOf(group({ group: 1, when: "time" })), 1_000_000),
    ).toEqual([]);
  });

  it("asks for a time at the game time it falls at, and for none before the launch is known", () => {
    const plan = planOf(
      group({ group: 1, when: "time", after: value("s", 330) }),
    );
    expect(planAlarmRequests(plan, undefined)).toEqual([]);
    expect(planAlarmRequests(plan, 1_000_000)[0]?.trigger).toEqual({
      kind: "time",
      ut: 1_000_330,
      leadSeconds: 0,
    });
  });

  it("asks for none for a step with no condition, or on a reading the prediction does not produce", () => {
    expect(
      planAlarmRequests(planOf(group({ group: 1, when: "none" })), 1),
    ).toEqual([]);
    expect(
      planAlarmRequests(
        planOf(
          group({
            group: 1,
            when: "threshold",
            reading: "career.status.funds",
            op: ">=",
            limit: value("m", 1),
            vantage: "scet",
          }),
        ),
        1,
      ),
    ).toEqual([]);
  });
});
