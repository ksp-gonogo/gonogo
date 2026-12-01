import type { PredictionModel } from "@ksp-gonogo/sitrep-sdk";
import { value } from "@ksp-gonogo/sitrep-sdk";
import { describe, expect, it } from "vitest";
import { stockAero } from "../aero/stock";
import type { Pilot, PilotRun, PilotState } from "../providers";
import { simulate } from "../simulate";
import { munCraft } from "../test/fixtures";
import { stockSystem } from "../test/system";
import { keplerPaths } from "../testing/keplerPaths";
import type { PlanStep, PredictionInput } from "../types";
import { withActionGroupSteps } from "./actionGroupSteps";
import { withDeviceSteps } from "./deviceSteps";
import { planPilot } from "./planPilot";

const PROBE = "236635546";

/** A scanner that stops itself for want of charge from the first moment, so only its own control can end the stop. */
const stopped: PredictionModel = {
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
      stopsWhenShort: {
        resource: "ElectricCharge",
        stopsAtOrBelow: 1e9,
        restartsAtShare: 2,
      },
    },
  ],
};

const launch: PlanStep = {
  id: "up",
  kind: "launch",
  inputs: { heading: value("°", 90), clearAltitude: value("m", 10_000) },
};

const fly = (steps: PlanStep[]) => {
  const base = munCraft();
  const input: PredictionInput = {
    ...base,
    system: stockSystem(77_560),
    plan: { steps },
    models: [stopped],
  };
  return simulate(input, {
    paths: keplerPaths,
    aero: stockAero,
    pilot: withDeviceSteps(
      withActionGroupSteps(planPilot(input.body, input.system)),
    ),
  });
};

const device = (id: string, name: string, state: string): PlanStep => ({
  id,
  kind: "switch-device",
  inputs: { device: name, state },
});

describe("a step that switches a device", () => {
  it("is reached the moment the step before it is, and says what it switched", async () => {
    const run = await fly([launch, device("off", "Radar scanner", "Off")]);
    const reached = (id: string) => run.steps.find((s) => s.stepId === id);
    expect(reached("off")?.reachedAt).toBe(reached("up")?.reachedAt);
    expect(reached("off")?.covered).toBe(true);
    const event = run.events.find((e) => e.step === "off");
    expect(event?.text).toBe("Radar scanner switched off");
  });

  it("ends a stop the device made itself, which an action group does not", async () => {
    const run = await fly([
      launch,
      device("off", "Radar scanner", "Off"),
      { id: "group", kind: "action-group", inputs: { group: 1, when: "none" } },
    ]);
    expect(run.events.find((e) => e.step === "group")).toBeUndefined();
    expect(run.events.find((e) => e.step === "off")).toBeDefined();
  });

  it("says no device has that name, and switches nothing", async () => {
    const run = await fly([launch, device("off", "Nothing", "Off")]);
    const note = run.events.find((e) => e.step === "off");
    expect(note?.kind).toBe("note");
    expect(note?.text).toBe("No device is named Nothing");
  });

  it("says the state is not one it knows, and switches nothing", async () => {
    const run = await fly([launch, device("off", "Radar scanner", "Half")]);
    const note = run.events.find((e) => e.step === "off");
    expect(note?.text).toBe("Half is not On or Off");
  });
});

/** A pilot that stops at once without reaching any of its steps, as one does when it cannot carry out the first. */
const halts: Pilot = {
  id: "core",
  begin: () =>
    ({
      reached: new Map<string, number>(),
      covers: new Set(["up"]),
      events: [],
      finished: true,
      error: undefined,
      step: () => ({ throttle: 0 }),
    }) satisfies PilotRun,
};

describe("a device step after a step the pilot stops before", () => {
  it("lets the run finish where the pilot stopped instead of keeping it flying", () => {
    const run = withDeviceSteps(halts).begin([
      launch,
      {
        id: "scan",
        kind: "switch-device",
        inputs: { device: "Radar scanner", state: "On" },
      },
    ]);
    run.step({ t: 0 } as PilotState);
    expect(run.reached.has("scan")).toBe(false);
    expect(run.finished).toBe(true);
  });
});
