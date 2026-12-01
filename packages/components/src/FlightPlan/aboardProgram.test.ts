import { CORE_UPLINK_CLIENT } from "@ksp-gonogo/core";
import {
  ScetAlarmActionKind,
  ScetAlarmConditionKind,
  ScetAlarmThresholdOp,
  value,
} from "@ksp-gonogo/sitrep-sdk";
import { describe, expect, it } from "vitest";
import {
  aboardEndOf,
  aboardProgram,
  conditionOf,
  uploadStepOf,
} from "./aboardProgram";
import type { FlightPlan, PlanStep } from "./plan";

CORE_UPLINK_CLIENT.registerContribution({
  id: "test-aboard-scan",
  contributes: "flight-plan.steps",
  compute: () => [
    {
      id: "test.scan",
      name: "Scan",
      inputs: {},
      covers: ["wait"],
      aboardEnd: (inputs: Readonly<Record<string, unknown>>) =>
        typeof inputs.body === "string"
          ? {
              topic: `example.coverage.${inputs.body}`,
              field: "",
              op: ">=" as const,
              value: 50,
            }
          : undefined,
    },
  ],
});

CORE_UPLINK_CLIENT.registerContribution({
  id: "test-aboard-device",
  contributes: "flight-plan.steps",
  compute: () => [
    {
      id: "test.device",
      name: "Switch a device",
      inputs: {
        device: { label: "Device", default: "" },
        state: { label: "State", default: "Off", options: ["On", "Off"] },
      },
      setsDevice: true,
    },
  ],
});

const BODIES = ["Sun", "Kerbin", "Mun"];
const ctx = {
  indexOfBody: (name: string) => {
    const i = BODIES.indexOf(name);
    return i < 0 ? undefined : i;
  },
};

const step = (
  id: string,
  kind: string,
  inputs: PlanStep["inputs"] = {},
): PlanStep => ({ id, kind, inputs });

const group = (id: string, inputs: PlanStep["inputs"] = {}): PlanStep =>
  step(id, "action-group", { group: 2, label: "", armed: "yes", ...inputs });

const endOf = (s: PlanStep) => aboardEndOf([s], 0, ctx);

describe("the aboard end of each step", () => {
  it("ends a step that switches a device at once, since the craft is sent nothing for it", () => {
    expect(
      endOf(
        step("d", "test.device", { device: "Radar scanner", state: "Off" }),
      ),
    ).toEqual({ end: { kind: "now" } });
  });

  it("ends a launch at its clear altitude", () => {
    expect(
      endOf(step("l", "launch", { clearAltitude: value("km", 10) })),
    ).toEqual({
      end: {
        kind: "reading",
        topic: "vessel.flight",
        field: "altitudeAsl",
        op: ">=",
        value: 10_000,
        sustain: 0,
      },
    });
  });

  it("ends a take-off at its height above the ground", () => {
    expect(endOf(step("t", "take-off", { until: value("m", 150) }))).toEqual({
      end: expect.objectContaining({ field: "altitudeTerrain", value: 150 }),
    });
  });

  it("ends a reach orbit at 95 % of its periapsis", () => {
    expect(
      endOf(step("o", "reach-orbit", { periapsis: value("km", 80) })),
    ).toEqual({
      end: expect.objectContaining({
        topic: "vessel.orbit",
        field: "periapsis",
        op: ">=",
        value: 76_000,
      }),
    });
  });

  it("ends a transfer when the craft is about the body it goes to", () => {
    expect(endOf(step("x", "transfer", { to: "Mun" }))).toEqual({
      end: expect.objectContaining({
        field: "referenceBodyIndex",
        op: "==",
        value: 2,
      }),
    });
  });

  it("cannot end a transfer to a body the game does not name", () => {
    expect(endOf(step("x", "transfer", { to: "Nowhere" }))).toEqual({
      blind: "Step 1 is not reached in the prediction",
    });
  });

  it("ends a land step on Landed or Splashed, held a second, and never on the pad", () => {
    expect(endOf(step("d", "land", { on: "Mun" }))).toEqual({
      end: {
        kind: "reading",
        topic: "vessel.identity",
        field: "situation",
        op: "<=",
        value: 1,
        sustain: 1,
      },
    });
  });

  it("ends a wait for a time that long after it became active", () => {
    expect(endOf(step("w", "wait", { duration: value("min", 10) }))).toEqual({
      end: { kind: "delay", seconds: 600 },
    });
  });

  it("ends a wait until a time at that game time", () => {
    expect(
      endOf(
        step("w", "wait", { until: "game time", ut: value("ut", 123_456) }),
      ),
    ).toEqual({
      end: { kind: "at", ut: 123_456 },
    });
  });

  it("ends a wait for an altitude on the side it is set to cross towards", () => {
    expect(
      endOf(
        step("w", "wait", {
          until: "altitude",
          altitude: value("km", 100),
          direction: "falling",
        }),
      ),
    ).toEqual({
      end: expect.objectContaining({ op: "<=", value: 100_000 }),
    });
  });

  it("ends a wait for an apsis at the instant of the next one, followed as it moves", () => {
    expect(endOf(step("w", "wait", { until: "periapsis" }))).toEqual({
      end: { kind: "instant", topic: "vessel.orbit", field: "periapsisUt" },
    });
    expect(
      conditionOf({
        kind: "instant",
        topic: "vessel.orbit",
        field: "apoapsisUt",
      }).condition,
    ).toMatchObject({
      kind: ScetAlarmConditionKind.TopicInstant,
      topic: "vessel.orbit",
      fieldPath: "apoapsisUt",
    });
  });

  it("ends a wait for sunlight or shadow when the craft reads itself lit or not", () => {
    expect(endOf(step("w", "wait", { until: "shadow" }))).toEqual({
      end: {
        kind: "reading",
        topic: "vessel.light",
        field: "sunlit",
        op: "==",
        value: 0,
        sustain: 0,
      },
    });
  });

  it("cannot end a manual step with neither a duration nor a time, since only the ground presses Done", () => {
    expect(endOf(step("m", "manual", { label: "Check" }))).toEqual({
      blind: "Step 1 ends when Done is pressed, which the craft cannot see",
    });
  });

  it("cannot follow a Stage step aboard, since the craft does not stage by itself", () => {
    expect(endOf(step("s", "stage"))).toEqual({
      blind:
        "Step 1 fires the next stage, which the craft does not do by itself",
    });
  });

  it("takes no time over picking a target or settling propellant", () => {
    expect(endOf(step("p", "target", { target: "Mun" }))).toEqual({
      end: { kind: "now" },
    });
    expect(endOf(step("s", "settle-propellant"))).toEqual({
      end: { kind: "now" },
    });
  });

  it("ends an Action group step with nothing more to wait for as soon as it is active", () => {
    expect(endOf(group("g", { when: "none" }))).toEqual({
      end: { kind: "now" },
    });
  });

  it("ends an Action group step on telemetry at its reading, held for its sustain", () => {
    expect(
      endOf(
        group("g", {
          when: "threshold",
          reading: "vessel.flight.altitudeAsl",
          op: ">=",
          limit: value("m", 55_000),
          sustain: value("s", 2),
        }),
      ),
    ).toEqual({
      end: {
        kind: "reading",
        topic: "vessel.flight",
        field: "altitudeAsl",
        op: ">=",
        value: 55_000,
        sustain: 2,
      },
    });
  });

  it("ends a step of an Uplink's kind at the reading its kind declares, and cannot end one whose inputs give none", () => {
    expect(endOf(step("s", "test.scan", { body: "Mun" }))).toEqual({
      end: {
        kind: "reading",
        topic: "example.coverage.Mun",
        field: "",
        op: ">=",
        value: 50,
        sustain: 0,
      },
    });
    expect(endOf(step("s", "test.scan", {}))).toEqual({
      blind: "Step 1 is not reached in the prediction",
    });
  });

  it("cannot end a maneuver, whose end only the prediction knows", () => {
    expect(endOf(step("b", "maneuver"))).toEqual({
      blind: "Step 1 is not reached in the prediction",
    });
  });
});

describe("the plan the craft holds", () => {
  const plan = (steps: PlanStep[]): FlightPlan => ({
    id: "p",
    name: "Plan",
    reserve: 0.1,
    steps,
  });

  it("runs to the last Action group step and no further", () => {
    const program = aboardProgram(
      plan([
        step("l", "launch", { clearAltitude: value("km", 10) }),
        group("g"),
        step("o", "reach-orbit", { periapsis: value("km", 80) }),
      ]),
      ctx,
    );
    expect(program.steps.map((s) => s.step)).toEqual(["l", "g"]);
    expect(program.steps[1]).toMatchObject({
      name: "Action group 2",
      group: 2,
    });
  });

  it("fires nothing aboard for an Advisory step, which still moves the plan on", () => {
    const program = aboardProgram(
      plan([group("a", { armed: "no" }), group("b")]),
      ctx,
    );
    expect(program.steps[0].group).toBeUndefined();
    expect(program.steps[1].group).toBe(2);
  });

  it("stops before a step the craft cannot see end, and says why for every Action group step after it", () => {
    const program = aboardProgram(
      plan([
        step("l", "launch", { clearAltitude: value("km", 10) }),
        step("m", "manual", { label: "Check" }),
        group("g1"),
        step("d", "land", { on: "Mun" }),
        group("g2"),
      ]),
      ctx,
    );
    expect(program.steps.map((s) => s.step)).toEqual(["l"]);
    expect([...program.blind]).toEqual([
      ["g1", "Follows step 2, which the craft cannot see"],
      ["g2", "Follows step 2, which the craft cannot see"],
    ]);
  });

  it("gives an Action group step whose own end is blind its own reason", () => {
    const program = aboardProgram(
      plan([
        group("g", {
          when: "threshold",
          reading: "vessel.unknown.x",
          limit: value("m", 1),
        }),
      ]),
      ctx,
    );
    expect(program.blind.get("g")).toBe(
      "Step 1 is not reached in the prediction",
    );
  });

  it("holds nothing for a plan with no Action group step", () => {
    expect(aboardProgram(plan([step("l", "launch")]), ctx).steps).toHaveLength(
      0,
    );
  });
});

describe("an aboard step as the upload sends it", () => {
  it("sends a delay as a time already passed, judged that long after the step is active", () => {
    const { condition, afterSeconds } = conditionOf({
      kind: "delay",
      seconds: 30,
    });
    expect(condition.kind).toBe(ScetAlarmConditionKind.Time);
    expect(condition.ut.valueOf()).toBe(0);
    expect(afterSeconds).toBe(30);
  });

  it("sends a reading with the contract's own operator", () => {
    const { condition } = conditionOf({
      kind: "reading",
      topic: "vessel.identity",
      field: "situation",
      op: "<=",
      value: 1,
      sustain: 1,
    });
    expect(condition).toMatchObject({
      kind: ScetAlarmConditionKind.Threshold,
      topic: "vessel.identity",
      fieldPath: "situation",
      op: ScetAlarmThresholdOp.LessThanOrEqual,
      threshold: 1,
    });
    expect(condition.sustainSeconds.valueOf()).toBe(1);
  });

  it("fires an armed step's group and stops the warp, and a gate does neither", () => {
    const armed = uploadStepOf(
      { step: "g", name: "Fairing", end: { kind: "now" }, group: 4 },
      "alarm-1",
    );
    expect(armed).toMatchObject({
      id: "alarm-1",
      name: "Fairing",
      onFire: [{ kind: ScetAlarmActionKind.ActionGroup, group: 4 }],
      stopsWarp: true,
      endedAtUt: null,
    });
    const gate = uploadStepOf(
      { step: "l", name: "Step 1", end: { kind: "now" } },
      "alarm-2",
      500,
    );
    expect(gate.onFire).toEqual([]);
    expect(gate.stopsWarp).toBe(false);
    expect(gate.endedAtUt?.valueOf()).toBe(500);
  });
});
