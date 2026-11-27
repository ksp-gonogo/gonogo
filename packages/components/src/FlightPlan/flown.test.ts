import { CORE_UPLINK_CLIENT } from "@ksp-gonogo/core";
import { describe, expect, it } from "vitest";
import type { PlanStep } from "./plan";
import { asFlown } from "./section";

CORE_UPLINK_CLIENT.registerContribution({
  id: "test-flown-device",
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

describe("the plan as the prediction flies it", () => {
  it("flies a step that switches a device as the operator's own switch of it, with its inputs as they are", () => {
    const step: PlanStep = {
      id: "d",
      kind: "test.device",
      inputs: { device: "Radar scanner", state: "Off" },
    };
    expect(asFlown(step)).toEqual({
      id: "d",
      kind: "switch-device",
      inputs: { device: "Radar scanner", state: "Off" },
    });
  });

  it("leaves a step of any other kind alone", () => {
    const step: PlanStep = {
      id: "t",
      kind: "target",
      inputs: { target: "Mun" },
    };
    expect(asFlown(step)).toBe(step);
  });
});
