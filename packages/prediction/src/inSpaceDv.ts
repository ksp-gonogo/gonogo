import { breathesAir, LiveCraft } from "./liveCraft";
import type { PredictionCraft } from "./types";

/** True when an engine of `craft` changes mode by itself and breathes air in one of them. */
export const changesModeForSpace = (craft: PredictionCraft): boolean =>
  craft.parts.some(
    (p) => p.otherMode && (breathesAir(p.engine) || breathesAir(p.otherMode)),
  );

/** The vacuum Δv, in m/s, of each stage `live` has still to burn, with every engine in the mode it has in space. */
export function stageDvInSpace(live: LiveCraft): Map<number, number> {
  /* No engine named as breathing, so every jet counts in its other mode, or for nothing with no other */
  const stages = new Map<number, number>();
  for (const row of live.remainingDv(0, false, new Set()))
    stages.set(row.stage, (stages.get(row.stage) ?? 0) + row.dvVac);
  return stages;
}

/**
 * The vacuum Δv, in m/s, of each stage still to burn on a craft on `stage`,
 * with each engine that changes mode by itself counted in the mode it has in
 * space. `undefined` for a craft with no such engine breathing air now, whose
 * vacuum Δv the game states as it stands.
 */
export function inSpaceStageDv(
  craft: PredictionCraft,
  stage: number,
): ReadonlyMap<number, number> | undefined {
  if (!craft.parts.some((p) => p.otherMode && breathesAir(p.engine)))
    return undefined;
  const live = new LiveCraft(craft);
  live.resumeAt(stage);
  return stageDvInSpace(live);
}

/** The sum of {@link inSpaceStageDv}, `undefined` where that is. */
export function inSpaceDv(
  craft: PredictionCraft,
  stage: number,
): number | undefined {
  const stages = inSpaceStageDv(craft, stage);
  return stages && [...stages.values()].reduce((sum, dv) => sum + dv, 0);
}
