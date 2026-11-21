import type { PredictionInput } from "../types";
import { recordedCraft } from "./fixtures";
import { planeCraft } from "./planeCraft";

/**
 * {@link planeCraft} on the Space Center's runway. `runway` is the metres of
 * runway ahead.
 */
export function plane(
  mainAt = -0.9,
  jetHeight = 0.5,
  runway = 2_500,
): PredictionInput {
  const base = recordedCraft();
  return {
    ...base,
    craft: planeCraft(mainAt, jetHeight),
    launch: {
      latitude: -0.0486,
      longitude: -74.7248,
      altitude: 70 + 1,
      runway: { heading: 90, length: runway },
    },
    plan: {
      steps: [{ id: "takeoff", kind: "take-off", inputs: {} }],
    },
  };
}
