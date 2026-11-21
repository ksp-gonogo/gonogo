// @vitest-environment node
import { type PlanStep, predict } from "@ksp-gonogo/prediction";
import type { EditorParts, EditorPhysics } from "@ksp-gonogo/sitrep-sdk";
import { value } from "@ksp-gonogo/sitrep-sdk";
import { describe, expect, it } from "vitest";
import { predictionInput } from "./editorAdapter";
import { editorReadings } from "./editorFixture";
import { STOCK_ELECTRIC, stockPowerModel } from "./stockPower";

const flow = (
  kind: string,
  rate: number,
  demand = "constant",
  over: Record<string, unknown> = {},
) => ({
  module: kind,
  kind,
  rate,
  onByDefault: true,
  demand,
  panel: null,
  ...over,
});

const craft = (
  power: Record<string, unknown[]>,
  modules: Record<string, string[]> = {},
) =>
  ({
    parts: {
      parts: Object.keys(power).map((id) => ({
        id,
        modules: modules[id] ?? [],
      })),
    } as never as EditorParts,
    physics: {
      parts: Object.entries(power).map(([id, rows]) => ({
        id,
        engines: id === "engine" ? [{}] : [],
        power: rows,
      })),
    } as never as EditorPhysics,
  }) as const;

const panel = (tracking: boolean) =>
  flow("solarPanel", 1.64, "constant", {
    panel: {
      shape: "flat",
      tracking,
      normal: { x: 0, y: 0, z: 1 },
      sunCurve: [],
    },
  });

describe("the craft's electric charge as a prediction model", () => {
  it("has no model for a craft with nothing that draws or makes charge", () => {
    const { parts, physics } = craft({ a: [] });
    expect(stockPowerModel(parts, physics, true)).toBeUndefined();
  });

  it("makes a panel's rating in sunlight as it faces, a wheel's draw as hard as the craft steers, and and a command module's draw at every step", () => {
    const { parts, physics } = craft({
      core: [
        flow("command", -0.5),
        panel(false),
        flow("reactionWheel", -0.03, "steering"),
      ],
    });
    const model = stockPowerModel(parts, physics, true);
    expect(model?.id).toBe(STOCK_ELECTRIC);
    expect(model?.resources).toEqual([
      { partId: "core", resource: "ElectricCharge", perSecond: -0.5 },
      {
        partId: "core",
        resource: "ElectricCharge",
        perSecond: 1.64,
        when: { kind: "sunlit" },
        panel: { shape: "flat", tracking: false, normal: [0, 0, 1] },
      },
      {
        partId: "core",
        resource: "ElectricCharge",
        perSecond: -0.03,
        when: { kind: "steering" },
      },
    ]);
    expect(model?.gaps).toEqual([]);
  });

  it("takes an alternator's output while the engine on its part burns", () => {
    const { parts, physics } = craft({
      engine: [flow("alternator", 5, "engine")],
      tank: [flow("alternator", 5, "engine")],
    });
    const model = stockPowerModel(parts, physics, true);
    expect(model?.resources).toEqual([
      {
        partId: "engine",
        resource: "ElectricCharge",
        perSecond: 5,
        when: { kind: "engine-lit", partId: "engine" },
      },
    ]);
    expect(model?.gaps?.map((g) => g.id)).toEqual([
      "alternator-without-engine",
    ]);
  });

  it("says what it leaves out", () => {
    const { parts, physics } = craft({
      a: [
        panel(false),
        flow("light", -0.1, "constant", { onByDefault: false }),
        flow("transmitter", -6, "transmission"),
      ],
    });
    const model = stockPowerModel(parts, physics, false);
    expect(model?.resources).toHaveLength(1);
    expect(model?.gaps?.map((g) => g.id)).toEqual([
      "star-unknown",
      "power-switched-off",
      "transmission-draw",
    ]);
  });

  it("stops the wheels, SAS and antennas once the charge is gone and short, and control under 90 % of a command module's draw", () => {
    const { parts, physics } = craft({
      core: [flow("command", -1)],
    });
    expect(stockPowerModel(parts, physics, true)?.conditions).toEqual([
      {
        id: "out-of-power",
        resource: "ElectricCharge",
        atOrBelow: 0,
        supplyBelow: 1,
        effects: ["no-sas", "no-transmit"],
        mark: "Out of power",
        restoredMark: "Power restored",
      },
      {
        id: "no-control",
        resource: "ElectricCharge",
        atOrBelow: 0,
        supplyBelow: 0.9,
        effects: ["no-control"],
      },
    ]);
  });

  it("keeps control while a command part that asks no charge is on the craft", () => {
    const { parts, physics } = craft(
      { probe: [flow("command", -1)], pod: [] },
      { probe: ["ModuleCommand"], pod: ["ModuleCommand"] },
    );
    const control = stockPowerModel(parts, physics, true)?.conditions?.find(
      (c) => c.id === "no-control",
    );
    expect(control?.controlKeptBy).toEqual(["pod"]);
  });

  it("marks the moment a predicted flight runs out of power", async () => {
    const steps: PlanStep[] = [
      {
        id: "up",
        kind: "launch",
        inputs: { heading: value("°", 90), clearAltitude: value("m", 10_000) },
      },
    ];
    const {
      craft: c,
      parts,
      physics,
      launch,
      body,
    } = editorReadings("editor-two-stage");
    const withPower = {
      ...physics,
      parts: physics.parts.map((p) =>
        p.id === parts.parts[0].id
          ? { ...p, power: [flow("command", -5)] }
          : { ...p, power: [] },
      ),
    } as never as EditorPhysics;
    const model = stockPowerModel(parts, withPower, true);
    const input = predictionInput(c, parts, withPower, launch, body, steps);
    if (typeof input === "string" || !model) throw new Error("no input");
    const prediction = await predict(
      { ...input, models: [model] },
      { batches: 0 },
    );
    if (!prediction) throw new Error("cancelled");
    const run = prediction.runs[prediction.centre];
    const mark = run.events.find((e) => e.text === "Out of power");
    expect(mark).toBeDefined();
    /* The craft's batteries hold a little over 200 units and the command module draws 5 a second. */
    expect(mark?.t).toBeGreaterThan(30);
    expect(mark?.t).toBeLessThan(60);
  });
});
