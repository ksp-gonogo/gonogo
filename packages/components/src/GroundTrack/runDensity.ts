/** A place on a run's path at a moment. */
export interface RunPlace {
  ut: number;
  lat: number;
  lon: number;
}

/** One alternative run of the craft, as the map draws it. */
export interface WeightedRun {
  weight: number;
  path: readonly RunPlace[];
}

/** The square of ground a density grid covers, in degrees. */
export interface DensityBounds {
  north: number;
  west: number;
  /** The length of each side. */
  side: number;
}

/** Runs below this many are each drawn as a line of their own. */
const LINES_UP_TO = 12;
/** From this many runs the picture is the density alone. */
const DENSITY_FROM = 40;

/**
 * How many runs a set of weighted runs is worth: their number where the
 * weights are equal, and fewer where a few runs carry most of the weight. It
 * does not change when every weight is scaled alike.
 */
export function effectiveRuns(weights: readonly number[]): number {
  let sum = 0;
  let squares = 0;
  for (const w of weights) {
    if (!(w > 0)) continue;
    sum += w;
    squares += w * w;
  }
  return squares > 0 ? (sum * sum) / squares : 0;
}

/**
 * How far the picture has gone from lines to density, 0 to 1, for the runs
 * held so far. With a few runs each is a line. As more arrive the lines fade
 * and the density takes their place, smoothly, so a batch arriving never
 * switches the picture over at once.
 */
export function densityShare(weights: readonly number[]): number {
  const t =
    (effectiveRuns(weights) - LINES_UP_TO) / (DENSITY_FROM - LINES_UP_TO);
  const clamped = Math.min(1, Math.max(0, t));
  return clamped * clamped * (3 - 2 * clamped);
}

/**
 * The square of ground that holds every run, with its corner and its side
 * kept to round steps, so that it stays where it is as more runs arrive
 * unless one of them falls outside it. `null` where the runs hold no place.
 */
export function densityBounds(
  runs: readonly WeightedRun[],
): DensityBounds | null {
  let south = Infinity;
  let north = -Infinity;
  let west = Infinity;
  let east = -Infinity;
  for (const run of runs) {
    for (const p of run.path) {
      south = Math.min(south, p.lat);
      north = Math.max(north, p.lat);
      west = Math.min(west, p.lon);
      east = Math.max(east, p.lon);
    }
  }
  if (!Number.isFinite(south)) return null;
  const span = Math.max(north - south, east - west, 1e-4);
  // A step of a quarter to a half of the span, as a power of two of a degree.
  const step = 2 ** Math.ceil(Math.log2(span / 4));
  const top = Math.ceil(north / step + 0.25) * step;
  const left = Math.floor(west / step - 0.25) * step;
  const side =
    Math.ceil(Math.max(top - south, east - left) / step + 0.25) * step;
  return { north: top, west: left, side };
}

/** One pass of a five-cell blur along rows or columns, about one cell wide. */
function blur(from: Float32Array, size: number, down: boolean): Float32Array {
  const to = new Float32Array(from.length);
  const kernel = [1 / 16, 4 / 16, 6 / 16, 4 / 16, 1 / 16];
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let sum = 0;
      for (let k = -2; k <= 2; k++) {
        const xx = down ? x : x + k;
        const yy = down ? y + k : y;
        if (xx < 0 || yy < 0 || xx >= size || yy >= size) continue;
        sum += (from[yy * size + xx] ?? 0) * (kernel[k + 2] ?? 0);
      }
      to[y * size + x] = sum;
    }
  }
  return to;
}

/** What a cell reads where a single path one cell wide carries all the weight, after the blur: the middle of the kernel. */
const WHOLE = 6 / 16;

/**
 * The runs counted on a grid of `size` by `size` cells over `bounds`: each
 * cell holds the share of the runs' weight that has passed through it by
 * `atUt`, a run counted once per cell however long it stays, blurred by about
 * a cell so that neighbouring runs join without a lone run spreading into a
 * patch. 1 is a cell every run passes through; 0 is one none does. Rows run
 * north to south.
 */
export function runDensity(
  runs: readonly WeightedRun[],
  atUt: number,
  bounds: DensityBounds,
  size: number,
): Float32Array {
  const counts = new Float32Array(size * size);
  let total = 0;
  for (const run of runs) if (run.weight > 0) total += run.weight;
  if (!(total > 0)) return counts;
  // The last run to have marked each cell, so a run marks a cell once.
  const markedBy = new Int32Array(size * size);
  const cell = bounds.side / size;
  runs.forEach((run, index) => {
    if (!(run.weight > 0)) return;
    const mark = (lat: number, lon: number) => {
      const x = Math.floor((lon - bounds.west) / cell);
      const y = Math.floor((bounds.north - lat) / cell);
      if (x < 0 || y < 0 || x >= size || y >= size) return;
      const at = y * size + x;
      if (markedBy[at] === index + 1) return;
      markedBy[at] = index + 1;
      counts[at] = (counts[at] ?? 0) + run.weight;
    };
    let prev: RunPlace | undefined;
    for (const p of run.path) {
      if (p.ut > atUt) break;
      if (prev) {
        const span = Math.max(
          Math.abs(p.lat - prev.lat),
          Math.abs(p.lon - prev.lon),
        );
        // Every cell between two samples, so a fast stretch leaves no gaps.
        const pieces = Math.max(1, Math.ceil((span / cell) * 2));
        for (let k = 1; k <= pieces; k++) {
          const f = k / pieces;
          mark(
            prev.lat + (p.lat - prev.lat) * f,
            prev.lon + (p.lon - prev.lon) * f,
          );
        }
      } else {
        mark(p.lat, p.lon);
      }
      prev = p;
    }
  });
  const smooth = blur(blur(counts, size, false), size, true);
  for (let i = 0; i < smooth.length; i++) {
    smooth[i] = Math.min(1, (smooth[i] ?? 0) / total / WHOLE);
  }
  return smooth;
}
