import { useFrameSelect } from "@ksp-gonogo/sitrep-client";
import { type LiveRun, liveRunForReading } from "@ksp-gonogo/sitrep-sdk/spine";
import { useRef } from "react";

/**
 * How long the last landing is kept with no run to give one, in seconds of
 * game time. A run is taken away whenever the craft's parts change and comes
 * back once the next is flown, so a gap of a few seconds says nothing about
 * the landing; one much longer is a craft the prediction no longer follows.
 */
export const RUN_KEPT_SECONDS = 10;

/** The game time the run has the craft reaching the ground, in seconds, `null` where it leaves the craft on an orbit, and `undefined` with no run that says either. */
function runImpactUt(run: LiveRun | undefined): number | null | undefined {
  if (!run || run.notKnown !== undefined) return undefined;
  if (run.outcome?.kind === "orbit") return null;
  return run.outcome?.kind === "impact" ? run.outcome.ut : undefined;
}

/** A landing a run gave, and the game time and craft it was last given for. */
interface Landing {
  ut: number;
  seenAt: number;
  vesselId: string | undefined;
}

/** The landing that stands now, from what the run gives and the one that stood before. */
function standingLanding(
  given: number | null | undefined,
  before: Landing | undefined,
  viewUt: number,
  vesselId: string | undefined,
): Landing | undefined {
  if (given === null) return undefined;
  if (given !== undefined) return { ut: given, seenAt: viewUt, vesselId };
  if (before === undefined || before.vesselId !== vesselId) return undefined;
  return Math.abs(viewUt - before.seenAt) > RUN_KEPT_SECONDS
    ? undefined
    : before;
}

/**
 * The game time the live run has the craft `vesselId` reaching the ground,
 * read again on every frame, which keeps the run flown. While the run is
 * missing it is the last landing one gave, for {@link RUN_KEPT_SECONDS}.
 */
export function useRunImpactUt(
  viewUt: number,
  vesselId: string | undefined,
): number | undefined {
  const given = useFrameSelect(() => runImpactUt(liveRunForReading()));
  const last = useRef<Landing>(undefined);
  last.current = standingLanding(given, last.current, viewUt, vesselId);
  return last.current?.ut;
}
