/**
 * Porkchop grid builder: the departure×arrival Δv surface a Transfer Window
 * widget renders as a heatmap. Pure and deterministic:
 * for each (departure UT, arrival UT) cell it solves Lambert's problem for the
 * transfer and records the characteristic Δv.
 *
 * Decoupled from any propagator: the caller injects `propagateOrigin` /
 * `propagateDest`: functions returning a body's parent-relative state
 * (position + velocity) at a UT. The widget wires the streaming Keplerian
 * propagator (`@ksp-gonogo/sitrep-client`'s `solve`); tests inject an analytic
 * one. This keeps core free of a sitrep-client dependency and keeps the builder
 * trivially testable.
 */

import {
  type LambertResult,
  lambertDeltaV,
  lambertExcessSpeeds,
  type StateLike,
  solveLambert,
  solveMidCoursePlaneChange,
  type Vec3Tuple,
} from "@ksp-gonogo/prediction";
import { PerfBudget } from "@ksp-gonogo/sitrep-sdk";

/**
 * Lambert solves per second across every porkchop grid, counted as one per cell
 * though a cell may be solved a second time with a mid-course plane change.
 *
 * A porkchop is the most expensive client-side computation in the app: a 32x32 grid is
 * 1,024 Lambert solves and measures at ~7ms on a dev machine. That fits inside a frame,
 * which is exactly why this needs a budget rather than a test. A correctness bug fails
 * loudly; a grid rebuilt every frame just burns 42% of a core for an answer that does
 * not change, and nothing notices for a month.
 *
 * Threshold is eight full grids per second. Opening the Transfer Window solves one
 * grid per destination and one per later window, each once, so this leaves room
 * for that and for real interaction (changing destination) while staying 7x under
 * the 60Hz rebuild it was written to catch. Sized against the grid, not the frame,
 * so it stays meaningful if the sample count changes.
 */
export const PORKCHOP_SOLVE_BUDGET = new PerfBudget({
  name: "Porkchop Lambert solves/sec",
  threshold: 8 * 32 * 32,
  windowMs: 1000,
  unit: "solves",
});

/** A body's parent-relative state at an instant. Structurally matches sitrep-client's `StateVector`. */
export interface PorkchopCell {
  depUt: number;
  arrUt: number;
  tofSec: number;
  /** Characteristic transfer Δv (m/s), or null for a skipped/degenerate cell. */
  deltaV: number | null;
  /** The part of `deltaV` burned on the way to change plane (m/s), on a cell costed that way. */
  midCourseDeltaV?: number;
}

/** A mid-course plane change costs a cell only where it saves at least this (m/s), a change the plot can show. */
const MID_COURSE_SAVING = 100;

export interface PorkchopBest {
  depUt: number;
  arrUt: number;
  tofSec: number;
  deltaV: number;
  /** Excess speed leaving the origin body (m/s), what the ejection burn is costed from. */
  departureVInf: number;
  /** Excess speed arriving at the destination (m/s), what the capture burn is costed from. */
  arrivalVInf: number;
  /** Cell indices (departure row, arrival column). */
  i: number;
  j: number;
  /** The Lambert solution for the best cell (for maneuver-node handoff). */
  solution: LambertResult;
}

export interface PorkchopGrid {
  /** `cells[i][j]` for departure `i`, arrival `j`. */
  cells: PorkchopCell[][];
  departureUts: number[];
  arrivalUts: number[];
  best: PorkchopBest | null;
  minDeltaV: number | null;
  maxDeltaV: number | null;
}

export interface PorkchopInput {
  muParent: number;
  propagateOrigin: (ut: number) => StateLike;
  propagateDest: (ut: number) => StateLike;
  departureUts: number[];
  arrivalUts: number[];
  /** Transfer direction; prograde by default. */
  prograde?: boolean;
  /**
   * Force the ≤180° short-way arc for every cell. A planner porkchop sets this
   * so the whole grid is one coherent lobe of sensible transfers (no divergent
   * Type-II long-way region punching holes through the plot). Default false.
   */
  shortWay?: boolean;
  /**
   * Minimum time of flight (s) to attempt a Lambert solve, skips near-zero
   * and (optionally) near-degenerate transfers. Defaults to 0 (only arr>dep is
   * required).
   */
  minTofSec?: number;
}

/**
 * Build the porkchop Δv grid. Each cell is the ballistic transfer, two burns at
 * its ends, except where a mid-course plane change is cheaper (see
 * `solveMidCoursePlaneChange`). `best` is always a ballistic transfer, since its
 * solution is what a departure burn is planned from, and no cell is costed below
 * it. Cells with `arrUt <= depUt` (or below
 * `minTofSec`), or where Lambert fails to converge, get `deltaV: null` and are
 * skipped in the min/max/best reduction.
 */
export function buildPorkchop(input: PorkchopInput): PorkchopGrid {
  const {
    muParent,
    propagateOrigin,
    propagateDest,
    departureUts,
    arrivalUts,
    prograde = true,
    shortWay = false,
    minTofSec = 0,
  } = input;

  const cells: PorkchopCell[][] = [];
  let best: PorkchopBest | null = null;
  let minDeltaV: number | null = null;
  let maxDeltaV: number | null = null;

  // Cache per-UT states so each grid line is propagated once, not per cell.
  const originCache = new Map<number, StateLike>();
  const destCache = new Map<number, StateLike>();
  const origin = (ut: number): StateLike => {
    let s = originCache.get(ut);
    if (!s) {
      s = propagateOrigin(ut);
      originCache.set(ut, s);
    }
    return s;
  };
  const dest = (ut: number): StateLike => {
    let s = destCache.get(ut);
    if (!s) {
      s = propagateDest(ut);
      destCache.set(ut, s);
    }
    return s;
  };

  // Recorded per GRID rather than per cell: one `Date.now()` and one array push for a
  // 1,024-solve build, instead of 1,024 of each. The budget is about how often the grid
  // is rebuilt, and the cell count is known up front.
  PORKCHOP_SOLVE_BUDGET.record(departureUts.length * arrivalUts.length);

  for (let i = 0; i < departureUts.length; i++) {
    const depUt = departureUts[i];
    const row: PorkchopCell[] = [];
    for (let j = 0; j < arrivalUts.length; j++) {
      const arrUt = arrivalUts[j];
      const tofSec = arrUt - depUt;
      if (tofSec <= 0 || tofSec < minTofSec) {
        row.push({ depUt, arrUt, tofSec, deltaV: null });
        continue;
      }
      const depState = origin(depUt);
      const arrState = dest(arrUt);
      const sol = solveLambert(
        depState.position,
        arrState.position,
        tofSec,
        muParent,
        prograde,
        shortWay,
      );
      if (!sol) {
        row.push({ depUt, arrUt, tofSec, deltaV: null });
        continue;
      }
      const deltaV = lambertDeltaV(sol, depState.velocity, arrState.velocity);
      if (!Number.isFinite(deltaV)) {
        row.push({ depUt, arrUt, tofSec, deltaV: null });
        continue;
      }
      row.push({ depUt, arrUt, tofSec, deltaV });
      if (minDeltaV === null || deltaV < minDeltaV) minDeltaV = deltaV;
      if (maxDeltaV === null || deltaV > maxDeltaV) maxDeltaV = deltaV;
      if (!best || deltaV < best.deltaV) {
        const excess = lambertExcessSpeeds(
          sol,
          depState.velocity,
          arrState.velocity,
        );
        best = {
          depUt,
          arrUt,
          tofSec,
          deltaV,
          departureVInf: excess.departure,
          arrivalVInf: excess.arrival,
          i,
          j,
          solution: sol,
        };
      }
    }
    cells.push(row);
  }

  if (best && prograde && !shortWay) {
    const floor = best.deltaV;
    maxDeltaV = floor;
    for (const cell of cells.flat()) {
      const ballistic = cell.deltaV;
      if (ballistic === null) continue;
      if (ballistic >= floor + MID_COURSE_SAVING) {
        const depState = origin(cell.depUt);
        const arrState = dest(cell.arrUt);
        const sol = solveMidCoursePlaneChange(
          depState.position,
          depState.velocity,
          arrState.position,
          cell.tofSec,
          muParent,
        );
        if (sol) {
          const flown =
            lambertDeltaV(sol, depState.velocity, arrState.velocity) +
            sol.midCourseDeltaV;
          if (flown >= floor && flown <= ballistic - MID_COURSE_SAVING) {
            cell.deltaV = flown;
            cell.midCourseDeltaV = sol.midCourseDeltaV;
          }
        }
      }
      maxDeltaV = Math.max(maxDeltaV, cell.deltaV ?? ballistic);
    }
  }

  return {
    cells,
    departureUts,
    arrivalUts,
    best,
    minDeltaV,
    maxDeltaV,
  };
}
