import type { CurveKey } from "../curve";
import type { PartEngine, PredictionCraft } from "../types";

const curve = (...keys: [number, number, number, number][]): CurveKey[] =>
  keys.map(([x, y, tangentIn, out]) => ({ x, y, in: tangentIn, out }));

const nozzle = {
  thrustLimiter: 1,
  throttleLocked: false,
  gimbalRange: 3,
  thrustPosition: [0, -1, 0],
  thrustDirection: [0, 1, 0],
  flameoutFlow: 0.07,
} as const;

/** The game's `RAPIER` breathing air, with the figures and curves of its part file. */
export const RAPIER_JET: PartEngine = {
  ...nozzle,
  maxThrust: 105,
  isp: curve([0, 3200, 0, 0]),
  propellants: [
    { name: "IntakeAir", ratio: 6 },
    { name: "LiquidFuel", ratio: 1 },
  ],
  atmCurve: curve(
    [0, 0, 0, 0],
    [0.018, 0.09, 7.914787, 7.914787],
    [0.08, 0.3, 1.051923, 1.051923],
    [0.35, 0.5, 0.3927226, 0.3927226],
    [1, 1, 1.055097, 0],
  ),
  velCurve: curve(
    [0, 1, 0, 0.08333334],
    [0.2, 0.98, 0.42074, 0.42074],
    [0.7, 1.8, 2.290406, 2.290406],
    [1.4, 4, 3.887193, 3.887193],
    [3.75, 8.5, 0, 0],
    [4.5, 7.3, -2.831749, -2.831749],
    [5.5, 3, -5.260566, -5.260566],
    [6, 0, -0.02420209, 0],
  ),
  accelerationSpeed: 0.2,
  decelerationSpeed: 0.35,
};

/** The same engine burning its own oxidizer. */
export const RAPIER_ROCKET: PartEngine = {
  ...nozzle,
  maxThrust: 180,
  isp: curve([0, 305, 0, 0], [1, 275, -17.21425, -17.21425], [9, 0.001, 0, 0]),
  propellants: [
    { name: "LiquidFuel", ratio: 0.9 },
    { name: "Oxidizer", ratio: 1.1 },
  ],
};

/** `craft` with a `RAPIER` in place of each of its engines, starting as a jet. `switches` is false for one only the player changes. */
export function withRapier(
  craft: PredictionCraft,
  switches = true,
): PredictionCraft {
  return {
    ...craft,
    parts: craft.parts.map((p) =>
      p.engine
        ? {
            ...p,
            engine: RAPIER_JET,
            ...(switches ? { otherMode: RAPIER_ROCKET } : {}),
          }
        : p,
    ),
  };
}
