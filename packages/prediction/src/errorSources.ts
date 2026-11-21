/**
 * How one error source's value spreads over the runs of a prediction. Both
 * kinds are cut off 2.5 standard deviations either side:
 *
 * - `"normal"`: bell-shaped about `mean`
 * - `"log-normal"`: bell-shaped in its logarithm about `median`, where one standard deviation multiplies or divides by `factor`
 */
export type Distribution =
  | { kind: "normal"; mean: number; sd: number }
  | { kind: "log-normal"; median: number; factor: number }
  | { kind: "uniform"; low: number; high: number };

/** Something a prediction cannot know exactly, which its drawn runs each take a different value of. */
export interface ErrorSource {
  /** The key the source's value has in a run's `draws`. */
  id: string;
  /** What the value is, with its unit. */
  measures: string;
  /** Why the prediction is unsure of it. */
  reason: string;
  distribution: Distribution;
  /** `"flown-by-hand"` sources are drawn only for a pilot that flies as a person does. A script flies every run the same. */
  applies: "every-run" | "flown-by-hand";
}

/** Standard deviations either side at which every distribution is cut off. */
const CUT = 2.5;

/**
 * The error sources a prediction draws its runs from.
 *
 * Engine thrust, specific impulse and air temperature are left out. Against
 * the recorded flights the model's thrust is within 0.8%, its propellant use
 * within 0.05% and its air temperature within 0.5%, and at those sizes each
 * moves the landing point of a craft that holds its path by under 1 km, where
 * the aero forces move it by 11 to 30 km. A craft that tumbles lands 1 to
 * 2 km away for any change at all, the aero forces' included.
 *
 * How long a person takes to stage on once the engines run dry is left out
 * too: a press 2 s late moves the landing point by under 0.2 km and an
 * orbit's apoapsis by 0.1 km.
 *
 * `scripts/sources.ts` prints every figure here.
 */
export const ERROR_SOURCES: readonly ErrorSource[] = [
  {
    id: "aero",
    measures:
      "The air's forces and torques on the craft, as a multiple of the aero model's",
    reason:
      "The aero model follows the game's drag cubes, body lift and lifting surfaces part by part, and the two recorded flights sit between its own forces and 10% more",
    distribution: { kind: "normal", mean: 1, sd: 0.06 },
    applies: "every-run",
  },
  {
    id: "pitch",
    measures:
      "Degrees the nose is held above the pitch the plan asks for, through the whole flight",
    reason:
      "A person steering by the navball holds an attitude to a degree or so",
    distribution: { kind: "normal", mean: 0, sd: 1 },
    applies: "flown-by-hand",
  },
  {
    id: "heading",
    measures:
      "Degrees the nose is held clockwise of the heading the plan asks for, through the whole flight",
    reason:
      "A person steering by the navball holds an attitude to a degree or so",
    distribution: { kind: "normal", mean: 0, sd: 1 },
    applies: "flown-by-hand",
  },
  {
    id: "throttle-timing",
    measures:
      "Seconds between the craft reaching a cutoff and the throttle closing",
    reason:
      "A person watching a readout for a target closes the throttle a moment after it passes",
    distribution: { kind: "log-normal", median: 0.3, factor: 1.6 },
    applies: "flown-by-hand",
  },
];

/**
 * Whether an engine lights in free fall, for a craft whose models give an
 * engine's propellant settling. It is drawn only for such a craft, from a
 * sequence of its own, so the sources in {@link ERROR_SOURCES} keep the
 * values they draw without it.
 */
export const ULLAGE_SOURCE: ErrorSource = {
  id: "ullage",
  measures:
    "Where in 0 to 1 a run's first relight in free fall falls, against the chance the engine fails to light; each later relight follows from it",
  reason:
    "Whether unsettled propellant lets an engine light is a matter of chance, and the model gives the chance",
  distribution: { kind: "uniform", low: 0, high: 1 },
  applies: "every-run",
};

/**
 * What a take-off from a runway adds to {@link ERROR_SOURCES}. They are
 * drawn only for such a prediction, from a sequence of their own, so the
 * sources of every other prediction keep the values they draw without them.
 */
export const RUNWAY_SOURCES: readonly ErrorSource[] = [
  {
    id: "rolling",
    measures:
      "The wheels' resistance to the roll, as a multiple of the model's",
    reason:
      "The resistance of the wheels on the runway is not published, and the model's figure is an estimate",
    distribution: { kind: "log-normal", median: 1, factor: 1.4 },
    applies: "every-run",
  },
  {
    id: "thrust",
    measures: "Every engine's thrust, as a multiple of the model's",
    reason:
      "A jet's thrust follows the air and the speed through curves the model reads from the game, and the spool is approximated",
    distribution: { kind: "normal", mean: 1, sd: 0.03 },
    applies: "every-run",
  },
  {
    id: "rotation-speed",
    measures:
      "Metres a second above the planned speed at which the pilot raises the nose",
    reason:
      "A person watching the airspeed starts to rotate a moment after the speed they planned",
    distribution: { kind: "normal", mean: 0, sd: 2 },
    applies: "flown-by-hand",
  },
];

/** The standard normal's cumulative probability at `z`. */
function normalCdf(z: number): number {
  const t = 1 / (1 + 0.2316419 * Math.abs(z));
  const tail =
    Math.exp((-z * z) / 2) *
    0.3989422804014327 *
    t *
    (0.31938153 +
      t *
        (-0.356563782 +
          t * (1.781477937 + t * (-1.821255978 + t * 1.330274429))));
  return z >= 0 ? 1 - tail : tail;
}

/** The `z` the standard normal has cumulative probability `p` at, by bisection. */
function normalQuantile(p: number): number {
  let low = -CUT;
  let high = CUT;
  for (let i = 0; i < 40; i++) {
    const mid = (low + high) / 2;
    if (normalCdf(mid) < p) low = mid;
    else high = mid;
  }
  return (low + high) / 2;
}

/** The distribution's value at the fraction `u` of the way through its probability, 0 to 1. A half is its middle. */
export function valueAt(distribution: Distribution, u: number): number {
  if (distribution.kind === "uniform")
    return distribution.low + u * (distribution.high - distribution.low);
  const floor = normalCdf(-CUT);
  const z = normalQuantile(floor + u * (1 - 2 * floor));
  return distribution.kind === "normal"
    ? distribution.mean + distribution.sd * z
    : distribution.median * distribution.factor ** z;
}

/** The value a source takes when nothing is drawn for it: the middle of its distribution. */
export function nominal(source: ErrorSource): number {
  const d = source.distribution;
  if (d.kind === "uniform") return (d.low + d.high) / 2;
  return d.kind === "normal" ? d.mean : d.median;
}

/** A number that is the same for the same text and differs for nearly any other. */
export function seedOf(text: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

/** Numbers from 0 up to 1 that look random and are the same every time for the same seed. */
function sequence(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let x = state;
    x = Math.imul(x ^ (x >>> 15), x | 1);
    x ^= x + Math.imul(x ^ (x >>> 7), x | 61);
    return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Draws `batches` batches of `size` runs from the sources' distributions, as
 * one record of source id to value per run, in the order to fly them. The
 * same seed gives the same draws.
 *
 * Every run is as likely as every other, so each carries the same weight.
 * Inside a batch each source's distribution is split into `size` slices of
 * equal probability and each run takes a different slice, so one batch
 * already spans every source from end to end.
 */
export function drawRuns(
  sources: readonly ErrorSource[],
  seed: number,
  batches: number,
  size: number,
): Array<Record<string, number>> {
  const next = sequence(seed);
  const runs: Array<Record<string, number>> = [];
  for (let b = 0; b < batches; b++) {
    const batch: Array<Record<string, number>> = Array.from(
      { length: size },
      () => ({}),
    );
    for (const source of sources) {
      const slices = Array.from({ length: size }, (_, i) => i);
      for (let i = size - 1; i > 0; i--) {
        const j = Math.floor(next() * (i + 1));
        [slices[i], slices[j]] = [slices[j], slices[i]];
      }
      batch.forEach((run, i) => {
        run[source.id] = valueAt(
          source.distribution,
          (slices[i] + next()) / size,
        );
      });
    }
    runs.push(...batch);
  }
  return runs;
}
