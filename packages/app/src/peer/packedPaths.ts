import {
  packRun,
  type RunUnits,
  runUnits,
  unpackRun,
} from "@ksp-gonogo/sitrep-sdk";

const FIELDS = ["ut", "x", "y", "z", "vx", "vy", "vz"] as const;

/** The bytes one point takes packed: its time, place and velocity as seven doubles. */
const POINT_BYTES = FIELDS.length * Float64Array.BYTES_PER_ELEMENT;

const record = (value: unknown): Record<string, unknown> | undefined =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;

/** A path that can be packed: its points, and the unit of each of their seven numbers. */
interface Packable {
  points: readonly unknown[];
  units: RunUnits;
}

function packable(states: unknown): Packable | undefined {
  if (!Array.isArray(states)) return undefined;
  const units = runUnits(states, FIELDS);
  return units && { points: states, units };
}

/** A path answer with its points taken out, and the points. */
export interface PackedPaths {
  /** The answer, each packed path's `states` being `{ packedStates: n }` for its n points, with `units` beside it where the numbers carry them. */
  result: unknown;
  /** The points of the packed paths in the order the paths appear, each seven little-endian doubles. */
  points: Uint8Array;
}

/**
 * The answer to a path command with the points of its paths as bytes, or
 * `undefined` for an answer that carries none. A link that packs each value on
 * its own spends hundreds of megabytes writing a hundred thousand points as
 * objects, and none writing them as one run of bytes. A point's number may be
 * plain or a `Value`; a path's units are written once. A path whose points are
 * not all the seven numbers, each in one unit along the path, stays as it is.
 * `result` itself is left unchanged.
 */
export function packPaths(result: unknown): PackedPaths | undefined {
  const paths = record(result)?.paths;
  if (!Array.isArray(paths)) return undefined;
  const packed = paths.map((entry) => packable(record(entry)?.states));
  let count = 0;
  for (const path of packed) count += path?.points.length ?? 0;
  if (count === 0) return undefined;
  const points = new Uint8Array(count * POINT_BYTES);
  const view = new DataView(points.buffer);
  let at = 0;
  const out = paths.map((entry, index) => {
    const path = packed[index];
    if (path === undefined) return entry;
    at = packRun(path.points, FIELDS, view, at);
    const packedStates = path.points.length;
    return {
      ...entry,
      states: path.units.every((unit) => unit === null)
        ? { packedStates }
        : { packedStates, units: path.units },
    };
  });
  return { result: { ...record(result), paths: out }, points };
}

/**
 * The answer `packPaths` took the points out of, with them put back, a number
 * that had a unit as a `Value` in it. Throws when `points` does not hold exactly
 * the points the answer names, which is never read as a shorter path.
 */
export function unpackPaths(
  result: unknown,
  points: Uint8Array | ArrayBuffer | undefined,
): unknown {
  const paths = record(result)?.paths;
  if (!Array.isArray(paths) || points === undefined) return result;
  const bytes = points instanceof Uint8Array ? points : new Uint8Array(points);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let at = 0;
  const out = paths.map((entry) => {
    const packed = record(record(entry)?.states);
    const count = packed?.packedStates;
    if (typeof count !== "number") return entry;
    if (at + count * POINT_BYTES > bytes.byteLength)
      throw new Error("a packed path answer has fewer points than it names");
    const units: RunUnits = Array.isArray(packed?.units) ? packed.units : [];
    const states = unpackRun(view, at, count, FIELDS, units);
    at += count * POINT_BYTES;
    return { ...entry, states };
  });
  if (at !== bytes.byteLength)
    throw new Error("a packed path answer has bytes no path names");
  return { ...record(result), paths: out };
}
