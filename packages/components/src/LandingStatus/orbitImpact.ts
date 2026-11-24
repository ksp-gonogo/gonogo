/** One point of a path the game's propagation provider returned: a position relative to the body it is centred on, and the instant it is true. */
export interface PathPoint {
  x: number;
  y: number;
  z: number;
  ut: number;
}

/**
 * The instant a path first reaches `bodyRadius`, interpolated between the two
 * points either side of the crossing, or `null` when it never does: a path
 * that stays above the surface, one that starts at or under it, or one with
 * fewer than two points. Vacuum and sea level, so a body's air and its terrain
 * do not move the figure.
 *
 * Useful for warning the operator that a craft coasting on a path that dips
 * below the surface will hit it, whatever its height above terrain or vertical
 * speed read now. Used by the Landing Status widget.
 */
export function surfaceCrossingUt(
  points: readonly PathPoint[],
  bodyRadius: number,
): number | null {
  if (!(bodyRadius > 0) || points.length < 2) return null;
  const radiusOf = (p: PathPoint) => Math.hypot(p.x, p.y, p.z);
  let before = radiusOf(points[0]);
  if (!(before > bodyRadius)) return null;
  for (let i = 1; i < points.length; i++) {
    const after = radiusOf(points[i]);
    if (!Number.isFinite(after)) return null;
    if (after <= bodyRadius) {
      const fraction = (before - bodyRadius) / (before - after);
      const from = points[i - 1].ut;
      return from + fraction * (points[i].ut - from);
    }
    before = after;
  }
  return null;
}
