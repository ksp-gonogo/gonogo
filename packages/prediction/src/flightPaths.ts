import {
  type BodyAnswer,
  type BodyAsk,
  type BodyPlace,
  type CoastAnswer,
  type CoastAsk,
  type ListedBody,
  orbitsBySentence,
  type PathSource,
} from "@ksp-gonogo/sitrep-sdk";
import { orbitPeriod } from "./bodyTransfer";
import type { SolarSystem, State } from "./conic";
import { length, type Vec3 } from "./math";
import type { PilotState } from "./providers";
import {
  type Apsis,
  stateOnCoast,
  type Turn,
  turnOnCoast,
} from "./suppliedCoast";
import type { Arrival, BurnWindow, SuppliedCoast } from "./types";

export type {
  BodyAnswer,
  BodyAsk,
  BodyPlace,
  CoastAnswer,
  CoastAsk,
  ListedBody,
  PathSource,
};

/** The part of a {@link PathSource} a flight asks while it flies. */
export interface CoastSource {
  /** As {@link PathSource.paths}. Once `withdrawn` is aborted nobody wants the answers, so an ask not yet sent need not be. */
  paths(
    asks: Parameters<PathSource["paths"]>[0],
    withdrawn?: AbortSignal,
  ): ReturnType<PathSource["paths"]>;
}

/** A {@link PathSource} whose asks can be withdrawn. A plain one is accepted, and sends every ask. */
export type WithdrawablePathSource = Omit<PathSource, "paths"> & CoastSource;

/** What a flight is told when there is nothing to ask where the craft goes. */
export const NO_PROVIDER = "Nothing is set to work out where the craft goes.";
const noAnswer = () => `${orbitsBySentence()} gave no answer for this path.`;

/** Seconds between a coast's points. */
const POINT_SPACING = 20;
const FEWEST_POINTS = 16;
const MOST_POINTS = 1_024;
/** The most points asks made apart are joined into one request for. */
const REQUEST_POINTS = 2_000;
/** Milliseconds before a provider still working on a path is first asked again, doubling to the most between two asks. */
const ASK_AGAIN_MS = 500;
const MOST_BETWEEN_ASKS_MS = 8_000;
/** Milliseconds by the clock a path is asked for before it is given up on. */
const LONGEST_WAIT_MS = 120_000;

/** A path on the run's axes, or the provider's own words for why there is none. */
export type FlownPath =
  | { kind: "path"; path: SuppliedCoast }
  | { kind: "refused"; refusal: string };

/** A craft's state on the run's axes at run time `t`, about `body`. */
export interface PathStart {
  t: number;
  body: string;
  pos: Vec3;
  vel: Vec3;
}

/** Which of a path's points to ask for, counted from zero among the ones the provider spreads the whole path over. */
export interface PointWindow {
  first: number;
  last: number;
}

/** A pilot's state with the way to ask the provider where the craft goes from a given state. */
export type PathedState = PilotState & {
  askPath?: (
    from: PathStart,
    until: number,
    points?: PointWindow,
  ) => Promise<FlownPath>;
  /** The same, accepting the provider's analytic answer. */
  askAnalytic?: (
    from: PathStart,
    until: number,
    points?: PointWindow,
  ) => Promise<FlownPath>;
  /** The provider's analytic answer spread over `count` points, which the flight does not hear a refusal from. */
  askOutline?: (
    from: PathStart,
    until: number,
    count: number,
  ) => Promise<FlownPath>;
  /**
   * The periapsis the craft falls to about the body it has entered, where the
   * provider integrates its path: `"unknown"` where that path ends before it.
   * Absent on an analytic path, whose periapsis is that of its conic.
   */
  approach?: Arrival | "unknown";
};

/** Thrown out of a search along a path the provider refused, with its words. */
export class PathRefused extends Error {
  override name = "PathRefused";
}

/** The shortest stretch of path asked for in looking for an apsis, in seconds, and the most stretches one is looked for along. */
const TURN_STRETCH = 3_600;
const TURN_STRETCHES = 64;

/** The body a path is about, as far as looking for an apsis on it needs. */
export interface TurnAbout {
  mu: number;
  /** The radius of its sphere of influence, past which the craft is about another body. Absent for the star. */
  soi?: number;
}

/**
 * Where a craft next turns at `apsis` on the paths `ask` gives from `from`:
 * along `held` where that reaches far enough, and on from its end a stretch at
 * a time where it does not. `undefined` where the path ends or leaves the
 * body's sphere of influence first. With `ground`, the radius of the body's
 * ground, it is also `undefined` where the path is under it first, and no
 * stretch is long enough to take the craft on through the middle of the body.
 * Throws {@link PathRefused} on a refusal.
 */
export async function turnAlong(
  ask: (from: PathStart, until: number) => Promise<FlownPath>,
  from: PathStart,
  apsis: Apsis,
  about: TurnAbout,
  {
    held,
    heading,
    ground,
  }: { held?: SuppliedCoast; heading?: boolean; ground?: number } = {},
): Promise<Turn | undefined> {
  const found = await walkToTurn(ask, from, apsis, about, {
    held,
    heading,
    ground,
  });
  return typeof found === "string" ? undefined : found;
}

/** Why a path was followed to no turn: it `ended` short, went under the `ground`, or `left` the body with no turn to come about it. */
type NoTurn = "ended" | "ground" | "left";

async function walkToTurn(
  ask: (from: PathStart, until: number) => Promise<FlownPath>,
  from: PathStart,
  apsis: Apsis,
  about: TurnAbout,
  {
    held,
    heading,
    ground,
  }: { held?: SuppliedCoast; heading?: boolean; ground?: number },
): Promise<Turn | NoTurn> {
  let start = from;
  let path = held;
  for (let n = 0; n < TURN_STRETCHES; n++) {
    if (!path) {
      /* Long stretches while the body is far off, and short ones near it, where the points must be close together. */
      const r = length(start.pos);
      const stretch = Math.max(
        ground === undefined ? TURN_STRETCH : 1,
        Math.min(
          r / length(start.vel),
          orbitPeriod(r, about.mu) / (2 * Math.PI),
        ) / 2,
      );
      const answer = await ask(start, start.t + stretch);
      if (answer.kind === "refused") throw new PathRefused(answer.refusal);
      path = answer.path;
    }
    const found = turnOnCoast(path, start.t, apsis, heading);
    const last = path.states.at(-1);
    if (found) return found;
    if (!last || last.t <= start.t) return "ended";
    if (about.soi !== undefined && length(last.pos) > about.soi) return "left";
    if (ground !== undefined && length(last.pos) < ground) return "ground";
    start = { t: last.t, body: from.body, pos: last.pos, vel: last.vel };
    path = undefined;
  }
  return "left";
}

/** Seconds of path asked for to see whether the provider integrates it. */
export const FIRST_LOOK = 3_600;

/**
 * Where the craft of `s` next turns at `apsis`, left to coast from the
 * velocity `vel`: on the provider's path where it integrates that path, and
 * `"conic"` where the path is the conic of the state itself, whose own figures
 * are then exact. `undefined` where an integrated path ends, or leaves the
 * body's sphere of influence, before a turn. Throws {@link PathRefused} on a
 * refusal.
 */
export async function nextTurn(
  s: PathedState,
  apsis: Apsis,
  about: TurnAbout,
  vel: Vec3 = s.velocity,
): Promise<Turn | "conic" | undefined> {
  const ask = s.askPath;
  if (!ask) throw new PathRefused(NO_PROVIDER);
  const from: PathStart = { t: s.t, body: s.body, pos: s.position, vel };
  const first = await ask(from, s.t + FIRST_LOOK);
  if (first.kind === "refused") throw new PathRefused(first.refusal);
  if (!first.path.integrated) return "conic";
  return turnAlong(ask, from, apsis, about, { held: first.path });
}

/** Seconds of path a {@link PathReader} asks for at a time. */
const READ_AHEAD = 3_600;

/**
 * A coast read forward from one state, a stretch at a time, each stretch asked
 * from the end of the one before. Holds plain data, so a run's snapshot copies it.
 */
export class PathReader {
  private readonly stretches: SuppliedCoast[] = [];
  private ended = false;

  constructor(
    private readonly start: PathStart,
    /** True to ask for the provider's analytic answer. */
    private readonly analytic = false,
  ) {}

  /** The state at run time `t` from what is already held, for a search that has read this far. */
  heldAt(t: number): State {
    if (t <= this.start.t) return { pos: this.start.pos, vel: this.start.vel };
    const held = this.stretches.find(
      (c) => t <= (c.states.at(-1)?.t ?? Number.NEGATIVE_INFINITY),
    );
    const at = held && stateOnCoast(held, t);
    if (at) return at;
    const last = this.stretches.at(-1)?.states.at(-1);
    return last
      ? { pos: last.pos, vel: last.vel }
      : { pos: this.start.pos, vel: this.start.vel };
  }

  /**
   * The state at run time `t`, or `undefined` past the end of a path the
   * provider stopped short. Throws {@link PathRefused} on a refusal.
   */
  async at(state: PathedState, t: number): Promise<State | undefined> {
    if (t <= this.start.t) return { pos: this.start.pos, vel: this.start.vel };
    for (;;) {
      const held = this.stretches.find(
        (c) => t <= (c.states.at(-1)?.t ?? Number.NEGATIVE_INFINITY),
      );
      if (held) return stateOnCoast(held, t);
      if (this.ended) return undefined;
      const ask = this.analytic ? state.askAnalytic : state.askPath;
      if (!ask) throw new PathRefused(NO_PROVIDER);
      const last = this.stretches.at(-1)?.states.at(-1);
      const from = last
        ? { t: last.t, body: this.start.body, pos: last.pos, vel: last.vel }
        : this.start;
      const until = Math.max(t, from.t + READ_AHEAD);
      const answer = await ask(from, until);
      if (answer.kind === "refused") throw new PathRefused(answer.refusal);
      this.stretches.push(answer.path);
      if ((answer.path.states.at(-1)?.t ?? from.t) < until - 1e-6)
        this.ended = true;
    }
  }
}

/** Thrown by a read of a {@link SteppedPath} past the points it holds, with the run time read. */
export class Unread extends Error {
  override name = "Unread";
  constructor(readonly t: number) {
    super(`The path is not read as far as run time ${t}.`);
  }
}

/** The points a {@link SteppedPath} asks for first. */
const FIRST_STRETCH = 192;
/** The points of the analytic outline a {@link SteppedPath} foresees its reads from. */
const OUTLINE_POINTS = 64;
/** Points asked either side of each point a foreseen read falls between. */
const FORESIGHT_MARGIN = 1;
/** The same for points asked from what another path read. */
const RECALL_MARGIN = 4;

type PathPoint = { t: number; pos: Vec3; vel: Vec3 };
/** How many times as many points as it holds a {@link SteppedPath} holds after each ask. */
const STRETCH_GROWTH = 3;

/**
 * A coast to a given run time, on the same points the provider spreads the
 * whole of it over, asked for a stretch of points at a time and only as far as
 * it is read. A read between two points held is the read the whole path gives,
 * so a search that stops early reads what it would have read and costs the
 * game only the points it read through.
 */
export class SteppedPath {
  private readonly states: PathPoint[] = [];
  private ended = false;
  /* Points asked out of order, by their place among the path's points, once a search has been foreseen. */
  private readonly scattered = new Map<number, PathPoint>();
  private foreseen = false;
  /* True where the points out of order were asked from what another path read, so a read they miss goes on from the start. */
  private recalled = false;
  /** The run times read along this path, in the order they were read. */
  readonly read: number[] = [];
  private readonly until: number;
  private readonly points: number;
  private feelsEveryBody = false;

  constructor(
    private readonly start: PathStart,
    until: number,
    private readonly state: PathedState,
    /** True to ask for the provider's analytic answer. */
    private readonly analytic = false,
  ) {
    /* The span and the points are those PathReader asks the whole coast with, so the points are the same. */
    this.until = Math.max(until, start.t + READ_AHEAD);
    this.points = spaced(this.until - start.t);
  }

  /** True once the provider has answered with a path it integrated, on which every body pulls. */
  get integrated(): boolean {
    return this.feelsEveryBody;
  }

  /** The run time the path stops at, once it has been read to there. */
  get end(): number | undefined {
    return this.ended ? (this.states.at(-1)?.t ?? this.start.t) : undefined;
  }

  /** The state at run time `t`. Throws {@link Unread} where it needs points not asked for yet. */
  at(t: number): State {
    this.read.push(t);
    if (t <= this.start.t) return { pos: this.start.pos, vel: this.start.vel };
    const last = this.states.at(-1);
    if (!this.ended && (!last || t >= last.t)) return this.scatteredAt(t);
    const at = stateOnCoast(
      { t: this.start.t, body: this.start.body, states: this.states },
      t,
    );
    if (at) return at;
    return last
      ? { pos: last.pos, vel: last.vel }
      : { pos: this.start.pos, vel: this.start.vel };
  }

  /*
   * A read from the points asked out of order, between the same two points a
   * read of the whole path takes, so it gives the same state.
   */
  private scatteredAt(t: number): State {
    const final = this.points - 1;
    let i = Math.min(final, Math.max(0, this.placeOf(t)));
    for (let tries = 0; tries < 3; tries++) {
      const a = this.scattered.get(i);
      if (a && a.t > t) {
        i--;
        continue;
      }
      if (i === final && a) {
        if (t > a.t) return { pos: a.pos, vel: a.vel };
        i--;
        continue;
      }
      const b = this.scattered.get(i + 1);
      if (b && b.t <= t && i + 1 < final) {
        i++;
        continue;
      }
      if (b && t > b.t) return { pos: b.pos, vel: b.vel };
      if (!a || !b) break;
      const at = stateOnCoast(
        { t: this.start.t, body: this.start.body, states: [a, b] },
        t,
      );
      if (at) return at;
      break;
    }
    throw new Unread(t);
  }

  /* The place among the path's points of the last one at or before run time `t`, by their even spacing. */
  private placeOf(t: number): number {
    return Math.floor(
      ((t - this.start.t) / (this.until - this.start.t)) * (this.points - 1),
    );
  }

  /**
   * Asks the provider's analytic outline of the path, runs `use` on it to see
   * which run times it reads, and asks the points either side of each in one
   * go, so `use` run on the path itself needs no stretch read from its start.
   * Does nothing where the outline is refused.
   */
  async foresee(use: (along: (at: number) => State) => unknown): Promise<void> {
    if (this.foreseen || this.states.length > 0) return;
    const ask = this.analytic ? this.state.askAnalytic : this.state.askPath;
    const outline = await this.state.askOutline?.(
      this.start,
      this.until,
      OUTLINE_POINTS,
    );
    if (!ask || !outline || outline.kind === "refused") return;
    const coast = { ...outline.path, t: this.start.t };
    const ends = coast.states.at(-1);
    const read: number[] = [];
    try {
      use((at) => {
        read.push(at);
        if (at <= this.start.t)
          return { pos: this.start.pos, vel: this.start.vel };
        return (
          stateOnCoast(coast, at) ??
          (ends
            ? { pos: ends.pos, vel: ends.vel }
            : { pos: this.start.pos, vel: this.start.vel })
        );
      });
    } catch {
      return;
    }
    await this.askAround(read, FORESIGHT_MARGIN);
  }

  /**
   * Asks, in one go, the points either side of the run times another path on
   * the same span and points read, for a search that reads much as it did, as
   * the tries of a correction do. A read they miss goes on from the path's start.
   */
  async recall(read: readonly number[]): Promise<void> {
    if (this.foreseen || this.states.length > 0 || read.length === 0) return;
    this.recalled = true;
    await this.askAround(read, RECALL_MARGIN);
  }

  /* Asks the points either side of each of the run times `read`; a path that ends short of one asked is read from its start. */
  private async askAround(
    read: readonly number[],
    margin: number,
  ): Promise<void> {
    const ask = this.analytic ? this.state.askAnalytic : this.state.askPath;
    if (!ask) return;
    this.foreseen = true;
    const windows = this.windowsFor(read, margin);
    const answers = await Promise.all(
      windows.map((w) => ask(this.start, this.until, w)),
    );
    for (const [n, answer] of answers.entries()) {
      if (answer.kind === "refused") throw new PathRefused(answer.refusal);
      this.feelsEveryBody = answer.path.integrated === true;
      const { first, last } = windows[n];
      if (answer.path.states.length !== last - first + 1) {
        this.scattered.clear();
        this.foreseen = false;
        return;
      }
      for (const [k, p] of answer.path.states.entries())
        this.scattered.set(first + k, p);
    }
  }

  /* The runs of points either side of each of the run times `read`, joined where they touch. */
  private windowsFor(read: readonly number[], margin: number): PointWindow[] {
    const final = this.points - 1;
    const wanted = new Set<number>();
    for (const at of read) {
      if (at <= this.start.t) continue;
      const i = this.placeOf(at);
      for (let k = i - margin; k <= i + 1 + margin; k++)
        if (k >= 0 && k <= final && !this.scattered.has(k)) wanted.add(k);
    }
    const sorted = [...wanted].sort((a, b) => a - b);
    const windows: PointWindow[] = [];
    for (const k of sorted) {
      const open = windows.at(-1);
      if (open && k === open.last + 1) open.last = k;
      else windows.push({ first: k, last: k });
    }
    return windows;
  }

  /** Asks for points until the path is held past run time `t` or to its end. Throws {@link PathRefused} on a refusal. */
  async readTo(t: number): Promise<void> {
    if (this.foreseen && !this.recalled && this.states.length === 0) {
      const ask = this.analytic ? this.state.askAnalytic : this.state.askPath;
      if (!ask) throw new PathRefused(NO_PROVIDER);
      const windows = this.windowsFor([t], FORESIGHT_MARGIN);
      const answers = await Promise.all(
        windows.map((w) => ask(this.start, this.until, w)),
      );
      let whole = windows.length > 0;
      for (const [n, answer] of answers.entries()) {
        if (answer.kind === "refused") throw new PathRefused(answer.refusal);
        this.feelsEveryBody = answer.path.integrated === true;
        const { first, last } = windows[n];
        if (answer.path.states.length !== last - first + 1) whole = false;
        else
          for (const [k, p] of answer.path.states.entries())
            this.scattered.set(first + k, p);
      }
      if (whole) return;
      /* A read the outline did not foresee well enough is read on from the path's start. */
      this.foreseen = false;
    }
    while (!this.ended && !((this.states.at(-1)?.t ?? -Infinity) > t)) {
      const ask = this.analytic ? this.state.askAnalytic : this.state.askPath;
      if (!ask) throw new PathRefused(NO_PROVIDER);
      const first = this.states.length;
      const last = Math.max(FIRST_STRETCH, first * STRETCH_GROWTH) - 1;
      const answer = await ask(this.start, this.until, { first, last });
      if (answer.kind === "refused") throw new PathRefused(answer.refusal);
      this.feelsEveryBody = answer.path.integrated === true;
      const given = answer.path.states;
      const held = this.states.at(-1)?.t ?? -Infinity;
      this.states.push(...given.filter((p) => p.t > held));
      /* Fewer points than asked is the path's end, and more is a provider that sent the whole path. */
      if (given.length !== last - first + 1 || last >= this.points - 1)
        this.ended = true;
    }
  }
}

/** The most points one ask can be answered with. */
const pointsAsked = (ask: CoastAsk): number =>
  ask.firstPoint !== undefined && ask.lastPoint !== undefined
    ? Math.min(ask.lastPoint + 1, ask.maxPoints) - ask.firstPoint
    : ask.maxPoints;

/**
 * Joins the asks made in one tick into requests, so the runs of a batch
 * flying together cost the game few commands between them. A request carries
 * the paths spread ahead of at most one coast, since each of those is answered
 * with every point it asks for; the next run's paths ahead start a new request.
 * So do asks that would take a request past {@link REQUEST_POINTS}. Asks made
 * together stay together, whatever they come to. `gathered` is called as a
 * request takes its first ask and resolves when the request is to be sent; in
 * its absence that is the end of the tick.
 */
export function batchedPaths(
  source: CoastSource,
  gathered: () => Promise<void> = () =>
    new Promise<void>((tick) => setTimeout(tick, 0)),
): CoastSource {
  let pending:
    | {
        asks: CoastAsk[];
        ahead: boolean;
        points: number;
        done: Promise<readonly (CoastAnswer | undefined)[] | undefined>;
      }
    | undefined;
  return {
    paths: async (asks) => {
      const ahead = asks.some((ask) => ask.fromUt !== undefined);
      const points = asks.reduce((sum, ask) => sum + pointsAsked(ask), 0);
      if (pending?.ahead && ahead) pending = undefined;
      if (pending && pending.points + points > REQUEST_POINTS)
        pending = undefined;
      if (!pending) {
        const gathering: CoastAsk[] = [];
        const done = gathered().then(() => {
          if (pending?.asks === gathering) pending = undefined;
          return source.paths(gathering);
        });
        pending = { asks: gathering, ahead: false, points: 0, done };
      }
      pending.points += points;
      if (ahead) pending.ahead = true;
      const { asks: joined, done } = pending;
      const from = joined.length;
      joined.push(...asks);
      const answers = await done;
      return answers?.slice(from, from + asks.length);
    },
  };
}

/**
 * Answers a question the source has already answered with that answer, so
 * flights that start alike cost the game one command between them. A refusal
 * and a question that got no answer are asked again.
 */
export function rememberedPaths(source: CoastSource): CoastSource {
  const held = new Map<string, Promise<CoastAnswer | undefined>>();
  return {
    paths: async (asks) => {
      const keys = asks.map((ask) => JSON.stringify(ask));
      const fresh = [...new Set(keys)].filter((key) => !held.has(key));
      if (fresh.length > 0) {
        const sent = source.paths(fresh.map((key) => asks[keys.indexOf(key)]));
        for (const [n, key] of fresh.entries()) {
          const answer = sent.then((replies) => replies?.[n]);
          held.set(key, answer);
          const forget = () => {
            if (held.get(key) === answer) held.delete(key);
          };
          answer.then((reply) => {
            if (!reply || reply.kind === "refused") forget();
          }, forget);
        }
      }
      return Promise.all(keys.map((key) => held.get(key)));
    },
  };
}

/** Where a craft left to fall next turns at one apsis. */
export interface ApsisTurn {
  /** The run time it turns, or null where its path ends, meets the ground or leaves its body first, or was refused. */
  t: number | null;
  /**
   * How far from the middle of its body it turns: the body's radius
   * where the path meets the ground first, infinite where it leaves
   * the body with no turn, and null where the path does not go far enough to say.
   */
  radius: number | null;
}

/** Where a craft left to fall next turns at each apsis that was asked for. */
export type ApsisTurns = Partial<Record<Apsis, ApsisTurn>>;

/** The flight's questions to the provider, on the run's axes and clock. */
export class FlightPaths {
  /** Whether the provider integrates the coasts it is asked for: from where it puts the bodies until it has answered for a path. */
  private integrates: boolean;

  constructor(
    private readonly source: CoastSource | undefined,
    private readonly system: SolarSystem,
    private readonly wait: (ms: number) => Promise<void> = (ms) =>
      new Promise((done) => setTimeout(done, ms)),
    /** True once the flight asking is no longer wanted: a path still being worked out is then not asked for again. */
    private readonly stopped: () => boolean = () => false,
  ) {
    this.integrates = system.integrated();
  }

  /**
   * Where a craft left to fall from `from` next turns at each of `apsides`, on
   * the provider's path.
   * `"conic"` where the path is the conic of `from` itself, whose own figures
   * are then exact.
   */
  async turns(
    from: PathStart,
    apsides: readonly Apsis[],
  ): Promise<ApsisTurns | "conic"> {
    const body = this.system.body(from.body);
    if (!body || !this.integrates) return "conic";
    /* Both apsides are looked for along the same stretches, each asked once. */
    const asked = new Map<string, Promise<FlownPath>>();
    const ask = (start: PathStart, until: number) => {
      const key = `${start.t}:${until}`;
      const answer = asked.get(key) ?? this.coast(start, until);
      asked.set(key, answer);
      return answer;
    };
    const found: ApsisTurns = {};
    const withoutTurn: Record<NoTurn, number | null> = {
      ended: null,
      ground: body.radius,
      left: Number.POSITIVE_INFINITY,
    };
    for (const apsis of apsides) {
      try {
        const turn = await walkToTurn(ask, from, apsis, body, {
          ground: body.radius,
        });
        found[apsis] =
          typeof turn === "string"
            ? { t: null, radius: withoutTurn[turn] }
            : { t: turn.t, radius: turn.radius };
      } catch (e) {
        if (!(e instanceof PathRefused)) throw e;
        found[apsis] = { t: null, radius: null };
      }
    }
    if (!this.integrates) return "conic";
    return found;
  }

  /** The path from `from` to run time `until`, about `from.body`. `analytic` accepts the provider's analytic answer, and `points` names which of the path's points to ask for. */
  coast(
    from: PathStart,
    until: number,
    analytic = false,
    points?: PointWindow,
    count?: number,
  ): Promise<FlownPath> {
    return this.ask(
      from,
      until,
      from.body,
      count ?? spaced(until - from.t),
      undefined,
      analytic,
      points,
    );
  }

  /**
   * The provider's analytic coast from `from` as one path between each two
   * neighbouring run times of `bounds`, all asked in one request. Each path is
   * spread over the points a coast asked from its own start to its own end is
   * given, so it is the path that coast gives. A path the provider did not give
   * analytically, or gave no points of, is `undefined`.
   */
  async coastAlong(
    from: PathStart,
    bounds: readonly number[],
  ): Promise<(SuppliedCoast | undefined)[]> {
    const { system } = this;
    const body = system.body(from.body);
    const windows = bounds.slice(1).map((until, n) => ({
      from: bounds[n],
      until,
    }));
    if (body?.index === undefined || !this.source || windows.length === 0)
      return windows.map(() => undefined);
    const onGame = system.toGame({ pos: from.pos, vel: from.vel });
    const asks: CoastAsk[] = windows.map((w) => ({
      bodyIndex: body.index as number,
      mu: body.mu,
      ut: system.ut + from.t,
      toUt: system.ut + w.until,
      pos: onGame.pos,
      vel: onGame.vel,
      maxPoints: spaced(w.until - w.from),
      analytic: true,
      ...(w.from > from.t ? { fromUt: system.ut + w.from } : {}),
    }));
    const answers = await this.source.paths(asks).catch(() => undefined);
    return windows.map((w, n) => {
      const answer = answers?.[n];
      if (
        !answer ||
        answer.kind !== "analytic" ||
        answer.centreBodyIndex !== body.index
      )
        return undefined;
      const states = answer.states.map((s) => {
        const onRun = system.fromGame({ pos: s.pos, vel: s.vel });
        return { t: s.ut - system.ut, pos: onRun.pos, vel: onRun.vel };
      });
      const first = states[0]?.t;
      return first !== undefined && Math.abs(first - w.from) <= 1e-6
        ? { t: w.from, body: from.body, states }
        : undefined;
    });
  }

  /** The same coast read about `centre`, the body it falls towards. */
  about(from: PathStart, until: number, centre: string): Promise<FlownPath> {
    return this.ask(from, until, centre, spaced(until - from.t));
  }

  /**
   * Where a craft falling towards the body it is about comes closest to it on
   * the provider's accurate path: `held` where that reaches far enough, and on
   * from its end a stretch at a time where it does not. `undefined` where the
   * path ends, or the provider refuses it, first.
   */
  async closest(
    from: PathStart,
    held?: SuppliedCoast,
  ): Promise<Turn | undefined> {
    const body = this.system.body(from.body);
    if (!body) return undefined;
    try {
      return await turnAlong(
        (start, until) => this.coast(start, until),
        from,
        "periapsis",
        { mu: body.mu },
        { held, heading: true },
      );
    } catch (e) {
      if (e instanceof PathRefused) return undefined;
      throw e;
    }
  }

  /** The path through one burn's `windows`, to run time `until`. */
  burn(
    from: PathStart,
    windows: readonly BurnWindow[],
    until: number,
  ): Promise<FlownPath> {
    const { ut } = this.system;
    return this.ask(from, until, from.body, 2, (w) =>
      windows.map((window) => ({
        ut: ut + window.t,
        force: w(window.force),
        mass: window.mass,
        massFlow: window.massFlow * 1_000,
      })),
    );
  }

  private async ask(
    from: PathStart,
    until: number,
    centre: string,
    maxPoints: number,
    burn?: (
      toGame: (v: Vec3) => Vec3,
    ) => NonNullable<CoastAsk["burn"]>[number][],
    analytic = false,
    points?: PointWindow,
  ): Promise<FlownPath> {
    const { system } = this;
    const body = system.body(from.body);
    const about = system.body(centre);
    if (body?.index === undefined || about?.index === undefined)
      return { kind: "refused", refusal: noAnswer() };
    if (!this.source) return { kind: "refused", refusal: NO_PROVIDER };
    const onGame = system.toGame({ pos: from.pos, vel: from.vel });
    const ask: CoastAsk = {
      bodyIndex: body.index,
      mu: body.mu,
      ut: system.ut + from.t,
      toUt: system.ut + until,
      pos: onGame.pos,
      vel: onGame.vel,
      maxPoints,
      ...(about.index !== body.index ? { centreBodyIndex: about.index } : {}),
      ...(analytic ? { analytic: true } : {}),
      ...(points ? { firstPoint: points.first, lastPoint: points.last } : {}),
      ...(burn
        ? {
            burn: burn((v) => system.toGame({ pos: v, vel: [0, 0, 0] }).pos),
          }
        : {}),
    };
    const started = Date.now();
    for (
      let gap = ASK_AGAIN_MS;
      ;
      gap = Math.min(2 * gap, MOST_BETWEEN_ASKS_MS)
    ) {
      const answer = await this.source
        .paths([ask])
        .then((replies) => replies?.[0])
        .catch(() => undefined);
      if (!answer) return { kind: "refused", refusal: noAnswer() };
      if (answer.kind !== "refused") {
        if (answer.centreBodyIndex !== about.index)
          return { kind: "refused", refusal: noAnswer() };
        /* A burn is integrated whatever the coasts are, so only a coast says. */
        if (!analytic && !burn) this.integrates = answer.kind === "integrated";
        return {
          kind: "path",
          path: {
            t: from.t,
            body: centre,
            integrated: answer.kind === "integrated",
            states: answer.states.map((s) => {
              const onRun = system.fromGame({ pos: s.pos, vel: s.vel });
              return { t: s.ut - system.ut, pos: onRun.pos, vel: onRun.vel };
            }),
          },
        };
      }
      if (
        !answer.stillWorking ||
        this.stopped() ||
        Date.now() - started >= LONGEST_WAIT_MS
      )
        return { kind: "refused", refusal: answer.refusal };
      await this.wait(gap);
      if (this.stopped()) return { kind: "refused", refusal: answer.refusal };
    }
  }
}

const spaced = (span: number) =>
  Math.min(
    MOST_POINTS,
    Math.max(FEWEST_POINTS, Math.ceil(span / POINT_SPACING) + 1),
  );
