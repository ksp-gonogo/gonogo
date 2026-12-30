import { breathesAir, LiveCraft } from "./liveCraft";
import type { PredictionCraft } from "./types";

/**
 * The vacuum Δv, in m/s, of a craft on `stage` with each engine that changes
 * mode by itself counted in the mode it has in space. `undefined` for a craft
 * with no such engine breathing air now, whose vacuum Δv the game states as it
 * stands.
 */
export function inSpaceDv(
  craft: PredictionCraft,
  stage: number,
): number | undefined {
  if (!craft.parts.some((p) => p.otherMode && breathesAir(p.engine)))
    return undefined;
  const live = new LiveCraft(craft);
  live.resumeAt(stage);
  /* No engine named as breathing, so every jet counts in its other mode, or for nothing with no other */
  return live
    .remainingDv(0, false, new Set())
    .reduce((sum, row) => sum + row.dvVac, 0);
}
