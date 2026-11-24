import type { SolarSystem, State } from "./conic";
import type { Vec3 } from "./math";
import type { PilotState } from "./providers";
import { stateOnCoast } from "./suppliedCoast";
import type { BurnWindow, SuppliedCoast, SystemBody } from "./types";

/**
 * A path to ask of the propagation provider: a craft's place and velocity
 * relative to the body it orbits, on the game's non-rotating axes with +Z along
 * the body's pole, at game time `ut`, and the game time `toUt` to run to.
 */
export interface CoastAsk {
  /** The body, by its index in the game's list of bodies. */
  bodyIndex: number;
  /** The body's gravitational parameter, in m³/s². */
  mu: number;
  ut: number;
  toUt: number;
  /** In metres. */
  pos: Vec3;
  /** In m/s. */
  vel: Vec3;
  /** The most points to return. */
  maxPoints: number;
  /** The body the returned points are relative to, by its index. Absent is the state's own body. */
  centreBodyIndex?: number;
  /** True when the asker wants the provider's analytic answer. */
  analytic?: boolean;
  /**
   * The engines' force over the path, one window after another, on the same
   * axes as `pos`: each from game time `ut`, force in kN, the craft's mass in
   * tonnes at its start and the mass it loses in kg/s. Absent is a coast.
   */
  burn?: readonly { ut: number; force: Vec3; mass: number; massFlow: number }[];
}

/**
 * The answer to a {@link CoastAsk}: the path, with whether it was integrated
 * or is analytic, or why there is none and whether asking again shortly will
 * find one.
 */
export type CoastAnswer =
  | {
      kind: "integrated" | "analytic";
      /** The body the points are relative to, by its index. */
      centreBodyIndex: number;
      states: readonly { ut: number; pos: Vec3; vel: Vec3 }[];
    }
  | { kind: "refused"; refusal: string; stillWorking: boolean };

/** The propagation provider in use on the install, which a flight asks at each coast and burn. */
export interface PathSource {
  /**
   * The path from each state, in the order asked, with `undefined` for one it
   * has no answer for. Answers `undefined`, or rejects, when it cannot be asked
   * at all.
   */
  paths(
    asks: readonly CoastAsk[],
  ): Promise<readonly (CoastAnswer | undefined)[] | undefined>;
  /**
   * Where a body is about another at each game time asked, by the provider's
   * analytic answer or its accurate one as the ask names, or the provider's
   * words for why not. `listed` is the body as the game lists it, for a source
   * that holds no list of its own; a caller with no such listing leaves it out.
   */
  bodies(ask: BodyAsk, listed?: ListedBody): Promise<BodyAnswer>;
}

/** The part of a {@link PathSource} a flight asks while it flies. */
export type CoastSource = Pick<PathSource, "paths">;

/** A body's places to ask of the provider, about `centreBodyIndex`, at each game time of `uts`. */
export interface BodyAsk {
  bodyIndex: number;
  centreBodyIndex: number;
  uts: readonly number[];
  /** Which of the provider's answers is asked for. */
  answer: "analytic" | "accurate";
}

/** The body as the game lists it, for a source that holds no list of its own. */
export interface ListedBody {
  orbit: NonNullable<SystemBody["orbit"]>;
  /** The gravitational parameter of the body it orbits, in m³/s². */
  parentMu: number;
  /** How the game lists the body's turning, for a stand-in that answers its orientation as the game's own provider would. */
  turning?: { period: number; initialRotation: number };
}

/**
 * A body's place and velocity at a game time, on the game's axes, with how the
 * provider turns it then: the unit quaternion `[x, y, z, w]` carrying a
 * direction fixed to the body into those axes, absent or null where the
 * provider does not model the body's turning.
 */
export interface BodyPlace {
  ut: number;
  pos: Vec3;
  vel: Vec3;
  orientation?: readonly [number, number, number, number] | null;
}

/** The answer to a {@link BodyAsk}: one state for each time asked, on the game's axes, or a refusal. */
export type BodyAnswer =
  | { kind: "states"; states: readonly BodyPlace[] }
  | { kind: "refused"; refusal: string; stillWorking?: boolean };

/** What a flight is told when there is no provider to ask. */
export const NO_PROVIDER =
  "No propagation provider is available, so nothing can say where the craft goes.";
const NO_ANSWER = "The propagation provider gave no answer for this path.";

/** Seconds between a coast's points. */
const POINT_SPACING = 20;
const FEWEST_POINTS = 16;
const MOST_POINTS = 1_024;
/** Milliseconds between two asks of a provider still working on a path, and the longest it is waited on. */
const ASK_AGAIN_MS = 500;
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

/** A pilot's state with the way to ask the provider where the craft goes from a given state. */
export type PathedState = PilotState & {
  askPath?: (from: PathStart, until: number) => Promise<FlownPath>;
  /** The same, accepting the provider's analytic answer. */
  askAnalytic?: (from: PathStart, until: number) => Promise<FlownPath>;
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

/** The flight's questions to the provider, on the run's axes and clock. */
export class FlightPaths {
  constructor(
    private readonly source: CoastSource | undefined,
    private readonly system: SolarSystem,
    private readonly wait: (ms: number) => Promise<void> = (ms) =>
      new Promise((done) => setTimeout(done, ms)),
  ) {}

  /** The path from `from` to run time `until`, about `from.body`. `analytic` accepts the provider's analytic answer. */
  coast(from: PathStart, until: number, analytic = false): Promise<FlownPath> {
    return this.ask(
      from,
      until,
      from.body,
      spaced(until - from.t),
      undefined,
      analytic,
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
  ): Promise<FlownPath> {
    const { system } = this;
    const body = system.body(from.body);
    const about = system.body(centre);
    if (body?.index === undefined || about?.index === undefined)
      return { kind: "refused", refusal: NO_ANSWER };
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
      ...(burn
        ? {
            burn: burn((v) => system.toGame({ pos: v, vel: [0, 0, 0] }).pos),
          }
        : {}),
    };
    for (let waited = 0; ; waited += ASK_AGAIN_MS) {
      const answer = await this.source
        .paths([ask])
        .then((replies) => replies?.[0])
        .catch(() => undefined);
      if (!answer) return { kind: "refused", refusal: NO_ANSWER };
      if (answer.kind !== "refused") {
        if (answer.centreBodyIndex !== about.index)
          return { kind: "refused", refusal: NO_ANSWER };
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
      if (!answer.stillWorking || waited >= LONGEST_WAIT_MS)
        return { kind: "refused", refusal: answer.refusal };
      await this.wait(ASK_AGAIN_MS);
    }
  }
}

const spaced = (span: number) =>
  Math.min(
    MOST_POINTS,
    Math.max(FEWEST_POINTS, Math.ceil(span / POINT_SPACING) + 1),
  );
