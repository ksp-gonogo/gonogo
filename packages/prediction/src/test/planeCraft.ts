import type { CraftPart, PredictionCraft } from "../types";

const NOSE_FORWARD: CraftPart["rotation"] = [Math.SQRT1_2, 0, 0, Math.SQRT1_2];
const LEVEL: CraftPart["rotation"] = [0, 0, 0, 1];

const part = (
  id: string,
  at: [number, number, number],
  extra: Partial<CraftPart> = {},
): CraftPart => ({
  id,
  parentId: id === "fuselage" ? null : "fuselage",
  name: id,
  title: id,
  position: at,
  rotation: LEVEL,
  dryMass: 0.1,
  size: [0.5, 0.5, 0.5],
  stage: -1,
  resources: [],
  angularDrag: 0,
  stackAttachments: [],
  ...extra,
});

const cube = {
  area: [1, 1, 1, 1, 1, 1] as const,
  drag: [0.3, 0.3, 0.3, 0.3, 0.3, 0.3] as const,
  depth: [1, 1, 1, 1, 1, 1] as const,
};

const wheel = (id: string, at: [number, number, number]) =>
  part(id, at, {
    dryMass: 0.1,
    size: [0.3, 0.6, 0.6],
    dragCube: cube,
    wheel: { radius: 0.3, centre: [0, 0, 0], deployed: true },
  });

const wing = (id: string, at: [number, number, number]) =>
  part(id, at, {
    dryMass: 0.3,
    size: [2, 0.1, 1.5],
    liftingSurface: {
      liftCoefficient: 3,
      normal: [0, 1, 0],
      internalDrag: true,
    },
  });

/**
 * A small jet plane, nose along +Z with its up on +Y: a fuselage with a tank,
 * two wings, an elevator, a jet at the tail and a nose wheel and two main
 * wheels. `mainAt` is the main wheels' place along the craft and `jetHeight`
 * the jet's height on the fuselage.
 */
export function planeCraft(mainAt = -0.9, jetHeight = 0.5): PredictionCraft {
  return {
    name: "Test plane",
    rootPartId: "fuselage",
    aerodynamics: "stock",
    parts: [
      part("fuselage", [0, 0, 0], {
        rotation: NOSE_FORWARD,
        dryMass: 1,
        size: [1.25, 5, 1.25],
        dragCube: cube,
        resources: [
          { name: "LiquidFuel", amount: 400, maxAmount: 400, density: 0.005 },
        ],
      }),
      wing("wing-left", [-1.5, 0, -0.3]),
      wing("wing-right", [1.5, 0, -0.3]),
      part("elevator", [0, 0, -3.2], {
        dryMass: 0.1,
        size: [1.5, 0.1, 0.8],
        liftingSurface: {
          liftCoefficient: 1.5,
          normal: [0, 1, 0],
          internalDrag: true,
          controlRange: 20,
          controlArea: 1,
        },
      }),
      part("jet", [0, jetHeight, -2.6], {
        stage: 0,
        dryMass: 0.8,
        size: [1, 1.5, 1],
        dragCube: cube,
        engine: {
          maxThrust: 60,
          thrustLimiter: 1,
          throttleLocked: false,
          isp: [
            { x: 0, y: 6400 },
            { x: 1, y: 3200 },
          ],
          propellants: [
            { name: "LiquidFuel", ratio: 1 },
            { name: "IntakeAir", ratio: 15 },
          ],
          gimbalRange: 0,
          thrustPosition: [0, 0, -0.7],
          thrustDirection: [0, 0, 1],
          atmCurve: [
            { x: 0, y: 0 },
            { x: 1, y: 1 },
          ],
          velCurve: [{ x: 0, y: 1 }],
          accelerationSpeed: 1,
          decelerationSpeed: 1,
        },
      }),
      wheel("nose-wheel", [0, -0.6, 2]),
      wheel("main-left", [-1.2, -0.6, mainAt]),
      wheel("main-right", [1.2, -0.6, mainAt]),
    ],
  };
}
