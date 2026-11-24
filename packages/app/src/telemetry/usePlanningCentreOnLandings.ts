import {
  LANDING_FIELD,
  landingField,
  middleLanding,
} from "@ksp-gonogo/components";
import { setPlanningCentre, usePlanningRun } from "@ksp-gonogo/core";
import { flownDrawnRuns, type PredictionRun } from "@ksp-gonogo/prediction";
import { useEffect, useRef } from "react";

/**
 * Keeps planning mode's tiles on the run that comes down where most of the
 * prediction's runs do, looked at again as each batch of runs arrives. A run
 * already chosen is kept until another comes down on clearly stronger ground,
 * so the tiles do not change run with every batch. A prediction none of whose
 * runs comes down is left on its main run.
 */
export function usePlanningCentreOnLandings(): void {
  const planning = usePlanningRun();
  const prediction =
    planning.status === "ready" ? planning.prediction : undefined;
  const kept = useRef<PredictionRun | undefined>(undefined);
  useEffect(() => {
    if (!prediction) return;
    const drawn = flownDrawnRuns(prediction.runs);
    const runs = drawn.map((run) => {
      const last = run.track[run.track.length - 1];
      return {
        weight: run.weight,
        // A run that comes down on another body comes down off this map.
        landed: run.outcome.kind === "impact" && run.outcome.body === undefined,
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
