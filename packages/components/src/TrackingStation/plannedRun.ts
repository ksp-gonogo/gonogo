import { readBetween } from "@ksp-gonogo/prediction";
import { backToMain, SLICE_MS } from "@ksp-gonogo/sitrep-client";
import { isValue, value } from "@ksp-gonogo/sitrep-sdk";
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

/** Two moments further apart than this, in radians about their body, are left with a gap between them: the run does not say what path lies there. */
const FURTHEST_TURN = Math.PI / 3;

interface Moment {
  body: RunBody;
  epoch: number;
  elements: OrbitElements;
  state: NonNullable<ReturnType<typeof stateAtEpoch>>;
}

/** The angle at the body's centre between two moments about it. */
function turnBetween(from: Moment, to: Moment): number {
  const [a, b] = [from.state.pos, to.state.pos];
  const dot = a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const cos = dot / (Math.hypot(...a) * Math.hypot(...b));
  return Math.acos(Math.min(1, Math.max(-1, cos)));
}

/**
 * The instants between two moments about one body at which the path is drawn,
 * spaced a fraction of the orbit's period apart, or null where the moments are
 * too far apart for a curve through them to be the path.
 */
function timesBetween(from: Moment, to: Moment): number[] | null {
  const { sma, ecc, mu } = from.elements;
  const period = 2 * Math.PI * Math.sqrt(Math.abs(sma) ** 3 / mu);
  const span = to.epoch - from.epoch;
  if (!(period > 0) || !(span > 0)) return [];
  if (ecc < 1 && span > period / 2) return null;
  if (turnBetween(from, to) > FURTHEST_TURN) return null;
  const count = Math.min(
    MOST_BETWEEN,
    Math.ceil((span / period) * STEPS_PER_PERIOD) - 1,
  );
  return Array.from(
    { length: Math.max(0, count) },
    (_, k) => from.epoch + (span * (k + 1)) / (count + 1),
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
 * The path a Planning run flies, as the arcs and sphere-of-influence crossings
 * System View draws about its frame body, in metres from that body's centre.
 * Each moment of the run states the craft's place and speed about one body at
 * its own epoch. The place is set against the frame body where the catalogue
 * has the moment's body at that instant, and a run of moments about one body is
 * one arc, curved through the places and speeds the run holds. Moments too far
 * apart to say what path lies between them end one arc and start another, so a
 * long wait is drawn as its first turn and not as lines across the orbit. Where the body
 * changes, a crossing is marked at the first place about the new one. A moment
 * whose body has no place in the frame is left out.
 */
export function plannedRunChain(
  samples: readonly { payload: unknown }[],
  frameBodyName: string,
  bodyAt: (index: number) => RunBody | undefined,
  offsetAt: (bodyName: string, ut: number) => PatchChainPoint | null,
): PatchChain | null {
  const steps = plannedRunSteps(samples, frameBodyName, bodyAt, offsetAt);
  for (;;) {
    const step = steps.next();
    if (step.done) return step.value;
  }
}

/**
 * {@link plannedRunChain} as a sequence of steps, one per moment of the run,
 * so a caller with a long run can hand the screen back between them. The
 * result is the chain, or null when the run places nothing.
 */
export function* plannedRunSteps(
  samples: readonly { payload: unknown }[],
  frameBodyName: string,
  bodyAt: (index: number) => RunBody | undefined,
  offsetAt: (bodyName: string, ut: number) => PatchChainPoint | null,
): Generator<void, PatchChain | null> {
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
    if (state !== null) moments.push({ body, epoch, elements, state });
  }

  const groups: { body: RunBody; points: PatchChainPoint[]; ut: number[] }[] =
    [];
  const place = (
    body: RunBody,
    position: readonly [number, number, number],
    ut: number,
  ): PatchChainPoint | null => {
    const origin = sameBody(body.name, frameBodyName)
      ? { x: 0, y: 0, z: 0 }
      : offsetAt(body.name, ut);
    if (origin === null) return null;
    return {
      x: position[0] + origin.x,
      y: position[1] + origin.y,
      z: position[2] + origin.z,
    };
  };
  let gap = false;
  for (let i = 0; i < moments.length; i++) {
    yield;
    const moment = moments[i] as Moment;
    const point = place(moment.body, moment.state.pos, moment.epoch);
    if (point === null) continue;
    const last = groups[groups.length - 1];
    const group =
      last && !gap && sameBody(last.body.name, moment.body.name)
        ? last
        : groups[groups.push({ body: moment.body, points: [], ut: [] }) - 1];
    gap = false;
    if (group === undefined) continue;
    group.points.push(point);
    group.ut.push(moment.epoch);
    const next = moments[i + 1];
    if (next === undefined || next.epoch <= moment.epoch) continue;
    if (!sameBody(next.body.name, moment.body.name)) {
      /* The run enters the next body's sphere of influence at the next moment, so this leg ends there. */
      const entry = place(next.body, next.state.pos, next.epoch);
      if (entry !== null) {
        group.points.push(entry);
        group.ut.push(next.epoch);
      }
      continue;
    }
    /* A coast is recorded thinly, so the path between two moments is read from the places and speeds the run holds at both. */
    const times = timesBetween(moment, next);
    if (times === null) {
      gap = true;
      continue;
    }
    if (times.length === 0) continue;
    const between = readBetween(
      [moment, next].map(({ epoch, state }) => ({
        ut: epoch,
        position: state.pos,
        velocity: state.vel,
      })),
    );
    for (const ut of times) {
      const read = between(ut);
      const drawn = read && place(moment.body, read.position, ut);
      if (!drawn) continue;
      group.points.push(drawn);
      group.ut.push(ut);
    }
  }
  if (groups.length === 0) return null;

  const arcs: PatchChainArc[] = [];
  const crossings: SoiCrossing[] = [];
  groups.forEach((group, patchIndex) => {
    const before = groups[patchIndex - 1];
    const crossing = before ? crossingBetween(before.body, group.body) : null;
    /* One moment with a gap on either side draws nothing, unless it is where the craft enters or leaves a body's leg. */
    const alone =
      group.points.length === 1 &&
      [before, groups[patchIndex + 1]].some(
        (g) => g && sameBody(g.body.name, group.body.name),
      );
    if (!alone)
      arcs.push({
        patchIndex,
        referenceBody: group.body.name,
        isCurrent: false,
        points: thinned(group.points),
        startCrossing: crossing?.kind ?? null,
      });
    const first = group.points[0];
    if (crossing && first)
      crossings.push({
        ...first,
        kind: crossing.kind,
        body: crossing.body,
        ut: value("ut", group.ut[0] ?? 0),
        patchIndex,
      });
  });
  return { arcs, crossings };
}

/**
 * The Planning run's path about the frame body, from the run's own
 * `vessel.orbit` moments, or null outside Planning or while the run holds none.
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
  const [sliced, setSliced] = useState<PatchChain | null>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `held` changes when the store holds another sample, which is when the range must be read again
  const direct = useMemo(
    () =>
      !planning || large || store === undefined || frameBodyName === null
        ? null
        : plannedRunChain(
            store.sampleRange<unknown>(
              ORBIT,
              Number.NEGATIVE_INFINITY,
              Infinity,
            ) ?? [],
            frameBodyName,
            bodyAt,
            offsetAt,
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
  if (!large) return direct;
  return planning ? sliced : null;
}
