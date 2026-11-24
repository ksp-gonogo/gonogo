/** The parts of a run that say whether a provider's refusal cut its plan short. */
interface RefusableRun {
  weight: number;
  refused?: string;
  steps?: readonly { covered: boolean; reachedAt?: number }[];
}

/** True for a run a propagation provider refused before it reached the last step it could fly. */
export function refusedBeforeLastStep(run: RefusableRun): boolean {
  if (run.refused === undefined) return false;
  const flyable = (run.steps ?? []).filter((s) => s.covered);
  return flyable.length === 0 || flyable.some((s) => s.reachedAt === undefined);
}

/** The drawn runs that flew the plan, leaving out those a provider refused before its last step. */
export const flownDrawnRuns = <R extends RefusableRun>(
  runs: readonly R[],
): R[] => runs.filter((r) => r.weight > 0 && !refusedBeforeLastStep(r));

/**
 * The runs a count across the prediction is taken over: the drawn runs that
 * flew the plan, or the main run alone when none did. All of them when a
 * provider refused every run.
 */
export function judgedRuns<R extends RefusableRun>(
  runs: readonly R[],
): readonly R[] {
  const drawn = flownDrawnRuns(runs);
  if (drawn.length > 0) return drawn;
  const flown = runs.filter((r) => !refusedBeforeLastStep(r));
  return flown.length > 0 ? flown : runs;
}
