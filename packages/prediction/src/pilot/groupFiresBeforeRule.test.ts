import type { PredictionModel } from "@ksp-gonogo/sitrep-sdk";
import { value } from "@ksp-gonogo/sitrep-sdk";
import { describe, expect, it } from "vitest";
import { stockAero } from "../aero/stock";
import { simulate } from "../simulate";
import { munCraft } from "../test/fixtures";
import { stockSystem } from "../test/system";
import { keplerPaths } from "../testing/keplerPaths";
import type { PredictionInput } from "../types";
import { withActionGroupSteps } from "./actionGroupSteps";
import { planPilot, type WaitEndRule } from "./planPilot";

const PROBE = "236635546";

const scannerModel = (initially: boolean): PredictionModel => ({
  id: "scanner-model",
  resources: [],
  switches: [
    {
      id: "scanner",
      partId: PROBE,
      label: "Radar scanner",
      initially,
      actions: [
        { label: "Start", sets: "on" },
        { label: "Stop", sets: "off" },
      ],
    },
  ],
});

/**
 * A wait rule that credits each stretch between two of its looks to the
 * scanner when it was on at the start of the stretch, as a scan step does.
 */
const crediting = () => {
  const credited = { seconds: 0 };
  const rule: WaitEndRule = {
    steps: new Set(["test.wait"]),
    provider: {
      begin: () => {
        let last: { t: number; on: boolean } | undefined;
        let began: number | undefined;
        return {
          step: (s) => {
            began ??= s.t;
            const on =
              s.devices?.some((d) => d.id === "scanner" && d.on === true) ??
              false;
            if (last && s.t > last.t && last.on)
              credited.seconds += s.t - last.t;
            last = { t: s.t, on };
            return s.t - began >= 120
              ? { done: true }
              : { done: false, holdFor: 15 };
          },
        };
      },
    },
  };
  return { rule, credited };
};

const fly = async (
  group: "Stop" | "Start",
  initially: boolean,
): Promise<number> => {
  const base = munCraft();
  const { rule, credited } = crediting();
  const input: PredictionInput = {
    ...base,
    craft: {
      ...base.craft,
      parts: base.craft.parts.map((p) =>
        p.id === PROBE ? { ...p, actions: [{ label: group, mask: 128 }] } : p,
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
          id: "orbit",
          kind: "reach-orbit",
          inputs: { body: "Kerbin", periapsis: value("m", 80_000) },
        },
        { id: "wait", kind: "wait-time", inputs: { duration: value("s", 60) } },
        {
          id: "group",
          kind: "action-group",
          inputs: { group: 1, when: "none" },
        },
        { id: "ruled", kind: "test.wait", inputs: {} },
      ],
    },
    models: [scannerModel(initially)],
  };
  await simulate(input, {
    paths: keplerPaths,
    aero: stockAero,
    pilot: withActionGroupSteps(planPilot(input.body, input.system, [rule])),
  });
  return credited.seconds;
};

describe("a wait rule that begins in the look an action group fires in", () => {
  it("does not credit the first stretch to a scanner the group switched off", async () => {
    expect(await fly("Stop", true)).toBe(0);
  }, 120_000);

  it("credits the stretches after a scanner the group switched on", async () => {
    expect(await fly("Start", false)).toBeGreaterThan(0);
  }, 120_000);
});
