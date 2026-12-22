// @vitest-environment node

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { type PlanStep, predict } from "@ksp-gonogo/prediction";
import { keplerSource } from "@ksp-gonogo/prediction/testing";
import type {
  EditorCraft,
  EditorLaunch,
  EditorParts,
  EditorPhysics,
  PredictionModel,
} from "@ksp-gonogo/sitrep-sdk";
import { value, wrapTopicPayload } from "@ksp-gonogo/sitrep-sdk";
import { describe, expect, it } from "vitest";
import { partSolids, predictionInput } from "./editorAdapter";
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
        switch: expect.stringMatching(/^device:core:/),
      },
      {
        partId: "core",
        resource: "ElectricCharge",
        perSecond: -0.03,
        when: { kind: "steering" },
      },
    ]);
    expect(model?.gaps).toEqual([]);
    /* The panel is a device a plan or an action group can switch, which starts as the craft has it. */
    expect(model?.switches).toEqual([
      expect.objectContaining({
        partId: "core",
        initially: true,
        actions: expect.arrayContaining([
          { label: "Toggle Panels", sets: "toggle", followsGroup: true },
          { label: "Extend Panel", sets: "on" },
          { label: "Retract Panel", sets: "off" },
        ]),
      }),
    ]);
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

  it("names each device by its module's class and its place among that class on the part, not among every device on it", () => {
    const { parts, physics } = craft({
      a: [
        flow("light", -0.1, "constant", { module: "ModuleLight" }),
        panel(false),
        flow("light", -0.1, "constant", { module: "ModuleLight" }),
      ],
    });
    /* The panel flow's module is its own class name, as the game has it. */
    const model = stockPowerModel(parts, physics, true);
    const ids = model?.switches?.map((d) => d.id) ?? [];
    expect(ids).toEqual([
      "device:a:ModuleLight:0",
      "device:a:solarPanel:0",
      "device:a:ModuleLight:1",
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
    /* A light switched off is kept, gated by a device that starts off, so a plan can switch it on. */
    expect(model?.resources).toHaveLength(2);
    expect(model?.switches?.map((d) => [d.partId, d.initially])).toEqual([
      ["a", true],
      ["a", false],
    ]);
    expect(model?.gaps?.map((g) => g.id)).toEqual([
      "star-unknown",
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
      { paths: keplerSource, batches: 0 },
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

/* A solid's points and faces as `editor.physics` packs them: each coordinate 16 bits across the box from `min` to `max`, each face three 16-bit point numbers. */
const packed = (points: readonly number[], triangles: readonly number[]) => {
  const low = [0, 1, 2].map((axis) =>
    Math.min(...points.filter((_, i) => i % 3 === axis)),
  );
  const high = [0, 1, 2].map((axis) =>
    Math.max(...points.filter((_, i) => i % 3 === axis)),
  );
  const base64 = (values: readonly number[]) =>
    btoa(values.map((v) => String.fromCharCode(v & 255, v >> 8)).join(""));
  return {
    key: "box",
    shown: true,
    min: { x: low[0], y: low[1], z: low[2] },
    max: { x: high[0], y: high[1], z: high[2] },
    positions: base64(
      points.map((v, i) =>
        Math.round(((v - low[i % 3]) / (high[i % 3] - low[i % 3])) * 65535),
      ),
    ),
    indices: base64(triangles),
    sourceTriangles: triangles.length / 3,
  };
};

describe("a plan for a craft whose parts shade its panel", () => {
  const corners = [
    -1, -0.5, -2, 1, -0.5, -2, -1, 0.5, -2, 1, 0.5, -2, -1, -0.5, 2, 1, -0.5, 2,
    -1, 0.5, 2, 1, 0.5, 2,
  ];
  const faces = [
    0, 2, 6, 0, 6, 4, 1, 5, 7, 1, 7, 3, 0, 4, 5, 0, 5, 1, 2, 3, 7, 2, 7, 6, 0,
    1, 3, 0, 3, 2, 4, 6, 7, 4, 7, 5,
  ];

  it("unpacks a part's solids to the points and faces they were packed from", () => {
    const [solid] = partSolids([packed(corners, faces)]);
    expect(solid.triangles).toEqual(faces);
    solid.points.forEach((v, i) => {
      expect(v).toBeCloseTo(corners[i], 3);
    });
    /* A face naming a point the solid does not have leaves the solid out. */
    expect(partSolids([packed(corners, [0, 1, 9])])).toEqual([]);
  });

  it("gives the prediction each part's solids and the panel's line of sight from the editor's readings", () => {
    const {
      craft: c,
      parts,
      physics,
      launch,
      body,
    } = editorReadings("editor-two-stage");
    const [first, second] = parts.parts;
    const shaded = {
      ...physics,
      parts: physics.parts.map((p) =>
        p.id === first.id
          ? {
              ...p,
              power: [
                flow("solarPanel", 1.64, "constant", {
                  panel: {
                    shape: "flat",
                    tracking: true,
                    normal: { x: 0, y: 0, z: 1 },
                    sunCurve: [],
                    sunRay: {
                      origin: { x: 0.5, y: 0, z: 0.1 },
                      offset: 0.25,
                      pivotOrigin: { x: 0, y: 0, z: 0 },
                      pivotAxis: { x: 1, y: 0, z: 0 },
                    },
                  },
                }),
              ],
            }
          : p.id === second.id
            ? { ...p, power: [], colliders: [packed(corners, faces)] }
            : { ...p, power: [] },
      ),
    } as never as EditorPhysics;
    const model = stockPowerModel(parts, shaded, true);
    expect(model?.resources?.[0].panel?.ray).toEqual({
      origin: [0.5, 0, 0.1],
      offset: 0.25,
      pivot: { origin: [0, 0, 0], axis: [1, 0, 0] },
    });
    const input = predictionInput(c, parts, shaded, launch, body, []);
    if (typeof input === "string") throw new Error(input);
    const solids = input.craft.parts.find((p) => p.id === second.id)?.colliders;
    expect(solids).toHaveLength(1);
    expect(solids?.[0].triangles).toEqual(faces);
    /* A part whose solids were not read has none, which is not the same as a part with nothing solid. */
    expect(
      input.craft.parts.find((p) => p.id === first.id)?.colliders,
    ).toBeUndefined();
  });

  it("rates a panel at the distance the game does, and leaves one with a curve in use to its curve", () => {
    const read = (over: object) => {
      const { parts, physics } = craft({
        core: [
          flow("solarPanel", 1.64, "constant", {
            panel: {
              shape: "flat",
              tracking: true,
              normal: { x: 0, y: 0, z: 1 },
              ...over,
            },
          }),
        ],
      });
      return stockPowerModel(parts, physics, true)?.resources?.[0].panel;
    };
    const face = { shape: "flat", tracking: true, normal: [0, 0, 1] };
    expect(read({ sunCurve: [], ratedDistance: 13_599_840_256 })).toEqual({
      ...face,
      ratedDistance: 13_599_840_256,
    });
    expect(
      read({ sunCurve: [{ time: 1e10, value: 2 }], ratedDistance: null }),
    ).toEqual({ ...face, distanceCurve: [{ x: 1e10, y: 2 }] });
  });

  it("leaves a panel that names no line of sight as it was", () => {
    const { parts, physics } = craft({ core: [panel(true)] });
    expect(stockPowerModel(parts, physics, true)?.resources?.[0].panel).toEqual(
      { shape: "flat", tracking: true, normal: [0, 0, 1] },
    );
  });
});

describe("the antennas' gap beside a model that bills them", () => {
  const flown = async (others: PredictionModel[]) => {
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
    const withAntenna = {
      ...physics,
      parts: physics.parts.map((p) =>
        p.id === parts.parts[0].id
          ? {
              ...p,
              power: [
                flow("command", -0.01),
                flow("transmitter", -6, "transmission"),
              ],
            }
          : { ...p, power: [] },
      ),
    } as never as EditorPhysics;
    const model = stockPowerModel(parts, withAntenna, true);
    const input = predictionInput(c, parts, withAntenna, launch, body, steps);
    if (typeof input === "string" || !model) throw new Error("no input");
    const prediction = await predict(
      { ...input, models: [model, ...others] },
      { paths: keplerSource, batches: 0 },
    );
    if (!prediction) throw new Error("cancelled");
    return prediction.modelGaps?.map((g) => g.id) ?? [];
  };

  it("is listed for a stock craft with an antenna", async () => {
    expect(await flown([])).toContain("transmission-draw");
  });

  it("is left out where a mounted model settles it", async () => {
    const gaps = await flown([
      { id: "mod.antennas", settles: ["transmission-draw"] },
    ]);
    expect(gaps).not.toContain("transmission-draw");
  });
});

describe("a craft with robotic rotors and servos", () => {
  const rotorPart = { rotor: ["ModuleRoboticServoRotor"] };

  it("draws a turning rotor's charge at every step and makes its alternator's output with it", () => {
    const { parts, physics } = craft(
      {
        rotor: [flow("servo", -2.5, "rotor"), flow("alternator", 0.4, "rotor")],
      },
      rotorPart,
    );
    const model = stockPowerModel(parts, physics, true);
    expect(model?.resources).toEqual([
      { partId: "rotor", resource: "ElectricCharge", perSecond: -2.5 },
      { partId: "rotor", resource: "ElectricCharge", perSecond: 0.4 },
    ]);
  });

  it("makes no alternator charge from a rotor that does not turn, and says it stays off", () => {
    const { parts, physics } = craft(
      {
        rotor: [flow("alternator", 0.4, "rotor", { onByDefault: false })],
      },
      rotorPart,
    );
    const model = stockPowerModel(parts, physics, true);
    expect(model?.resources).toEqual([]);
    expect(model?.gaps?.map((g) => g.id)).toContain("power-switched-off");
  });

  it("marks the servos losing their motor once the charge is gone and short", () => {
    const { parts, physics } = craft(
      { rotor: [flow("servo", -2.5, "rotor")] },
      rotorPart,
    );
    const lock = stockPowerModel(parts, physics, true)?.conditions?.find(
      (c) => c.id === "servos-unpowered",
    );
    expect(lock).toMatchObject({
      resource: "ElectricCharge",
      atOrBelow: 0,
      supplyBelow: 0.999,
      effects: [],
      mark: "Servos unpowered",
      restoredMark: "Servos powered",
    });
  });

  it("has no servo power mark for a craft whose servos draw no charge", () => {
    const { parts, physics } = craft({ core: [flow("command", -0.5)] });
    expect(
      stockPowerModel(parts, physics, true)?.conditions?.map((c) => c.id),
    ).not.toContain("servos-unpowered");
  });

  it("leaves out a hinge's or piston's draw, which waits on a movement the plan does not make, and says so", () => {
    const { parts, physics } = craft(
      { arm: [flow("servo", -1, "servoMotion", { onByDefault: false })] },
      { arm: ["ModuleRoboticServoHinge"] },
    );
    const model = stockPowerModel(parts, physics, true);
    expect(model?.resources).toEqual([]);
    expect(model?.gaps?.map((g) => g.id)).toContain("servo-motion-unplanned");
  });

  it("lists the thrust of the blades as a gap even when the rotor draws no charge", () => {
    const { parts, physics } = craft({ rotor: [] }, rotorPart);
    const model = stockPowerModel(parts, physics, true);
    expect(model?.resources).toEqual([]);
    expect(model?.gaps?.map((g) => g.id)).toEqual(["rotor-lift"]);
  });

  it("lists the fuel a rotor engine burns, and that a rotor is taken to turn at its limit", () => {
    const { parts, physics } = craft(
      { rotor: [flow("alternator", 0.4, "rotor")] },
      { rotor: ["ModuleRoboticServoRotor", "ModuleResourceIntake"] },
    );
    expect(
      stockPowerModel(parts, physics, true)?.gaps?.map((g) => g.id),
    ).toEqual(expect.arrayContaining(["rotor-engine-fuel", "rotor-at-limit"]));
  });

  it("has no rotor gap for a craft without a rotor", () => {
    const { parts, physics } = craft({ core: [flow("command", -0.5)] });
    expect(
      stockPowerModel(parts, physics, true)?.gaps?.map((g) => g.id),
    ).not.toContain("rotor-lift");
  });

  it("marks where the servos lose power in a predicted flight that runs the charge out", async () => {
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
    const first = parts.parts[0].id;
    const withPower = {
      ...physics,
      parts: physics.parts.map((p) =>
        p.id === first
          ? { ...p, power: [flow("servo", -5, "rotor")] }
          : { ...p, power: [] },
      ),
    } as never as EditorPhysics;
    const model = stockPowerModel(parts, withPower, true);
    const input = predictionInput(c, parts, withPower, launch, body, steps);
    if (typeof input === "string" || !model) throw new Error("no input");
    const prediction = await predict(
      { ...input, models: [model] },
      { paths: keplerSource, batches: 0 },
    );
    if (!prediction) throw new Error("cancelled");
    const run = prediction.runs[prediction.centre];
    const mark = run.events.find((e) => e.text === "Servos unpowered");
    expect(mark).toBeDefined();
    expect(mark?.t).toBeGreaterThan(30);
    expect(mark?.t).toBeLessThan(60);
  });
});

describe("a plan of waits alone on a craft that runs out of power", () => {
  it("ends its 5 min wait at 5 min, with the power marks inside it", async () => {
    const wire = JSON.parse(
      readFileSync(
        join(
          process.cwd(),
          "src/planning/__fixtures__/editor-bg-heli-electric.json",
        ),
        "utf8",
      ),
    );
    wire.craft.facility = 1;
    const craft: EditorCraft = wrapTopicPayload("editor.craft", wire.craft);
    const parts: EditorParts = wrapTopicPayload("editor.parts", wire.parts);
    const physics: EditorPhysics = wrapTopicPayload(
      "editor.physics",
      wire.physics,
    );
    const launch: EditorLaunch = wrapTopicPayload("editor.launch", wire.launch);
    const steps: PlanStep[] = [
      { id: "w1", kind: "wait", inputs: { duration: value("s", 300) } },
    ];
    const input = predictionInput(
      craft,
      parts,
      physics,
      launch,
      wire.body,
      steps,
    );
    const model = stockPowerModel(parts, physics, true);
    if (typeof input === "string" || !model) throw new Error("no input");
    const prediction = await predict(
      { ...input, models: [model] },
      { paths: keplerSource, batches: 0 },
    );
    if (!prediction) throw new Error("cancelled");
    const run = prediction.runs[prediction.centre];
    const last = run.samples[run.samples.length - 1];
    expect(last.t).toBeGreaterThanOrEqual(299);
    expect(last.t).toBeLessThan(310);
    expect(run.steps.find((s) => s.stepId === "w1")?.reachedAt).toBeCloseTo(
      300,
      0,
    );
    const marks = run.events.map((e) => e.text);
    expect(marks).toContain("Out of power");
    expect(marks).toContain("Servos unpowered");
    /* Out of power is the cause the Timeline marks: the servos stopping follows from it. */
    expect(run.events.find((e) => e.text === "Servos unpowered")).toMatchObject(
      { passing: true },
    );
    expect(
      run.events.find((e) => e.text === "Out of power"),
    ).not.toHaveProperty("passing");
  }, 120_000);
});
