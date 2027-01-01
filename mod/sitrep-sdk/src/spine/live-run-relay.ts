import {
  LIVE_RUN_FIGURES,
  type LiveRun,
  type LiveRunChuteSafe,
  type LiveRunDelay,
  type LiveRunEvent,
  type LiveRunFigure,
  type LiveRunFigures,
  type LiveRunOutcome,
  type LiveRunPeakHeat,
  type LiveRunSpread,
  type LiveRunState,
  type LiveRunTarget,
} from "./live-run";

/**
 * The few figures of a run's samples that its reckoning reads, one array per
 * figure, with each sample's body as the game's number for it (-1 where the
 * game lists none). Plain numbers throughout, so a screen with no simulation
 * of its own can be sent it whole.
 */
export interface SampleColumns {
  /** Seconds from the run's start. */
  t: number[];
  body: number[];
  altitudeAsl: number[];
  orbitalSpeed: number[];
  sma: number[];
  ecc: number[];
  inc: number[];
  lan: number[];
  argPe: number[];
  meanAnomalyAtEpoch: number[];
  mu: number[];
  /* The craft's place and velocity about the body on the game's non-rotating axes, one array per component, when the run could turn its own axes into them. */
  place?: {
    px: number[];
    py: number[];
    pz: number[];
    vx: number[];
    vy: number[];
    vz: number[];
  };
  /**
   * The run's other figures, one array per figure, with `null` at a sample
   * the run states none at. An array of one entry holds a figure that is the
   * same at every sample.
   */
  figures?: Partial<Record<LiveRunFigure, (number | null)[]>>;
  /**
   * Units of each resource on the craft and how many it could hold, one array
   * per resource in the order of `names`, with `null` from the sample the run
   * stops knowing the amount at. An array of one entry holds an amount that is
   * the same at every sample.
   */
  resources?: {
    names: string[];
    current: (number | null)[][];
    max: (number | null)[][];
  };
  /**
   * The Δv of each stage still to burn. `from` holds the index of each sample
   * the entries change at, and `stages` the entries from that sample on.
   */
  dvStages?: {
    from: number[];
    stages: Record<string, unknown>[][];
  };
}

const TAU = 2 * Math.PI;

/** Index of the last sample at or before `t`. */
function lastAtOrBefore(times: readonly number[], t: number): number {
  let lo = 0;
  let hi = times.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (times[mid] <= t) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

/** The craft's place and velocity `along` of the way from sample `i` to `j`, by the cubic through both places with both velocities, so a chord of an orbit is not cut. */
function hermite(
  p: {
    px: number[];
    py: number[];
    pz: number[];
    vx: number[];
    vy: number[];
    vz: number[];
  },
  i: number,
  j: number,
  along: number,
  step: number,
): { position: [number, number, number]; velocity: [number, number, number] } {
  const u = along;
  const h00 = 2 * u ** 3 - 3 * u ** 2 + 1;
  const h10 = u ** 3 - 2 * u ** 2 + u;
  const h01 = -2 * u ** 3 + 3 * u ** 2;
  const h11 = u ** 3 - u ** 2;
  const d00 = (6 * u ** 2 - 6 * u) / step;
  const d10 = 3 * u ** 2 - 4 * u + 1;
  const d01 = (-6 * u ** 2 + 6 * u) / step;
  const d11 = 3 * u ** 2 - 2 * u;
  const axis = (pos: number[], vel: number[]) => ({
    x: h00 * pos[i] + h10 * step * vel[i] + h01 * pos[j] + h11 * step * vel[j],
    v: d00 * pos[i] + d10 * vel[i] + d01 * pos[j] + d11 * vel[j],
  });
  const x = axis(p.px, p.vx);
  const y = axis(p.py, p.vy);
  const z = axis(p.pz, p.vz);
  return {
    position: [x.x, y.x, z.x],
    velocity: [x.v, y.v, z.v],
  };
}

/**
 * The craft's state `t` seconds into the run, between the two samples either
 * side of it: its place, height and speed by the cubic through both samples
 * where the run states places, and drawn straight between them where it does
 * not. `undefined` where the run has no sample, or the body there is not one
 * the game lists.
 */
export function stateAtColumns(
  c: SampleColumns,
  t: number,
): LiveRunState | undefined {
  if (c.t.length === 0 || t < 0) return undefined;
  const i = lastAtOrBefore(c.t, t);
  const index = c.body[i];
  if (index < 0) return undefined;
  const j = i + 1;
  const next = j < c.t.length && c.t[j] > c.t[i] && c.body[j] === index;
  const along = next ? (t - c.t[i]) / (c.t[j] - c.t[i]) : 0;
  const between = (column: readonly number[]) =>
    next ? column[i] + along * (column[j] - column[i]) : column[i];
  const closed = c.ecc[i] < 1 && c.sma[i] > 0;
  /*
   * The mean anomaly is carried on from the sample before at that sample's own
   * mean motion, so it stays the anomaly of the elements given beside it. The
   * next sample counts its anomaly from its own low point, and on an orbit
   * near a circle the low point lies degrees away from one sample to the next,
   * so an anomaly drawn towards the next sample's would put the craft
   * somewhere it is not.
   */
  const meanMotion = Math.sqrt(c.mu[i] / Math.abs(c.sma[i]) ** 3);
  const raw = c.meanAnomalyAtEpoch[i] + (next ? meanMotion * (t - c.t[i]) : 0);
  const placed =
    c.place && next
      ? hermite(c.place, i, j, along, c.t[j] - c.t[i])
      : undefined;
  /*
   * Between two samples the height and the speed are read off the same cubic
   * as the place. A craft's distance from its body does not change in a
   * straight line along an orbit, so a height drawn straight between two
   * samples half a minute apart is a metre out on an orbit that is not a
   * circle, by an amount that changes all the way round it.
   */
  const { place } = c;
  const cubic =
    place && placed
      ? (() => {
          const far = (k: number) =>
            Math.hypot(place.px[k], place.py[k], place.pz[k]);
          const fast = (k: number) =>
            Math.hypot(place.vx[k], place.vy[k], place.vz[k]);
          const straight = (at: (k: number) => number) =>
            at(i) + along * (at(j) - at(i));
          return {
            altitudeAsl:
              Math.hypot(...placed.position) -
              straight((k) => far(k) - c.altitudeAsl[k]),
            orbitalSpeed:
              Math.hypot(...placed.velocity) -
              straight((k) => fast(k) - c.orbitalSpeed[k]),
          };
        })()
      : undefined;
  return {
    altitudeAsl: cubic?.altitudeAsl ?? between(c.altitudeAsl),
    orbitalSpeed: cubic?.orbitalSpeed ?? between(c.orbitalSpeed),
    referenceBodyIndex: index,
    sma: c.sma[i],
    ecc: c.ecc[i],
    inc: c.inc[i],
    lan: c.lan[i],
    argPe: c.argPe[i],
    meanAnomalyAtEpoch: closed ? ((raw % TAU) + TAU) % TAU : raw,
    mu: c.mu[i],
    ...(c.place
      ? (() => {
          const at = placed ?? {
            position: [c.place.px[i], c.place.py[i], c.place.pz[i]] as [
              number,
              number,
              number,
            ],
            velocity: [c.place.vx[i], c.place.vy[i], c.place.vz[i]] as [
              number,
              number,
              number,
            ],
          };
          return at;
        })()
      : {}),
  };
}

/** Figures that hold their value from one sample until the next: counts, and what the controls are held at. */
const HELD: readonly LiveRunFigure[] = [
  "currentStage",
  "partCount",
  "stageCount",
  "throttle",
  "pitchInput",
  "yawInput",
  "rollInput",
];

/** Figures that are an angle round a full turn, in degrees. */
const TURNING: readonly LiveRunFigure[] = ["heading", "longitude"];

/** Figures that count down a second each second until the craft passes the point they count to. */
const COUNTING: readonly LiveRunFigure[] = ["timeToAp", "timeToPe"];

const entry = <Held>(column: readonly Held[], k: number): Held =>
  column.length === 1 ? column[0] : column[k];

type Drawing = "straight" | "held" | "turning" | "counting";

const drawingOf = (figure: LiveRunFigure): Drawing => {
  if (HELD.includes(figure)) return "held";
  if (TURNING.includes(figure)) return "turning";
  if (COUNTING.includes(figure)) return "counting";
  return "straight";
};

/** Figures a run states as null where they have no value, which a reader tells from a figure the run does not carry. */
const STATED_NULL: readonly LiveRunFigure[] = [
  "timeToAp",
  "timeToPe",
  "angleOfAttack",
];

/**
 * The run's other figures `t` seconds into it. A figure is drawn straight
 * between the samples either side while both are about one body, an angle
 * the short way round, and a count or a control held from the earlier
 * sample. `undefined` where the run carries no such figures or has no sample.
 */
export function figuresAtColumns(
  c: SampleColumns,
  t: number,
): LiveRunFigures | undefined {
  if (c.t.length === 0 || t < 0) return undefined;
  if (!c.figures && !c.resources && !c.dvStages) return undefined;
  const i = lastAtOrBefore(c.t, t);
  const j = i + 1;
  const next = j < c.t.length && c.t[j] > c.t[i] && c.body[j] === c.body[i];
  const since = t - c.t[i];
  const along = next ? since / (c.t[j] - c.t[i]) : 0;
  const drawn = (
    column: readonly (number | null)[],
    how: Drawing,
  ): number | null => {
    const a = entry(column, i);
    const b = next ? entry(column, j) : null;
    if (a === null || b === null || how === "held" || along === 0) return a;
    if (how === "turning") {
      const turn = ((((b - a) % 360) + 540) % 360) - 180;
      return (((a + along * turn) % 360) + 360) % 360;
    }
    if (how === "counting" && b > a) {
      /* The craft passes the point between the two samples, and the later sample counts to the pass after. */
      return a - since >= 0 ? a - since : b + (c.t[j] - t);
    }
    return a + along * (b - a);
  };
  const out: Record<string, unknown> = {};
  for (const figure of LIVE_RUN_FIGURES) {
    const column = c.figures?.[figure];
    if (!column || column.length === 0) continue;
    const at = drawn(column, drawingOf(figure));
    if (at !== null || STATED_NULL.includes(figure)) out[figure] = at;
  }
  if (c.resources) {
    const resources: Record<string, { current: number; max: number }> = {};
    c.resources.names.forEach((name, n) => {
      const current = drawn(c.resources?.current[n] ?? [], "straight");
      const max = drawn(c.resources?.max[n] ?? [], "held");
      if (current !== null && max !== null) resources[name] = { current, max };
    });
    out.resources = resources;
  }
  if (c.dvStages && c.dvStages.from.length > 0) {
    const k = lastAtOrBefore(c.dvStages.from, i);
    if (c.dvStages.from[k] <= i) out.dvStages = c.dvStages.stages[k];
  }
  return out;
}

/**
 * Whether `t` seconds into a run lies after the last of `samples`. A game time
 * years in is held no finer than about 1e-7 s, so a run's own end asked for as
 * a game time can come back as that much more than the run's length.
 */
function past(samples: readonly number[], t: number): boolean {
  return t > samples[samples.length - 1] + 1e-6;
}

/** The amounts of the stores the models keep, at each sample of a run: one column of amounts for each store, by name. */
export interface StoreColumns {
  /** Seconds since the run began. */
  t: number[];
  names: string[];
  /** One list per name, in the order of `names`, each as long as `t`. */
  amounts: number[][];
}

/** The amount of a store `t` seconds into the run, drawn straight between the samples either side, or `undefined` outside them or for a store not kept. */
export function storeAtColumns(
  c: StoreColumns,
  t: number,
  name: string,
): number | undefined {
  const index = c.names.indexOf(name);
  if (index < 0 || c.t.length === 0 || t < c.t[0] || past(c.t, t))
    return undefined;
  let lo = 0;
  let hi = c.t.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (c.t[mid] <= t) lo = mid;
    else hi = mid - 1;
  }
  const j = Math.min(lo + 1, c.t.length - 1);
  const along = j > lo ? (t - c.t[lo]) / (c.t[j] - c.t[lo]) : 0;
  const a = c.amounts[index][lo];
  return a + along * (c.amounts[index][j] - a);
}

/** What the run states of the delay at each evaluated sample, one array per figure. */
export interface DelayColumns {
  /** Seconds from the run's start. */
  t: number[];
  /** The state at each sample: 0 a delay, 1 no link home open, 2 not known. */
  kind: (0 | 1 | 2)[];
  /** Seconds, at a sample whose state is a delay; 0 elsewhere. */
  seconds: number[];
  /** The node ids the route runs through, at a sample whose state is a delay. */
  route: string[][];
  /** Why the delay is not known, at a sample whose state is that. */
  reason: string[];
  /** What the delay takes for granted, one sentence each. */
  gaps: string[];
}

/** The state of a delay sample that is a delay. */
export const DELAY_KNOWN = 0;
/** The state of a delay sample at which no link home is open. */
export const DELAY_NO_ROUTE = 1;
/** The state of a delay sample whose delay is not known. */
export const DELAY_UNKNOWN = 2;

/**
 * What the run states of the delay `t` seconds into it: the figure of the last
 * evaluated sample at or before `t`, drawn straight toward the next when both
 * are a delay along the same route. Where the route changes between two
 * samples the figure changes at the later one, the sample the run finds the new
 * route at. `undefined` outside the span the samples cover.
 */
export function delayAtColumns(
  c: DelayColumns,
  t: number,
): LiveRunDelay | undefined {
  if (c.t.length === 0 || t < c.t[0] || past(c.t, t)) return undefined;
  let lo = 0;
  let hi = c.t.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (c.t[mid] <= t) lo = mid;
    else hi = mid - 1;
  }
  if (c.kind[lo] === DELAY_NO_ROUTE) return { noRoute: true };
  if (c.kind[lo] === DELAY_UNKNOWN) return { notKnown: c.reason[lo] };
  const j = lo + 1;
  const sameRoute =
    j < c.t.length &&
    c.kind[j] === DELAY_KNOWN &&
    c.route[j].join(">") === c.route[lo].join(">");
  const along = sameRoute ? (t - c.t[lo]) / (c.t[j] - c.t[lo]) : 0;
  return {
    oneWaySeconds: sameRoute
      ? c.seconds[lo] + along * (c.seconds[j] - c.seconds[lo])
      : c.seconds[lo],
    route: c.route[lo],
    gaps: c.gaps,
  };
}

/** The target's place relative to the craft at each sample, in the craft's orbit frame and, where stated, the game's scene axes, one array per figure. */
export interface TargetColumns {
  id: string;
  t: number[];
  position: [number, number, number][];
  velocity: [number, number, number][];
  /** The same, in the scene axes as `vessel.target` lays them out. Absent where the run cannot state them. */
  scenePosition?: [number, number, number][];
  sceneVelocity?: [number, number, number][];
  /* The scene arrays are a prefix of the samples: they stop at the first sample on the far side of the height the scene axes change meaning across. */
  /** True when the scene axes stand still over the run, because the craft is above the height they turn with the body below. */
  sceneStill?: true;
  /** Why the scene figures stop before the run does, when they do. */
  endReason?: string;
}

/** The target's place `t` seconds into the run, on the curve through the samples either side of it. */
export function targetAtColumns(
  c: TargetColumns,
  t: number,
): LiveRunTarget | undefined {
  if (c.t.length === 0 || t < c.t[0] || past(c.t, t)) return undefined;
  let lo = 0;
  let hi = c.t.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (c.t[mid] <= t) lo = mid;
    else hi = mid - 1;
  }
  const j = Math.min(lo + 1, c.t.length - 1);
  const along = j > lo ? (t - c.t[lo]) / (c.t[j] - c.t[lo]) : 0;
  /* A place between two samples follows the curve both samples' velocities state, since a straight line between them cuts the corner of an orbit by up to a hundred metres. */
  const between = (
    position: readonly [number, number, number][],
    velocity: readonly [number, number, number][],
  ) =>
    hermite(
      {
        px: [position[lo][0], position[j][0]],
        py: [position[lo][1], position[j][1]],
        pz: [position[lo][2], position[j][2]],
        vx: [velocity[lo][0], velocity[j][0]],
        vy: [velocity[lo][1], velocity[j][1]],
        vz: [velocity[lo][2], velocity[j][2]],
      },
      0,
      1,
      along,
      j > lo ? c.t[j] - c.t[lo] : 1,
    );
  const orbit = between(c.position, c.velocity);
  const scene =
    c.scenePosition && c.sceneVelocity && j < c.scenePosition.length
      ? between(c.scenePosition, c.sceneVelocity)
      : undefined;
  return {
    id: c.id,
    orbitRelativePosition: orbit.position,
    orbitRelativeVelocity: orbit.velocity,
    ...(scene
      ? {
          relativePosition: scene.position,
          relativeVelocity: scene.velocity,
          ...(c.sceneStill ? { sceneStill: true as const } : {}),
        }
      : {}),
  };
}

/** One figure of the live run: the three the reckoning of flight and orbit models. */
export const FIGURES = [
  "altitudeAsl",
  "orbitalSpeed",
  "meanAnomalyAtEpoch",
  "orbitRelativePosition",
  "orbitRelativeVelocity",
  "labData",
] as const;

/** The figure of one field a prediction model publishes of a Topic: how far the run's amount has been from the amount read there. */
export type PublishedFigure = `published:${string}`;

export type Figure = (typeof FIGURES)[number] | PublishedFigure;

/** The name a published row's miss is kept under: its field, with the list it is in when it is a field of a list inside each entry. */
export const figureField = (row: {
  readonly field: string;
  readonly within?: { readonly list: string };
}) => (row.within ? `${row.within.list}.${row.field}` : row.field);

/** The figure that measures how far the run misses `field` of `topic`, for every entry of a list payload together. */
export const publishedFigure = (
  topic: string,
  field: string,
): PublishedFigure => `published:${topic}:${field}`;

/** The most each figure has differed so far at a lead time or nearer. A figure with no measurement is absent. */
export type Spread = Readonly<Partial<Record<Figure, number>>>;

/** What tells the regime a craft is in: how deep the air is, whether a throttle is held, whether it rests. */
export interface RegimeInputs {
  /** Metres above the datum below which the craft is in the body's air. */
  depth: number;
  /** The throttle held now. */
  throttle: number;
  resting: boolean;
}

/** The regime of a craft at `altitude`: a craft at rest, in the air, under thrust, or coasting. */
export function regimeFor(
  altitude: number,
  { depth, throttle, resting }: RegimeInputs,
): string {
  if (resting) return "rest";
  if (altitude < depth) return "air";
  return throttle > 0 ? "thrust" : "coast";
}

/** One measured difference: how far ahead of the run's start the reading was, and how far off. */
export interface Step {
  lead: number;
  residual: number;
}

/** The measured differences by regime and figure, each as the steps that raise the running maximum. */
export type Steps = Readonly<Record<string, readonly Step[]>>;

/** The spread at `lead` in `regime` from measured `steps`, or `undefined` where none lies at that lead or nearer. */
export function spreadOf(
  steps: Steps,
  regime: string,
  lead: number,
): Spread | undefined {
  const out: Partial<Record<Figure, number>> = {};
  const prefix = `${regime}\0`;
  for (const [key, kept] of Object.entries(steps)) {
    if (!key.startsWith(prefix)) continue;
    const nearer = kept.filter((s) => s.lead <= lead);
    if (nearer.length === 0) continue;
    out[key.slice(prefix.length) as Figure] = nearer.reduce(
      (m, s) => Math.max(m, s.residual),
      0,
    );
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

/**
 * The live run as a screen with no simulation of its own is sent it: the
 * figures of each sample, what the run takes for granted, how it ends, and
 * what has been measured of how far it misses. `generation` counts the runs
 * the sending screen has flown, and rises with each, so a screen can tell a
 * run it holds from a newer one.
 *
 * @category Testing
 */
export interface RelayedRun {
  /** How many runs the sending screen has flown, rising with each. */
  generation: number;
  /** Game time the run starts at, in seconds. */
  startUt: number;
  /** Game time the run ends at, in seconds. */
  endUt: number;
  /** Why the run ends where it does, in a sentence. */
  endReason: string;
  /** What the run takes for granted that the game may not bear out, one sentence each. */
  gaps: readonly string[];
  /** True when the run ends on something the craft does, false when it ends for want of time. */
  terminal: boolean;
  /** Why the run states nothing at all, when it cannot be flown. */
  notKnown?: string;
  /** The target's place at each sample, when the run states one. */
  target?: TargetColumns;
  /** Why the run states no target figures for a target that is set. */
  targetNotKnown?: string;
  /** The amounts of the stores the models keep at each resource sample, when the run kept any. */
  stores?: StoreColumns;
  /** The delay along the route home at each evaluated sample, or why the run states none. */
  delay?: DelayColumns | { notKnown: string };
  /** The few figures of each sample the run's reckoning reads. */
  columns: SampleColumns;
  /** How the run ends, where it ends at the craft coming down or being left on an orbit. */
  outcome?: LiveRunOutcome;
  /** What the run predicts happens to the craft, in the order it happens. */
  events?: readonly LiveRunEvent[];
  /** The moment a part comes nearest the temperature it survives. */
  peakHeat?: LiveRunPeakHeat;
  /** The greatest speed the parachutes still closed are safe to open at, height by height. */
  chuteSafe?: readonly LiveRunChuteSafe[];
  /** What tells the regime the craft is in at a height. */
  regime: RegimeInputs;
  /** The measured differences between the run and the readings, by regime and figure. */
  steps: Steps;
  /** The run of the craft at rest from where this one brings it down, when one was flown. */
  after?: RelayedRun;
}

/** The larger of two measured errors, figure by figure. */
function widerOf(
  a: LiveRunSpread | undefined,
  b: LiveRunSpread | undefined,
): LiveRunSpread | undefined {
  if (!a || !b) return a ?? b;
  const wider: Record<string, number | undefined> = { ...a };
  for (const [figure, most] of Object.entries(b))
    if (most !== undefined) wider[figure] = Math.max(wider[figure] ?? 0, most);
  return wider;
}

/**
 * One run made of two, where `next` starts from the state `first` ends in:
 * read from `first` up to its end and from `next` after it. It ends where
 * `next` does and keeps the outcome of `first`, such as the touchdown the
 * craft is at rest after. Past the end of `first` the measured error is never
 * less than it was there. Used for a craft predicted to have come down before
 * the news of it could have arrived.
 *
 * @category Reckoners
 */
export function joinRuns(first: LiveRun, next: LiveRun): LiveRun {
  const on = (ut: number) => (ut > first.endUt ? next : first);
  const atEnd = first.spreadAt(first.endUt);
  const events = [...(first.events ?? []), ...(next.events ?? [])];
  return {
    startUt: first.startUt,
    endUt: next.endUt,
    endReason: next.endReason,
    ...(next.endsForWantOfTime ? { endsForWantOfTime: true } : {}),
    gaps: [...new Set([...first.gaps, ...next.gaps])],
    stateAt: (ut) => on(ut).stateAt(ut),
    figuresAt: (ut) => on(ut).figuresAt?.(ut),
    ...(first.outcome ? { outcome: first.outcome } : {}),
    ...(events.length > 0 ? { events } : {}),
    ...(first.peakHeat ? { peakHeat: first.peakHeat } : {}),
    ...(first.chuteSafe ? { chuteSafe: first.chuteSafe } : {}),
    ...(first.storeAt || next.storeAt
      ? {
          storeAt: (ut: number, resource: string) =>
            on(ut).storeAt?.(ut, resource),
        }
      : {}),
    spreadAt: (ut) =>
      ut > first.endUt ? widerOf(atEnd, next.spreadAt(ut)) : first.spreadAt(ut),
    ...(first.targetAt || next.targetAt
      ? { targetAt: (ut: number) => on(ut).targetAt?.(ut) }
      : {}),
    ...(first.targetNotKnown === undefined
      ? {}
      : { targetNotKnown: first.targetNotKnown }),
    ...((first.targetEndReason ?? next.targetEndReason)
      ? { targetEndReason: first.targetEndReason ?? next.targetEndReason }
      : {}),
    ...(first.delayAt || next.delayAt
      ? { delayAt: (ut: number) => on(ut).delayAt?.(ut) }
      : {}),
  };
}

/** A run built from what was relayed, read the way the run it came from is. */
export function runFromRelay(relayed: RelayedRun): LiveRun {
  const run = oneFromRelay(relayed);
  return relayed.after ? joinRuns(run, runFromRelay(relayed.after)) : run;
}

function oneFromRelay(relayed: RelayedRun): LiveRun {
  const { columns, regime, steps, startUt } = relayed;
  const stateAt = (ut: number) =>
    ut > relayed.endUt + 1e-9
      ? undefined
      : stateAtColumns(columns, ut - startUt);
  return {
    ...(relayed.notKnown === undefined ? {} : { notKnown: relayed.notKnown }),
    startUt,
    endUt: relayed.endUt,
    endReason: relayed.endReason,
    ...(relayed.terminal ? {} : { endsForWantOfTime: true }),
    gaps: relayed.gaps,
    stateAt,
    figuresAt: (ut) =>
      ut > relayed.endUt + 1e-9
        ? undefined
        : figuresAtColumns(columns, ut - startUt),
    ...(relayed.outcome ? { outcome: relayed.outcome } : {}),
    ...(relayed.events ? { events: relayed.events } : {}),
    ...(relayed.peakHeat ? { peakHeat: relayed.peakHeat } : {}),
    ...(relayed.chuteSafe ? { chuteSafe: relayed.chuteSafe } : {}),
    ...(relayed.stores
      ? {
          storeAt: (ut: number, resource: string) =>
            ut > relayed.endUt + 1e-9
              ? undefined
              : storeAtColumns(
                  relayed.stores as StoreColumns,
                  ut - startUt,
                  resource,
                ),
        }
      : {}),
    ...(relayed.target
      ? {
          targetAt: (ut: number) =>
            ut > relayed.endUt + 1e-9
              ? undefined
              : targetAtColumns(relayed.target as TargetColumns, ut - startUt),
        }
      : {}),
    ...(relayed.targetNotKnown === undefined
      ? {}
      : { targetNotKnown: relayed.targetNotKnown }),
    ...(relayed.delay
      ? {
          delayAt: (ut: number) => {
            const delay = relayed.delay;
            if (!delay || ut > relayed.endUt + 1e-9) return undefined;
            return "t" in delay
              ? delayAtColumns(delay, ut - startUt)
              : { notKnown: delay.notKnown };
          },
        }
      : {}),
    ...(relayed.target?.endReason
      ? { targetEndReason: relayed.target.endReason }
      : {}),
    spreadAt: (ut) => {
      const state = stateAt(ut);
      return state
        ? spreadOf(steps, regimeFor(state.altitudeAsl, regime), ut - startUt)
        : undefined;
    },
  };
}
