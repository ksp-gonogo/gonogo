import type {
  CoastSeed,
  SolarSystem,
  SuppliedCoast,
  Vec3,
} from "@ksp-gonogo/prediction";
import type { PredictionGap } from "@ksp-gonogo/sitrep-sdk";

/**
 * A coast to integrate: a craft's place and velocity relative to the body it
 * orbits, on the game's non-rotating axes with +Z along the body's pole, at
 * game time `ut`, and the game time `toUt` to run to.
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
}

/**
 * The answer to a {@link CoastAsk}: the path, with whether it was integrated
 * or is the conic, or why there is none and whether asking again shortly
 * will find one.
 */
export type CoastAnswer =
  | {
      kind: "integrated" | "analytic";
      /** The body the points are relative to, by its index. */
      centreBodyIndex: number;
      states: readonly { ut: number; pos: Vec3; vel: Vec3 }[];
    }
  | { kind: "refused"; refusal: string; stillWorking: boolean };

/**
 * Something that knows where a craft coasts from a given state, from the
 * propagation provider in use on the install. Given to planning mode with
 * `setPathSource`.
 */
export interface PathSource {
  /**
   * The path from each state, in the order asked, with `undefined` for one it
   * has no answer for. Answers `undefined`, or rejects, when it cannot be asked
   * at all.
   */
  paths(
    asks: readonly CoastAsk[],
  ): Promise<readonly (CoastAnswer | undefined)[] | undefined>;
}

/** Seconds of coast shorter than which a coast is left on its conic. */
const SHORTEST_COAST = 60;
/** Seconds past a coast's end the path is asked to run, so the run's last step stays on it. */
const PAST_THE_END = 60;
/** Seconds between a provider's points that a coast's path is asked for. */
const POINT_SPACING = 20;
/** The fewest and the most points a path is asked for. */
const FEWEST_POINTS = 16;
const MOST_POINTS = 1_024;
/** Milliseconds between two asks of a provider still working on a path, and the longest it is waited on. */
const ASK_AGAIN_MS = 500;
const LONGEST_WAIT_MS = 120_000;

/** What asking for a run's coasts found: the integrated paths, and what the flight cannot say because a provider refused. */
export interface CoastPaths {
  coasts: SuppliedCoast[];
  gaps: PredictionGap[];
}

/**
 * Asks `source` for the path of each of `seeds` in one request, asking again
 * for those it is still working on, and keeps those it integrated, on the
 * run's axes. A coast that ended by entering another body's sphere is also
 * asked for about that body, as far as the coast that followed it, so the
 * craft passes into the sphere where the provider's own path says. A refusal
 * is kept as a gap in the provider's own words.
 */
export async function askCoasts(
  source: PathSource,
  system: SolarSystem,
  seeds: readonly CoastSeed[],
  stale: () => boolean,
  wait: (ms: number) => Promise<void> = (ms) =>
    new Promise((done) => setTimeout(done, ms)),
): Promise<CoastPaths> {
  const gaps: PredictionGap[] = [];
  const refused = (refusal: string) => {
    if (!gaps.some((g) => g.label === refusal))
      gaps.push({ id: `coast-refused-${gaps.length}`, label: refusal });
  };
  const ordered = [...seeds].sort((a, b) => a.t - b.t);
  /* Each seed's ask about its own body, and about the body it fell into when it did. */
  const planned = ordered.flatMap((seed) => {
    const body = system.body(seed.body);
    if (body?.index === undefined || seed.until - seed.t < SHORTEST_COAST)
      return [];
    const index = body.index;
    const onGame = system.toGame({ pos: seed.pos, vel: seed.vel });
    const askTo = (until: number, centreBodyIndex?: number): CoastAsk => {
      const ut = system.ut + seed.t;
      const toUt = system.ut + until + PAST_THE_END;
      return {
        bodyIndex: index,
        mu: body.mu,
        ut,
        toUt,
        pos: onGame.pos,
        vel: onGame.vel,
        maxPoints: Math.min(
          MOST_POINTS,
          Math.max(FEWEST_POINTS, Math.ceil((toUt - ut) / POINT_SPACING) + 1),
        ),
        ...(centreBodyIndex !== undefined ? { centreBodyIndex } : {}),
      };
    };
    const towards = seed.entered ? system.body(seed.entered) : undefined;
    const after = ordered.find(
      (s) => s.body === seed.entered && Math.abs(s.t - seed.until) < 1e-6,
    );
    return [
      {
        seed,
        index,
        own: askTo(seed.until),
        ...(seed.entered && towards?.index !== undefined
          ? {
              about: {
                body: seed.entered,
                index: towards.index,
                ask: askTo(after?.until ?? seed.until, towards.index),
              },
            }
          : {}),
      },
    ];
  });
  const asks = planned.flatMap((p) =>
    p.about ? [p.own, p.about.ask] : [p.own],
  );
  const answers = new Map<CoastAsk, CoastAnswer | undefined>();
  for (let waited = 0; ; waited += ASK_AGAIN_MS) {
    const open = asks.filter((a) => {
      const answer = answers.get(a);
      return (
        answer === undefined ||
        (answer.kind === "refused" && answer.stillWorking)
      );
    });
    if (open.length === 0) break;
    const replies = await source.paths(open).catch(() => undefined);
    if (stale()) return { coasts: [], gaps };
    if (!replies) break;
    for (const [i, ask] of open.entries()) answers.set(ask, replies[i]);
    const working = open.some((a) => {
      const answer = answers.get(a);
      return answer?.kind === "refused" && answer.stillWorking;
    });
    if (!working || waited >= LONGEST_WAIT_MS) break;
    await wait(ASK_AGAIN_MS);
    if (stale()) return { coasts: [], gaps };
  }
  /* The integrated states of an answer about `index`, on the run's axes, or why there are none. */
  const statesOf = (answer: CoastAnswer | undefined, index: number) => {
    if (!answer) return undefined;
    if (answer.kind === "refused") {
      refused(answer.refusal);
      return undefined;
    }
    if (answer.kind !== "integrated" || answer.centreBodyIndex !== index)
      return undefined;
    return answer.states.map((s) => {
      const onRun = system.fromGame({ pos: s.pos, vel: s.vel });
      return { t: s.ut - system.ut, pos: onRun.pos, vel: onRun.vel };
    });
  };
  const coasts = planned.flatMap((p): SuppliedCoast[] => {
    const states = statesOf(answers.get(p.own), p.index);
    if (!states) return [];
    const aboutStates = p.about
      ? statesOf(answers.get(p.about.ask), p.about.index)
      : undefined;
    return [
      {
        t: p.seed.t,
        body: p.seed.body,
        states,
        ...(p.about && aboutStates
          ? { about: { body: p.about.body, states: aboutStates } }
          : {}),
      },
    ];
  });
  return { coasts, gaps };
}
