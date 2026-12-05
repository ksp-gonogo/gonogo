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
import type { SolarSystem, State } from "./conic";
import type { Vec3 } from "./math";
import type { PilotState } from "./providers";
import { stateOnCoast } from "./suppliedCoast";
import type { BurnWindow, SuppliedCoast } from "./types";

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
export type CoastSource = Pick<PathSource, "paths">;

/** What a flight is told when there is nothing to ask where the craft goes. */
export const NO_PROVIDER = "Nothing is set to work out where the craft goes.";
const noAnswer = () => `${orbitsBySentence()} gave no answer for this path.`;

/** Seconds between a coast's points. */
const POINT_SPACING = 20;
const FEWEST_POINTS = 16;
const MOST_POINTS = 1_024;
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
};

/** Thrown out of a search along a path the provider refused, with its words. */
export class PathRefused extends Error {
  override name = "PathRefused";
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
  private readonly states: { t: number; pos: Vec3; vel: Vec3 }[] = [];
  private ended = false;
  private readonly until: number;
  private readonly points: number;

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

  /** The state at run time `t`. Throws {@link Unread} where it needs points not asked for yet. */
  at(t: number): State {
    if (t <= this.start.t) return { pos: this.start.pos, vel: this.start.vel };
    const last = this.states.at(-1);
    if (!this.ended && (!last || t >= last.t)) throw new Unread(t);
    const at = stateOnCoast(
      { t: this.start.t, body: this.start.body, states: this.states },
      t,
    );
    if (at) return at;
    return last
      ? { pos: last.pos, vel: last.vel }
      : { pos: this.start.pos, vel: this.start.vel };
  }

  /** Asks for points until the path is held past run time `t` or to its end. Throws {@link PathRefused} on a refusal. */
  async readTo(t: number): Promise<void> {
    while (!this.ended && !((this.states.at(-1)?.t ?? -Infinity) > t)) {
      const ask = this.analytic ? this.state.askAnalytic : this.state.askPath;
      if (!ask) throw new PathRefused(NO_PROVIDER);
      const first = this.states.length;
      const last = Math.max(FIRST_STRETCH, first * STRETCH_GROWTH) - 1;
      const answer = await ask(this.start, this.until, { first, last });
      if (answer.kind === "refused") throw new PathRefused(answer.refusal);
      const given = answer.path.states;
      const held = this.states.at(-1)?.t ?? -Infinity;
      this.states.push(...given.filter((p) => p.t > held));
      /* Fewer points than asked is the path's end, and more is a provider that sent the whole path. */
      if (given.length !== last - first + 1 || last >= this.points - 1)
        this.ended = true;
    }
  }
}

/**
 * Joins the asks made in one tick into one request, so the runs of a batch
 * flying together cost the game one command between them.
 */
export function batchedPaths(source: CoastSource): CoastSource {
  let pending:
    | {
        asks: CoastAsk[];
        done: Promise<readonly (CoastAnswer | undefined)[] | undefined>;
      }
    | undefined;
  return {
    paths: async (asks) => {
      if (!pending) {
        const gathering: CoastAsk[] = [];
        const done = new Promise<void>((tick) => setTimeout(tick, 0)).then(
          () => {
            pending = undefined;
            return source.paths(gathering);
          },
        );
        pending = { asks: gathering, done };
      }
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

/** The flight's questions to the provider, on the run's axes and clock. */
export class FlightPaths {
  constructor(
    private readonly source: CoastSource | undefined,
    private readonly system: SolarSystem,
    private readonly wait: (ms: number) => Promise<void> = (ms) =>
      new Promise((done) => setTimeout(done, ms)),
    /** True once the flight asking is no longer wanted: a path still being worked out is then not asked for again. */
    private readonly stopped: () => boolean = () => false,
  ) {}

  /** The path from `from` to run time `until`, about `from.body`. `analytic` accepts the provider's analytic answer, and `points` names which of the path's points to ask for. */
  coast(
    from: PathStart,
    until: number,
    analytic = false,
    points?: PointWindow,
  ): Promise<FlownPath> {
    return this.ask(
      from,
      until,
      from.body,
      spaced(until - from.t),
      undefined,
      analytic,
      points,
    );
  }

  /** The same coast read about `centre`, the body it falls towards. */
  about(from: PathStart, until: number, centre: string): Promise<FlownPath> {
    return this.ask(from, until, centre, spaced(until - from.t));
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
