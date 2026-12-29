import {
  getPathSource,
  PerfBudget,
  subscribePathSource,
} from "@ksp-gonogo/core";
import {
  type CoastAnswer,
  type CoastAsk,
  type PathSource,
  type SuppliedCoast,
  stateAtEpoch,
} from "@ksp-gonogo/prediction";
import { orbitsBySentence, type VesselOrbit } from "@ksp-gonogo/sitrep-sdk";
import { useEffect, useState, useSyncExternalStore } from "react";
import {
  DROP_TOLERANCE,
  NOISE_TOLERANCE,
  type OrbitShape,
  sameOrbit,
} from "../shared/orbitDrift";
import { type SearchRules, useHeldSearch } from "../shared/useHeldSearch";

/** Points each craft's path is asked for. */
const PATH_POINTS = 360;
/** Seconds of path asked beyond what the drawing needs, so it is not asked again at once. */
const REACH_MARGIN_S = 600;
/** Milliseconds before a provider still working on a path is asked again. */
const STILL_WORKING_MS = 500;
/** The fewest milliseconds between an answer and the next ask, however often the orbits move under thrust. */
const LEAST_ASK_GAP_MS = 1_000;
/** Milliseconds paths stay drawn once an orbit has moved off the one they were asked for, while the provider is asked again. */
const KEPT_WHILE_ASKING_MS = 3_000;

const RENDEZVOUS_PATH_BUDGET = new PerfBudget({
  name: "Rendezvous provider path asks/sec",
  threshold: 4,
  windowMs: 1000,
  unit: "asks",
});

/** The two craft's paths from the elected propagation provider, or why there are none yet. */
export type RendezvousPaths =
  | { kind: "waiting" }
  | { kind: "refused"; refusal: string }
  | {
      kind: "paths";
      chaser: SuppliedCoast;
      target: SuppliedCoast;
      /** Both craft at the closest approach, when one was asked for beyond the paths. */
      atApproach?: { chaser: CraftState; target: CraftState };
    };

/** A craft's place and velocity, metres and m/s, on the game's axes about the chaser's body. */
export interface CraftState {
  pos: readonly [number, number, number];
  vel: readonly [number, number, number];
}

const WAITING: RendezvousPaths = { kind: "waiting" };

type Orbit = Pick<
  VesselOrbit,
  | "referenceBodyIndex"
  | "sma"
  | "ecc"
  | "inc"
  | "lan"
  | "argPe"
  | "meanAnomalyAtEpoch"
  | "epoch"
  | "mu"
>;

const DEG = Math.PI / 180;

const num = (v: { valueOf(): number } | null | undefined) =>
  v == null ? undefined : v.valueOf();

/* The orbit's shape in radians, or undefined where the wire leaves a figure out. */
function shapeOf(o: Orbit): OrbitShape | undefined {
  const sma = num(o.sma);
  const ecc = num(o.ecc);
  const inc = num(o.inc);
  const lan = num(o.lan);
  const argPe = num(o.argPe);
  if (
    sma === undefined ||
    ecc === undefined ||
    inc === undefined ||
    lan === undefined ||
    argPe === undefined
  )
    return undefined;
  return { sma, ecc, inc: inc * DEG, lan: lan * DEG, argPe: argPe * DEG };
}

/* The craft at its orbit's own epoch, as the seed the provider carries it on from. */
function seedFor(o: Orbit): CoastAsk | undefined {
  const sma = num(o.sma);
  const ecc = num(o.ecc);
  const inc = num(o.inc);
  const lan = num(o.lan);
  const argPe = num(o.argPe);
  const meanAnomalyAtEpoch = num(o.meanAnomalyAtEpoch);
  const epoch = num(o.epoch);
  const mu = num(o.mu);
  if (
    sma === undefined ||
    ecc === undefined ||
    inc === undefined ||
    lan === undefined ||
    argPe === undefined ||
    meanAnomalyAtEpoch === undefined ||
    epoch === undefined ||
    mu === undefined
  )
    return undefined;
  const seed = stateAtEpoch({
    sma,
    ecc,
    inc,
    lan,
    argPe,
    meanAnomalyAtEpoch,
    epoch,
    mu,
  });
  return {
    bodyIndex: o.referenceBodyIndex,
    mu,
    ut: epoch,
    toUt: epoch + 1,
    pos: seed.pos,
    vel: seed.vel,
    maxPoints: PATH_POINTS,
  };
}

/** The points of an answered coast, as a provider gives them. */
type CoastPoints = Extract<CoastAnswer, { states: unknown }>["states"];

const coastOf = (states: CoastPoints, body: string): SuppliedCoast => ({
  t: states[0]?.ut ?? 0,
  body,
  states: states.map((s) => ({ t: s.ut, pos: s.pos, vel: s.vel })),
});

/** Seconds an orbit's epoch may lie before now and the seed still stand for now, and that now may lie before the paths' start and they still stand. */
const SAME_MOMENT_S = 1;

/** Seconds a closest approach may move by and still be the one asked for: the game works it out afresh on every reading. */
const SAME_APPROACH_S = 1;

/** What the two paths are asked about, at the moment they are wanted for. */
interface Wanted {
  /** What the paths are for. None asked for one subject is shown for another. */
  subject: string;
  chaser: Orbit;
  target: Orbit;
  ut: number;
  reachUt: number;
  approachUt: number | undefined;
}

interface Answer {
  /** What `paths` were asked about. */
  of: Wanted;
  paths: RendezvousPaths;
  /** Whether the provider is still working on newer ones. */
  stillWorking: boolean;
}

function sameShape(a: Orbit, b: Orbit, tolerance: number): boolean {
  const [was, is] = [shapeOf(a), shapeOf(b)];
  return was !== undefined && is !== undefined && sameOrbit(was, is, tolerance);
}

function sameApproach(a: number | undefined, b: number | undefined): boolean {
  if (a === undefined || b === undefined) return a === b;
  return Math.abs(a - b) <= SAME_APPROACH_S;
}

/** Whether paths asked for `of` are still about the two orbits and the approach of `now`. */
const stillAbout = (of: Wanted, now: Wanted, tolerance: number): boolean =>
  sameShape(of.chaser, now.chaser, tolerance) &&
  sameShape(of.target, now.target, tolerance) &&
  sameApproach(of.approachUt, now.approachUt);

/** Whether paths asked for `of` run from `now` to as far as it needs. A load can put now before they begin, on the same two orbits. */
const spans = (of: Wanted, now: Wanted): boolean =>
  now.reachUt <= of.reachUt + REACH_MARGIN_S && now.ut >= of.ut - SAME_MOMENT_S;

const RULES: SearchRules<Wanted, Answer> = {
  holdStillMs: 0,
  /* Under thrust the orbits move at every reading, so a move of either ends no ask: the answer is drawn, and asked for again. */
  same: (held, now) => held.subject === now.subject,
  usable: (_input, { of, paths }, now) =>
    paths.kind === "paths" &&
    spans(of, now) &&
    stillAbout(of, now, DROP_TOLERANCE),
  askAgainIn: ({ result }, now) => {
    if (result.stillWorking) return STILL_WORKING_MS;
    return spans(result.of, now) && stillAbout(result.of, now, NOISE_TOLERANCE)
      ? null
      : LEAST_ASK_GAP_MS;
  },
  run: async (input, source, last) => {
    const paths = await ask(source, input);
    if (paths !== "still-working")
      return { of: input, paths, stillWorking: false };
    return last
      ? { ...last.result, stillWorking: true }
      : { of: input, paths: WAITING, stillWorking: true };
  },
};

/**
 * The chaser's and the target's paths from the elected propagation provider,
 * from now to at least `reachUt`, both about the body the chaser orbits.
 * Asked once for each pair of orbits, and again when either orbit moves, now
 * comes within a margin of the paths' end, or now is before their start. One
 * ask runs at a time, to its end, so an answer is drawn however long it takes.
 * `subject` says what the paths are for: a change of it drops the paths held
 * and the ask in flight. `waiting` until the provider answers, and the
 * provider's own words when it will not.
 */
export function useRendezvousPaths(
  subject: string,
  chaser: Orbit | undefined,
  target: Orbit | undefined,
  ut: number | undefined,
  reachUt: number | undefined,
  /** The closest approach's UT, which the paths are asked to place both craft at however far ahead it is. */
  approachUt?: number,
): RendezvousPaths {
  const source = useSyncExternalStore(subscribePathSource, getPathSource);
  const wanted: Wanted | null =
    chaser && target && ut !== undefined && reachUt !== undefined
      ? { subject, chaser, target, ut, reachUt, approachUt }
      : null;
  const answer = useHeldSearch(wanted, source, RULES)?.result;

  const behind =
    answer !== undefined &&
    wanted !== null &&
    !stillAbout(answer.of, wanted, DROP_TOLERANCE);
  /* The paths whose time on screen behind the orbits ran out; a timer marks them, so no clock is read. */
  const [lapsed, setLapsed] = useState<RendezvousPaths>();
  const paths = answer?.paths;
  useEffect(() => {
    if (!behind) return;
    const timer = setTimeout(() => setLapsed(paths), KEPT_WHILE_ASKING_MS);
    return () => clearTimeout(timer);
  }, [behind, paths]);

  if (paths === undefined || (behind && lapsed === paths)) return WAITING;
  return paths;
}

/*
 * Each craft is carried by the provider from its orbit's epoch to now, and its
 * path asked from there, so the points fall where the drawing reads them
 * however long ago the orbit was last set.
 */
async function ask(
  source: PathSource,
  { chaser, target, ut: nowUt, reachUt, approachUt }: Wanted,
): Promise<RendezvousPaths | "still-working"> {
  const first = seedFor(chaser);
  const second = seedFor(target);
  if (!first || !second) return WAITING;
  RENDEZVOUS_PATH_BUDGET.record();
  const seeds = [first, second];
  const toUt = reachUt + REACH_MARGIN_S;
  const stale = seeds.map((s) => s.ut < nowUt - SAME_MOMENT_S);
  const carried = stale.some(Boolean)
    ? await answered(
        source,
        seeds.map((s) => ({ ...s, toUt: nowUt, maxPoints: 2 })),
      )
    : undefined;
  if (carried !== undefined && !Array.isArray(carried)) return carried;
  const from = seeds.map((s, i): CoastAsk => {
    const last = carried?.[i]?.states.at(-1);
    return last && stale[i]
      ? { ...s, ut: last.ut, pos: last.pos, vel: last.vel }
      : s;
  });
  const paths = await answered(
    source,
    from.map((s) => ({
      ...s,
      toUt: Math.max(toUt, s.ut + 1),
      maxPoints: PATH_POINTS,
    })),
  );
  if (!Array.isArray(paths)) return paths;
  /* Two points each place both craft exactly at a closest approach beyond the paths, however far ahead. */
  const far =
    approachUt !== undefined && approachUt > toUt
      ? await answered(
          source,
          from.map((s) => ({ ...s, toUt: approachUt, maxPoints: 2 })),
        )
      : undefined;
  if (far !== undefined && !Array.isArray(far)) return far;
  const at = (i: number): CraftState | undefined => {
    const last = far?.[i]?.states.at(-1);
    return last && { pos: last.pos, vel: last.vel };
  };
  const chaserAt = at(0);
  const targetAt = at(1);
  return {
    kind: "paths",
    chaser: coastOf(paths[0].states, String(seeds[0].bodyIndex)),
    target: coastOf(paths[1].states, String(seeds[1].bodyIndex)),
    ...(chaserAt && targetAt
      ? { atApproach: { chaser: chaserAt, target: targetAt } }
      : {}),
  };
}

/* Both answers as paths, or the refusal or wait one of them gives. */
async function answered(
  source: PathSource,
  asks: readonly CoastAsk[],
): Promise<
  | Extract<CoastAnswer, { states: unknown }>[]
  | RendezvousPaths
  | "still-working"
> {
  const answers = await source.paths(asks).catch(() => undefined);
  for (const answer of answers ?? []) {
    if (answer?.kind !== "refused") continue;
    if (answer.stillWorking) return "still-working";
    return { kind: "refused", refusal: answer.refusal };
  }
  const given = (answers ?? []).filter(
    (a): a is Extract<CoastAnswer, { states: unknown }> =>
      a !== undefined && a.kind !== "refused",
  );
  if (given.length !== asks.length)
    return {
      kind: "refused",
      refusal: `${orbitsBySentence()} gave no answer for these paths.`,
    };
  return given;
}
