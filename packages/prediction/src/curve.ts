/**
 * One key of a curve as the game stores it. `in` and `out` are the slopes into
 * and out of the key. A key written with no slopes takes the smoothed ones the
 * game gives it.
 */
export interface CurveKey {
  x: number;
  y: number;
  in?: number;
  out?: number;
}

/** A curve ready to evaluate. Made by {@link makeCurve}. */
export interface Curve {
  readonly keys: ReadonlyArray<Required<CurveKey>>;
}

/**
 * A curve from the game's keys, evaluated the way the game does: a cubic
 * between each pair of keys through their slopes, and the end key's value
 * beyond either end.
 */
export function makeCurve(keys: readonly CurveKey[]): Curve {
  const sorted = [...keys].sort((a, b) => a.x - b.x);
  const slope = (i: number, j: number) =>
    (sorted[j].y - sorted[i].y) / (sorted[j].x - sorted[i].x);
  /*
   * A key added with no slopes gets the mean of the straight-line slopes to
   * its two neighbours, and an end key the slope to its one neighbour.
   */
  const smooth = (i: number): number => {
    if (sorted.length < 2) return 0;
    if (i === 0) return slope(0, 1);
    if (i === sorted.length - 1) return slope(i - 1, i);
    return (slope(i - 1, i) + slope(i, i + 1)) / 2;
  };
  /* Frozen, so a copy of a run's state shares the curve rather than copying it. */
  return Object.freeze({
    keys: sorted.map((k, i) => ({
      x: k.x,
      y: k.y,
      in: k.in ?? smooth(i),
      out: k.out ?? smooth(i),
    })),
  });
}

export function evaluate(curve: Curve, x: number): number {
  const keys = curve.keys;
  const n = keys.length;
  if (n === 0) return 0;
  if (x <= keys[0].x) return keys[0].y;
  if (x >= keys[n - 1].x) return keys[n - 1].y;
  let i = 1;
  while (keys[i].x < x) i++;
  const a = keys[i - 1];
  const b = keys[i];
  const span = b.x - a.x;
  const s = (x - a.x) / span;
  const s2 = s * s;
  const s3 = s2 * s;
  return (
    (2 * s3 - 3 * s2 + 1) * a.y +
    (s3 - 2 * s2 + s) * a.out * span +
    (-2 * s3 + 3 * s2) * b.y +
    (s3 - s2) * b.in * span
  );
}

/** Keys from the game's `x y in out` rows. */
export function keysFromRows(
  rows: ReadonlyArray<readonly number[]>,
): CurveKey[] {
  return rows.map(([x, y, i, o]) => ({ x, y, in: i, out: o }));
}
