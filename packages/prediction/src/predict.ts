import { stockAero } from "./aero/stock";
import { planPilot } from "./pilot/planPilot";
import type { AeroModel, Pilot } from "./providers";
import { simulate } from "./simulate";
import type {
  ModelGap,
  Prediction,
  PredictionInput,
  PredictionRun,
  StepFeasibility,
} from "./types";

/**
 * The multiples of the aero model's forces the runs of a prediction fly at,
 * centred on the model's own. The middle run is the centre.
 */
export const AERO_SPREAD = [
  0.86, 0.895, 0.93, 0.965, 1, 1.035, 1.07, 1.105, 1.14,
] as const;

export interface PredictOptions {
  /** Aero models beyond the stock one, each for the `aerodynamics` id it registers under. */
  aeroModels?: readonly AeroModel[];
  /** Who flies the craft. Absent flies the plan's steps with core's own pilot. */
  pilot?: Pilot;
  /** Called as each run finishes, with how many are done of how many. */
  onProgress?: (done: number, of: number) => void;
  /** Checked between runs: a prediction that is no longer wanted stops and answers `undefined`. */
  cancelled?: () => boolean;
}

/**
 * Predicts the craft's flight through the plan: one run per entry of
 * {@link AERO_SPREAD}, each from the pad with a fresh pilot.
 *
 * The craft's `aerodynamics` picks the aero model. When no model is
 * registered for it, the stock model flies the runs and the prediction lists
 * the gap `"aerodynamics-differ"`.
 */
export async function predict(
  input: PredictionInput,
  options: PredictOptions = {},
): Promise<Prediction | undefined> {
  const models = [stockAero, ...(options.aeroModels ?? [])];
  const aero =
    models.find((m) => m.id === input.craft.aerodynamics) ?? stockAero;
  const pilot = options.pilot ?? planPilot(input.body);

  const runs: PredictionRun[] = [];
  for (const aeroScale of AERO_SPREAD) {
    if (options.cancelled?.()) return undefined;
    runs.push(await simulate(input, { aero, pilot, aeroScale }));
    options.onProgress?.(runs.length, AERO_SPREAD.length);
  }

  const feasibility: StepFeasibility[] = [];
  for (const step of input.plan.steps) {
    const judged = runs.filter((r) =>
      r.steps.some((s) => s.stepId === step.id && s.covered),
    );
    if (judged.length === 0) continue;
    feasibility.push({
      stepId: step.id,
      of: judged.length,
      met: judged.filter((r) =>
        r.steps.some((s) => s.stepId === step.id && s.reachedAt !== undefined),
      ).length,
    });
  }

  const gaps: ModelGap[] = [];
  if (aero.id !== input.craft.aerodynamics) gaps.push("aerodynamics-differ");
  if (input.craft.parts.some((p) => p.liftingSurface?.controlRange))
    gaps.push("control-surfaces");
  if (input.craft.parts.some((p) => p.parachute)) gaps.push("parachute-safety");
  if (input.plan.steps.some((s) => (s.intents?.length ?? 0) > 0))
    gaps.push("action-groups");

  return {
    runs,
    centre: AERO_SPREAD.indexOf(1),
    aeroModel: aero.id,
    pilot: pilot.id,
    feasibility,
    gaps,
  };
}
