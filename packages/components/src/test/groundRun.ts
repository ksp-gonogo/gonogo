import {
  clearReckoners,
  type LiveRun,
  registerCoreReckoners,
  setLiveRun,
} from "@ksp-gonogo/sitrep-sdk/spine";
import { orbitLiveRun } from "@ksp-gonogo/sitrep-sdk/testing";
import { registerLegacyReckoners } from "./legacyReckoners";

interface GroundRunInputs {
  orbit: Parameters<typeof orbitLiveRun>[0];
  /** The ground under the craft at `ut`, in degrees. */
  placeAt(ut: number): { latitude: number; longitude: number };
  /** How far along its orbit the craft may be from the stated place, in radians. */
  meanAnomalySpread?: number;
}

/**
 * A live run on `orbit` that states the ground under the craft, installed as
 * the run the store reads with the production reckoners over it. Returns the
 * function that takes it away and puts the suite's reckoners back.
 */
export function installGroundRun({
  orbit,
  placeAt,
  meanAnomalySpread,
}: GroundRunInputs): () => void {
  clearReckoners();
  registerCoreReckoners();
  const run: LiveRun = {
    ...orbitLiveRun(orbit),
    figuresAt: placeAt,
    spreadAt: () =>
      meanAnomalySpread === undefined
        ? undefined
        : { meanAnomalyAtEpoch: meanAnomalySpread },
  };
  setLiveRun(run);
  return () => {
    setLiveRun(undefined);
    clearReckoners();
    registerLegacyReckoners();
  };
}
