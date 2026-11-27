import type { PredictionModel } from "@ksp-gonogo/sitrep-sdk";
import { value } from "@ksp-gonogo/sitrep-sdk";
import { stockAero } from "../aero/stock";
import { simulate } from "../simulate";
import { munCraft } from "../test/fixtures";
import { stockSystem } from "../test/system";
import { keplerPaths } from "../testing/keplerPaths";
import type { PredictionInput } from "../types";
import { withActionGroupSteps } from "./actionGroupSteps";
import { planPilot } from "./planPilot";

const PROBE = "236635546";

const scanner = (because?: {
  full?: string;
  short?: string;
}): PredictionModel => ({
  id: "scanner-model",
  resources: [
    {
      partId: PROBE,
      resource: "ElectricCharge",
      perSecond: -0.001,
      switch: "scanner",
    },
  ],
  switches: [
    {
      id: "scanner",
      partId: PROBE,
      label: "Radar scanner",
      initially: true,
      actions: [{ label: "Stop", sets: "off" }],
      stopsWhenShort: {
        resource: "ElectricCharge",
        stopsAtOrBelow: 1e9,
        restartsAtShare: 2,
      },
      ...(because ? { stopsBecause: because } : {}),
    },
  ],
});

const fly = (model: PredictionModel) => {
  const base = munCraft();
  const input: PredictionInput = {
    ...base,
    craft: {
      ...base.craft,
      parts: base.craft.parts.map((p) =>
        p.id === PROBE ? { ...p, actions: [{ label: "Stop", mask: 128 }] } : p,
      ),
    },
    system: stockSystem(77_560),
    plan: {
      steps: [
        {
          id: "up",
          kind: "launch",
          inputs: {
            heading: value("°", 90),
            clearAltitude: value("m", 10_000),
          },
        },
        {
          id: "stop",
          kind: "action-group",
          inputs: { group: 1, when: "none" },
        },
      ],
    },
    models: [model],
  };
  return simulate(input, {
    paths: keplerPaths,
    aero: stockAero,
    pilot: withActionGroupSteps(planPilot(input.body, input.system)),
  });
};

describe("an action group that reaches a device which has stopped itself", () => {
  it("says on the step that the device did not hear it, and why", async () => {
    const run = await fly(scanner({ short: "not enough charge" }));
    const note = run.events.find((e) => e.kind === "note" && e.step === "stop");
    expect(note?.text).toBe(
      "Action group 1 is not heard by Radar scanner: halted (not enough charge)",
    );
    expect(note?.tone).toBe("caution");
  });

  it("says only that it stopped when the model gives no words", async () => {
    const run = await fly(scanner());
    const note = run.events.find((e) => e.kind === "note" && e.step === "stop");
    expect(note?.text).toBe(
      "Action group 1 is not heard by Radar scanner: halted",
    );
  });
});
