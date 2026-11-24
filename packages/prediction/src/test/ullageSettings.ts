import type { PredictionUllageSettings } from "@ksp-gonogo/sitrep-sdk";

/** The ullage settings a career install ships for the engine mod, as the Uplink reads them off the game. */
export const SHIPPED_ULLAGE: PredictionUllageSettings = {
  stabilityPower: 0.5,
  naturalDiffusionAccThreshold: 0.005,
  naturalDiffusionRateX: 0.05,
  naturalDiffusionRateY: 0.06,
  translateAxialCoefficientX: 0.3,
  translateAxialCoefficientY: 1.5,
  translateSidewayCoefficientX: 0.05,
  translateSidewayCoefficientY: 0.03,
  rotateYawPitchCoefficientX: 0.018,
  rotateYawPitchCoefficientY: 0.012,
  rotateRollCoefficientX: 0.018,
  rotateRollCoefficientY: 0.024,
};
