import { magnitudeOr } from "../magnitude";
import type { Vector3 } from "../unit-system";

/**
 * A wire vector as three bare numbers, `NaN` for anything absent.
 *
 * Tolerant of a missing vector and of a missing component, because the wire is:
 * a `Vec3` field can arrive `null` outright, and `finite` below is what turns
 * either into a decline rather than into arithmetic on nothing.
 */
export function components<Unit extends string>(
  v: Vector3<Unit> | null | undefined,
): [number, number, number] {
  return [
    magnitudeOr(v?.x, Number.NaN),
    magnitudeOr(v?.y, Number.NaN),
    magnitudeOr(v?.z, Number.NaN),
  ];
}

export function finite(v: readonly [number, number, number]): boolean {
  return v.every((n) => Number.isFinite(n));
}
