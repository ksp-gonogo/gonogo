import { useFrameSelect } from "@ksp-gonogo/sitrep-client";
import { type LiveRun, liveRunForReading } from "@ksp-gonogo/sitrep-sdk/spine";

/** The game time the live run has the craft reaching the ground, in seconds, or `undefined` with no run or one that does not come down. */
export function runImpactUt(run: LiveRun | undefined): number | undefined {
  if (!run || run.notKnown !== undefined) return undefined;
  return run.outcome?.kind === "impact" ? run.outcome.ut : undefined;
}

/** The game time the live run has the craft reaching the ground, read again on every frame, which keeps the run flown. */
export function useRunImpactUt(): number | undefined {
  return useFrameSelect(() => runImpactUt(liveRunForReading()));
}
