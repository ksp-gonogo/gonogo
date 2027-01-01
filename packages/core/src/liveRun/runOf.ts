import type { PredictionRun, Vec3 } from "@ksp-gonogo/prediction";
import {
  joinRuns,
  type LiveRun,
  type LiveRunEvent,
  type LiveRunOutcome,
  stateAtEpoch,
} from "@ksp-gonogo/sitrep-sdk/spine";
import { type DelayColumns, delayAtColumns } from "./delay";
import {
  type RegimeInputs,
  type ResidualEnvelope,
  regimeFor,
} from "./envelope";
import { type GroundUnder, groundAt } from "./ground";
import { reasons } from "./reasons";
import type { RelayedRun } from "./relay";
import { columnsOf, figuresAtColumns, stateAtColumns } from "./samples";
import { type StoreColumns, type StoreEnds, storeAtColumns } from "./stores";
import { type TargetColumns, targetAtColumns } from "./target";

export interface RunMade {
  /** The prediction's main run, with its samples. */
  run: PredictionRun;
  /** The game time the run started at. */
  baseUt: number;
  /** Why the run was given the span it was, for the end that is not an event of the flight. */
  spanReason: string;
  /** True when the span ended the run, so more time asked of the same readings would go further. */
  spanBound: boolean;
  /** What the run takes for granted, one sentence each. */
  gaps: readonly string[];
  /** The game's number for a body, by name. */
  indexOfBody(name: string): number | undefined;
  /** What has been measured of how far runs miss the readings. */
  envelope: ResidualEnvelope;
  /** What tells the regime the craft is in, for choosing what was measured. */
  regime: RegimeInputs;
  /** How many runs have been flown, this one included. */
  generation: number;
  /** Where the run stops being known although the simulation went on, and why. */
  cut?: {
    t: number;
    reason: string;
    /** True where the run was flown past the time it was to end at only to be drawn up to it, so it ends there for want of time as an uncut run does. */
    forWantOfTime?: boolean;
  };
  /** The target's place at each sample, or why the run states none for a target that is set. Absent with no target. */
  target?: TargetColumns | { notKnown: string };
  /** The system's turn of the run's axes into the game's non-rotating ones, where the run has one. */
  toGame?: (s: { pos: Vec3; vel: Vec3 }) => { pos: Vec3; vel: Vec3 };
  /** The amounts of the stores the models keep at each resource sample. Absent where the run kept none. */
  stores?: StoreColumns;
  /** The least and the most of each of those stores at each resource sample, where a model stated the two ends of a figure and the run was flown along each. Absent for a run flown along one path. */
  storeEnds?: StoreEnds;
  /** The delay along the route home at each evaluated sample, or why the run states none. Absent where the pass was not made. */
  delay?: DelayColumns | { notKnown: string };
  /** The ground under the run along its track, from which the run holds the craft's height above it. Absent where the game was not asked or gave none. */
  ground?: GroundUnder;
}

/**
 * How far a figure of the run at one instant depends on how it is read
 * between the two samples either side, in the figure's own unit. For the
 * height and the speed it is the difference between the value drawn straight
 * between them and the value the run gives. For the craft's place round its
 * orbit it is the angle in radians between the place the run's elements give,
 * which are the earlier sample's own orbit carried on, and the place on the
 * curve through both samples, and it is left out where the run states no
 * places. Nothing at a sample, where both are the sample's own.
 */
export type RunUnsure = Readonly<{
  altitudeAsl: number;
  orbitalSpeed: number;
  meanAnomalyAtEpoch?: number;
}>;

export type Place = readonly [number, number, number];

/**
 * The angle in radians between two places of a craft about its body at one
 * instant, or `undefined` where either is missing.
 */
export const placesApart = (a: Place | undefined, b: Place | undefined) => {
  if (!a || !b) return undefined;
  const across = Math.hypot(
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  );
  return Math.atan2(across, a[0] * b[0] + a[1] * b[1] + a[2] * b[2]);
};

/** Where a set of elements, whose anomaly is the one at `ut`, puts the craft about its body at `ut`, or `undefined` where they place it nowhere. */
export const placeOn = (
  o: Readonly<{
    sma: number;
    ecc: number;
    inc: number;
    lan: number;
    argPe: number;
    meanAnomalyAtEpoch: number;
    mu: number;
  }>,
  ut: number,
): Place | undefined =>
  stateAtEpoch({
    sma: o.sma,
    ecc: o.ecc,
    inc: o.inc,
    lan: o.lan,
    argPe: o.argPe,
    meanAnomalyAtEpoch: o.meanAnomalyAtEpoch,
    epoch: ut,
    mu: o.mu,
  })?.pos;

/** A column's value `t` seconds into the run, drawn straight between the two samples either side. */
function straightAt(
  times: readonly number[],
  column: readonly number[],
  t: number,
): number | undefined {
  if (times.length === 0 || t < times[0]) return undefined;
  let i = 0;
  while (i + 1 < times.length && times[i + 1] <= t) i++;
  const j = i + 1;
  if (j >= times.length || !(times[j] > times[i])) return column[i];
  return (
    column[i] +
    ((t - times[i]) / (times[j] - times[i])) * (column[j] - column[i])
  );
}

export interface LiveRunFlown extends LiveRun {
  /** How far the run's height, speed and place round its orbit at `ut` depend on how they are read between two samples, or `undefined` outside the span the run covers. */
  unsureAt?(ut: number): RunUnsure | undefined;
  /** True when the run ended at an event of the flight, which asking for more time does not move. */
  readonly terminal: boolean;
  /** The run as a screen with no simulation of its own is sent it, with the spread measured so far. */
  relayed(): RelayedRun;
}

/** How the run ends, where it ends at the craft coming down or being left on an orbit inside the span the run is known over. */
function outcomeOf(made: RunMade, span: number): LiveRunOutcome | undefined {
  const { outcome } = made.run;
  if (outcome.t > span + 1e-9) return undefined;
  const index =
    outcome.kind === "impact" || outcome.kind === "orbit"
      ? made.indexOfBody(outcome.body ?? made.run.samples[0]?.body ?? "")
      : undefined;
  const body = index === undefined ? {} : { bodyIndex: index };
  if (outcome.kind === "impact")
    return {
      kind: "impact",
      ut: made.baseUt + outcome.t,
      latitude: outcome.latitude,
      longitude: outcome.longitude,
      speed: outcome.speed,
      ...body,
      ...(outcome.touchdownLimit === undefined
        ? {}
        : { touchdownLimit: outcome.touchdownLimit }),
    };
  if (outcome.kind === "orbit")
    return {
      kind: "orbit",
      ut: made.baseUt + outcome.t,
      ...body,
      apoapsis: Number.isFinite(outcome.apoapsis) ? outcome.apoapsis : null,
      periapsis: outcome.periapsis,
      inclination: outcome.inclination,
    };
  return undefined;
}

/** A store counts as full within this share of what it holds. */
const FULL_WITHIN = 1e-9;

/**
 * When each resource the models change that starts the run short of full first
 * holds all the craft can carry, in seconds from the run's start. Read off the
 * series the engine keeps of those resources, which has an entry within a
 * second of every change of rate, the store filling among them.
 */
function filledAt(run: PredictionRun): [resource: string, t: number][] {
  const series = run.resources ?? [];
  const lost = new Map(
    (run.unknown ?? []).map((gone) => [gone.resource, gone.from]),
  );
  const short = ({ current, max }: { current: number; max: number }) =>
    max - current > max * FULL_WITHIN;
  const filled: [string, number][] = [];
  for (const [name, first] of Object.entries(series[0]?.amounts ?? {})) {
    if (first.max <= 0 || !short(first)) continue;
    const until = lost.get(name) ?? Number.POSITIVE_INFINITY;
    const at = series.find((entry) => {
      const held = entry.amounts[name];
      return held !== undefined && held.max > 0 && !short(held);
    });
    if (at && at.t < until) filled.push([name, at.t]);
  }
  return filled;
}

/**
 * When each resource the models change that starts the run holding some first
 * holds none, in seconds from the run's start, from the same series.
 */
function emptiedAt(run: PredictionRun): [resource: string, t: number][] {
  const series = run.resources ?? [];
  const lost = new Map(
    (run.unknown ?? []).map((gone) => [gone.resource, gone.from]),
  );
  const emptied: [string, number][] = [];
  for (const [name, first] of Object.entries(series[0]?.amounts ?? {})) {
    if (first.max <= 0 || first.current <= first.max * FULL_WITHIN) continue;
    const until = lost.get(name) ?? Number.POSITIVE_INFINITY;
    const at = series.find((entry) => {
      const held = entry.amounts[name];
      return (
        held !== undefined &&
        held.max > 0 &&
        held.current <= held.max * FULL_WITHIN
      );
    });
    if (at && at.t < until) emptied.push([name, at.t]);
  }
  return emptied;
}

/** What the run predicts happens to the craft inside the span it is known over, in the order it happens. */
function eventsOf(made: RunMade, span: number): LiveRunEvent[] {
  const { run, baseUt } = made;
  const events: LiveRunEvent[] = [
    ...run.stages.map(
      (mark): LiveRunEvent => ({
        kind: "stage",
        ut: baseUt + mark.t,
        stage: mark.stage,
      }),
    ),
    ...(run.parachutes ?? []).map(
      (mark): LiveRunEvent => ({
        kind: "parachute",
        ut: baseUt + mark.t,
        opening: mark.state,
        ...(mark.peakLoad && mark.peakLoad.t <= span
          ? { peakLoad: mark.peakLoad.load }
          : {}),
      }),
    ),
    ...(run.apex.t > 0
      ? [
          {
            kind: "apex",
            ut: baseUt + run.apex.t,
            altitude: run.apex.altitude,
          } satisfies LiveRunEvent,
        ]
      : []),
    ...(run.unknown ?? []).map(
      (lost): LiveRunEvent => ({
        kind: "resource-unknown",
        ut: baseUt + lost.from,
        resource: lost.resource,
      }),
    ),
    ...run.events.flatMap((event): LiveRunEvent[] =>
      event.kind === "environment" && event.environment
        ? [
            {
              kind: "environment",
              ut: baseUt + event.t,
              environment: event.environment,
            },
          ]
        : [],
    ),
    ...run.events.flatMap((event): LiveRunEvent[] =>
      event.kind === "condition"
        ? [
            {
              kind: "condition",
              ut: baseUt + event.t,
              text: event.text,
              ...(event.condition ? { condition: event.condition } : {}),
              ...(event.subject ? { subject: event.subject } : {}),
            },
          ]
        : [],
    ),
    ...emptiedAt(run).map(
      ([resource, t]): LiveRunEvent => ({
        kind: "resource-empty",
        ut: baseUt + t,
        resource,
      }),
    ),
    ...filledAt(run).map(
      ([resource, t]): LiveRunEvent => ({
        kind: "resource-full",
        ut: baseUt + t,
        resource,
      }),
    ),
  ];
  return events
    .filter((event) => event.ut <= baseUt + span)
    .sort((a, b) => a.ut - b.ut);
}

/** What the run states of its way down through air as a whole: its hottest moment, where the run is known that far, and the speeds its parachutes are safe to open at. */
function entryFactsOf(
  { run, baseUt }: RunMade,
  span: number,
): Pick<LiveRun, "peakHeat" | "chuteSafe"> {
  const { peakHeat, chuteSafe } = run;
  const hottest = peakHeat && peakHeat.t <= span ? peakHeat : undefined;
  return {
    ...(hottest
      ? {
          peakHeat: {
            ut: baseUt + hottest.t,
            partId: hottest.partId,
            title: hottest.title,
            temperature: hottest.temperature,
            share: hottest.share,
          },
        }
      : {}),
    ...(chuteSafe ? { chuteSafe } : {}),
  };
}

/** The run the reckonings of flight and orbit read, from the prediction's main run. */
export function liveRunOf(made: RunMade): LiveRunFlown {
  const { run, baseUt, envelope, regime } = made;
  /*
   * The methods returned below read these and never `made` itself: a method
   * naming it would hold the whole flight, the craft it was flown from among
   * it, for as long as the run is kept, and hundreds of runs are kept.
   */
  const { ground, stores, delay, gaps, generation } = made;
  const columns = columnsOf(
    run.samples,
    made.indexOfBody,
    made.toGame,
    new Map((run.unknown ?? []).map((lost) => [lost.resource, lost.from])),
  );
  const span = made.cut ? Math.min(run.outcome.t, made.cut.t) : run.outcome.t;
  const outcome = outcomeOf(made, span);
  const events = eventsOf(made, span);
  const entry = entryFactsOf(made, span);
  const terminal = made.cut
    ? !made.cut.forWantOfTime
    : !made.spanBound ||
      run.outcome.kind === "impact" ||
      run.error !== undefined;
  const endReason = made.cut
    ? made.cut.reason
    : run.error
      ? run.error
      : run.outcome.kind === "impact"
        ? reasons.reachesGround
        : made.spanReason;
  const stateAt = (ut: number) =>
    ut > baseUt + span ? undefined : stateAtColumns(columns, ut - baseUt);
  const aimed = made.target && "id" in made.target ? made.target : undefined;
  const targetNotKnown =
    made.target && "notKnown" in made.target ? made.target.notKnown : undefined;
  const timed = delay && "t" in delay ? delay : undefined;
  const delayNotKnown =
    delay && "notKnown" in delay ? delay.notKnown : undefined;
  return {
    startUt: baseUt,
    endUt: baseUt + span,
    endReason,
    ...(terminal ? {} : { endsForWantOfTime: true }),
    gaps,
    terminal,
    stateAt,
    figuresAt: (ut) => {
      if (ut > baseUt + span) return undefined;
      const figures = figuresAtColumns(columns, ut - baseUt);
      const under = ground ? groundAt(ground, ut - baseUt) : undefined;
      const height = under === undefined ? undefined : stateAt(ut)?.altitudeAsl;
      return figures && height !== undefined && under !== undefined
        ? { ...figures, altitudeTerrain: height - under }
        : figures;
    },
    ...(outcome ? { outcome } : {}),
    ...(events.length > 0 ? { events } : {}),
    ...entry,
    unsureAt: (ut) => {
      const state = stateAt(ut);
      const height = straightAt(columns.t, columns.altitudeAsl, ut - baseUt);
      const speed = straightAt(columns.t, columns.orbitalSpeed, ut - baseUt);
      if (!state || height === undefined || speed === undefined)
        return undefined;
      /* A craft pulled by more than its own body leaves the orbit it had at the earlier sample, and the curve through both samples follows it there. */
      const round = placesApart(placeOn(state, ut), state.position);
      return {
        altitudeAsl: Math.abs(height - state.altitudeAsl),
        orbitalSpeed: Math.abs(speed - state.orbitalSpeed),
        ...(round === undefined ? {} : { meanAnomalyAtEpoch: round }),
      };
    },
    ...(stores
      ? {
          storeAt: (ut: number, resource: string) =>
            ut > baseUt + span
              ? undefined
              : storeAtColumns(stores, ut - baseUt, resource),
        }
      : {}),
    ...(delay
      ? {
          delayAt: (ut: number) =>
            ut > baseUt + span
              ? undefined
              : timed
                ? delayAtColumns(timed, ut - baseUt)
                : { notKnown: delayNotKnown as string },
        }
      : {}),
    ...(aimed
      ? {
          targetAt: (ut: number) =>
            ut > baseUt + span
              ? undefined
              : targetAtColumns(aimed, ut - baseUt),
        }
      : {}),
    ...(targetNotKnown === undefined ? {} : { targetNotKnown }),
    ...(aimed?.endReason ? { targetEndReason: aimed.endReason } : {}),
    spreadAt: (ut) => {
      const state = stateAt(ut);
      return state
        ? envelope.spreadAt(regimeFor(state.altitudeAsl, regime), ut - baseUt)
        : undefined;
    },
    relayed: () => ({
      ...(aimed ? { target: aimed } : {}),
      ...(targetNotKnown === undefined ? {} : { targetNotKnown }),
      ...(stores ? { stores } : {}),
      ...(delay ? { delay } : {}),
      generation,
      startUt: baseUt,
      endUt: baseUt + span,
      endReason,
      gaps,
      terminal,
      columns,
      ...(outcome ? { outcome } : {}),
      ...(events.length > 0 ? { events } : {}),
      ...entry,
      regime,
      steps: envelope.export(),
    }),
  };
}

/** The run of a craft down to where it lands with the run of it at rest from there, as one run. */
export function withRest(down: LiveRunFlown, rest: LiveRunFlown): LiveRunFlown {
  return {
    ...joinRuns(down, rest),
    terminal: rest.terminal,
    relayed: () => {
      const first = down.relayed();
      const after = rest.relayed();
      return {
        ...first,
        generation: Math.max(first.generation, after.generation),
        after,
      };
    },
  };
}

/** A run that could not be flown, with the reason, so every figure of it is not known. */
export function noRun(
  baseUt: number,
  notKnown: string,
  generation: number,
): LiveRunFlown {
  return {
    notKnown,
    startUt: baseUt,
    endUt: baseUt,
    endReason: notKnown,
    gaps: [],
    terminal: true,
    stateAt: () => undefined,
    spreadAt: () => undefined,
    relayed: () => ({
      generation,
      startUt: baseUt,
      endUt: baseUt,
      endReason: notKnown,
      gaps: [],
      terminal: true,
      notKnown,
      columns: columnsOf([], () => undefined),
      regime: { depth: 0, throttle: 0, resting: false },
      steps: {},
    }),
  };
}
