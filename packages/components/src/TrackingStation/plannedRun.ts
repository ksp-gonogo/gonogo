import { isValue, value } from "@ksp-gonogo/sitrep-sdk";
import {
  type PatchChain,
  type PatchChainArc,
  type PatchChainPoint,
  type SoiCrossing,
  type SoiCrossingKind,
  stateAtEpoch,
  useTelemetryOverlay,
  useTelemetrySourceFor,
} from "@ksp-gonogo/sitrep-sdk/spine";
import { useCallback, useMemo, useSyncExternalStore } from "react";

const ORBIT = "vessel.orbit";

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
  const groups: { body: RunBody; points: PatchChainPoint[]; ut: number[] }[] =
    [];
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
    const state = stateAtEpoch({
      sma,
      ecc,
      inc,
      lan,
      argPe,
      meanAnomalyAtEpoch,
      epoch,
      mu,
    });
    if (state === null) continue;
    const origin = sameBody(body.name, frameBodyName)
      ? { x: 0, y: 0, z: 0 }
      : offsetAt(body.name, epoch);
    if (origin === null) continue;
    const point = {
      x: state.pos[0] + origin.x,
      y: state.pos[1] + origin.y,
      z: state.pos[2] + origin.z,
    };
    const last = groups[groups.length - 1];
    if (last && sameBody(last.body.name, body.name)) {
      last.points.push(point);
      last.ut.push(epoch);
    } else groups.push({ body, points: [point], ut: [epoch] });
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
  const planning = useTelemetryOverlay()?.mode === "planning";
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
  // biome-ignore lint/correctness/useExhaustiveDependencies: `held` changes when the store holds another sample, which is when the range must be read again
  return useMemo(
    () =>
      !planning || store === undefined || frameBodyName === null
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
    [planning, store, held, frameBodyName, bodyAt, offsetAt],
  );
}
