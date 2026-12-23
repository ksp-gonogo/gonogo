import { describe, expect, it } from "vitest";
import type { AirFlow } from "../providers";
import type { CraftPart, PartLiftingSurface } from "../types";
import { stockAero } from "./stock";
import { LIFT_DRAG_MULTIPLIER } from "./stockPhysics";

/*
 * The stock airbrake: no drag cube, a lifting surface on the game's SpeedBrake
 * curves, which give no lift, and a flap that turns the face the air meets.
 */
const COEFFICIENT = 0.38;

const airbrake = (deployed: boolean): PartLiftingSurface => ({
  liftCoefficient: COEFFICIENT,
  normal: [0, 0, 1],
  internalDrag: true,
  curve: "SpeedBrake",
  controlRange: 70,
  controlArea: 1,
  ignorePitch: true,
  airbrake: {
    retractedNormal: [0, 0, 1],
    deployedNormal: [0, Math.SQRT1_2, Math.SQRT1_2],
    deployed,
  },
});

const craft = (surface: PartLiftingSurface): CraftPart => ({
  id: "airbrake1",
  parentId: null,
  name: "airbrake1",
  title: "A.I.R.B.R.A.K.E.S",
  position: [0, 0, 0],
  rotation: [0, 0, 0, 1],
  dryMass: 0.05,
  size: [0.6, 1.2, 0.1],
  centreOfMassOffset: [0, 0, 0],
  stage: -1,
  resources: [],
  angularDrag: 0,
  stackAttachments: [],
  liftingSurface: surface,
});

/** 100 m/s at Mach 0.15, nose along the airflow: 5000 Pa of dynamic pressure. */
const flow: AirFlow = {
  velocity: [0, 100, 0],
  angularVelocity: [0, 0, 0],
  centreOfMass: [0, 0, 0],
  density: 1,
  pressure: 90,
  mach: 0.15,
  partMass: [0.05],
};

const force = (surface: PartLiftingSurface, air: AirFlow = flow) => {
  const loads = stockAero.configure([{ part: craft(surface) }]).loads(air);
  if (!loads) throw new Error("no loads");
  return loads.force;
};

/** The drag in kN the game's SpeedBrake curves give at a drag coefficient read off them. */
const drag = (coefficient: number) =>
  coefficient * 0.125 * COEFFICIENT * 5000 * LIFT_DRAG_MULTIPLIER;

describe("an airbrake", () => {
  it("drags lightly along the airflow while retracted", () => {
    const [x, y, z] = force(airbrake(false));
    expect([x, z]).toEqual([0, 0]);
    expect(y).toBeCloseTo(-drag(0.01), 9);
  });

  it("drags on its opened flap while deployed", () => {
    const [x, y, z] = force(airbrake(true));
    expect([x, z]).toEqual([0, 0]);
    expect(y).toBeCloseTo(-drag(1.7), 6);
  });

  it("has no lift when the air meets it at an angle", () => {
    const air: AirFlow = { ...flow, velocity: [0, 80, 60] };
    for (const deployed of [false, true]) {
      const [x, y, z] = force(airbrake(deployed), air);
      expect(x).toBeCloseTo(0, 9);
      expect(z / y).toBeCloseTo(60 / 80, 9);
    }
  });
});
