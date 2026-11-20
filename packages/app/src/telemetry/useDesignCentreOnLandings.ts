import {
  LANDING_FIELD,
  landingField,
  middleLanding,
} from "@ksp-gonogo/components";
import { setDesignCentre, useDesignRun } from "@ksp-gonogo/core";
import type { PredictionRun } from "@ksp-gonogo/prediction";
import { useEffect, useRef } from "react";

/**
 * Keeps design mode's tiles on the run that comes down where most of the
 * prediction's runs do, looked at again as each batch of runs arrives. A run
 * already chosen is kept until another comes down on clearly stronger ground,
 * so the tiles do not change run with every batch. A prediction none of whose
 * runs comes down is left on its main run.
 */
export function useDesignCentreOnLandings(): void {
  const design = useDesignRun();
  const prediction = design.status === "ready" ? design.prediction : undefined;
  const kept = useRef<PredictionRun | undefined>(undefined);
  useEffect(() => {
    if (!prediction) return;
    const drawn = prediction.runs.filter((run) => run.weight > 0);
    const runs = drawn.map((run) => {
      const last = run.track[run.track.length - 1];
      return {
        weight: run.weight,
        landed: run.outcome.kind === "impact",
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
    setDesignCentre(chosen.run);
  }, [prediction]);
}
