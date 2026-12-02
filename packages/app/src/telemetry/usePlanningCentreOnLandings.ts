import {
  LANDING_FIELD,
  landingField,
  middleLanding,
} from "@ksp-gonogo/components";
import { setPlanningCentre, usePlanningRun } from "@ksp-gonogo/core";
import {
  type FramedRun,
  flownDrawnRuns,
  RUNS_PER_BATCH,
} from "@ksp-gonogo/prediction";
import { useEffect, useRef } from "react";

/** Whether a run ends on the ground of the body it started from. A run that comes down on another body comes down off this map. */
function comesDown(run: FramedRun): boolean {
  return run.outcome.kind === "impact" && run.outcome.body === undefined;
}

/**
 * Keeps planning mode's tiles on the run that comes down where most of the
 * prediction's runs do, looked at again as each batch of runs arrives, however
 * the runs of a prediction still forming are handed over. A run
 * already chosen is kept until another comes down on clearly stronger ground,
 * so the tiles do not change run with every batch. A prediction whose main
 * run does not come down on this body (it stays in orbit, or leaves) is left
 * on its main run, as is one none of whose runs comes down.
 */
export function usePlanningCentreOnLandings(): void {
  const planning = usePlanningRun();
  const prediction =
    planning.status === "ready" ? planning.prediction : undefined;
  const kept = useRef<FramedRun | undefined>(undefined);
  /* The batches that were in when the landings were last looked at. */
  const looked = useRef(0);
  useEffect(() => {
    if (!prediction) return;
    const main = prediction.runs[prediction.centre];
    if (!main || !comesDown(main)) {
      kept.current = undefined;
      setPlanningCentre(main?.run ?? 0);
      return;
    }
    const drawn = flownDrawnRuns(prediction.runs);
    const batches = Math.floor(drawn.length / RUNS_PER_BATCH);
    const forming = prediction.runs.length < prediction.planned;
    if (forming && (batches === 0 || batches === looked.current)) return;
    looked.current = batches;
    const runs = drawn.map((run) => {
      const last = run.track[run.track.length - 1];
      return {
        weight: run.weight,
        landed: comesDown(run),
        // The choice is by where each run ends, so its last place is all of its path that is needed.
        path: last ? [{ ut: 0, lat: last.latitude, lon: last.longitude }] : [],
      };
    });
    const landings = landingField(runs, LANDING_FIELD);
    if (!landings) return;
    // A run of an earlier prediction is not among these, so nothing is kept from it.
    const held = kept.current ? drawn.indexOf(kept.current) : -1;
    const chosen =
      drawn[middleLanding(runs, landings.field, held < 0 ? undefined : held)];
    if (!chosen) return;
    kept.current = chosen;
    setPlanningCentre(chosen.run);
  }, [prediction]);
}
