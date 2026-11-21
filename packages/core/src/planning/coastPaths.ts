import {
  type BurnSeed,
  type BurnWindow,
  type CoastSeed,
  coastFor,
  type SolarSystem,
  type SuppliedBurn,
  type SuppliedCoast,
  stateOnCoast,
  type Vec3,
} from "@ksp-gonogo/prediction";
import { type PredictionGap, value } from "@ksp-gonogo/sitrep-sdk";
import { writeQuantity } from "@ksp-gonogo/ui-kit";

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
  /**
   * The engines' force over the path, one window after another, on the same
   * axes as `pos`: each from game time `ut`, force in kN, the craft's mass in
   * tonnes at its start and the mass it loses in kg/s. Absent is a coast.
   */
  burn?: readonly { ut: number; force: Vec3; mass: number; massFlow: number }[];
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
/** A burn of a run, by the run's number and the burn's place in it. */
export type RunBurn = BurnSeed & { run: number; index: number };

export interface CoastPaths {
  coasts: SuppliedCoast[];
  /** The burns the provider flew under thrust, on the run's axes, each for its run's burn. */
  burns: SuppliedBurn[];
  gaps: PredictionGap[];
  /** True when the provider answered any coast with an integrated path, as one that flies its own gravity does. */
  integrated: boolean;
  /** Why the provider would not fly a burn, in its own words, when it would not. */
  burnRefusal?: string;
  /** Each burn the provider flew, by the seed it was asked from. */
  burnBySeed: Map<BurnSeed, SuppliedBurn>;
}

/** What the Flight Plan says when a burn is flown on the one body, under a provider that flies its own gravity for coasts. */
export const ONE_BODY_BURNS =
  "Gravity during burns is the one body the craft orbits";

/** What the Flight Plan says when some runs' burns did not settle under the provider's gravity, with the share of runs. */
export const unsettledBurnsLabel = (runs: number, of: number): string =>
  `Burns not settled under the provider's gravity in ${writeQuantity(value("%", (100 * runs) / Math.max(1, of)), { decimals: 0 })} of simulated runs`;

/*
 * How far a burn's end may lie from the provider's own flight of the pilot's
 * final windows and still count as settled. Provisional until a Deck run
 * measures real residuals.
 */
const SETTLED_POSITION = 100;
const SETTLED_SPEED = 0.1;

/** Seconds between the points a burn's path is asked for. */
const BURN_POINT_SPACING = 1;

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
  burnSeeds: readonly RunBurn[] = [],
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
  /* Each burn's ask: its start, its windows on the game's axes and time, and a point a second. */
  const burnPlanned = burnSeeds.flatMap((seed) => {
    const body = system.body(seed.body);
    if (body?.index === undefined || seed.windows.length === 0) return [];
    const onGame = system.toGame({ pos: seed.pos, vel: seed.vel });
    const ut = system.ut + seed.t;
    const toUt = system.ut + seed.until;
    const ask: CoastAsk = {
      bodyIndex: body.index,
      mu: body.mu,
      ut,
      toUt,
      pos: onGame.pos,
      vel: onGame.vel,
      maxPoints: Math.min(
        MOST_POINTS,
        Math.max(2, Math.ceil((toUt - ut) / BURN_POINT_SPACING) + 1),
      ),
      burn: merged(seed.windows).map((w) => ({
        ut: system.ut + w.t,
        force: system.toGame({ pos: w.force, vel: [0, 0, 0] }).pos,
        mass: w.mass,
        massFlow: w.massFlow * 1_000,
      })),
    };
    return [{ seed, index: body.index, ask }];
  });
  const asks = [
    ...planned.flatMap((p) => (p.about ? [p.own, p.about.ask] : [p.own])),
    ...burnPlanned.map((b) => b.ask),
  ];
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
    if (stale())
      return {
        coasts: [],
        burns: [],
        gaps,
        integrated: false,
        burnBySeed: new Map(),
      };
    if (!replies) break;
    for (const [i, ask] of open.entries()) answers.set(ask, replies[i]);
    const working = open.some((a) => {
      const answer = answers.get(a);
      return answer?.kind === "refused" && answer.stillWorking;
    });
    if (!working || waited >= LONGEST_WAIT_MS) break;
    await wait(ASK_AGAIN_MS);
    if (stale())
      return {
        coasts: [],
        burns: [],
        gaps,
        integrated: false,
        burnBySeed: new Map(),
      };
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
  const integrated = planned.some(
    (p) => answers.get(p.own)?.kind === "integrated",
  );
  let burnRefusal: string | undefined;
  const burnBySeed = new Map<BurnSeed, SuppliedBurn>();
  const burns = burnPlanned.flatMap((b): SuppliedBurn[] => {
    const answer = answers.get(b.ask);
    if (answer?.kind === "refused") {
      burnRefusal ??= answer.refusal;
      return [];
    }
    if (answer?.kind !== "integrated" || answer.centreBodyIndex !== b.index)
      return [];
    const flown: SuppliedBurn = {
      t: b.seed.t,
      body: b.seed.body,
      run: b.seed.run,
      index: b.seed.index,
      windows: b.seed.windows,
      states: answer.states.map((s) => {
        const onRun = system.fromGame({ pos: s.pos, vel: s.vel });
        return { t: s.ut - system.ut, pos: onRun.pos, vel: onRun.vel };
      }),
    };
    burnBySeed.set(b.seed, flown);
    return [flown];
  });
  return {
    coasts,
    burns,
    gaps,
    integrated,
    burnBySeed,
    ...(burnRefusal !== undefined ? { burnRefusal } : {}),
  };
}

/* How far a window may move between rounds and still be the one a path was flown from: a millisecond in time, and a thousandth of its force and mass. */
const SAME_WINDOW_TIME = 1e-3;
const SAME_WINDOW_SHARE = 1e-3;

const near = (a: number, b: number) =>
  Math.abs(a - b) <=
  SAME_WINDOW_SHARE * Math.max(Math.abs(a), Math.abs(b), 1e-9);

/**
 * The path supplied for a run's burn when it still answers it: the same run
 * and place, starting at the burn's time and place, reaching its end, and
 * flown from the windows the burn was flown in this time. `undefined` when the
 * burn needs asking again.
 */
export function suppliedFor(
  supplied: readonly SuppliedBurn[],
  seed: RunBurn,
): SuppliedBurn | undefined {
  const path = coastFor(
    supplied.filter((b) => b.run === seed.run && b.index === seed.index),
    seed,
  ) as SuppliedBurn | undefined;
  if (!path) return undefined;
  if ((path.states.at(-1)?.t ?? -Infinity) < seed.until - SAME_WINDOW_TIME)
    return undefined;
  const flown = path.windows ?? [];
  if (flown.length !== seed.windows.length) return undefined;
  const same = flown.every((w, i) => {
    const v = seed.windows[i];
    return (
      Math.abs(w.t - v.t) <= SAME_WINDOW_TIME &&
      near(w.mass, v.mass) &&
      near(Math.hypot(...w.force), Math.hypot(...v.force)) &&
      apart(w.force, v.force) <=
        SAME_WINDOW_SHARE * Math.max(Math.hypot(...w.force), 1e-9)
    );
  });
  return same ? path : undefined;
}

/**
 * A burn's windows with each run of windows that push the same way joined
 * into one, while the mass at each window's start is where the first one's
 * flow puts it. A burn at constant thrust in a fixed direction is then a
 * single window.
 */
export function merged(windows: readonly BurnWindow[]): BurnWindow[] {
  const out: BurnWindow[] = [];
  for (const w of windows) {
    const last = out.at(-1);
    const span = last ? w.t - last.t : 0;
    if (
      last &&
      apart(last.force, w.force) <=
        SAME_WINDOW_SHARE * Math.max(Math.hypot(...w.force), 1e-9) &&
      near(last.mass - last.massFlow * span, w.mass)
    )
      continue;
    out.push(w);
  }
  return out;
}

/** The distance between two vectors. */
const apart = (a: Vec3, b: Vec3): number =>
  Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

/** How far each burn of the last round lies from the provider's flight of its final windows, and how many runs did not settle. */
export interface UnsettledBurns {
  runs: number;
  of: number;
  residuals: { position: number; speed: number }[];
}

/**
 * Checks the burns of the last round. Each run rode the path the provider flew
 * from the windows of the round before; the provider is asked once more to fly
 * the windows the pilot commanded on that ride, and a burn whose end lies more
 * than {@link SETTLED_POSITION} m or {@link SETTLED_SPEED} m/s from it did not
 * settle. So does a burn the run flew on its own, with no path to ride. A run
 * with any such burn is counted.
 */
export async function unsettledBurns(
  source: PathSource,
  system: SolarSystem,
  runs: readonly ({ run: number; burns?: readonly BurnSeed[] } | undefined)[],
  ridden: readonly SuppliedBurn[],
  stale: () => boolean,
  wait?: (ms: number) => Promise<void>,
): Promise<UnsettledBurns> {
  const withBurns = runs.flatMap((run) =>
    run?.burns && run.burns.length > 0
      ? [
          {
            run: run.run,
            burns: run.burns.map(
              (seed, index): RunBurn => ({ ...seed, run: run.run, index }),
            ),
          },
        ]
      : [],
  );
  const seeds = withBurns.flatMap((run) => run.burns);
  const found = await askCoasts(source, system, [], stale, wait, seeds);
  const residuals: UnsettledBurns["residuals"] = [];
  let unsettled = 0;
  for (const run of withBurns) {
    let settled = true;
    for (const seed of run.burns) {
      const path = coastFor(
        ridden.filter((b) => b.run === seed.run && b.index === seed.index),
        seed,
      );
      const again = found.burnBySeed.get(seed);
      /* The burn's end, or the nearer end of either path when one stops a hair short of it. */
      const end = Math.min(
        seed.until,
        path?.states.at(-1)?.t ?? seed.until,
        again?.states.at(-1)?.t ?? seed.until,
      );
      const reaches = seed.until - end <= SAME_WINDOW_TIME;
      const rode = reaches && path && stateOnCoast(path, end);
      const flew = reaches && again && stateOnCoast(again, end);
      if (!rode || !flew) {
        settled = false;
        continue;
      }
      const position = apart(rode.pos, flew.pos);
      const speed = apart(rode.vel, flew.vel);
      residuals.push({ position, speed });
      if (position > SETTLED_POSITION || speed > SETTLED_SPEED) settled = false;
    }
    if (!settled) unsettled += 1;
  }
  return { runs: unsettled, of: withBurns.length, residuals };
}
