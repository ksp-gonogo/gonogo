import {
  type AnsweredStretches,
  type PathStretch,
  usePathStretches,
} from "@ksp-gonogo/core";
import { readBetween, stateOnCoast } from "@ksp-gonogo/prediction";
import { backToMain, SLICE_MS } from "@ksp-gonogo/sitrep-client";
import { isValue, PathSpacing, value } from "@ksp-gonogo/sitrep-sdk";
import {
  type PatchChain,
  type PatchChainArc,
  type PatchChainPoint,
  type SoiCrossing,
  type SoiCrossingKind,
  stateAtEpoch,
  useTelemetryOverlayRouting,
  useTelemetrySourceFor,
} from "@ksp-gonogo/sitrep-sdk/spine";
import {
  useCallback,
  useEffect,
  useMemo,
  useState,
  useSyncExternalStore,
} from "react";

const ORBIT = "vessel.orbit";

/** A run of more moments than this is worked out in slices, so drawing it does not hold the screen. */
const SLICED_FROM = 500;

/** Most points one arc of the run is drawn with; a longer stretch is thinned evenly, keeping its first and last. */
const MOST_POINTS_PER_ARC = 400;

/** The body at a catalogue index, as far as the run needs to know it. */
export interface RunBody {
  name: string;
  /** The name of the body this one orbits, or null for the star. */
  referenceBody: string | null;
}

/** A field of an orbit sample in `unit`, whether it arrives decoded or as a bare number already in it. */
function field(
  payload: unknown,
  key: string,
  unit: string,
): number | undefined {
  if (payload === null || typeof payload !== "object") return undefined;
  const v: unknown = Reflect.get(payload, key);
  if (typeof v === "number") return v;
  return isValue(v)
    ? (v as { in(u: string): { valueOf(): number } }).in(unit).valueOf()
    : undefined;
}

function sameBody(a: string, b: string): boolean {
  return a.trim().toLowerCase() === b.trim().toLowerCase();
}

function thinned<T>(points: readonly T[]): T[] {
  if (points.length <= MOST_POINTS_PER_ARC) return [...points];
  const step = (points.length - 1) / (MOST_POINTS_PER_ARC - 1);
  return Array.from(
    { length: MOST_POINTS_PER_ARC },
    (_, i) => points[Math.round(i * step)] as T,
  );
}

interface OrbitElements {
  sma: number;
  ecc: number;
  inc: number;
  lan: number;
  argPe: number;
  meanAnomalyAtEpoch: number;
  epoch: number;
  mu: number;
}

/** Fewest steps an orbit's own period is drawn in, and most points added between two moments of the run. */
const STEPS_PER_PERIOD = 64;
const MOST_BETWEEN = 256;

/** Two moments further apart than this, in radians about their body, are too far apart for a curve through them to be the path. */
const FURTHEST_TURN = Math.PI / 3;

/** One moment of the run: the craft's orbit about a body at the moment's own time, with the place and speed that orbit gives there. */
interface Moment {
  body: RunBody;
  bodyIndex: number;
  elements: OrbitElements;
  epoch: number;
  state: NonNullable<ReturnType<typeof stateAtEpoch>>;
}

/** The stretch between two moments of the run, which the provider is asked for. */
interface Span {
  key: string;
  from: Moment;
  toUt: number;
  /** The curve through both moments, read until the provider answers. Absent where they are too far apart for it, or about two bodies. */
  curve?: ReturnType<typeof readBetween>;
  /** The instants of the stretch that could be drawn, counting both its ends. */
  points: number;
}

/** A point the run is drawn at: a moment's own place, or an instant of the stretch after one. */
type DrawnPoint =
  | { ut: number; at: PatchChainPoint }
  | { ut: number; span: Span };

/** The run about one body after another, each with the points it is drawn at. */
export interface PlannedRun {
  legs: { body: RunBody; points: DrawnPoint[] }[];
}

/** The instants after a moment, up to and including `until`, at which the coast from it is drawn, spaced a fraction of its period apart. */
function timesBetween(
  moment: { elements: OrbitElements; epoch: number },
  until: number,
): number[] {
  const { sma, mu } = moment.elements;
  const n = Math.sqrt(mu / Math.abs(sma) ** 3);
  if (!Number.isFinite(n) || n <= 0) return [];
  const step = (2 * Math.PI) / n / STEPS_PER_PERIOD;
  const span = until - moment.epoch;
  const count = Math.min(MOST_BETWEEN, Math.ceil(span / step) - 1);
  return Array.from(
    { length: Math.max(0, count) + 1 },
    (_, k) => moment.epoch + (span * (k + 1)) / (Math.max(0, count) + 1),
  );
}

/** The angle at the body's centre between two moments about it. */
function turnBetween(from: Moment, to: Moment): number {
  const [a, b] = [from.state.pos, to.state.pos];
  const dot = a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const cos = dot / (Math.hypot(...a) * Math.hypot(...b));
  return Math.acos(Math.min(1, Math.max(-1, cos)));
}

/** The curve through the places and speeds of two moments about one body, or undefined where they are too far apart for it to be the path. */
function curveBetween(from: Moment, to: Moment): Span["curve"] {
  const { sma, ecc, mu } = from.elements;
  const halfPeriod = Math.PI * Math.sqrt(Math.abs(sma) ** 3 / mu);
  if (ecc < 1 && to.epoch - from.epoch > halfPeriod) return undefined;
  if (turnBetween(from, to) > FURTHEST_TURN) return undefined;
  return readBetween(
    [from, to].map(({ epoch, state }) => ({
      ut: epoch,
      position: state.pos,
      velocity: state.vel,
    })),
  );
}

function crossingBetween(
  from: RunBody,
  to: RunBody,
): { kind: SoiCrossingKind; body: string } | null {
  if (to.referenceBody !== null && sameBody(to.referenceBody, from.name))
    return { kind: "encounter", body: to.name };
  if (from.referenceBody !== null && sameBody(from.referenceBody, to.name))
    return { kind: "escape", body: from.name };
  return null;
}

/**
 * The points a Planning run is drawn at, as a sequence of steps, one per moment
 * of the run, so a caller with a long run can hand the screen back between
 * them. Each moment is the craft's orbit about one body at its own epoch; the
 * craft's place at that epoch is placed against the frame body where the
 * catalogue has the orbit's body at that instant, and a run of moments about
 * one body is one leg. The instants between two moments far apart are left for
 * the propagation provider to place. A moment whose body has no place in the
 * frame is left out. Null when the run places nothing.
 */
export function* plannedRunSteps(
  samples: readonly { payload: unknown }[],
  frameBodyName: string,
  bodyAt: (index: number) => RunBody | undefined,
  offsetAt: (bodyName: string, ut: number) => PatchChainPoint | null,
): Generator<void, PlannedRun | null> {
  const moments: Moment[] = [];
  for (const { payload } of samples) {
    const index = field(payload, "referenceBodyIndex", "1");
    const body = index === undefined ? undefined : bodyAt(index);
    const sma = field(payload, "sma", "m");
    const ecc = field(payload, "ecc", "1");
    const inc = field(payload, "inc", "°");
    const lan = field(payload, "lan", "°") ?? 0;
    const argPe = field(payload, "argPe", "°") ?? 0;
    const meanAnomalyAtEpoch = field(payload, "meanAnomalyAtEpoch", "rad");
    const epoch = field(payload, "epoch", "ut");
    const mu = field(payload, "mu", "m³/s²");
    if (
      index === undefined ||
      body === undefined ||
      sma === undefined ||
      ecc === undefined ||
      inc === undefined ||
      meanAnomalyAtEpoch === undefined ||
      epoch === undefined ||
      mu === undefined
    )
      continue;
    const elements = {
      sma,
      ecc,
      inc,
      lan,
      argPe,
      meanAnomalyAtEpoch,
      epoch,
      mu,
    };
    const state = stateAtEpoch(elements);
    if (state !== null)
      moments.push({ body, bodyIndex: index, epoch, elements, state });
  }

  const legs: PlannedRun["legs"] = [];
  for (let i = 0; i < moments.length; i++) {
    yield;
    const moment = moments[i] as Moment;
    const at = inFrame(
      moment.state.pos,
      moment.body,
      moment.epoch,
      frameBodyName,
      offsetAt,
    );
    if (!at) continue;
    const last = legs[legs.length - 1];
    const leg =
      last && sameBody(last.body.name, moment.body.name)
        ? last
        : legs[legs.push({ body: moment.body, points: [] }) - 1];
    if (leg === undefined) continue;
    leg.points.push({ ut: moment.epoch, at });
    /* A coast is recorded thinly, so the stretch to the next moment is drawn along the path the provider flies between them. */
    const next = moments[i + 1];
    if (next === undefined || next.epoch <= moment.epoch) continue;
    const times = timesBetween(moment, next.epoch);
    const sameLeg = sameBody(next.body.name, moment.body.name);
    const curve = sameLeg ? curveBetween(moment, next) : undefined;
    const span: Span = {
      key: [
        moment.bodyIndex,
        moment.epoch,
        next.epoch,
        moment.elements.sma,
        moment.elements.ecc,
        moment.elements.meanAnomalyAtEpoch,
      ].join("|"),
      from: moment,
      toUt: next.epoch,
      points: times.length + 1,
      ...(curve ? { curve } : {}),
    };
    /* The next moment about the same body draws its own place at `next.epoch`, and one about another body is where this leg ends. */
    const entry = sameLeg
      ? null
      : inFrame(next.state.pos, next.body, next.epoch, frameBodyName, offsetAt);
    if (sameLeg || entry) times.pop();
    for (const ut of times) leg.points.push({ ut, span });
    if (entry) leg.points.push({ ut: next.epoch, at: entry });
  }
  if (legs.length === 0) return null;
  return {
    legs: legs.map((leg) => ({ ...leg, points: thinned(leg.points) })),
  };
}

/** A place about `body` as one about the frame body, or null where the body has none in the frame at `ut`. */
function inFrame(
  pos: readonly [number, number, number],
  body: RunBody,
  ut: number,
  frameBodyName: string,
  offsetAt: (bodyName: string, ut: number) => PatchChainPoint | null,
): PatchChainPoint | null {
  const origin = sameBody(body.name, frameBodyName)
    ? { x: 0, y: 0, z: 0 }
    : offsetAt(body.name, ut);
  return (
    origin && {
      x: pos[0] + origin.x,
      y: pos[1] + origin.y,
      z: pos[2] + origin.z,
    }
  );
}

/** Every stretch the run is drawn over, each with the ask for the path along it. */
export function plannedRunStretches(run: PlannedRun): PathStretch[] {
  const drawn = new Map<string, Span>();
  for (const leg of run.legs)
    for (const point of leg.points)
      if ("span" in point) drawn.set(point.span.key, point.span);
  return [...drawn.values()].map(({ key, from, toUt, points }) => ({
    key,
    ask: {
      bodyIndex: from.bodyIndex,
      mu: from.elements.mu,
      ut: from.state.ut,
      toUt,
      pos: from.state.pos,
      vel: from.state.vel,
      maxPoints: points,
      spacing: PathSpacing.EvenTime,
    },
  }));
}

/**
 * The path a Planning run flies, as the arcs and sphere-of-influence crossings
 * System View draws about its frame body, in metres from that body's centre.
 * Where the body changes, a crossing is marked at the first place about the new
 * one. A stretch the provider has not answered is drawn as the curve through
 * the moments either side of it, or as a gap between two arcs where those are
 * too far apart to say what lies between.
 */
export function plannedRunChain(
  run: PlannedRun,
  frameBodyName: string,
  offsetAt: (bodyName: string, ut: number) => PatchChainPoint | null,
  answered: AnsweredStretches,
): PatchChain {
  const arcs: PatchChainArc[] = [];
  const crossings: SoiCrossing[] = [];
  run.legs.forEach((leg, patchIndex) => {
    const before = run.legs[patchIndex - 1];
    const crossing = before ? crossingBetween(before.body, leg.body) : null;
    let points: PatchChainPoint[] = [];
    const pieces = [points];
    for (const point of leg.points) {
      const at =
        "at" in point
          ? point.at
          : spanPlace(point, leg.body, frameBodyName, offsetAt, answered);
      if (at) {
        points.push(at);
        continue;
      }
      if (points.length === 0) continue;
      points = [];
      pieces.push(points);
    }
    /* One place with a gap on either side draws nothing, so it is kept only where the leg has nothing else. */
    const lines = pieces.filter((piece) => piece.length > 1);
    const kept = lines.length > 0 ? lines : pieces.slice(0, 1);
    kept.forEach((piece, i) => {
      arcs.push({
        patchIndex,
        referenceBody: leg.body.name,
        isCurrent: false,
        points: piece,
        startCrossing: i === 0 ? (crossing?.kind ?? null) : null,
      });
    });
    const first = leg.points[0];
    if (crossing && first && "at" in first)
      crossings.push({
        ...first.at,
        kind: crossing.kind,
        body: crossing.body,
        ut: value("ut", first.ut),
        patchIndex,
      });
  });
  return { arcs, crossings };
}

/** Where the craft is at an instant between two moments: on the provider's path, or on the curve through both until it answers. Null where neither says. */
function spanPlace(
  { ut, span }: { ut: number; span: Span },
  body: RunBody,
  frameBodyName: string,
  offsetAt: (bodyName: string, ut: number) => PatchChainPoint | null,
  answered: AnsweredStretches,
): PatchChainPoint | null {
  const coast = answered.get(span.key);
  if (!coast) {
    const read = span.curve?.(ut);
    return read
      ? inFrame(read.position, body, ut, frameBodyName, offsetAt)
      : null;
  }
  const end = coast.states[coast.states.length - 1]?.t ?? ut;
  /* The provider's last instant can fall a rounding short of the one asked for. */
  const state = stateOnCoast(coast, ut - end < 1e-3 ? Math.min(ut, end) : ut);
  return state ? inFrame(state.pos, body, ut, frameBodyName, offsetAt) : null;
}

const NO_STRETCHES: readonly PathStretch[] = [];

/** Every step of a run at once. */
export function wholeRun(
  steps: Generator<void, PlannedRun | null>,
): PlannedRun | null {
  for (;;) {
    const step = steps.next();
    if (step.done) return step.value;
  }
}

/**
 * The Planning run's path about the frame body, from the run's own
 * `vessel.orbit` moments and the propagation provider's path between them, or
 * null outside Planning or while the run holds none.
 * Useful for drawing the predicted path on System View the way Ground Track
 * draws it. Used by System View.
 */
export function usePlannedRun(
  frameBodyName: string | null,
  bodyAt: (index: number) => RunBody | undefined,
  offsetAt: (bodyName: string, ut: number) => PatchChainPoint | null,
): PatchChain | null {
  const planning = useTelemetryOverlayRouting()?.mode === "planning";
  const { store } = useTelemetrySourceFor(ORBIT);
  const subscribe = useCallback(
    (cb: () => void) => (store ? store.subscribeFrame(cb) : () => {}),
    [store],
  );
  const held = useSyncExternalStore(subscribe, () =>
    store
      ? (store.sampleRange(ORBIT, Number.NEGATIVE_INFINITY, Infinity)?.length ??
        0)
      : 0,
  );
  const large = held > SLICED_FROM;
  const [sliced, setSliced] = useState<PlannedRun | null>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `held` changes when the store holds another sample, which is when the range must be read again
  const direct = useMemo(
    () =>
      !planning || large || store === undefined || frameBodyName === null
        ? null
        : wholeRun(
            plannedRunSteps(
              store.sampleRange<unknown>(
                ORBIT,
                Number.NEGATIVE_INFINITY,
                Infinity,
              ) ?? [],
              frameBodyName,
              bodyAt,
              offsetAt,
            ),
          ),
    [planning, large, store, held, frameBodyName, bodyAt, offsetAt],
  );
  // biome-ignore lint/correctness/useExhaustiveDependencies: `held` changes when the store holds another sample, which is when the range must be read again
  useEffect(() => {
    if (!large || !planning || store === undefined || frameBodyName === null)
      return;
    let wanted = true;
    const steps = plannedRunSteps(
      store.sampleRange<unknown>(ORBIT, Number.NEGATIVE_INFINITY, Infinity) ??
        [],
      frameBodyName,
      bodyAt,
      offsetAt,
    );
    void (async () => {
      let sliceEnds = performance.now() + SLICE_MS;
      for (;;) {
        const step = steps.next();
        if (step.done) {
          if (wanted) setSliced(step.value);
          return;
        }
        if (performance.now() < sliceEnds) continue;
        await backToMain();
        if (!wanted) return;
        sliceEnds = performance.now() + SLICE_MS;
      }
    })();
    return () => {
      wanted = false;
    };
  }, [planning, large, store, held, frameBodyName, bodyAt, offsetAt]);
  const run = !large ? direct : planning ? sliced : null;
  const stretches = useMemo(
    () => (run === null ? NO_STRETCHES : plannedRunStretches(run)),
    [run],
  );
  const answered = usePathStretches(stretches);
  return useMemo(
    () =>
      run === null || frameBodyName === null
        ? null
        : plannedRunChain(run, frameBodyName, offsetAt, answered),
    [run, frameBodyName, offsetAt, answered],
  );
}
