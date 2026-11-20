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
  /** True where the run ends with the craft down on the body, at the last place of `path`. */
  landed?: boolean;
}

/** The square of ground a density grid covers, in degrees. */
export interface DensityBounds {
  north: number;
  west: number;
  /** The length of each side. */
  side: number;
}

/**
 * How the map shows the runs beside the craft's own. Set before the map is
 * drawn; a trial switch, until one way is chosen.
 */
export const runsShown = {
  /** Whether each other run is drawn as a thin faint line beside the craft's own. */
  otherRuns: false,
};

/**
 * How strong each of `count` faint lines is drawn, so that many lines
 * together stay faint and do not close into a solid patch.
 */
export function runLineOpacity(count: number): number {
  return Math.min(0.3, 2.5 / Math.max(1, count));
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

/** Where a run is at `ut`: between its two nearest samples, at its first before it starts, and where it ended once it has. */
function placeAt(path: readonly RunPlace[], ut: number): RunPlace | undefined {
  const first = path[0];
  const last = path[path.length - 1];
  if (!first || !last) return undefined;
  if (ut <= first.ut) return first;
  if (ut >= last.ut) return last;
  let lo = 0;
  let hi = path.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if ((path[mid]?.ut ?? Infinity) <= ut) lo = mid;
    else hi = mid;
  }
  const a = path[lo] as RunPlace;
  const b = path[hi] as RunPlace;
  const f = (ut - a.ut) / (b.ut - a.ut || 1);
  return {
    ut,
    lat: a.lat + (b.lat - a.lat) * f,
    lon: a.lon + (b.lon - a.lon) * f,
  };
}

/** The narrowest a run is spread, in cells: a run alone is still a line a few cells wide. */
const NARROWEST = 1.5;
/** A run is spread as wide as this share of the distance to its nearest few neighbours. */
const REACH = 0.6;
/** The strength of the ground the outermost run stands on: the faintest part of the spread proper. */
const EDGE = 0.06;
/** Outside the outermost run, the field is drawn down to this share of the density under it. */
const FRINGE = 0.5;
/** The longest step between two moments, in seconds. */
const LONGEST_STEP = 2;
const SHORTEST_STEP = 1 / 16;

/**
 * Where the runs of a craft say it may be, as a field over a square of
 * ground, built up moment by moment as the Timeline moves.
 *
 * At each moment the runs' places are taken as samples of where the craft
 * may be then, and the ground between neighbouring runs is filled: each run
 * is spread as wide as the distance to its nearest few neighbours, so a
 * close group of runs stays a narrow, strong band, runs far apart are each
 * spread thin, and a gap wider than the runs either side of it stays a gap.
 * A cell is then as strong as the share of the runs, by weight, that stand on
 * ground no denser than it at that moment, and keeps the most any moment gave
 * it. So 1 is ground denser than under every run, the faintest colour is
 * ground about as dense as under the outermost run, and half the runs stand
 * on ground stronger than 0.5.
 *
 * Of the ways of filling between runs tried against the same runs with half
 * held back, this spread put the held-back runs on stronger ground than one
 * width for every run did.
 */
export class RunField {
  /** The field, `size` by `size`, rows north to south, each cell 0 to 1. */
  readonly cells: Float32Array;
  private readonly moment: Float32Array;
  private reached = Number.NEGATIVE_INFINITY;

  constructor(
    private readonly runs: readonly WeightedRun[],
    readonly bounds: DensityBounds,
    readonly size: number,
  ) {
    this.cells = new Float32Array(size * size);
    this.moment = new Float32Array(size * size);
  }

  /** The first moment any run has a place at. */
  private start(): number {
    let start = Number.POSITIVE_INFINITY;
    for (const run of this.runs)
      start = Math.min(start, run.path[0]?.ut ?? start);
    return start;
  }

  /**
   * Carries the field on to `atUt`. A moment already passed is not worked out
   * again, so a Timeline playing forward costs only the new stretch; moving
   * it back needs a new field.
   */
  advanceTo(atUt: number): void {
    const runs = this.runs.filter(
      (run) => run.weight > 0 && run.path.length > 0,
    );
    if (runs.length === 0) return;
    let ut = Math.max(this.reached, this.start());
    if (!Number.isFinite(ut) || atUt < ut) return;
    const end = Math.max(
      ...runs.map((run) => run.path[run.path.length - 1]?.ut ?? ut),
    );
    const until = Math.min(atUt, end);
    const cell = this.bounds.side / this.size;
    const k = Math.max(2, Math.round(Math.sqrt(runs.length) / 2));
    let before: { x: number; y: number }[] | undefined;
    let step = LONGEST_STEP;
    for (;;) {
      const at = runs.map((run) => {
        const p = placeAt(run.path, ut) as RunPlace;
        return {
          x: (p.lon - this.bounds.west) / cell,
          y: (this.bounds.north - p.lat) / cell,
        };
      });
      // How wide each run is spread: the distance to its k-th nearest neighbour.
      const widths = at.map((p, i) => {
        // The k nearest distances, kept in order as they are found: sorting every distance at every moment is most of the cost.
        const near: number[] = [];
        for (let j = 0; j < at.length; j++) {
          if (j === i) continue;
          const q = at[j] as { x: number; y: number };
          const d = Math.hypot(p.x - q.x, p.y - q.y);
          if (near.length === k && d >= (near[k - 1] as number)) continue;
          let at2 = near.length < k ? near.length : k - 1;
          while (at2 > 0 && (near[at2 - 1] as number) > d) {
            near[at2] = near[at2 - 1] as number;
            at2--;
          }
          near[at2] = d;
        }
        const kth = near[near.length - 1] ?? 0;
        return Math.max(NARROWEST, REACH * kth);
      });
      /*
       * Moments are taken closely enough that the narrowest run moves less
       * than its own width between two of them, or the path would be a row of
       * dots where the runs agree and the craft is fast.
       */
      if (before && step > SHORTEST_STEP) {
        let moved = 0;
        for (let i = 0; i < at.length; i++) {
          const a = at[i] as { x: number; y: number };
          const b = before[i] as { x: number; y: number };
          moved = Math.max(moved, Math.hypot(a.x - b.x, a.y - b.y));
        }
        if (moved > Math.min(...widths)) {
          ut -= step;
          step /= 2;
          ut += step;
          continue;
        }
      }
      this.lay(at, widths, runs);
      before = at;
      if (ut >= until) break;
      step = Math.min(LONGEST_STEP, step * 2);
      ut = Math.min(until, ut + step);
    }
    this.reached = until;
  }

  /** One moment's field, scaled to its own strongest cell, kept where it is more than the cell held. */
  private lay(
    at: readonly { x: number; y: number }[],
    widths: readonly number[],
    runs: readonly WeightedRun[],
  ): void {
    const size = this.size;
    const moment = this.moment;
    const cells = this.cells;
    let x0 = size;
    let y0 = size;
    let x1 = -1;
    let y1 = -1;
    for (let i = 0; i < at.length; i++) {
      const p = at[i] as { x: number; y: number };
      const h = widths[i] as number;
      const reach = Math.ceil(3 * h);
      const fromX = Math.max(0, Math.floor(p.x) - reach);
      const toX = Math.min(size - 1, Math.floor(p.x) + reach);
      const fromY = Math.max(0, Math.floor(p.y) - reach);
      const toY = Math.min(size - 1, Math.floor(p.y) + reach);
      if (fromX > toX || fromY > toY) continue;
      x0 = Math.min(x0, fromX);
      y0 = Math.min(y0, fromY);
      x1 = Math.max(x1, toX);
      y1 = Math.max(y1, toY);
      const height = (runs[i]?.weight ?? 0) / (h * h);
      const fall = -1 / (2 * h * h);
      for (let y = fromY; y <= toY; y++) {
        const dy = y + 0.5 - p.y;
        for (let x = fromX; x <= toX; x++) {
          const dx = x + 0.5 - p.x;
          const cell = y * size + x;
          moment[cell] =
            (moment[cell] ?? 0) + height * Math.exp((dx * dx + dy * dy) * fall);
        }
      }
    }
    if (x1 < 0) return;
    /*
     * How dense the moment's field is where each run itself stands, in
     * order. A cell is then as strong as the share of the runs' weight that
     * stands on ground no denser than it: ground denser than under every run
     * reads 1, ground as dense as under the outermost run reads next to
     * nothing, and beyond that it is clear. Scaling to the densest cell
     * would let one tight group of runs hide the rest of the spread.
     */
    const under: { density: number; weight: number }[] = [];
    let total = 0;
    for (let i = 0; i < at.length; i++) {
      const p = at[i] as { x: number; y: number };
      const x = Math.min(size - 1, Math.max(0, Math.floor(p.x)));
      const y = Math.min(size - 1, Math.max(0, Math.floor(p.y)));
      const weight = runs[i]?.weight ?? 0;
      under.push({ density: moment[y * size + x] ?? 0, weight });
      total += weight;
    }
    under.sort((a, b) => a.density - b.density);
    const levels = under.map((u) => u.density);
    const below: number[] = [];
    let sum = 0;
    for (const u of under) {
      sum += u.weight;
      below.push(sum / total);
    }
    const least = levels[0] ?? 0;
    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) {
        const cell = y * size + x;
        const density = moment[cell] ?? 0;
        moment[cell] = 0;
        if (density < least * FRINGE) continue;
        // The runs on ground no denser than this cell: the last level at or under its density.
        let lo = -1;
        let hi = levels.length - 1;
        while (lo < hi) {
          const mid = (lo + hi + 1) >> 1;
          if ((levels[mid] ?? 0) <= density) lo = mid;
          else hi = mid - 1;
        }
        // Just outside the outermost run the field fades out over a little ground, so its edge is not a hard line.
        const share =
          lo < 0
            ? (EDGE * (density / (least || 1) - FRINGE)) / (1 - FRINGE)
            : Math.max(EDGE, below[lo] ?? 0);
        if (share > (cells[cell] ?? 0)) cells[cell] = share;
      }
    }
  }

  /** The field at a point of the square, `u` east and `v` south from its north-west corner, each 0 to 1: between the four cells round it. */
  at(u: number, v: number): number {
    const { size, cells } = this;
    const x = Math.min(size - 1, Math.max(0, u * size - 0.5));
    const y = Math.min(size - 1, Math.max(0, v * size - 0.5));
    const xa = Math.floor(x);
    const ya = Math.floor(y);
    const xb = Math.min(size - 1, xa + 1);
    const yb = Math.min(size - 1, ya + 1);
    const fx = x - xa;
    const fy = y - ya;
    const top =
      (cells[ya * size + xa] ?? 0) * (1 - fx) +
      (cells[ya * size + xb] ?? 0) * fx;
    const bottom =
      (cells[yb * size + xa] ?? 0) * (1 - fx) +
      (cells[yb * size + xb] ?? 0) * fx;
    return top * (1 - fy) + bottom * fy;
  }
}

/** Cells along each side of the field the landings make. It is smooth, so it is worked out at this size and drawn at the screen's. */
export const LANDING_FIELD = 256;

/** A run already chosen for its landing is kept unless another comes down on ground this much stronger. */
const KEEP_LANDING_WITHIN = 0.3;

/**
 * Where the runs come down, as a field over a square of ground: the last
 * place of each run that ends on the ground, taken together and filled
 * between neighbours as {@link RunField} fills between runs at one moment. A
 * place is as strong as the share of those runs, by weight, that come down
 * on ground no denser than it. `null` where no run comes down.
 *
 * `landed` and `flown` count the runs that come down and all the runs, by
 * number, so a reader can say when some do not.
 */
export function landingField(
  runs: readonly WeightedRun[],
  size: number,
): { field: RunField; landed: number; flown: number } | null {
  const flown = runs.filter((run) => run.weight > 0).length;
  const ends: WeightedRun[] = [];
  for (const run of runs) {
    const last = run.path[run.path.length - 1];
    if (run.landed !== true || !last || !(run.weight > 0)) continue;
    // One place each, all at one moment: where it came down, whenever that was.
    ends.push({
      weight: run.weight,
      path: [{ ut: 0, lat: last.lat, lon: last.lon }],
    });
  }
  const tight = densityBounds(ends);
  if (!tight) return null;
  // Room for the outermost landings to fall away in.
  const bounds = {
    north: tight.north + tight.side / 2,
    west: tight.west - tight.side / 2,
    side: tight.side * 2,
  };
  const field = new RunField(ends, bounds, size);
  field.advanceTo(0);
  return { field, landed: ends.length, flown };
}

/**
 * Which run comes down nearest the middle of the landings: the one whose last
 * place is on the strongest ground of `landings`. Among runs that are as good
 * as each other there, the one already chosen is kept. Returns the run's
 * place in `runs`, or -1 where none comes down.
 */
export function middleLanding(
  runs: readonly WeightedRun[],
  landings: RunField,
  kept?: number,
  keepWithin = KEEP_LANDING_WITHIN,
): number {
  const { bounds } = landings;
  const score = (run: WeightedRun | undefined): number => {
    const last = run?.path[run.path.length - 1];
    if (!run || run.landed !== true || !last) return -1;
    return landings.at(
      (last.lon - bounds.west) / bounds.side,
      (bounds.north - last.lat) / bounds.side,
    );
  };
  let best = -1;
  let bestScore = -1;
  runs.forEach((run, index) => {
    const s = score(run);
    if (s > bestScore) {
      best = index;
      bestScore = s;
    }
  });
  return kept !== undefined && score(runs[kept]) >= bestScore * (1 - keepWithin)
    ? kept
    : best;
}

/** How many moments along the flight a run is scored at. */
const SCORED_AT = 60;
/** A run already chosen is kept unless another scores this much higher, so the choice does not hop between runs that are as good as each other. */
const KEEP_WITHIN = 0.1;

/**
 * Which run lies nearest the middle of the spread: the one that passes over
 * the strongest ground of the field the runs make, averaged along its whole
 * flight. Useful for choosing the run the craft is shown on, so that its line
 * sits in the strongest colour.
 *
 * `field` must have been carried to the end of the flight. `kept` is the run
 * chosen before, by its place in `runs`: it stays the answer unless another
 * run scores more than a tenth higher. Returns the run's place in `runs`,
 * or -1 where there are none.
 *
 * Measured against the run nearest every other run on average, on two
 * predicted flights of 96 runs: this one's line lay on ground of strength
 * 0.89 and 0.96 on average, the other's on 0.48 and 0.87. Where the runs part
 * into two groups, the run nearest all the others lies between the groups,
 * where few runs go.
 */
export function middleRun(
  runs: readonly WeightedRun[],
  field: RunField,
  kept?: number,
): number {
  let end = Number.NEGATIVE_INFINITY;
  let start = Number.POSITIVE_INFINITY;
  for (const run of runs) {
    start = Math.min(start, run.path[0]?.ut ?? start);
    end = Math.max(end, run.path[run.path.length - 1]?.ut ?? end);
  }
  if (!Number.isFinite(end)) return -1;
  const { bounds } = field;
  const score = (run: WeightedRun): number => {
    let sum = 0;
    for (let i = 1; i <= SCORED_AT; i++) {
      const p = placeAt(run.path, start + ((end - start) * i) / SCORED_AT);
      if (!p) return 0;
      sum += field.at(
        (p.lon - bounds.west) / bounds.side,
        (bounds.north - p.lat) / bounds.side,
      );
    }
    return sum / SCORED_AT;
  };
  let best = -1;
  let bestScore = -1;
  runs.forEach((run, index) => {
    const s = score(run);
    if (s > bestScore) {
      best = index;
      bestScore = s;
    }
  });
  const held = kept === undefined ? undefined : runs[kept];
  return held &&
    kept !== undefined &&
    score(held) >= bestScore * (1 - KEEP_WITHIN)
    ? kept
    : best;
}

/**
 * The colour of a strength from 0 to 1, as red, green, blue and opacity, each
 * 0 to 255: violet through blue and green to yellow, evenly stepped to the
 * eye, with the weakest ground clear so the map shows where nothing goes.
 */
export function heatColour(strength: number): [number, number, number, number] {
  const stops: readonly (readonly [number, number, number, number, number])[] =
    [
      [0, 68, 1, 84, 0],
      [0.06, 68, 1, 84, 120],
      [0.25, 59, 82, 139, 170],
      [0.5, 33, 145, 140, 205],
      [0.75, 94, 201, 98, 225],
      [1, 253, 231, 37, 240],
    ];
  const s = Math.min(1, Math.max(0, strength));
  for (let i = 1; i < stops.length; i++) {
    const a = stops[i - 1] as (typeof stops)[number];
    const b = stops[i] as (typeof stops)[number];
    if (s > b[0]) continue;
    const f = (s - a[0]) / (b[0] - a[0] || 1);
    return [
      Math.round(a[1] + (b[1] - a[1]) * f),
      Math.round(a[2] + (b[2] - a[2]) * f),
      Math.round(a[3] + (b[3] - a[3]) * f),
      Math.round(a[4] + (b[4] - a[4]) * f),
    ];
  }
  return [253, 231, 37, 240];
}
