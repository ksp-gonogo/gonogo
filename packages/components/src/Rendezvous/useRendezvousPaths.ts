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
import { useEffect, useRef, useState, useSyncExternalStore } from "react";

/** Points each craft's path is asked for. */
const PATH_POINTS = 360;
/** Seconds of path asked beyond what the drawing needs, so it is not asked again at once. */
const REACH_MARGIN_S = 600;
/** Milliseconds before a provider still working on a path is asked again. */
const STILL_WORKING_MS = 500;
/** The fewest milliseconds between two asks, however often the orbits move under thrust. */
const LEAST_ASK_GAP_MS = 1_000;
/** Milliseconds the last paths stay drawn after an orbit moves, while the provider is asked for the new ones. */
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

const num = (v: { valueOf(): number } | null | undefined) =>
  v == null ? undefined : v.valueOf();

/* The orbit's shape, which moves only when the craft's path does, so the epoch ticking over on rails asks nothing. */
function shapeOf(o: Orbit): string | undefined {
  const parts = [o.sma, o.ecc, o.inc, o.lan, o.argPe].map(num);
  if (parts.some((p) => p === undefined)) return undefined;
  return [
    o.referenceBodyIndex,
    ...parts.map((p) => (p as number).toPrecision(9)),
  ].join(",");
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

/**
 * The chaser's and the target's paths from the elected propagation provider,
 * from now to at least `reachUt`, both about the body the chaser orbits.
 * Asked once for each pair of orbits, and again when either orbit's shape
 * changes, now comes within a margin of the paths' end, or now is before
 * their start. `waiting` until the
 * provider answers, and the provider's own words when it will not.
 */
export function useRendezvousPaths(
  chaser: Orbit | undefined,
  target: Orbit | undefined,
  ut: number | undefined,
  reachUt: number | undefined,
  /** The closest approach's UT, which the paths are asked to place both craft at however far ahead it is. */
  approachUt?: number,
): RendezvousPaths {
  const source = useSyncExternalStore(subscribePathSource, getPathSource);
  const [held, setHeld] = useState<{
    key: string;
    fromUt: number;
    toUt: number;
    paths: RendezvousPaths;
  }>();
  /* The paths held when their time kept on screen while a new ask is answered ran out; a timer marks it, so no clock is read. */
  const [lapsed, setLapsed] = useState<unknown>();
  /* The orbits change identity on every reading, so the ask reads them through a ref and runs on their shape alone. */
  const orbits = useRef({ chaser, target });
  orbits.current = { chaser, target };
  const nowUt = useRef(ut);
  nowUt.current = ut;
  const [retry, setRetry] = useState(0);
  /* The approach is part of what is asked, to the second: on rails it holds still, under thrust it is asked again with the orbits. */
  const shapes =
    chaser && target
      ? [
          shapeOf(chaser),
          shapeOf(target),
          approachUt === undefined ? "" : Math.round(approachUt),
        ].join("|")
      : undefined;
  const wantedTo =
    ut === undefined || reachUt === undefined ? undefined : reachUt;
  const stale =
    shapes === undefined ||
    wantedTo === undefined ||
    held === undefined ||
    held.key !== shapes ||
    held.toUt < wantedTo ||
    /* A load can put now before the paths begin, on the same two orbits. */
    (ut !== undefined && ut < held.fromUt - SAME_MOMENT_S);

  // biome-ignore lint/correctness/useExhaustiveDependencies: a change of retry asks a provider still working on the paths again
  useEffect(() => {
    if (!stale || !source) return;
    if (shapes === undefined || wantedTo === undefined) return;
    let cancelled = false;
    const toUt = wantedTo + REACH_MARGIN_S;
    const timer = setTimeout(
      () => {
        const { chaser: now, target: theirs } = orbits.current;
        const first = now && seedFor(now);
        const second = theirs && seedFor(theirs);
        const from = nowUt.current;
        if (!first || !second || from === undefined) return;
        RENDEZVOUS_PATH_BUDGET.record();
        void ask(source, [first, second], from, toUt, approachUt).then(
          (paths) => {
            if (cancelled) return;
            if (paths === "still-working") {
              setTimeout(() => setRetry((n) => n + 1), STILL_WORKING_MS);
              return;
            }
            setHeld({ key: shapes, fromUt: from, toUt, paths });
          },
        );
      },
      held === undefined ? 0 : LEAST_ASK_GAP_MS,
    );
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [stale, source, shapes, wantedTo, held, retry, approachUt]);

  const keptOnScreen = held !== undefined && held.key !== shapes;
  useEffect(() => {
    if (!keptOnScreen) return;
    const timer = setTimeout(() => setLapsed(held), KEPT_WHILE_ASKING_MS);
    return () => clearTimeout(timer);
  }, [keptOnScreen, held]);

  if (!source || held === undefined) return WAITING;
  if (held.key === shapes) return held.paths;
  return lapsed === held ? WAITING : held.paths;
}

/*
 * Each craft is carried by the provider from its orbit's epoch to now, and its
 * path asked from there, so the points fall where the drawing reads them
 * however long ago the orbit was last set.
 */
async function ask(
  source: PathSource,
  seeds: readonly [CoastAsk, CoastAsk],
  nowUt: number,
  toUt: number,
  approachUt: number | undefined,
): Promise<RendezvousPaths | "still-working"> {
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
