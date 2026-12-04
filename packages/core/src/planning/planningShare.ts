import type {
  ModeSourceOutput,
  PlanningPilotEvent,
  PlanningResources,
} from "@ksp-gonogo/sitrep-sdk";

/**
 * Everything a screen shows of planning mode: the planning store's state, what
 * the planning source last published, and the resources and pilot events of
 * the run the tiles read. The screen that flies the prediction has it from its
 * own source, and every other screen is sent it.
 */
export interface PlanningShare<S extends SharedState> {
  state: S;
  output: ModeSourceOutput | undefined;
  resources: PlanningResources | undefined;
  pilotEvents: readonly PlanningPilotEvent[] | undefined;
}

/** What the codec reads of the planning store's state: the prediction's run, and the number of the run the tiles read. */
export interface SharedState {
  readonly run: SharedRun;
  readonly centre?: number;
}

type SharedRun =
  | {
      status: "ready";
      prediction: { runs: readonly object[]; centre?: number };
    }
  | { status: string };

/** The fields of an object that changed, and those it no longer has. */
interface KeyPatch {
  set?: Record<string, unknown>;
  drop?: string[];
}

/** The runs of a ready prediction that changed, by their place in it, with every other field of the prediction. */
interface RunsPatch {
  length: number;
  changed: [number, object][];
  rest: Record<string, unknown>;
}

/**
 * What changed in a {@link PlanningShared} between two moments, small enough
 * to send as a prediction gains its runs a batch at a time: a field that kept
 * its value is left out, and of a ready prediction only the runs that changed
 * are carried, and of those only the prediction's main run and the run the
 * tiles read carry their samples and track. `whole` marks one made against
 * nothing, which a screen holding nothing can take.
 */
export interface PlanningShareDelta {
  whole?: true;
  state?: KeyPatch;
  runs?: RunsPatch;
  /** `null` when the source has nothing published. */
  output?: KeyPatch | null;
  resources?: PlanningResources | null;
  pilotEvents?: readonly PlanningPilotEvent[] | null;
}

/* A run's frames build the source's output, which is shared already, so no other screen reads them. */
const HOST_ONLY_RUN_FIELDS = ["frames", "frameSummary"];
/* Another screen reads a run's samples and track off the prediction's main run and the run the tiles read alone. */
const READ_RUN_FIELDS = ["samples", "track"];

/** Whether another screen is sent the samples and track of the run at `index` of `share`'s prediction. */
function readsWhole(
  share: PlanningShare<SharedState>,
  index: number,
  run: object,
): boolean {
  const { run: shared, centre } = share.state;
  const main =
    shared.status === "ready" && "prediction" in shared
      ? shared.prediction.centre
      : undefined;
  return (
    index === 0 ||
    index === main ||
    (centre !== undefined && "run" in run && run.run === centre)
  );
}

function forOthers(run: object, whole: boolean): object {
  const dropped = whole
    ? HOST_ONLY_RUN_FIELDS
    : [...HOST_ONLY_RUN_FIELDS, ...READ_RUN_FIELDS];
  if (!dropped.some((k) => k in run)) return run;
  const kept: Record<string, unknown> = { ...run };
  for (const k of dropped) delete kept[k];
  return kept;
}

function keyPatch(
  before: object | undefined,
  after: object,
  skip?: string,
): KeyPatch | undefined {
  const set: Record<string, unknown> = {};
  const drop: string[] = [];
  const was = new Map<string, unknown>(before ? Object.entries(before) : []);
  for (const [k, v] of Object.entries(after)) {
    if (k === skip || (before && was.get(k) === v)) continue;
    if (v === undefined) {
      if (was.get(k) !== undefined) drop.push(k);
      continue;
    }
    set[k] = v;
  }
  for (const [k, v] of was) if (!(k in after) && v !== undefined) drop.push(k);
  if (Object.keys(set).length === 0 && drop.length === 0) return undefined;
  return {
    ...(Object.keys(set).length > 0 ? { set } : {}),
    ...(drop.length > 0 ? { drop } : {}),
  };
}

function applyKeys<T extends object>(held: T | undefined, patch: KeyPatch): T {
  const next: Record<string, unknown> = { ...held, ...patch.set };
  for (const k of patch.drop ?? []) delete next[k];
  return next as T;
}

const readyRuns = (run: SharedRun) =>
  run.status === "ready" && "prediction" in run
    ? run.prediction.runs
    : undefined;

/**
 * What changed from `before` to `after`, or `undefined` when nothing did.
 * With no `before`, the whole of `after`.
 */
export function planningShareDelta<S extends SharedState>(
  before: PlanningShare<S> | undefined,
  after: PlanningShare<S>,
): PlanningShareDelta | undefined {
  const delta: PlanningShareDelta = before ? {} : { whole: true };
  const was = before ? readyRuns(before.state.run) : undefined;
  const is = readyRuns(after.state.run);
  /* A run is sent again when it changed, and when the tiles moved onto it or off it. */
  const resent = (run: object, i: number) =>
    !before ||
    was?.[i] !== run ||
    readsWhole(before, i, run) !== readsWhole(after, i, run);
  const patchRuns =
    before !== undefined &&
    was !== undefined &&
    is !== undefined &&
    (before.state.run !== after.state.run ||
      is.some((run, i) => resent(run, i)));
  const sameRun = before?.state.run === after.state.run;
  const state = keyPatch(
    before?.state,
    {
      ...after.state,
      run:
        patchRuns || sameRun
          ? before?.state.run
          : runForOthers(after.state.run, after),
    },
    patchRuns ? "run" : undefined,
  );
  if (state) delta.state = state;
  if (patchRuns && is && "prediction" in after.state.run) {
    const changed: [number, object][] = [];
    for (const [i, run] of is.entries())
      if (resent(run, i))
        changed.push([i, forOthers(run, readsWhole(after, i, run))]);
    const { runs: _runs, ...rest } = after.state.run.prediction;
    delta.runs = { length: is.length, changed, rest };
  }
  if (before?.output !== after.output) {
    if (!after.output) delta.output = null;
    else {
      const output = keyPatch(before?.output, after.output);
      if (output) delta.output = output;
    }
  }
  if (before?.resources !== after.resources)
    delta.resources = after.resources ?? null;
  if (before?.pilotEvents !== after.pilotEvents)
    delta.pilotEvents = after.pilotEvents ?? null;
  return Object.keys(delta).some((k) => k !== "whole") || delta.whole
    ? delta
    : undefined;
}

/* `before.state.run` is compared by reference above, so a ready run is stripped only where it is sent. */
function runForOthers(
  run: SharedRun,
  share: PlanningShare<SharedState>,
): SharedRun {
  const runs = readyRuns(run);
  if (!runs || !("prediction" in run)) return run;
  return {
    ...run,
    prediction: {
      ...run.prediction,
      runs: runs.map((r, i) => forOthers(r, readsWhole(share, i, r))),
    },
  };
}

/**
 * `held` with `delta` made to it, or `undefined` when `delta` cannot be made
 * to what is held: a part made against a share the screen does not hold, which
 * the screen then asks for whole.
 */
export function applyPlanningShareDelta<S extends SharedState>(
  held: PlanningShare<S> | undefined,
  delta: PlanningShareDelta,
): PlanningShare<S> | undefined {
  const base = delta.whole ? undefined : held;
  if (!delta.whole && !held) return undefined;
  let state = delta.state ? applyKeys(base?.state, delta.state) : base?.state;
  if (delta.runs) {
    const runs = state ? readyRuns(state.run) : undefined;
    if (!runs) return undefined;
    const next = runs.slice(0, delta.runs.length);
    for (const [i, run] of delta.runs.changed) next[i] = run;
    if (next.length !== delta.runs.length || next.some((r) => !r))
      return undefined;
    state = applyKeys(state, {
      set: {
        run: {
          status: "ready",
          prediction: { ...delta.runs.rest, runs: next },
        },
      },
    });
  }
  if (!state) return undefined;
  const output =
    delta.output === null
      ? undefined
      : delta.output
        ? applyKeys(base?.output, delta.output)
        : base?.output;
  return {
    state,
    output,
    resources:
      delta.resources === undefined
        ? base?.resources
        : (delta.resources ?? undefined),
    pilotEvents:
      delta.pilotEvents === undefined
        ? base?.pilotEvents
        : (delta.pilotEvents ?? undefined),
  };
}

const NUMBER_TAG = "$n";
const MAP_TAG = "$m";

/**
 * `value` in a form that comes back the same through JSON: a number that is
 * not finite is carried by name, a `Map` by its entries, and an `undefined`
 * field is left out.
 */
export function planningToWire(value: unknown): unknown {
  if (typeof value === "number")
    return Number.isFinite(value) ? value : { [NUMBER_TAG]: String(value) };
  if (Array.isArray(value)) return value.map(planningToWire);
  if (value instanceof Map)
    return { [MAP_TAG]: planningToWire([...value.entries()]) };
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value))
      if (v !== undefined) out[k] = planningToWire(v);
    return out;
  }
  return value;
}

/** What {@link planningToWire} was given, from what JSON gave back of it. */
export function planningFromWire(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(planningFromWire);
  if (value && typeof value === "object") {
    const keys = Object.keys(value);
    const tagged = (value as Record<string, unknown>)[NUMBER_TAG];
    if (keys.length === 1 && typeof tagged === "string") return Number(tagged);
    const entries = (value as Record<string, unknown>)[MAP_TAG];
    if (keys.length === 1 && Array.isArray(entries)) {
      const pairs: [unknown, unknown][] = [];
      for (const entry of entries)
        if (Array.isArray(entry))
          pairs.push([planningFromWire(entry[0]), planningFromWire(entry[1])]);
      return new Map(pairs);
    }
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) out[k] = planningFromWire(v);
    return out;
  }
  return value;
}

const isObject = (value: unknown): value is object =>
  typeof value === "object" && value !== null;

const isKeyPatch = (value: unknown): value is KeyPatch =>
  isObject(value) &&
  (!("set" in value) || isObject(value.set)) &&
  (!("drop" in value) ||
    (Array.isArray(value.drop) &&
      value.drop.every((k) => typeof k === "string")));

const isRunsPatch = (value: unknown): value is RunsPatch =>
  isObject(value) &&
  "length" in value &&
  typeof value.length === "number" &&
  "rest" in value &&
  isObject(value.rest) &&
  "changed" in value &&
  Array.isArray(value.changed) &&
  value.changed.every(
    (c) =>
      Array.isArray(c) &&
      c.length === 2 &&
      typeof c[0] === "number" &&
      isObject(c[1]),
  );

/**
 * The {@link PlanningShareDelta} a screen was sent, from what JSON gave back
 * of {@link planningToWire}, or `undefined` when it is not one.
 */
export function planningShareDeltaFromWire(
  value: unknown,
): PlanningShareDelta | undefined {
  const delta = planningFromWire(value);
  if (!isObject(delta)) return undefined;
  if ("whole" in delta && delta.whole !== true) return undefined;
  if ("state" in delta && !isKeyPatch(delta.state)) return undefined;
  if ("runs" in delta && !isRunsPatch(delta.runs)) return undefined;
  if ("output" in delta && delta.output !== null && !isKeyPatch(delta.output))
    return undefined;
  if (
    "pilotEvents" in delta &&
    delta.pilotEvents !== null &&
    !Array.isArray(delta.pilotEvents)
  )
    return undefined;
  if (
    "resources" in delta &&
    delta.resources !== null &&
    !isObject(delta.resources)
  )
    return undefined;
  return delta;
}
