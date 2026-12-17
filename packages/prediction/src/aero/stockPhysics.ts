import { keysFromRows, makeCurve } from "../curve";

/*
 * The game's own aerodynamic constants and curves, as its Physics.cfg ships
 * them. Each curve row is `x y in out`.
 */

export const DRAG_MULTIPLIER = 8;
export const DRAG_CUBE_MULTIPLIER = 0.1;
export const ANGULAR_DRAG_MULTIPLIER = 2;
export const LIFT_MULTIPLIER = 0.036;
export const LIFT_DRAG_MULTIPLIER = 0.015;
export const BODY_LIFT_MULTIPLIER = 18;
/** Atmospheres per kPa, as the game converts dynamic pressure for angular drag. */
export const ATM_PER_KPA = 0.009869232667160128;

const curve = (rows: ReadonlyArray<readonly number[]>) =>
  makeCurve(keysFromRows(rows));

/** Multiplier to a face's drag when it points along the craft's motion, against Mach. */
export const DRAG_TIP = curve([
  [0, 1, 0, 0],
  [0.85, 1.19, 0.6960422, 0.6960422],
  [1.1, 2.83, 0.730473, 0.730473],
  [5, 4, 0, 0],
]);

/** Multiplier to a face's drag when it lies side-on to the craft's motion, against Mach. */
export const DRAG_SURFACE = curve([
  [0, 0.02, 0, 0],
  [0.85, 0.02, 0, 0],
  [0.9, 0.0152439, -0.07942077, -0.07942077],
  [1.1, 0.0025, -0.005279571, -0.001936768],
  [2, 0.002083333, -2.314833e-5, -2.314833e-5],
  [5, 0.003333333, -0.000180556, -0.000180556],
  [25, 0.001428571, -7.14286e-5, 0],
]);

/** Multiplier to a face's drag when it points away from the craft's motion, against Mach. */
export const DRAG_TAIL = curve([
  [0, 1, 0, 0],
  [0.85, 1, 0, 0],
  [1.1, 0.25, -0.02215106, -0.02487721],
  [1.4, 0.22, -0.03391732, -0.03391732],
  [5, 0.15, -0.001198566, -0.001198566],
  [25, 0.14, 0, 0],
]);

/** Multiplier to all cube drag, against Mach. */
export const DRAG_MACH = curve([
  [0, 0.5, 0, 0],
  [0.85, 0.5, 0, 0],
  [1.1, 1.3, 0, -0.008100224],
  [2, 0.7, -0.1104858, -0.1104858],
  [5, 0.6, 0, 0],
  [10, 0.85, 0.02198264, 0.02198264],
  [14, 0.9, 0.007694946, 0.007694946],
  [25, 0.95, 0, 0],
]);

/** A face's final drag coefficient from its cube coefficient. */
export const DRAG_CD = curve([
  [0.05, 0.0025, 0.15, 0.15],
  [0.4, 0.15, 0.3963967, 0.3963967],
  [0.7, 0.35, 0.9066986, 0.9066986],
  [0.75, 0.45, 3.213604, 3.213604],
  [0.8, 0.66, 3.49833, 3.49833],
  [0.85, 0.8, 2.212924, 2.212924],
  [0.9, 0.89, 1.1, 1.1],
  [1, 1, 1, 1],
]);

/** The power a face's final drag coefficient is raised to, against Mach. */
export const DRAG_CD_POWER = curve([
  [0, 1, 0, 0.00715953],
  [0.85, 1.25, 0.7780356, 0.7780356],
  [1.1, 2.5, 0.2492796, 0.2492796],
  [5, 3, 0, 0],
]);

/** Multiplier to cube drag against air density times airspeed. */
export const DRAG_PSEUDO_REYNOLDS = curve([
  [0, 4, 0, -2975.412],
  [0.0001, 3, -251.1479, -251.1479],
  [0.01, 2, -19.63584, -19.63584],
  [0.1, 1.2, -0.7846036, -0.7846036],
  [1, 1, 0, 0],
  [100, 1, 0, 0],
  [200, 0.82, 0, 0],
  [500, 0.86, 0.0001932119, 0.0001932119],
  [1000, 0.9, 1.54299e-5, 1.54299e-5],
  [10000, 0.95, 0, 0],
]);

/** A wing's lift coefficient against the sine of its angle of attack. */
export const WING_LIFT = curve([
  [0, 0, 0, 1.965926],
  [0.258819, 0.5114774, 1.990092, 1.905806],
  [0.5, 0.9026583, 0.7074468, -0.7074468],
  // biome-ignore lint/suspicious/noApproximativeNumericConstant: the game's own figure, as its file writes it
  [0.7071068, 0.5926583, -2.087948, -1.990095],
  [1, 0, -2.014386, -2.014386],
]);

export const WING_LIFT_MACH = curve([
  [0, 1, 0, 0],
  [0.3, 0.5, -1.671345, -0.8273422],
  [1, 0.125, -0.0005291355, -0.02625772],
  [5, 0.0625, 0, 0],
  [25, 0.05, 0, 0],
]);

/** A wing's drag coefficient against the sine of its angle of attack. */
export const WING_DRAG = curve([
  [0, 0.01, 0, 0],
  [0.3420201, 0.06, 0.1750731, 0.1750731],
  [0.5, 0.24, 2.60928, 2.60928],
  // biome-ignore lint/suspicious/noApproximativeNumericConstant: the game's own figure, as its file writes it
  [0.7071068, 1.7, 3.349777, 3.349777],
  [1, 2.4, 1.387938, 0],
]);

export const WING_DRAG_MACH = curve([
  [0, 0.35, 0, -0.8463008],
  [0.15, 0.125, 0, 0],
  [0.9, 0.275, 0.541598, 0.541598],
  [1.1, 0.75, 0, 0],
  [1.4, 0.4, -0.3626955, -0.3626955],
  [1.6, 0.35, -0.1545923, -0.1545923],
  [2, 0.3, -0.09013031, -0.09013031],
  [5, 0.22, 0, 0],
  [25, 0.3, 0.0006807274, 0],
]);

/** A body's lift coefficient against how squarely a face meets the air. */
export const BODY_LIFT = curve([
  [0, 0, 0, 1.975376],
  [0.309017, 0.5877852, 1.565065, 1.565065],
  [0.5877852, 0.9510565, 0.735902, 0.735902],
  // biome-ignore lint/suspicious/noApproximativeNumericConstant: the game's own figure, as its file writes it
  [0.7071068, 1, 0, 0],
  [0.8910065, 0.809017, -2.70827, -2.70827],
  [1, 0, -11.06124, 0],
]);

/** The share a capsule's base or a heat shield keeps of its lift, at every Mach number. Its lift follows `BODY_LIFT`. */
export const CAPSULE_LIFT_MACH = 0.0625;

export const BODY_LIFT_MACH = curve([
  [0.3, 0.167, 0, 0],
  [0.8, 0.167, 0, -0.3904104],
  [1, 0.125, -0.0005291355, -0.02625772],
  [5, 0.0625, 0, 0],
  [25, 0.05, 0, 0],
]);
