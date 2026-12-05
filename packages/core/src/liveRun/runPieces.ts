import type { RelayedRun } from "./relay";

type Columns = RelayedRun["columns"];
type Target = NonNullable<RelayedRun["target"]>;
type Stores = NonNullable<RelayedRun["stores"]>;
type Delay = Extract<NonNullable<RelayedRun["delay"]>, { t: number[] }>;

/**
 * Samples in each piece of a run. A run samples a craft under thrust or in
 * the air twice a second, so the first piece holds at least the half minute
 * ahead of the craft, and a piece packs to about a fifth of what a station is
 * sent of a run in a second.
 */
export const PIECE_SAMPLES = 64;

/**
 * The first piece of a run sent in pieces: the run with its samples cut at
 * `until` seconds into it, everything that is not a sample whole, and how many
 * pieces the run was cut into.
 */
export interface RunHead {
  head: RelayedRun;
  of: number;
  until: number;
}

/**
 * A later piece of the run numbered `tail`: the samples from where the piece
 * before it stopped to `until` seconds into the run, in the shape the run
 * holds them, so joining a piece is adding each of its lists to the end of
 * the list the station holds.
 */
export interface RunTail {
  tail: number;
  index: number;
  until: number;
  columns: Columns;
  target?: Target;
  stores?: Stores;
  delay?: Delay;
}

/** How many of `times` are at or before `t`. */
function upTo(times: readonly number[], t: number): number {
  let lo = 0;
  let hi = times.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (times[mid] <= t) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

function columnsBetween(c: Columns, a: number, b: number): Columns {
  const samples = c.t.length;
  /* A list of one entry beside many samples holds a figure that is the same at all of them, which the first piece states once. */
  const cut = <Entry>(column: Entry[]): Entry[] => {
    if (column.length !== 1 || samples === 1) return column.slice(a, b);
    return a === 0 ? column : [];
  };
  const each = <Key extends string, Entry>(
    held: Partial<Record<Key, Entry[]>>,
  ): Record<Key, Entry[]> => {
    const out = {} as Record<Key, Entry[]>;
    for (const key of Object.keys(held) as Key[])
      out[key] = cut(held[key] ?? []);
    return out;
  };
  const from = c.dvStages?.from ?? [];
  const first = from.findIndex((index) => index >= a);
  const end = from.findIndex((index) => index >= b);
  const stagesFrom = first < 0 ? from.length : first;
  const stagesTo = end < 0 ? from.length : end;
  return {
    t: c.t.slice(a, b),
    body: c.body.slice(a, b),
    altitudeAsl: c.altitudeAsl.slice(a, b),
    orbitalSpeed: c.orbitalSpeed.slice(a, b),
    sma: c.sma.slice(a, b),
    ecc: c.ecc.slice(a, b),
    inc: c.inc.slice(a, b),
    lan: c.lan.slice(a, b),
    argPe: c.argPe.slice(a, b),
    meanAnomalyAtEpoch: c.meanAnomalyAtEpoch.slice(a, b),
    mu: c.mu.slice(a, b),
    ...(c.place ? { place: each(c.place) } : {}),
    ...(c.figures ? { figures: each(c.figures) } : {}),
    ...(c.resources
      ? {
          resources: {
            names: a === 0 ? c.resources.names : [],
            current: c.resources.current.map(cut),
            max: c.resources.max.map(cut),
          },
        }
      : {}),
    ...(c.dvStages
      ? {
          dvStages: {
            from: from.slice(stagesFrom, stagesTo),
            stages: c.dvStages.stages.slice(stagesFrom, stagesTo),
          },
        }
      : {}),
  };
}

function targetBetween(c: Target, a: number, b: number): Target {
  return {
    ...c,
    t: c.t.slice(a, b),
    position: c.position.slice(a, b),
    velocity: c.velocity.slice(a, b),
    ...(c.scenePosition ? { scenePosition: c.scenePosition.slice(a, b) } : {}),
    ...(c.sceneVelocity ? { sceneVelocity: c.sceneVelocity.slice(a, b) } : {}),
  };
}

function storesBetween(c: Stores, a: number, b: number): Stores {
  return {
    t: c.t.slice(a, b),
    names: a === 0 ? c.names : [],
    amounts: c.amounts.map((row) => row.slice(a, b)),
  };
}

function delayBetween(c: Delay, a: number, b: number): Delay {
  return {
    t: c.t.slice(a, b),
    kind: c.kind.slice(a, b),
    seconds: c.seconds.slice(a, b),
    route: c.route.slice(a, b),
    reason: c.reason.slice(a, b),
    gaps: a === 0 ? c.gaps : [],
  };
}

const sampled = (delay: RelayedRun["delay"]): Delay | undefined =>
  delay && "t" in delay ? delay : undefined;

/** The seconds into `run` each piece but the last reaches, {@link PIECE_SAMPLES} samples apart. */
export function pieceBounds(run: RelayedRun): number[] {
  const { t } = run.columns;
  const bounds: number[] = [];
  for (let next = PIECE_SAMPLES; next < t.length; next += PIECE_SAMPLES)
    bounds.push(t[next - 1]);
  return bounds;
}

/**
 * `run` as the pieces it is sent in, nearest first: a first piece a station
 * reads at once, and each later piece the samples that follow it. A run with
 * no sample after the first piece is one piece.
 */
export function cutRun(
  run: RelayedRun,
  bounds: readonly number[] = pieceBounds(run),
): { head: RunHead; tails: RunTail[] } {
  const delay = sampled(run.delay);
  const until = [...bounds, Number.POSITIVE_INFINITY];
  const between = (k: number) => {
    const from = k === 0 ? Number.NEGATIVE_INFINITY : until[k - 1];
    const span = (times: readonly number[]): [number, number] => [
      upTo(times, from),
      upTo(times, until[k]),
    ];
    return {
      columns: columnsBetween(run.columns, ...span(run.columns.t)),
      ...(run.target
        ? { target: targetBetween(run.target, ...span(run.target.t)) }
        : {}),
      ...(run.stores
        ? { stores: storesBetween(run.stores, ...span(run.stores.t)) }
        : {}),
      ...(delay ? { delay: delayBetween(delay, ...span(delay.t)) } : {}),
    };
  };
  const reach = (k: number) =>
    k < bounds.length ? bounds[k] : run.endUt - run.startUt;
  return {
    head: {
      head: { ...run, ...between(0) },
      of: until.length,
      until: reach(0),
    },
    tails: bounds.map((_, k) => ({
      tail: run.generation,
      index: k + 1,
      until: reach(k + 1),
      ...between(k + 1),
    })),
  };
}

const rows = <Entry>(held: Entry[][], more: Entry[][]): Entry[][] =>
  held.map((row, n) => [...row, ...(more[n] ?? [])]);

const lists = <Key extends string, Entry>(
  held: Partial<Record<Key, Entry[]>>,
  more: Partial<Record<Key, Entry[]>> | undefined,
): Record<Key, Entry[]> => {
  const out = {} as Record<Key, Entry[]>;
  for (const key of Object.keys(held) as Key[])
    out[key] = [...(held[key] ?? []), ...(more?.[key] ?? [])];
  return out;
};

function joinColumns(held: Columns, more: Columns): Columns {
  const { place, figures, resources, dvStages, ...plain } = held;
  const morePlain: Partial<Record<keyof typeof plain, number[]>> = more;
  return {
    ...lists(plain, morePlain),
    ...(place ? { place: lists(place, more.place) } : {}),
    ...(figures ? { figures: lists(figures, more.figures) } : {}),
    ...(resources
      ? {
          resources: {
            names: [...resources.names, ...(more.resources?.names ?? [])],
            current: rows(resources.current, more.resources?.current ?? []),
            max: rows(resources.max, more.resources?.max ?? []),
          },
        }
      : {}),
    ...(dvStages
      ? {
          dvStages: {
            from: [...dvStages.from, ...(more.dvStages?.from ?? [])],
            stages: [...dvStages.stages, ...(more.dvStages?.stages ?? [])],
          },
        }
      : {}),
  };
}

/** The run a station holds once `tail` is added to the pieces it held as `held`. */
export function joinRun(held: RelayedRun, tail: RunTail): RelayedRun {
  const delay = sampled(held.delay);
  return {
    ...held,
    columns: joinColumns(held.columns, tail.columns),
    ...(held.target && tail.target
      ? {
          target: {
            ...held.target,
            t: [...held.target.t, ...tail.target.t],
            position: [...held.target.position, ...tail.target.position],
            velocity: [...held.target.velocity, ...tail.target.velocity],
            ...(held.target.scenePosition
              ? {
                  scenePosition: [
                    ...held.target.scenePosition,
                    ...(tail.target.scenePosition ?? []),
                  ],
                }
              : {}),
            ...(held.target.sceneVelocity
              ? {
                  sceneVelocity: [
                    ...held.target.sceneVelocity,
                    ...(tail.target.sceneVelocity ?? []),
                  ],
                }
              : {}),
          },
        }
      : {}),
    ...(held.stores && tail.stores
      ? {
          stores: {
            t: [...held.stores.t, ...tail.stores.t],
            names: [...held.stores.names, ...tail.stores.names],
            amounts: rows(held.stores.amounts, tail.stores.amounts),
          },
        }
      : {}),
    ...(delay && tail.delay
      ? {
          delay: {
            t: [...delay.t, ...tail.delay.t],
            kind: [...delay.kind, ...tail.delay.kind],
            seconds: [...delay.seconds, ...tail.delay.seconds],
            route: [...delay.route, ...tail.delay.route],
            reason: [...delay.reason, ...tail.delay.reason],
            gaps: [...delay.gaps, ...tail.delay.gaps],
          },
        }
      : {}),
  };
}

/**
 * The run a station reads while pieces of it are still to come: the pieces it
 * holds, ending where they end. The run's own end, and why it ends there,
 * stand once the last piece has been joined.
 */
export function partRun(
  held: RelayedRun,
  until: number,
  endReason: string,
): RelayedRun {
  return {
    ...held,
    endUt: Math.min(held.endUt, held.startUt + until),
    endReason,
    terminal: false,
  };
}

export function isRunHead(value: unknown): value is RunHead {
  return (
    typeof value === "object" &&
    value !== null &&
    "head" in value &&
    typeof value.head === "object" &&
    value.head !== null &&
    "of" in value &&
    typeof value.of === "number" &&
    "until" in value &&
    typeof value.until === "number"
  );
}

export function isRunTail(value: unknown): value is RunTail {
  return (
    typeof value === "object" &&
    value !== null &&
    "tail" in value &&
    typeof value.tail === "number" &&
    "index" in value &&
    typeof value.index === "number" &&
    "until" in value &&
    typeof value.until === "number" &&
    "columns" in value &&
    typeof value.columns === "object" &&
    value.columns !== null
  );
}
