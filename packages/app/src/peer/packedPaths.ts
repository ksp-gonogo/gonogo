/** The bytes one point takes packed: its time, place and velocity as seven doubles. */
const POINT_BYTES = 7 * Float64Array.BYTES_PER_ELEMENT;

const FIELDS = ["ut", "x", "y", "z", "vx", "vy", "vz"] as const;

type Field = (typeof FIELDS)[number];

/** One number of a point as it is held after the link: plain, or a magnitude beside its unit. */
type Figure = number | { magnitude: number; unit: string };

type Point = Record<Field, Figure>;

/** The unit each of a path's seven numbers is in, in the order of `FIELDS`. `null` for a number that carries none. */
type Units = (string | null)[];

const record = (value: unknown): Record<string, unknown> | undefined =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;

/** The unit `figure` is in, `null` for a plain number, `undefined` for anything this cannot pack. */
function unitOf(figure: unknown): string | null | undefined {
  if (typeof figure === "number") return null;
  const held = record(figure);
  if (held === undefined || Object.keys(held).length !== 2) return undefined;
  const { magnitude, unit } = held;
  if (typeof magnitude !== "number" || typeof unit !== "string")
    return undefined;
  return unit;
}

/* The number of a figure `unitOf` named a unit for, as the link's packer writes it: a negative zero as zero. */
function numberOf(figure: unknown): number {
  if (typeof figure === "number") return figure + 0;
  const { magnitude } = record(figure) ?? {};
  return typeof magnitude === "number" ? magnitude + 0 : Number.NaN;
}

/** A path that can be packed: its points, and the unit of each of their seven numbers. */
interface Packable {
  points: readonly unknown[];
  units: Units;
}

/* `states` as a path to pack, when every point of it is the seven numbers, each in the unit the first point has it in. */
function packable(states: unknown): Packable | undefined {
  if (!Array.isArray(states) || states.length === 0) return undefined;
  const first = record(states[0]);
  if (first === undefined) return undefined;
  const units: Units = [];
  for (const field of FIELDS) {
    const unit = unitOf(first[field]);
    if (unit === undefined) return undefined;
    units.push(unit);
  }
  for (const entry of states) {
    const point = record(entry);
    if (point === undefined || Object.keys(point).length !== FIELDS.length)
      return undefined;
    for (let f = 0; f < FIELDS.length; f++) {
      if (unitOf(point[FIELDS[f]]) !== units[f]) return undefined;
    }
  }
  return { points: states, units };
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
 * plain or a magnitude beside its unit; a path's units are written once. A
 * path whose points are not all the seven numbers, each in one unit along the
 * path, stays as it is. `result` itself is left unchanged.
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
    for (const point of path.points) {
      const held = record(point) ?? {};
      for (const field of FIELDS) {
        view.setFloat64(at, numberOf(held[field]), true);
        at += Float64Array.BYTES_PER_ELEMENT;
      }
    }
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
 * The answer `packPaths` took the points out of, with them put back: a number
 * that had a unit as its magnitude beside that unit, which is how a link that
 * packs each value on its own delivers it. Throws
 * when `points` does not hold exactly the points the answer names, which is
 * never read as a shorter path.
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
    const units = Array.isArray(packed?.units) ? (packed.units as Units) : [];
    const states = new Array<Point>(count);
    for (let n = 0; n < count; n++) {
      const point = {} as Point;
      for (let f = 0; f < FIELDS.length; f++, at += 8) {
        const magnitude = view.getFloat64(at, true);
        const unit = units[f];
        point[FIELDS[f]] =
          typeof unit === "string" ? { magnitude, unit } : magnitude;
      }
      states[n] = point;
    }
    return { ...entry, states };
  });
  if (at !== bytes.byteLength)
    throw new Error("a packed path answer has bytes no path names");
  return { ...record(result), paths: out };
}
