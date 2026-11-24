import type { PorkchopGrid } from "@ksp-gonogo/core";
import type { CelestialBody } from "@ksp-gonogo/sitrep-client";
import { useMemo } from "react";
import { buildTransferPorkchop, porkchopAxes } from "./transferData";
import { useBodyStatePropagators } from "./useBodyStatePropagators";

/**
 * A porkchop grid, or why there is none: `idle` while there is nothing to ask,
 * `pending` until the game's propagation provider has answered, `refused` with
 * its words.
 */
export type PorkchopResult =
  | { grid: PorkchopGrid; status: "ready" }
  | { grid: null; status: "idle" | "pending" }
  | { grid: null; status: "refused"; why: string };

/**
 * One porkchop grid centred on `centerDepUt`. Its axes come first so body
 * states can be asked of the game; there is no grid until the provider has
 * answered the whole of both. `idle` without both bodies, or while `enabled` is
 * false.
 */
export function usePorkchop({
  origin,
  dest,
  bodies,
  nowUt,
  centerDepUt,
  enabled = true,
}: {
  origin: CelestialBody | null | undefined;
  dest: CelestialBody | null | undefined;
  bodies: CelestialBody[];
  nowUt: number;
  centerDepUt: number | undefined;
  enabled?: boolean;
}): PorkchopResult {
  const axes = useMemo(
    () =>
      enabled && origin && dest
        ? porkchopAxes({ origin, dest, bodies, nowUt, centerDepUt })
        : null,
    [enabled, origin, dest, bodies, nowUt, centerDepUt],
  );
  const answer = useBodyStatePropagators(
    origin ?? null,
    dest ?? null,
    bodies,
    axes,
  );
  return useMemo((): PorkchopResult => {
    if (answer.status !== "ready") {
      return answer.status === "refused"
        ? { grid: null, status: "refused", why: answer.why }
        : { grid: null, status: answer.status };
    }
    const grid =
      enabled && origin && dest
        ? buildTransferPorkchop({
            origin,
            dest,
            bodies,
            nowUt,
            centerDepUt,
            propagateOrigin: answer.propagateOrigin,
            propagateDest: answer.propagateDest,
          })
        : null;
    return grid ? { grid, status: "ready" } : { grid: null, status: "idle" };
  }, [enabled, origin, dest, bodies, nowUt, centerDepUt, answer]);
}
