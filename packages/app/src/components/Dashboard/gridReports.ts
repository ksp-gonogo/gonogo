import { logger } from "@ksp-gonogo/logger";
import { useCallback, useEffect, useLayoutEffect, useRef } from "react";
import type { Layout } from "react-grid-layout";

const log = logger.tag("dashboard");

/** The most times in {@link FLIP_WINDOW_MS} the grid may report the layout it reported before last. */
export const FLIP_LIMIT = 3;
export const FLIP_WINDOW_MS = 1000;
/** How long the grid must stop trying to flip before its reports are taken again. */
export const FLIP_QUIET_MS = 1000;

/** A layout's cells and bounds as one string, for comparing two layouts. */
function print(layout: Layout): string {
  return JSON.stringify(
    layout.map(({ i, x, y, w, h, minW, minH, maxW, maxH }) => [
      i,
      x,
      y,
      w,
      h,
      minW,
      minH,
      maxW,
      maxH,
    ]),
  );
}

/**
 * Refuses a layout that keeps returning to the one it just left. A flip is a
 * report equal to the report before last. More than {@link FLIP_LIMIT} of
 * them inside {@link FLIP_WINDOW_MS} holds every report until the flipping
 * has stopped for {@link FLIP_QUIET_MS}, and logs one warning per hold.
 */
export class LayoutFlipGuard {
  private current: string | null = null;
  private previous: string | null = null;
  private flips: number[] = [];
  private heldSince: number | null = null;
  private lastAttempt = 0;

  /** Whether the report `layout` made at `now` (ms) may reach the dashboard. */
  accept(layout: Layout, now: number): boolean {
    const next = print(layout);
    if (this.heldSince !== null) {
      if (now - this.lastAttempt < FLIP_QUIET_MS) {
        this.lastAttempt = now;
        return false;
      }
      this.heldSince = null;
      this.flips = [];
      this.previous = null;
    }
    if (next === this.current) return true;
    if (next === this.previous) {
      this.flips = this.flips.filter((t) => now - t < FLIP_WINDOW_MS);
      this.flips.push(now);
      if (this.flips.length > FLIP_LIMIT) {
        this.heldSince = now;
        this.lastAttempt = now;
        log.warn(
          "the grid kept flipping between two layouts, so its reports are held until it stops",
          { flips: this.flips.length, windowMs: FLIP_WINDOW_MS },
        );
        return false;
      }
    }
    this.previous = this.current;
    this.current = next;
    return true;
  }
}

/**
 * The `onLayoutChange` to hand the grid in place of the dashboard's own, for
 * a grid that is given `given` as its layout.
 */
export function useGridReports(
  given: Layout,
  onLayoutChange: (layout: Layout) => void,
): (layout: Layout) => void {
  /*
   * The grid keeps its own copy of the layout and reports that copy from an
   * effect, one commit after it changes. A report made in the commit that
   * also hands the grid a different layout describes the layout being
   * replaced. Passed on, it overwrites the new layout while the grid takes the
   * new layout in, and from then on the two copies swap on every commit. The
   * grid reports again once it has taken the new layout in, so the stale
   * report is dropped.
   */
  const givenPrint = print(given);
  const lastGiven = useRef(givenPrint);
  const replaced = useRef(false);
  useLayoutEffect(() => {
    if (lastGiven.current === givenPrint) return;
    lastGiven.current = givenPrint;
    replaced.current = true;
  });
  // The grid is a child, so its effects for this commit have run by the time this one does.
  useEffect(() => {
    replaced.current = false;
  });

  const guard = useRef<LayoutFlipGuard | null>(null);
  guard.current ??= new LayoutFlipGuard();

  const report = useRef(onLayoutChange);
  report.current = onLayoutChange;
  return useCallback((layout: Layout) => {
    if (replaced.current) return;
    if (!guard.current?.accept(layout, Date.now())) return;
    report.current(layout);
  }, []);
}
