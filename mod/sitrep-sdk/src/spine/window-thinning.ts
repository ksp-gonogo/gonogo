/**
 * How a full timeline makes room inside a window a reader holds: points are
 * thinned across the older part of the window, so the window stays covered from
 * its opening to the newest sample.
 */

interface ThinnablePoint {
  readonly validAt: number;
  readonly payload: unknown;
  readonly meta: { readonly gapSinceUt?: unknown };
}

/** The earliest game time a reader still needs, given the newest sample's, or `undefined` while nothing holds a window. */
export type WindowFloor = (latestUt: number) => number | undefined;

const floors = new WeakMap<object, WindowFloor>();
const joinsThinned = new WeakSet<object>();

export function setWindowFloor(timeline: object, floor: WindowFloor): void {
  floors.set(timeline, floor);
}

export function windowFloorOf(timeline: object): WindowFloor | undefined {
  return floors.get(timeline);
}

/** Whether points the sampling delivered were thinned out between `point` and the one now before it. */
export function followsThinning(point: object): boolean {
  return joinsThinned.has(point);
}

export function markFollowsThinning(point: object): void {
  joinsThinned.add(point);
}

/**
 * Up to `count` indices in `[from, to)` to remove, those whose neighbours would
 * be left closest together first, so what stays is spread evenly in time. No two
 * are adjacent. A point that opens a hole in the record, or states that there is
 * no value, is never chosen.
 */
export function thinningChoice(
  points: readonly ThinnablePoint[],
  from: number,
  to: number,
  count: number,
): Set<number> {
  const candidates: { index: number; left: number }[] = [];
  for (let i = Math.max(1, from); i < Math.min(to, points.length - 1); i++) {
    const point = points[i];
    if (point.payload === null || point.meta.gapSinceUt != null) continue;
    candidates.push({
      index: i,
      left: points[i + 1].validAt - points[i - 1].validAt,
    });
  }
  candidates.sort((a, b) => a.left - b.left || a.index - b.index);
  const chosen = new Set<number>();
  for (const { index } of candidates) {
    if (chosen.size >= count) break;
    if (chosen.has(index - 1) || chosen.has(index + 1)) continue;
    chosen.add(index);
  }
  return chosen;
}
