import type { PorkchopGrid } from "@ksp-gonogo/core";
import type { CelestialBody } from "@ksp-gonogo/sitrep-client";
import { useEffect, useMemo, useState } from "react";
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
 *
 * Grids are solved one to a task, in order, so the ones not yet reached read
 * `pending`.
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
  // A new cache for new inputs; each grid in it is solved once.
  // biome-ignore lint/correctness/useExhaustiveDependencies: the inputs are what empty it.
  const solved = useMemo(
    () => new Map<number, PorkchopGrid | null>(),
    [asked, origin, dest, bodies, answer],
  );
  const [step, setStep] = useState({ solved, upTo: 1 });
  const upTo = step.solved === solved ? step.upTo : 1;
  const behind = answer.status === "ready" && upTo < asked.length;
  useEffect(() => {
    if (!behind) return;
    const timer = setTimeout(() => setStep({ solved, upTo: upTo + 1 }), 0);
    return () => clearTimeout(timer);
  }, [behind, solved, upTo]);

  return useMemo(
    () =>
      asked.map((w, index): PorkchopResult => {
        if (answer.status !== "ready") {
          return answer.status === "refused"
            ? { grid: null, status: "refused", why: answer.why }
            : { grid: null, status: answer.status };
        }
        if (index >= upTo) {
          return { grid: null, status: "pending" };
        }
        let grid = solved.get(index);
        if (grid === undefined) {
          grid =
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
          solved.set(index, grid);
        }
        return grid
          ? { grid, status: "ready" }
          : { grid: null, status: "idle" };
      }),
    [asked, origin, dest, bodies, answer, solved, upTo],
  );
}
