// @vitest-environment node

import { readFileSync } from "node:fs";
import {
  type PredictionInput,
  simulate,
  stockAero,
} from "@ksp-gonogo/prediction";
import { keplerSource } from "@ksp-gonogo/prediction/testing";
import {
  KspEditorFacility,
  type SystemBodies,
  value,
  wrapTopicPayload,
} from "@ksp-gonogo/sitrep-sdk";
import { describe, expect, it } from "vitest";
import {
  craftParts,
  massDisagreement,
  predictionInput,
  systemOf,
} from "./editorAdapter";
import { editorReadings } from "./editorFixture";

const steps = [
  {
    id: "up",
    kind: "launch",
    inputs: { heading: value("°", 180), clearAltitude: value("m", 10_000) },
  },
];

/** The flight model's own fixture for the same craft, built from the game's files rather than through the editor Topics. */
const direct: Omit<PredictionInput, "plan"> = JSON.parse(
  readFileSync(
    new URL(
      "../../../prediction/src/__fixtures__/scripted-launch.input.json",
      import.meta.url,
    ),
    "utf8",
  ),
);

describe("the editor Topics as the flight model's input", () => {
  it("gives the model the same craft, body and pad as its own fixture of that craft", () => {
    const { craft, parts, physics, launch, body } = editorReadings();
    const input = predictionInput(craft, parts, physics, launch, body, steps);
    if (typeof input === "string") throw new Error(input);
    expect(input.plan.steps).toEqual(steps);
    expect(input.launch.latitude).toBe(direct.launch.latitude);
    expect(input.launch.longitude).toBe(direct.launch.longitude);
    /* The pad's own altitude plus the height the craft's centre of mass stands above its lowest part. */
    expect(input.launch.altitude).toBeCloseTo(direct.launch.altitude, 0);
    expect(input.body).toEqual(direct.body);
    expect(input.craft.rootPartId).toBe(direct.craft.rootPartId);
    expect(input.craft.aerodynamics).toBe("stock");
    for (const want of direct.craft.parts) {
      const got = input.craft.parts.find((p) => p.id === want.id);
      expect(got?.name).toBe(want.name);
      expect(got?.parentId).toBe(want.parentId);
      expect(got?.stage).toBe(want.stage);
      expect(got?.dryMass).toBeCloseTo(want.dryMass, 6);
      expect(got?.inertia).toEqual(want.inertia);
      expect(got?.dragCube).toEqual(want.dragCube);
      expect(got?.stackAttachments).toEqual(want.stackAttachments);
      expect(got?.liftingSurface?.normal).toEqual(want.liftingSurface?.normal);
      expect(got?.engine?.maxThrust).toBe(want.engine?.maxThrust);
      expect(got?.engine?.gimbalPosition).toEqual(want.engine?.gimbalPosition);
      expect(got?.engine?.thrustPosition).toEqual(want.engine?.thrustPosition);
      expect(
        got?.resources
          .filter((r) => r.maxAmount > 0)
          .map((r) => [r.name, r.amount, r.density]),
      ).toEqual(
        want.resources
          .filter((r) => r.maxAmount > 0)
          .map((r) => [r.name, r.amount, r.density]),
      );
      for (let i = 0; i < 3; i++)
        expect(got?.position[i]).toBeCloseTo(want.position[i], 3);
      for (let i = 0; i < 4; i++)
        expect(Math.abs(got?.rotation[i] ?? 9)).toBeCloseTo(
          Math.abs(want.rotation[i]),
          5,
        );
    }
  });

  it("flies to the same place as the model's own fixture", async () => {
    const { craft, parts, physics, launch, body } = editorReadings();
    const input = predictionInput(craft, parts, physics, launch, body, steps);
    if (typeof input === "string") throw new Error(input);
    const { planPilot } = await import("@ksp-gonogo/prediction");
    const options = { aero: stockAero, pilot: planPilot(input.body) };
    const viaEditor = await simulate(input, options);
    const viaFixture = await simulate({ ...direct, plan: { steps } }, options);
    /* The climb before the craft leaves its path does not depend on the tumble's detail. */
    const at = (run: typeof viaEditor) =>
      run.samples.find((s) => s.t >= 15)?.flight.altitudeAsl ?? 0;
    expect(at(viaEditor)).toBeCloseTo(at(viaFixture), -1);
    expect(viaEditor.departedAt).toBeCloseTo(viaFixture.departedAt ?? 0, 0);
  });

  it("agrees with the game's own mass and centre of mass for the craft", () => {
    const { craft, parts, physics, launch, body } = editorReadings();
    const input = predictionInput(craft, parts, physics, launch, body, steps);
    if (typeof input === "string") throw new Error(input);
    const off = massDisagreement(craft, input);
    expect(off.mass).toBeLessThan(0.001);
    expect(off.dryMass).toBeLessThan(0.001);
    expect(off.centre).toBeLessThan(0.01);
  });

  it("gives a part's inertia as the game does, and leaves it out where the game gave none", () => {
    const { craft, parts, physics, launch, body } = editorReadings();
    const [first, second, ...rest] = physics.parts;
    const input = predictionInput(
      craft,
      parts,
      {
        ...physics,
        parts: [
          {
            ...first,
            inertia: [0.4, 0.2, 0.3, 0.05, 0.06, 0.07].map((x) =>
              value("m²", x),
            ),
          },
          { ...second, inertia: undefined },
          ...rest,
        ],
      },
      launch,
      body,
      steps,
    );
    if (typeof input === "string") throw new Error(input);
    const of = (id: string) =>
      input.craft.parts.find((p) => p.id === id)?.inertia;
    expect(of(first.id)).toEqual([0.4, 0.2, 0.3, 0.05, 0.06, 0.07]);
    expect(of(second.id)).toBeUndefined();
  });

  it("gives a capsule's lift as the game does, and a wing's where the game said nothing of it", () => {
    const { craft, parts, physics, launch, body } = editorReadings();
    const [first, second, ...rest] = physics.parts;
    const surface = {
      deflectionLiftCoeff: value("1", 0.35),
      normal: { x: value("1", 0), y: value("1", -1), z: value("1", 0) },
      useInternalDragModel: false,
    };
    const input = predictionInput(
      craft,
      parts,
      {
        ...physics,
        parts: [
          {
            ...first,
            bodyLiftProviderPartId: second.id,
            liftingSurface: {
              ...surface,
              liftCurve: "CapsuleBottom",
              omnidirectional: false,
              perpendicularOnly: true,
              disableBodyLift: false,
              coveringPartId: second.id,
              airbrake: {
                retractedNormal: surface.normal,
                deployedNormal: surface.normal,
                deployed: true,
              },
            },
          },
          { ...second, liftingSurface: surface },
          ...rest,
        ],
      } as typeof physics,
      launch,
      body,
      steps,
    );
    if (typeof input === "string") throw new Error(input);
    const of = (id: string) => input.craft.parts.find((p) => p.id === id);
    expect(of(first.id)?.bodyLiftProvider).toBe(second.id);
    expect(of(first.id)?.liftingSurface).toMatchObject({
      curve: "CapsuleBottom",
      oneSided: true,
      acrossFlowOnly: true,
      keepsBodyLift: true,
      coveredBy: second.id,
      airbrake: { deployed: true },
    });
    expect(of(second.id)).not.toHaveProperty("bodyLiftProvider");
    for (const key of [
      "curve",
      "oneSided",
      "acrossFlowOnly",
      "keepsBodyLift",
      "coveredBy",
      "airbrake",
    ])
      expect(of(second.id)?.liftingSurface).not.toHaveProperty(key);
  });

  it("waits when the three Topics describe different edits", () => {
    const { craft, parts, physics, launch, body } = editorReadings();
    expect(
      predictionInput(
        { ...craft, revision: parts.revision.plus(1) },
        parts,
        physics,
        launch,
        body,
        steps,
      ),
    ).toBe("revisions-differ");
  });

  it("predicts nothing for a launch or a take-off of a craft with no engine, and still predicts a plan of waits for it", () => {
    const { craft, parts, physics, launch, body } = editorReadings();
    const engineless = {
      ...physics,
      parts: physics.parts.map((p) => ({ ...p, engines: [] })),
    } as typeof physics;
    expect(predictionInput(craft, parts, engineless, launch, body, steps)).toBe(
      "no-thrust",
    );
    expect(
      predictionInput(craft, parts, engineless, launch, body, [
        { id: "off", kind: "take-off", inputs: {} },
      ]),
    ).toBe("no-thrust");
    expect(
      typeof predictionInput(craft, parts, engineless, launch, body, [
        { id: "w", kind: "wait", inputs: { duration: value("s", 60) } },
      ]),
    ).toBe("object");
    expect(
      typeof predictionInput(craft, parts, physics, launch, body, steps),
    ).toBe("object");
  });

  it("predicts nothing for a craft in the Spaceplane Hangar whose plan does not start with a take-off", () => {
    const { craft, parts, physics, launch, body } = editorReadings();
    expect(
      predictionInput(
        { ...craft, facility: KspEditorFacility.SPH },
        parts,
        physics,
        launch,
        body,
        steps,
      ),
    ).toBe("no-take-off");
  });

  it("predicts nothing for a take-off from a launch site whose runway the model does not know", () => {
    const { craft, parts, physics, launch, body } = editorReadings();
    expect(
      predictionInput(
        { ...craft, facility: KspEditorFacility.SPH },
        parts,
        physics,
        { ...launch, siteName: "Island Airfield" },
        body,
        [{ id: "up", kind: "take-off", inputs: {} }],
      ),
    ).toBe("runway");
  });

  it("says a hangar craft with a take-off but no wheels has none to roll on", () => {
    const { craft, parts, physics, launch, body } = editorReadings();
    expect(
      predictionInput(
        { ...craft, facility: KspEditorFacility.SPH },
        parts,
        physics,
        { ...launch, siteName: "Runway" },
        body,
        [{ id: "up", kind: "take-off", inputs: {} }],
      ),
    ).toBe("no-wheels");
  });

  const canopy = {
    dragCoefficient: 1.25,
    partOpenArea: 0.5,
    openArea: 336.5,
    partOpenSeconds: 2,
    openSeconds: 6,
    minAirPressureToOpen: 0.04,
    opensBelow: null,
    deployAltitude: 1_000,
    cutAltitude: null,
    delaySeconds: 3,
    descendingOnly: true,
  };
  const withCanopies = (canopies: unknown) => {
    const { parts, physics } = editorReadings();
    const [first, ...rest] = physics.parts;
    return craftParts(parts.parts, [
      { ...first, parachute: null, canopies } as never,
      ...rest,
    ]);
  };

  it("reads the canopies that drag by their own area", () => {
    const out = withCanopies([
      canopy,
      {
        ...canopy,
        minAirPressureToOpen: null,
        opensBelow: 3_000,
        cutAltitude: 200,
        delaySeconds: 0,
        descendingOnly: false,
      },
    ]);
    if (typeof out === "string") throw new Error(out);
    expect(out[0].parachute).toBeUndefined();
    expect(out[0].canopies).toEqual([
      {
        dragCoefficient: 1.25,
        partOpenArea: 0.5,
        openArea: 336.5,
        partOpenSeconds: 2,
        openSeconds: 6,
        minPressure: 0.04,
        opensFullyBelow: 1_000,
        delaySeconds: 3,
        descendingOnly: true,
      },
      {
        dragCoefficient: 1.25,
        partOpenArea: 0.5,
        openArea: 336.5,
        partOpenSeconds: 2,
        openSeconds: 6,
        opensBelow: 3_000,
        opensFullyBelow: 1_000,
        cutsBelow: 200,
        delaySeconds: 0,
      },
    ]);
  });

  it("reads a craft that carries both such a canopy and an airbrake", () => {
    const { parts, physics } = editorReadings();
    const [first, second, ...rest] = physics.parts;
    const normal = { x: value("1", 0), y: value("1", 0), z: value("1", 1) };
    const out = craftParts(parts.parts, [
      { ...first, parachute: null, canopies: [canopy] },
      {
        ...second,
        liftingSurface: {
          deflectionLiftCoeff: value("1", 0.38),
          normal,
          useInternalDragModel: true,
          liftCurve: "SpeedBrake",
          airbrake: {
            retractedNormal: normal,
            deployedNormal: { ...normal, y: value("1", 1) },
            deployed: true,
          },
        },
      },
      ...rest,
    ] as never);
    if (typeof out === "string") throw new Error(out);
    expect(out[0].canopies).toHaveLength(1);
    expect(out[1].liftingSurface?.airbrake).toEqual({
      retractedNormal: [0, 0, 1],
      deployedNormal: [0, 1, 1],
      deployed: true,
    });
  });

  it("does not fly a craft whose canopy could not be read as one without it", () => {
    const unread = Object.fromEntries(
      Object.keys(canopy).map((key) => [key, null]),
    );
    expect(withCanopies([unread])).toBe("part-unread");
    expect(withCanopies([{ ...canopy, minAirPressureToOpen: null }])).toBe(
      "part-unread",
    );
  });

  it("gives a part with no such canopies none, whether the stream says so or leaves it out", () => {
    for (const none of [null, undefined]) {
      const out = withCanopies(none);
      if (typeof out === "string") throw new Error(out);
      expect(out[0]).not.toHaveProperty("canopies");
    }
  });

  it("reads a part's wheel, and a jet's curves and spool, off the physics Topic", () => {
    const { parts, physics } = editorReadings();
    const [first, ...rest] = physics.parts;
    const curve = [
      { time: 0, value: 0.2, inTangent: 0, outTangent: 1 },
      { time: 1, value: 1, inTangent: 1, outTangent: 0 },
    ] as never;
    const edited = {
      ...first,
      wheel: {
        radius: 0.3,
        centre: { x: 0, y: -0.2, z: 0 },
        brakeTorque: 12,
        deployed: true,
      },
      engines: [
        {
          ...(first.engines[0] ??
            physics.parts.find((p) => p.engines[0])?.engines[0]),
          atmCurve: curve,
          velCurve: [],
          accelerationSpeed: 0.4,
          decelerationSpeed: null,
        },
      ],
    } as never;
    const out = craftParts(parts.parts, [edited, ...rest]);
    if (typeof out === "string") throw new Error(out);
    expect(out[0].wheel).toEqual({
      radius: 0.3,
      centre: [0, -0.2, 0],
      brakeTorque: 12,
      deployed: true,
    });
    expect(out[0].engine?.atmCurve).toEqual([
      { x: 0, y: 0.2, in: 0, out: 1 },
      { x: 1, y: 1, in: 1, out: 0 },
    ]);
    expect(out[0].engine?.velCurve).toBeUndefined();
    expect(out[0].engine?.accelerationSpeed).toBe(0.4);
    expect(out[0].engine?.decelerationSpeed).toBeUndefined();
  });

  it("reads an engine of two modes as the one it is in, with the other only where it changes by itself", () => {
    const { parts, physics } = editorReadings();
    const engine = physics.parts.find((p) => p.engines[0])?.engines[0];
    const [first, ...rest] = physics.parts;
    const read = (engineModes: unknown) => {
      const out = craftParts(parts.parts, [
        {
          ...first,
          engines: [
            { ...engine, maxThrust: 105, flameoutFlow: 0.07 },
            { ...engine, maxThrust: 180, flameoutFlow: null },
          ],
          engineModes,
        } as never,
        ...rest,
      ]);
      if (typeof out === "string") throw new Error(out);
      return out[0];
    };
    const jet = read({ selected: 0, other: 1, switchesItself: true });
    expect(jet.engine).toMatchObject({ maxThrust: 105, flameoutFlow: 0.07 });
    expect(jet.otherMode?.maxThrust).toBe(180);
    expect(jet.otherMode?.flameoutFlow).toBeUndefined();
    const rocket = read({ selected: 1, other: 0, switchesItself: true });
    expect(rocket.engine?.maxThrust).toBe(180);
    expect(rocket.otherMode?.maxThrust).toBe(105);
    const byHand = read({ selected: 1, other: 0, switchesItself: false });
    expect(byHand.engine?.maxThrust).toBe(180);
    expect("otherMode" in byHand).toBe(false);
    for (const untold of [null, undefined]) {
      expect(read(untold).engine?.maxThrust).toBe(105);
      expect("otherMode" in read(untold)).toBe(false);
    }
  });

  it("carries a part's crash tolerance, and none for a part the game gave none", () => {
    const { parts, physics } = editorReadings();
    const [first, second, ...rest] = physics.parts;
    const out = craftParts(parts.parts, [
      { ...first, crashTolerance: 45 },
      { ...second, crashTolerance: null },
      ...rest,
    ] as never);
    if (typeof out === "string") throw new Error(out);
    expect(out[0].crashTolerance).toBe(45);
    expect(out[1].crashTolerance).toBeUndefined();
    expect("crashTolerance" in out[1]).toBe(false);
  });

  it("carries what shields a part and a fairing's panels, and nothing for a part the game said nothing of", () => {
    const { parts, physics } = editorReadings();
    const [first, second, third, ...rest] = physics.parts;
    const out = craftParts(parts.parts, [
      {
        ...first,
        shieldedBy: [second.id],
        fairingPanels: null,
      },
      {
        ...second,
        shieldedBy: [],
        fairingPanels: { mass: 0.51, jettisonedByStage: true },
      },
      { ...third, shieldedBy: null, fairingPanels: null },
      ...rest,
    ] as never);
    if (typeof out === "string") throw new Error(out);
    expect(out[0].shieldedBy).toEqual([second.id]);
    expect(out[0].fairingPanels).toBeUndefined();
    expect(out[1].shieldedBy).toEqual([]);
    expect(out[1].fairingPanels).toEqual({
      mass: 0.51,
      jettisonedByStage: true,
    });
    expect(out[2].shieldedBy).toBeUndefined();
  });

  it("carries an engine's shroud with its bare drag, and nothing for a part the game gave none", () => {
    const { parts, physics } = editorReadings();
    const [first, second, third, ...rest] = physics.parts;
    const bareDragCube = second.dragCube;
    const out = craftParts(parts.parts, [
      {
        ...first,
        shroud: {
          bareDragCube,
          belowPartId: second.id,
          jettisonedByStage: true,
        },
      },
      {
        ...second,
        shroud: { bareDragCube, belowPartId: null, jettisonedByStage: false },
      },
      { ...third, shroud: null },
      ...rest,
    ] as never);
    if (typeof out === "string") throw new Error(out);
    expect(out[0].shroud).toEqual({
      bareDragCube: out[1].dragCube,
      belowPartId: second.id,
      jettisonedByStage: true,
    });
    expect(out[1].shroud).toEqual({
      bareDragCube: out[1].dragCube,
      jettisonedByStage: false,
    });
    expect("shroud" in out[2]).toBe(false);
  });

  it("carries how a parachute's canopy opens, and nothing where the game gave no times", () => {
    const { parts, physics } = editorReadings();
    const [first, second, ...rest] = physics.parts;
    const canopy = {
      minAirPressureToOpen: 0.04,
      deployAltitude: 1000,
      semiDeployed: first.dragCube,
      deployed: first.dragCube,
    };
    const out = craftParts(parts.parts, [
      {
        ...first,
        parachute: {
          ...canopy,
          opening: { semiDeploySeconds: 1.97, deploySeconds: 8.47, curve: 2.5 },
        },
      },
      { ...second, parachute: { ...canopy, opening: null } },
      ...rest,
    ] as never);
    if (typeof out === "string") throw new Error(out);
    expect(out[0].parachute?.opening).toEqual({
      semiSeconds: 1.97,
      fullSeconds: 8.47,
      curve: 2.5,
    });
    expect(out[1].parachute).toBeDefined();
    expect(out[1].parachute?.opening).toBeUndefined();
  });

  it("carries the game's figures for when an armed parachute may open, and none where one is missing", () => {
    const { parts, physics } = editorReadings();
    const [first, second, third, ...rest] = physics.parts;
    const canopy = {
      minAirPressureToOpen: 0.04,
      deployAltitude: 1000,
      semiDeployed: first.dragCube,
      deployed: first.dragCube,
      opening: null,
    };
    const safe = {
      chuteMaxTemp: 650,
      safeMult: 0.95,
      machHeatMultBase: 1,
      machHeatMultScalar: 1.75,
      machHeatMultPow: 1.5,
    };
    const out = craftParts(parts.parts, [
      { ...first, parachute: { ...canopy, ...safe, automateSafeDeploy: 2 } },
      { ...second, parachute: { ...canopy, ...safe } },
      { ...third, parachute: { ...canopy, ...safe, safeMult: null } },
      ...rest,
    ] as never);
    if (typeof out === "string") throw new Error(out);
    const figures = {
      maxTemperature: 650,
      safeShare: 0.95,
      machBase: 1,
      machScalar: 1.75,
      machPower: 1.5,
    };
    expect(out[0].parachute?.safeDeploy).toEqual({ ...figures, automatic: 2 });
    expect(out[1].parachute?.safeDeploy).toEqual({ ...figures, automatic: 0 });
    expect(out[2].parachute).toBeDefined();
    expect(out[2].parachute?.safeDeploy).toBeUndefined();
  });

  it("carries a part's heating figures, and none for a part missing any of them", () => {
    const { parts, physics } = editorReadings();
    const [first, second, ...rest] = physics.parts;
    const thermal = {
      thermalMassModifier: 1,
      skinThermalMassModifier: 1,
      skinMassPerArea: 1,
      heatConductivity: 0.12,
      skinInternalConductionMult: 1,
      skinSkinConductionMult: 0.5,
      heatConvectiveConstant: 1,
      emissiveConstant: 0.4,
      absorptiveConstant: 0.25,
      shieldedFromAirstream: false,
      ablator: null,
    };
    const rows: typeof parts.parts = parts.parts.map((row, i) =>
      i < 2
        ? ({
            ...row,
            maxTemp: 2000,
            skinMaxTemp: 2400,
            currentTemp: 300,
            skinTemp: 310,
          } as never)
        : row,
    );
    const edited = [
      { ...first, thermal },
      { ...second, thermal: { ...thermal, emissiveConstant: null } },
      ...rest,
    ] as never;

    const flying = craftParts(rows, edited);
    if (typeof flying === "string") throw new Error(flying);
    expect(flying[0].thermal).toEqual({
      ...thermal,
      ablator: undefined,
      maxTemp: 2000,
      skinMaxTemp: 2400,
      temperature: 300,
      skinTemperature: 310,
    });
    expect(flying[1].thermal).toBeUndefined();

    const editing = craftParts(rows, edited, false);
    if (typeof editing === "string") throw new Error(editing);
    expect(editing[0].thermal?.temperature).toBeUndefined();
    expect(editing[0].thermal?.skinTemperature).toBeUndefined();
  });

  it("predicts nothing while a part has no flight-model figures", () => {
    const { craft, parts, physics, launch, body } = editorReadings();
    expect(
      predictionInput(
        craft,
        parts,
        { ...physics, parts: physics.parts.slice(1) },
        launch,
        body,
        steps,
      ),
    ).toBe("part-missing");
  });
});

describe("the bodies of trackingStation.bodies as the flight model's system", () => {
  it("keeps each body's air: none, its top, or not known", () => {
    const body = (name: string, atmosphere?: unknown) => ({
      name,
      index: 0,
      radius: 1,
      gravParameter: 1,
      ...(atmosphere !== undefined ? { atmosphere } : {}),
    });
    const system = systemOf(
      wrapTopicPayload<SystemBodies>("trackingStation.bodies", {
        bodies: [
          body("Mun", null),
          body("Duna", { depth: 50_000 }),
          body("Eve", { depth: null }),
          body("Dres"),
        ],
      } as never),
      0,
    );
    const air = Object.fromEntries(
      system.bodies.map((b) => [b.name, b.atmosphere]),
    );
    expect(air).toEqual({
      Mun: null,
      Duna: { depth: 50_000 },
      Eve: {},
      Dres: undefined,
    });
  });
});

describe("the system a flight is told about", () => {
  const listed = (orbitGravParameter?: number) =>
    systemOf(
      wrapTopicPayload<SystemBodies>("trackingStation.bodies", {
        bodies: [
          {
            name: "Kerbin",
            index: 1,
            radius: 600_000,
            gravParameter: 3.5316e12,
          },
          {
            name: "Mun",
            index: 2,
            parentIndex: 1,
            radius: 200_000,
            gravParameter: 6.5e10,
            orbit: {
              sma: 12_000_000,
              ecc: 0,
              inc: 0,
              lan: 0,
              argPe: 0,
              meanAnomalyAtEpoch: 1.7,
              epoch: 0,
              ...(orbitGravParameter === undefined
                ? {}
                : { orbitGravParameter }),
            },
          },
        ],
      } as never),
      0,
    ).bodies.find((b) => b.name === "Mun")?.orbit;

  it("carries a body orbit's own gravitational parameter", () => {
    expect(listed(3.597e12)?.mu).toBe(3.597e12);
  });

  it("gives an orbit that states none no parameter of its own", () => {
    expect(listed()).not.toHaveProperty("mu");
  });
});
