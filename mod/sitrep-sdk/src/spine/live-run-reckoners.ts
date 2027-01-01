import { CommsDelaySource } from "../__generated__/contract";
import {
  getPredictionModels,
  onPredictionModelsChange,
  type PredictionPublishedField,
} from "../api/prediction-models";
import type { ModelledField, ReckonedBands, UncertaintyBand } from "../reading";
import type { TopicId, TopicPayload } from "../topics";
import { dynamicValue } from "../unit-system/value";
import {
  LIVE_RUN_INPUT,
  type LiveRun,
  type LiveRunSpread,
  liveRunForReading,
  noteLiveRunAskedPast,
} from "./live-run";
import { figureField, publishedFigure } from "./live-run-relay";
import {
  instantOfLiveRun,
  type RunInstant,
} from "./prediction-adapter/instant";
import { answeredRows, type PredictedTopic } from "./prediction-adapter/table";
import { answeredFields, readingFields } from "./prediction-adapter/values";
import { CORE_RECKONER_OWNER, registerReckoner } from "./reckoners";
import { components, finite } from "./vector-parts";

const fields = (paths: readonly string[]): readonly ModelledField[] => [
  { path: "", basis: "live-run" },
  ...paths.map((path) => ({ path, basis: "live-run" as const })),
];

type Declined = {
  declined: {
    reason: "input-absent" | "beyond-horizon" | "model-inapplicable";
    input?: string;
    resolvesByWaiting?: boolean;
    note?: string;
  };
};

type Answer = { run: LiveRun } | Declined;

/**
 * `run` with every instant past its end read as its end. Only for a run that
 * ends with the craft on the ground, which goes no further: anywhere else the
 * craft moves on and its last state is soon not where it is.
 */
function heldAtItsEnd(run: LiveRun): LiveRun {
  const within = (ut: number) => Math.min(ut, run.endUt);
  const { figuresAt, storeAt, targetAt, delayAt } = run;
  return {
    ...run,
    stateAt: (ut) => run.stateAt(within(ut)),
    spreadAt: (ut) => run.spreadAt(within(ut)),
    ...(figuresAt ? { figuresAt: (ut) => figuresAt(within(ut)) } : {}),
    ...(storeAt
      ? { storeAt: (ut, resource) => storeAt(within(ut), resource) }
      : {}),
    ...(targetAt ? { targetAt: (ut) => targetAt(within(ut)) } : {}),
    ...(delayAt ? { delayAt: (ut) => delayAt(within(ut)) } : {}),
  };
}

/** Whether `run` brings the craft down and goes no further than that. */
const endsOnTheGround = (run: LiveRun): boolean =>
  run.outcome?.kind === "impact" && run.endUt <= run.outcome.ut;

/**
 * The run that stands, or why the modelled values are not known at `at`, for
 * a reading taken at `readAt`. Past the landing a run ends at, its last state
 * stands until the craft is read at a later time than that.
 */
function runFor(at: number, readAt: number): Answer {
  const run = liveRunForReading();
  if (!run)
    return {
      declined: {
        reason: "input-absent",
        input: LIVE_RUN_INPUT,
        note: "no live run has been flown from the latest readings yet",
      },
    };
  if (run.notKnown !== undefined)
    return {
      declined: {
        reason: "model-inapplicable",
        input: LIVE_RUN_INPUT,
        note: `the live run could not be flown: ${run.notKnown}`,
      },
    };
  if (at > run.endUt) {
    noteLiveRunAskedPast(at);
    if (endsOnTheGround(run) && readAt <= run.endUt)
      return { run: heldAtItsEnd(run) };
    return {
      declined: {
        reason: "beyond-horizon",
        input: LIVE_RUN_INPUT,
        ...(run.endsForWantOfTime ? { resolvesByWaiting: true } : {}),
        note: `the live run ends here: ${run.endReason}`,
      },
    };
  }
  return { run };
}

const NOT_COVERED: Declined = {
  declined: {
    reason: "input-absent",
    input: LIVE_RUN_INPUT,
    note: "the live run does not cover this instant",
  },
};

/** The fields of `topic` at `instant` as a reading of that Topic holds them. */
const valuesOf = <Topic extends PredictedTopic>(
  topic: Topic,
  instant: RunInstant,
) => readingFields(topic, instant) as Partial<TopicPayload<Topic>>;

/** The columns a live run measures its own error in. */
const MEASURED: readonly string[] = [
  "altitudeAsl",
  "orbitalSpeed",
  "meanAnomalyAtEpoch",
] satisfies (keyof LiveRunSpread)[];

/**
 * A band about each field of `topic` the run has measured its own error for:
 * the largest difference seen at this lead or shorter between what a run said
 * and what was then read.
 */
function bandsOf(
  topic: PredictedTopic,
  run: LiveRun,
  ut: number,
): ReckonedBands | undefined {
  const instant = instantOfLiveRun(run, ut);
  const spread = run.spreadAt(ut) as
    | Readonly<Record<string, number | undefined>>
    | undefined;
  if (!instant || !spread) return undefined;
  const bands: Record<string, UncertaintyBand | undefined> = {};
  for (const [field, row] of answeredRows(topic)) {
    const centre = instant[row.column];
    const half = spread[row.column];
    if (row.via !== undefined || row.unit === undefined) continue;
    if (!MEASURED.includes(row.column) || typeof centre !== "number") continue;
    bands[field] =
      half === undefined
        ? undefined
        : {
            value: dynamicValue(row.unit, centre),
            lo: dynamicValue(row.unit, centre - half),
            hi: dynamicValue(row.unit, centre + half),
            kind: "measured",
          };
  }
  return Object.keys(bands).length === 0 ? undefined : bands;
}

/** `instant` with every figure not a number, for an instant inside the run's span that the run holds no sample at. */
function notANumber(instant: RunInstant): RunInstant {
  return Object.assign(
    { ...instant },
    Object.fromEntries(
      Object.entries(instant)
        .filter(([, held]) => typeof held === "number")
        .map(([column]) => [column, Number.NaN]),
    ),
  );
}

/** `vessel.flight`, the figures of the live run at the instant shown. */
function registerLiveFlight(): void {
  registerReckoner("vessel.flight", CORE_RECKONER_OWNER, {
    deps: [],
    reckon(point, _deps, frame) {
      const answer = runFor(frame.reckonUt, point.validAt);
      if ("declined" in answer) return answer;
      const { run } = answer;
      const here = instantOfLiveRun(run, frame.reckonUt);
      if (!here) return NOT_COVERED;
      return {
        gaps: run.gaps,
        modelled: fields(answeredFields("vessel.flight", here)),
        reckon: (ut) =>
          valuesOf(
            "vessel.flight",
            instantOfLiveRun(run, ut) ?? notANumber(here),
          ),
        bandAt: (ut) => bandsOf("vessel.flight", run, ut),
      };
    },
  });
}

/**
 * A Topic whose reading is one object: the fields the live run holds at the
 * instant shown, over the reading's own for every field the run does not hold.
 */
function registerLiveFields(
  topic: "vessel.propulsion" | "dv.summary" | "vessel.thermal",
): void {
  registerReckoner(topic, CORE_RECKONER_OWNER, {
    deps: [],
    reckon(point, _deps, frame) {
      const observed = point.payload;
      if (observed == null)
        return { declined: { reason: "input-absent", input: `@${topic}` } };
      const answer = runFor(frame.reckonUt, point.validAt);
      if ("declined" in answer) return answer;
      const { run } = answer;
      const here = instantOfLiveRun(run, frame.reckonUt);
      const modelled = here ? answeredFields(topic, here) : [];
      if (!here || modelled.length === 0) return NOT_COVERED;
      return {
        gaps: run.gaps,
        modelled: fields(modelled),
        reckon: (ut) => {
          const at = instantOfLiveRun(run, ut);
          return at ? { ...observed, ...valuesOf(topic, at) } : observed;
        },
      };
    },
  });
}

/**
 * `vessel.resources`, each resource's amount and capacity as the live run
 * holds them at the instant shown. A resource the run does not know the
 * amount of is exact as last received.
 */
function registerLiveResources(): void {
  registerReckoner("vessel.resources", CORE_RECKONER_OWNER, {
    deps: [],
    reckon(point, _deps, frame) {
      const observed = point.payload;
      if (observed == null)
        return {
          declined: { reason: "input-absent", input: "@vessel.resources" },
        };
      const answer = runFor(frame.reckonUt, point.validAt);
      if ("declined" in answer) return answer;
      const { run } = answer;
      const held = (ut: number) => {
        const at = instantOfLiveRun(run, ut);
        return at?.resources === undefined
          ? undefined
          : record(record(valuesOf("vessel.resources", at))?.resources);
      };
      const names = Object.keys(held(frame.reckonUt) ?? {}).filter(
        (name) => observed.resources[name] !== undefined,
      );
      if (names.length === 0) return NOT_COVERED;
      return {
        gaps: run.gaps,
        modelled: fields(
          names.flatMap((name) => [
            `resources.${name}.current`,
            `resources.${name}.max`,
          ]),
        ),
        reckon: (ut) => {
          const now = held(ut);
          if (!now) return observed;
          const resources = { ...observed.resources };
          for (const name of names) {
            const at = record(now[name]);
            if (at)
              resources[name] = {
                ...resources[name],
                current: at.current,
                max: at.max,
              } as (typeof resources)[string];
          }
          return { ...observed, resources };
        },
      };
    },
  });
}

/**
 * `dv.stages`, the stages the live run still has to burn at the instant
 * shown, each with the figures the run holds for it over the reading's own
 * entry for that stage. A stage the run has burned by then is not listed.
 */
function registerLiveStages(): void {
  registerReckoner("dv.stages", CORE_RECKONER_OWNER, {
    deps: [],
    reckon(point, _deps, frame) {
      const observed = point.payload;
      if (observed == null)
        return { declined: { reason: "input-absent", input: "@dv.stages" } };
      const answer = runFor(frame.reckonUt, point.validAt);
      if ("declined" in answer) return answer;
      const { run } = answer;
      const staged = (ut: number) => {
        const at = instantOfLiveRun(run, ut);
        return at?.dvStages === undefined
          ? undefined
          : (readingFields("dv.stages", at) as Record<string, unknown>[]);
      };
      const here = staged(frame.reckonUt);
      if (!here) return NOT_COVERED;
      const readAs = (stage: unknown) =>
        observed.find((entry) => entry.stage === stage);
      return {
        gaps: run.gaps,
        modelled: fields(
          here.flatMap((entry, index) =>
            Object.keys(entry).map((field) => `${index}.${field}`),
          ),
        ),
        reckon: (ut) => {
          const now = staged(ut);
          if (!now) return observed;
          return now.map((entry) => ({
            ...readAs(entry.stage),
            ...entry,
          })) as typeof observed;
        },
      };
    },
  });
}

/**
 * `vessel.orbit`, the elements the live run holds at the instant shown, so a
 * change of the body the craft is about comes with the run's own elements. A
 * catalog entry carried forward has no readings of the craft beside it to fly
 * a run from, so its modelled values are not known.
 */
function registerLiveOrbit(): void {
  registerReckoner("vessel.orbit", CORE_RECKONER_OWNER, {
    deps: [],
    reckon(point, _deps, frame) {
      if (frame.fromCatalog)
        return {
          declined: {
            reason: "model-inapplicable",
            input: "@trackingStation.catalog",
            note: "this orbit comes from the catalog, with no readings of the craft beside it for a live run to fly",
          },
        };
      const answer = runFor(frame.reckonUt, point.validAt);
      if ("declined" in answer) return answer;
      if (point.payload == null)
        return { declined: { reason: "input-absent", input: "@vessel.orbit" } };
      const observed = point.payload;
      const { run } = answer;
      const here = instantOfLiveRun(run, frame.reckonUt);
      if (!here) return NOT_COVERED;
      return {
        gaps: run.gaps,
        modelled: fields(answeredFields("vessel.orbit", here)),
        reckon: (ut) => {
          const at = instantOfLiveRun(run, ut);
          if (!at) return observed;
          return { ...observed, ...valuesOf("vessel.orbit", at) };
        },
        bandAt: (ut) => bandsOf("vessel.orbit", run, ut),
      };
    },
  });
}

/**
 * `vessel.orbit.truth`'s position and velocity, the craft's place about its
 * body on the game's non-rotating axes as the live run holds it at the instant
 * shown. Vectors in a frame turning with the body are not what the run holds.
 */
function registerLiveTruth(): void {
  registerReckoner("vessel.orbit.truth", CORE_RECKONER_OWNER, {
    deps: [],
    reckon(point, _deps, frame) {
      const payload = point.payload;
      if (payload == null)
        return {
          declined: { reason: "input-absent", input: "@vessel.orbit.truth" },
        };
      if (payload.frameRotating === true)
        return {
          declined: {
            reason: "model-inapplicable",
            input: "frameRotating",
            note: "these vectors are in a frame turning with the body, not the fixed axes the live run holds",
          },
        };
      const answer = runFor(frame.reckonUt, point.validAt);
      if ("declined" in answer) return answer;
      const { run } = answer;
      const here = instantOfLiveRun(run, frame.reckonUt);
      if (!here?.position || !here.velocity)
        return {
          declined: {
            reason: "input-absent",
            input: LIVE_RUN_INPUT,
            note: "the live run states no place for the craft about its body at this instant",
          },
        };
      return {
        modelled: fields(answeredFields("vessel.orbit.truth", here)),
        reckon: (ut) => {
          const at = instantOfLiveRun(run, ut);
          if (!at?.position || !at.velocity) return payload;
          return { ...payload, ...valuesOf("vessel.orbit.truth", at) };
        },
      };
    },
  });
}

/**
 * `vessel.target`'s position and velocity relative to the craft, read off the
 * live run's placement of the target in the craft's orbit frame and, where the
 * run can state the game's scene axes, in those.
 */
function registerLiveTarget(): void {
  registerReckoner("vessel.target", CORE_RECKONER_OWNER, {
    deps: [],
    reckon(point, _deps, frame) {
      const answer = runFor(frame.reckonUt, point.validAt);
      if ("declined" in answer) return answer;
      const { run } = answer;
      const payload = point.payload;
      if (payload == null)
        return {
          declined: { reason: "input-absent", input: "@vessel.target" },
        };
      const id = payload.vesselId ?? String(payload.bodyIndex);
      if (run.targetNotKnown !== undefined)
        return {
          declined: {
            reason: "model-inapplicable",
            input: LIVE_RUN_INPUT,
            note: `the live run could not place the target: ${run.targetNotKnown}`,
          },
        };
      const placed = run.targetAt?.(frame.reckonUt);
      const here = instantOfLiveRun(run, frame.reckonUt);
      if (!placed || placed.id !== id || !here)
        return {
          declined: {
            reason: "input-absent",
            input: LIVE_RUN_INPUT,
            note: "the live run was not flown against this target",
          },
        };
      return {
        modelled: fields(answeredFields("vessel.target", here)),
        reckon: (ut) => {
          const at = instantOfLiveRun(run, ut);
          return valuesOf(
            "vessel.target",
            at?.targetOrbitRelativePosition ? at : here,
          );
        },
      };
    },
  });
}

/**
 * `comms.delay.oneWaySeconds`, the one-way delay along the route home at the
 * instant shown, read off the live run's pass over the route: the length of
 * the route the contact plan has open at each sample, over the speed signals
 * travel at. A relay handover inside the run is a change in the figure at the
 * sample where the run finds the new route. Where no route is open, or the
 * route cannot be placed, the figure is not known and the reason is the run's.
 * Where no link home is open the delay is stated as null with no source, the
 * way the wire states no path.
 */
function registerLiveDelay(): void {
  registerReckoner("comms.delay", CORE_RECKONER_OWNER, {
    deps: [],
    reckon(point, _deps, frame) {
      const answer = runFor(frame.reckonUt, point.validAt);
      if ("declined" in answer) return answer;
      const { run } = answer;
      const here = run.delayAt?.(frame.reckonUt);
      if (!here)
        return {
          declined: {
            reason: "input-absent",
            input: LIVE_RUN_INPUT,
            note: "Not known this far ahead",
          },
        };
      if ("notKnown" in here)
        return {
          declined: {
            reason: "model-inapplicable",
            input: LIVE_RUN_INPUT,
            note: here.notKnown,
          },
        };
      return {
        gaps: "gaps" in here ? here.gaps : [],
        modelled: fields(["oneWaySeconds", "source"]),
        reckon: (ut) => {
          const at = instantOfLiveRun(run, ut);
          /* An instant the run holds no delay at is a signal delay whose figure is not a number, never a stated absence of a route. */
          return valuesOf(
            "comms.delay",
            at?.oneWaySeconds !== undefined
              ? at
              : {
                  ut,
                  oneWaySeconds: Number.NaN,
                  delaySource: CommsDelaySource.SignalDelay,
                },
          );
        },
      };
    },
  });
}

type Triple = readonly [number, number, number];

const along = (axis: Triple, v: Triple) =>
  axis[0] * v[0] + axis[1] * v[1] + axis[2] * v[2];

const triple = (v: Parameters<typeof components>[0]): Triple | undefined => {
  const out = components(v);
  return finite(out) ? out : undefined;
};

const isTriple = (v: unknown): v is Triple =>
  Array.isArray(v) && v.length === 3 && v.every((n) => typeof n === "number");

/**
 * The own port's three axes after the craft has gone on turning for `seconds`
 * at `turn`, a rotation vector in revolutions per minute about the scene axes.
 * Without a turn the axes are as read.
 */
function turnedAxes(
  axes: readonly [Triple, Triple, Triple],
  turn: Triple | undefined,
  seconds: number,
): readonly [Triple, Triple, Triple] {
  if (!turn) return axes;
  const perSecond = (2 * Math.PI) / 60;
  const w: Triple = [
    turn[0] * perSecond,
    turn[1] * perSecond,
    turn[2] * perSecond,
  ];
  const rate = Math.hypot(w[0], w[1], w[2]);
  if (rate === 0 || seconds <= 0) return axes;
  const k: Triple = [w[0] / rate, w[1] / rate, w[2] / rate];
  const angle = rate * seconds;
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  const rotate = (v: Triple): Triple => {
    const kv = k[0] * v[0] + k[1] * v[1] + k[2] * v[2];
    const cross: Triple = [
      k[1] * v[2] - k[2] * v[1],
      k[2] * v[0] - k[0] * v[2],
      k[0] * v[1] - k[1] * v[0],
    ];
    return [
      v[0] * cos + cross[0] * sin + k[0] * kv * (1 - cos),
      v[1] * cos + cross[1] * sin + k[1] * kv * (1 - cos),
      v[2] * cos + cross[2] * sin + k[2] * kv * (1 - cos),
    ];
  };
  return [rotate(axes[0]), rotate(axes[1]), rotate(axes[2])];
}

/**
 * `vessel.dock`'s position, velocity and distance between the two ports, in the
 * own port's axes, each craft's translation taken as it was read and the own
 * craft going on turning at the rate it was read turning.
 *
 * The reading's own figure, moved by how the live run moves the target between
 * the reading and the instant shown, turned into the port's axes as they have
 * turned since the reading. The target's turn moves neither of the figures, as
 * where its port sits about its centre of mass is not stated. Not known
 * where the run states no target place or the game gave no port axes.
 */
function registerLiveDock(): void {
  registerReckoner("vessel.dock", CORE_RECKONER_OWNER, {
    deps: [],
    reckon(point, _deps, frame) {
      const payload = point.payload;
      if (payload == null)
        return { declined: { reason: "input-absent", input: "@vessel.dock" } };
      const answer = runFor(frame.reckonUt, point.validAt);
      if ("declined" in answer) return answer;
      const { run } = answer;
      const right = triple(payload.ownPortRight);
      const up = triple(payload.ownPortUp);
      const forward = triple(payload.ownPortForward);
      if (!right || !up || !forward)
        return {
          declined: {
            reason: "input-absent",
            input: "ownPortForward",
            note: "the game did not give the way the own port faces",
          },
        };
      const read = run.targetAt?.(point.validAt);
      const here = run.targetAt?.(frame.reckonUt);
      if (!read || !here)
        return {
          declined: {
            reason: "input-absent",
            input: LIVE_RUN_INPUT,
            note: "the live run does not place the target at both the reading and this instant",
          },
        };
      if (
        !read.relativePosition ||
        !read.relativeVelocity ||
        !here.relativePosition ||
        !here.relativeVelocity
      )
        return {
          declined: {
            reason: "model-inapplicable",
            input: LIVE_RUN_INPUT,
            note:
              run.targetEndReason ??
              "the live run does not state the target in the scene axes",
          },
        };
      const base: Readonly<Record<string, Triple | undefined>> = {
        relativePosition: triple(payload.relativePosition),
        relativeVelocity: triple(payload.relativeVelocity),
      };
      if (!base.relativePosition || !base.relativeVelocity)
        return {
          declined: { reason: "input-absent", input: "relativePosition" },
        };
      const readAt = instantOfLiveRun(run, point.validAt);
      const targetForward = triple(payload.targetPortForward);
      const rows = answeredRows("vessel.dock").filter(
        ([, row]) => row.via !== "port-alignment" || targetForward,
      );
      /*
       * Each field is the reading's own figure moved by how its column moved
       * since the reading, the move turned onto the own port's axes. A field
       * that is a length is the length of the position so moved.
       */
      const turn = triple(payload.ownAngularVelocity);
      const moved = (ut: number) => {
        const at = instantOfLiveRun(run, ut);
        const axes = turnedAxes(
          [right, up, forward],
          turn,
          Math.max(0, ut - point.validAt),
        );
        const out: Record<string, unknown> = {};
        for (const [field, row] of rows) {
          if (row.via === "port-alignment") {
            if (!targetForward || !row.unit) continue;
            const [, , ownForward] = axes;
            const [, , theirs] = turnedAxes(
              [right, up, targetForward],
              triple(payload.targetAngularVelocity),
              Math.max(0, ut - point.validAt),
            );
            out[field] = dynamicValue(row.unit, along(ownForward, theirs));
            continue;
          }
          const from = readAt?.[row.column];
          const to = at?.[row.column];
          const start =
            row.via === "own-port-length" ? base.relativePosition : base[field];
          if (!isTriple(from) || !isTriple(to) || !start || !row.unit)
            return undefined;
          const d: Triple = [to[0] - from[0], to[1] - from[1], to[2] - from[2]];
          const scene: Triple = [
            start[0] * right[0] +
              start[1] * up[0] +
              start[2] * forward[0] +
              d[0],
            start[0] * right[1] +
              start[1] * up[1] +
              start[2] * forward[1] +
              d[1],
            start[0] * right[2] +
              start[1] * up[2] +
              start[2] * forward[2] +
              d[2],
          ];
          const now: Triple = [
            along(axes[0], scene),
            along(axes[1], scene),
            along(axes[2], scene),
          ];
          out[field] =
            row.via === "own-port-length"
              ? dynamicValue(row.unit, Math.hypot(now[0], now[1], now[2]))
              : {
                  x: dynamicValue(row.unit, now[0]),
                  y: dynamicValue(row.unit, now[1]),
                  z: dynamicValue(row.unit, now[2]),
                };
        }
        return out as Partial<TopicPayload<"vessel.dock">>;
      };
      return {
        modelled: fields(rows.map(([field]) => field)),
        reckon: (ut) => {
          const at = moved(ut);
          return at ? { ...payload, ...at } : payload;
        },
      };
    },
  });
}

/** The rows every registered prediction model publishes for `topic`. */
function publishedFor(topic: string): PredictionPublishedField[] {
  return getPredictionModels().flatMap((model) =>
    (model.publishes ?? []).filter((row) => row.topic === topic),
  );
}

const storeOf = (row: PredictionPublishedField, entry: string, item = "") =>
  typeof row.store === "function" ? row.store(entry, item) : row.store;

/** `of` with the value at `path` replaced, copying only what lies on the way. */
function withAt(of: unknown, path: readonly string[], value: unknown): unknown {
  const [head, ...rest] = path;
  if (head === undefined) return value;
  if (Array.isArray(of))
    return of.map((item, index) =>
      String(index) === head ? withAt(item, rest, value) : item,
    );
  const here = (of ?? {}) as Readonly<Record<string, unknown>>;
  return { ...here, [head]: withAt(here[head], rest, value) };
}

const record = (v: unknown): Readonly<Record<string, unknown>> | undefined =>
  v !== null && typeof v === "object"
    ? (v as Readonly<Record<string, unknown>>)
    : undefined;

/**
 * The model of a Topic some prediction model publishes fields of: each field
 * is the amount the live run holds in the store its row names, at the instant
 * shown. A field the run holds no store for is exact as last received.
 */
function registerPublished(topic: TopicId, owner: string): void {
  registerReckoner(topic, owner, {
    deps: [],
    reckon(point, _deps, frame) {
      const rows = publishedFor(topic);
      const why = (fallback: string) =>
        rows.find((row) => row.notKnown)?.notKnown?.(point.payload) ?? fallback;
      const payload: unknown = point.payload;
      const entries = Array.isArray(payload) ? payload : undefined;
      if (
        rows.length === 0 ||
        payload == null ||
        (entries !== undefined && entries.length === 0)
      )
        return {
          declined: {
            reason: "model-inapplicable",
            note: why("no prediction model answers this reading"),
          },
        };
      const answer = runFor(frame.reckonUt, point.validAt);
      if ("declined" in answer) return answer;
      const { run } = answer;
      /* Every field a store answers at an instant, by its path from the payload's root. */
      const held = (ut: number) => {
        const out = new Map<
          string,
          { row: PredictionPublishedField; at: number }
        >();
        const read = (
          path: string,
          row: PredictionPublishedField,
          of: unknown,
        ) => {
          const name =
            row.entryKey === undefined ? "" : record(of)?.[row.entryKey];
          if (typeof name !== "string") return;
          if (row.within === undefined) {
            const at = run.storeAt?.(ut, storeOf(row, name));
            if (at !== undefined) out.set(path, { row, at });
            return;
          }
          const items = record(of)?.[row.within.list];
          if (!Array.isArray(items)) return;
          items.forEach((item, index) => {
            const itemName = record(item)?.[row.within?.key ?? ""];
            if (typeof itemName !== "string") return;
            const at = run.storeAt?.(ut, storeOf(row, name, itemName));
            if (at !== undefined)
              out.set(`${path}.${row.within?.list}.${index}.${row.field}`, {
                row,
                at,
              });
          });
        };
        for (const row of rows) {
          const field = row.within ? "" : row.field;
          if (entries === undefined) read(field, row, payload);
          else
            entries.forEach((entry, index) => {
              read(`${index}${field ? `.${field}` : ""}`, row, entry);
            });
        }
        return out;
      };
      const modelled = [...held(frame.reckonUt).keys()];
      if (modelled.length === 0)
        return {
          declined: {
            reason: "model-inapplicable",
            input: LIVE_RUN_INPUT,
            note: why("the live run holds no figure for this reading"),
          },
        };
      return {
        modelled: fields(modelled),
        reckon: (ut) => {
          const now = held(ut);
          let out: unknown = payload;
          for (const path of modelled) {
            const at = now.get(path);
            if (at !== undefined)
              out = withAt(
                out,
                path.split("."),
                dynamicValue(at.row.unit, at.at),
              );
          }
          return out;
        },
        bandAt: (ut) => {
          const spread = run.spreadAt(ut) as
            | Readonly<Record<string, number | undefined>>
            | undefined;
          if (!spread) return undefined;
          const now = held(ut);
          const bands: Record<string, UncertaintyBand | undefined> = {};
          for (const path of modelled) {
            const at = now.get(path);
            if (at === undefined) continue;
            const half = spread[publishedFigure(topic, figureField(at.row))];
            if (half === undefined) continue;
            bands[path] = {
              value: dynamicValue(at.row.unit, at.at),
              lo: dynamicValue(at.row.unit, at.at - half),
              hi: dynamicValue(at.row.unit, at.at + half),
              kind: "measured",
            };
          }
          return Object.keys(bands).length === 0 ? undefined : bands;
        },
      };
    },
  });
}

const published = new Set<string>();

/** Registers the model of every Topic a prediction model publishes fields of and none is registered for yet. */
function registerPublishedTopics(): void {
  for (const model of getPredictionModels())
    for (const row of model.publishes ?? []) {
      if (published.has(row.topic)) continue;
      published.add(row.topic);
      registerPublished(row.topic, model.owner?.id ?? CORE_RECKONER_OWNER);
    }
}

let watching = false;

/**
 * Registers the live run as the model of every Topic the field table gives a
 * live reading of, and of every Topic a prediction model publishes fields of.
 */
export function registerLiveRunReckoners(): void {
  registerLiveFlight();
  registerLiveOrbit();
  registerLiveTarget();
  registerLiveDock();
  registerLiveDelay();
  registerLiveTruth();
  registerLiveFields("vessel.propulsion");
  registerLiveFields("dv.summary");
  registerLiveFields("vessel.thermal");
  registerLiveResources();
  registerLiveStages();
  published.clear();
  registerPublishedTopics();
  if (watching) return;
  watching = true;
  onPredictionModelsChange(registerPublishedTopics);
}
