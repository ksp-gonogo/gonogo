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

/** The same conic, stated at `ut`, which the sdk then places there. */
function advanced(e: OrbitElements, ut: number): OrbitElements {
  const n = Math.sqrt(e.mu / Math.abs(e.sma) ** 3);
  return {
    ...e,
    epoch: ut,
    meanAnomalyAtEpoch: e.meanAnomalyAtEpoch + n * (ut - e.epoch),
  };
}

/** The instants after a moment, up to and including `until`, at which its conic is drawn, spaced a fraction of its period apart. */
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
 * Each moment of the run is a conic about one body at its own epoch; the
 * craft's place at that epoch is placed against the frame body where the
 * catalogue has the conic's body at that instant, and a run of moments about
 * one body is one arc. Where the body changes, a crossing is marked at the
 * first place about the new one. A moment whose body has no place in the frame
 * is left out.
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
  const moments: {
    body: RunBody;
    elements: OrbitElements;
    epoch: number;
  }[] = [];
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
    moments.push({
      body,
      epoch,
      elements: { sma, ecc, inc, lan, argPe, meanAnomalyAtEpoch, epoch, mu },
    });
  }

  const groups: { body: RunBody; points: PatchChainPoint[]; ut: number[] }[] =
    [];
  const place = (
    body: RunBody,
    elements: OrbitElements,
    ut: number,
  ): PatchChainPoint | null => {
    const state = stateAtEpoch(elements);
    if (state === null) return null;
    const origin = sameBody(body.name, frameBodyName)
      ? { x: 0, y: 0, z: 0 }
      : offsetAt(body.name, ut);
    if (origin === null) return null;
    return {
      x: state.pos[0] + origin.x,
      y: state.pos[1] + origin.y,
      z: state.pos[2] + origin.z,
    };
  };
  for (let i = 0; i < moments.length; i++) {
    yield;
    const moment = moments[i] as (typeof moments)[number];
    const point = place(moment.body, moment.elements, moment.epoch);
    if (point === null) continue;
    const last = groups[groups.length - 1];
    const group =
      last && sameBody(last.body.name, moment.body.name)
        ? last
        : groups[groups.push({ body: moment.body, points: [], ut: [] }) - 1];
    if (group === undefined) continue;
    group.points.push(point);
    group.ut.push(moment.epoch);
    /* A coast is recorded thinly, so the moments are drawn joined along the conic the earlier one is on. */
    const next = moments[i + 1];
    if (next === undefined || next.epoch <= moment.epoch) continue;
    const times = timesBetween(moment, next.epoch);
    /* The next moment about the same body draws its own place at `next.epoch`. */
    if (sameBody(next.body.name, moment.body.name)) times.pop();
    for (const ut of times) {
      const between = place(moment.body, advanced(moment.elements, ut), ut);
      if (between === null) continue;
      group.points.push(between);
      group.ut.push(ut);
    }
  }
  if (groups.length === 0) return null;

  const arcs: PatchChainArc[] = [];
  const crossings: SoiCrossing[] = [];
  groups.forEach((group, patchIndex) => {
    const before = groups[patchIndex - 1];
    const crossing = before ? crossingBetween(before.body, group.body) : null;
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
