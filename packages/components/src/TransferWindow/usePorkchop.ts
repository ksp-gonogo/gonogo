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

/** Where one grid sits: `nowUt` bounds its earliest departure, `centerDepUt` centres it. */
export interface PorkchopWindow {
  nowUt: number;
  centerDepUt: number | undefined;
}

/**
 * One porkchop grid per entry of `windows`, in order. The axes come first so
 * body states can be asked of the game, once for all of them; no grid exists
 * until the provider has answered the whole. `idle` without both bodies.
 */
export function usePorkchops({
  origin,
  dest,
  bodies,
  windows,
}: {
  origin: CelestialBody | null | undefined;
  dest: CelestialBody | null | undefined;
  bodies: CelestialBody[];
  windows: readonly PorkchopWindow[];
}): PorkchopResult[] {
  // The callers build a fresh array each frame; the grids move only when its numbers do.
  const key = windows.map((w) => `${w.nowUt}:${w.centerDepUt}`).join();
  // biome-ignore lint/correctness/useExhaustiveDependencies: `key` stands for `windows`.
  const asked = useMemo(
    () =>
      windows.map((w) => ({
        ...w,
        axes:
          origin && dest ? porkchopAxes({ origin, dest, bodies, ...w }) : null,
      })),
    [key, origin, dest, bodies],
  );
  const axes = useMemo(() => {
    const all = asked.flatMap((w) => (w.axes ? [w.axes] : []));
    return all.length === 0
      ? null
      : {
          muParent: all[0].muParent,
          departureUts: all.flatMap((a) => a.departureUts),
          arrivalUts: all.flatMap((a) => a.arrivalUts),
        };
  }, [asked]);
  const answer = useBodyStatePropagators(
    origin ?? null,
    dest ?? null,
    bodies,
    axes,
  );
  return useMemo(
    () =>
      asked.map((w): PorkchopResult => {
        if (answer.status !== "ready") {
          return answer.status === "refused"
            ? { grid: null, status: "refused", why: answer.why }
            : { grid: null, status: answer.status };
        }
        const grid =
          w.axes && origin && dest
            ? buildTransferPorkchop({
                origin,
                dest,
                bodies,
                nowUt: w.nowUt,
                centerDepUt: w.centerDepUt,
                propagateOrigin: answer.propagateOrigin,
                propagateDest: answer.propagateDest,
              })
            : null;
        return grid
          ? { grid, status: "ready" }
          : { grid: null, status: "idle" };
      }),
    [asked, origin, dest, bodies, answer],
  );
}
