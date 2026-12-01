import { value } from "@ksp-gonogo/sitrep-sdk";
import { describe, expect, it } from "vitest";
import type { Pilot, PilotCommand, PilotRun, PilotState } from "../providers";
import type { PlanStep } from "../types";
import { withActionGroupSteps } from "./actionGroupSteps";
import { withDeviceSteps } from "./deviceSteps";
import { withInstantSteps } from "./instantSteps";
import { withStageSteps } from "./stageSteps";

const launch: PlanStep = { id: "up", kind: "launch", inputs: {} };
const group: PlanStep = {
  id: "group",
  kind: "action-group",
  inputs: {
    group: 1,
    armed: "yes",
    when: "threshold",
    reading: "vessel.flight.altitudeAsl",
    op: ">=",
    limit: value("m", 1_000),
  },
};
const stage: PlanStep = { id: "drop", kind: "stage", inputs: {} };
const target: PlanStep = { id: "pick", kind: "target", inputs: {} };
const device: PlanStep = {
  id: "scan",
  kind: "switch-device",
  inputs: { device: "Radar scanner", state: "On" },
};

/** The core pilot as the wrappers see it: it reaches the launch five seconds in, and flies nothing else. */
const core: Pilot = {
  id: "core",
  begin: (plan) => {
    const reached = new Map<string, number>();
    return {
      reached,
      covers: new Set(plan.map((s) => s.id)),
      events: [],
      finished: false,
      error: undefined,
      step: (s: PilotState) => {
        if (s.t >= 5 && plan.some((p) => p.id === "up")) reached.set("up", 5);
        return { throttle: 1 };
      },
    } satisfies PilotRun;
  },
};

/** Every wrapper, in the order a prediction flies them. */
const flown = withDeviceSteps(
  withActionGroupSteps(withStageSteps(withInstantSteps(core))),
);

/** Flies `plan` through the moments given, each at the altitude given, and keeps each command. */
function fly(plan: readonly PlanStep[], moments: [number, number][]) {
  const run = flown.begin(plan);
  const commands = new Map<number, PilotCommand>();
  for (const [t, altitude] of moments) {
    const c = run.step({ t, altitude } as PilotState);
    if (c instanceof Promise) throw new Error("the stand-in answers at once");
    commands.set(t, c);
  }
  return { run, commands };
}

const climb: [number, number][] = [
  [0, 0],
  [5, 0],
  [10, 500],
  [20, 1_500],
  [21, 1_600],
];

describe("a step after an Action group step", () => {
  it("fires its stage when the group fires, not when the step before the group is reached", () => {
    const { run, commands } = fly([launch, group, stage], climb);
    expect(run.reached.get("group")).toBe(20);
    expect(run.reached.get("drop")).toBe(20);
    expect(commands.get(5)?.stage ?? 0).toBe(0);
    expect(commands.get(20)?.stage).toBe(1);
  });

  it("fires its stage on the same tick as a group that fires the moment the step before it is reached", () => {
    const now: PlanStep = {
      id: "group",
      kind: "action-group",
      inputs: { group: 1, armed: "yes", when: "none" },
    };
    const { run, commands } = fly([launch, now, stage], climb);
    expect(run.reached.get("group")).toBe(5);
    expect(run.reached.get("drop")).toBe(5);
    expect(commands.get(5)?.stage).toBe(1);
    expect(commands.get(5)?.actionGroups).toEqual([1]);
  });

  it("does not fire its stage on the pad when the group opens the plan", () => {
    const { run, commands } = fly([group, stage], climb);
    expect(commands.get(0)?.stage ?? 0).toBe(0);
    expect(run.reached.get("drop")).toBe(20);
  });

  it("picks its target when the group fires", () => {
    const { run } = fly([launch, group, target], climb);
    expect(run.reached.get("pick")).toBe(20);
  });
});

describe("a step after a device step", () => {
  it("is reached once the device step is, never before the step before that", () => {
    const { run } = fly([launch, device, stage], climb);
    const switched = run.reached.get("scan");
    expect(switched).toBe(5);
    expect(run.reached.get("drop")).toBeGreaterThanOrEqual(5);
  });

  it("fires its group once the device step is reached, never on the pad", () => {
    const { run } = fly([launch, device, group], climb);
    expect(run.reached.get("scan")).toBe(5);
    expect(run.reached.get("group")).toBe(20);
  });
});

describe("a step after a Stage step", () => {
  it("fires its group once the stage has, as it always did", () => {
    const { run } = fly([launch, stage, group], climb);
    expect(run.reached.get("drop")).toBe(5);
    expect(run.reached.get("group")).toBe(20);
  });
});
