import { useEffect, useMemo, useSyncExternalStore } from "react";
import { PathSpacing } from "../__generated__/contract";
import { PerfBudget } from "../perf/PerfBudget";
import { CELESTIAL_FACTS, type CelestialFacts } from "./celestial-facts";
import { type HermiteState, hermiteBetween } from "./hermite";
import {
  horizonUtOf,
  type OrbitElements,
  type PropagationHorizonLike,
  type Vec3Tuple,
} from "./kepler";
import { buildElements, type WireOrbitElements } from "./kepler-reckoning";
import {
  type CoastAsk,
  getPathSource,
  type PathSource,
  type PathState,
  usePathSource,
} from "./path-source";
import { orbitalPeriod } from "./propagation";
import { arcKey } from "./provider-arc";
import { apart, followsOn } from "./same-curve";
import { seedAtEpoch } from "./state-at-epoch";
import { useProcessor } from "./use-processor";

/**
 * An orbit {@link useOrbitStates} places a craft on: its elements as the wire
 * carries them, the body it is about, and the horizon its provider states,
 * where it states one. A `vessel.orbit` payload is one.
 *
 * @category Orbits and trajectories
 */
export type OrbitStatesInput = WireOrbitElements & {
  /** The body the orbit is about, by its index in `trackingStation.bodies`. Without it nothing is asked. */
  referenceBodyIndex?: number | null;
  /** How far ahead the provider vouches for these elements; absent states no limit. */
  horizon?: PropagationHorizonLike;
};

/**
 * Where craft on orbits are, from the propagation provider's paths. Returned by
 * {@link useOrbitStates}.
 *
 * @category Orbits and trajectories
 */
export interface OrbitStates {
  /**
   * The craft's position (m) and velocity (m/s) relative to the body its
   * orbit is about at `ut`, read between the provider's answered states, or
   * null where the provider has not answered for that curve and instant.
   */
  stateAt(
    orbit: OrbitStatesInput,
    ut: number,
  ): { position: Vec3Tuple; velocity: Vec3Tuple } | null;
}

/** How much of a closed orbit's period each ask covers ahead of the view instant. */
const SHARE_OF_PERIOD = 0.25;

/** How much faster than at either of two readings a craft may have moved between them. */
const MOST_SPEED_GAIN = 1.5;

/** Points in each ask. Even in anomaly at this count an eccentric orbit is read within metres between them. */
const POINTS = 128;

/** The least real time between asks that bring in a new curve, however often an orbit moves under thrust. */
const LEAST_MS_BETWEEN_ASKS = 1000;

/** The most curves held, since an orbit under thrust is a new curve every ask. */
const MOST_ORBITS = 64;

/** Craft path batches asked of the provider per second: at most one a second while orbits change, and a stretch per quarter-orbit while they hold. */
export const ORBIT_STATES_ASKS = new PerfBudget({
  name: "Orbit state provider path asks/sec",
  threshold: 5,
  windowMs: 1000,
  unit: "asks",
});

interface Answered {
  /** The stretch asked for, which the answer covers even where its first state falls a step after `from`. */
  from: number;
  to: number;
  /** Whether the stretch starts at the curve's own epoch, so an instant before it is not answered by asking again. */
  fromEpoch: boolean;
  uts: number[];
  states: HermiteState[];
}

interface Entry {
  answered: Answered | null;
  asking: boolean;
  /** The stretch the provider would not answer, which is not asked again until `retryAfterMs`, or ever when that is null. */
  refused: { from: number; to: number; retryAfterMs: number | null } | null;
  /** The ask last sent for the curve. */
  lastAsk: CoastAsk | null;
}

/**
 * How far from where an orbit puts its craft, as a share of its distance from
 * the body and of its speed, an answered path may have it and still be that
 * craft's. A coasting craft's readings stay well inside this of the path
 * answered for the first of them.
 */
const SAME_PATH = 2e-5;

/**
 * How far the same may be out while the next path is fetched: what thrust moves
 * a craft off the path answered for it in the few seconds an answer takes. The
 * place it is drawn at is never further out than this.
 */
const HELD_PLACE = 1e-3;
const HELD_SPEED = 0.1;

/* One table for the page, so every figure reading the same curve shares one ask. */
const entries = new Map<string, Entry>();
const asked = new Set<string>();
const listeners = new Set<() => void>();
let version = 0;
let lastAskAt = Number.NEGATIVE_INFINITY;
let retryTimer: ReturnType<typeof setTimeout> | null = null;

function notify(): void {
  version++;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    if (listeners.size > 0) return;
    /*
     * The least gap between asks bounds one reader churning through curves.
     * With no reader left there is nothing to wake, and the next one to mount
     * asks at once rather than waiting out a gap left by a reader now gone.
     */
    if (retryTimer !== null) clearTimeout(retryTimer);
    retryTimer = null;
    lastAskAt = Number.NEGATIVE_INFINITY;
  };
}

const versionNow = () => version;

/** The provider the table was answered by. */
let answeredBy: PathSource | undefined;

/** The seeds of the orbits asked about, so one read on every frame is solved once. */
const seeds = new WeakMap<OrbitStatesInput, PathState | null>();

function seedOf(orbit: OrbitStatesInput): PathState | null {
  const known = seeds.get(orbit);
  if (known !== undefined) return known;
  const seed = seedAtEpoch(buildElements(orbit));
  seeds.set(orbit, seed);
  return seed;
}

/**
 * The entry whose answered path has the craft nearest where `orbit` puts it at
 * its own epoch, within `place` of its distance and `speed` of its speed, or
 * null. Read by place because a circular orbit's angles are noise, so one craft
 * coasting on one is keyed anew with every reading.
 */
function nearestTo(
  orbit: OrbitStatesInput,
  { place, speed }: { place: number; speed: number },
): Entry | null {
  const seed = seedOf(orbit);
  if (seed === null) return null;
  const mu = buildElements(orbit).mu;
  let nearest: Entry | null = null;
  let least = place * Math.hypot(...seed.pos);
  for (const entry of entries.values()) {
    const { answered, lastAsk } = entry;
    if (answered === null || lastAsk === null) continue;
    if (lastAsk.bodyIndex !== orbit.referenceBodyIndex || lastAsk.mu !== mu)
      continue;
    const there = readAt(answered, seed.ut);
    if (there === null) continue;
    const off = apart(there.position, seed.pos);
    const faster = apart(there.velocity, seed.vel);
    if (off > least || faster > speed * Math.hypot(...seed.vel)) continue;
    nearest = entry;
    least = off;
  }
  return nearest;
}

/** The entry asks and refusals for `orbit` are held under: its own curve's, or the answered one its craft is on. */
function entryFor(orbit: OrbitStatesInput, key: string): Entry | undefined {
  return (
    entries.get(key) ??
    nearestTo(orbit, { place: SAME_PATH, speed: SAME_PATH }) ??
    undefined
  );
}

/** The path `orbit`'s craft is read from: its own, or the one answered for its last reading while its own is fetched. */
function pathFor(orbit: OrbitStatesInput, key: string): Answered | null {
  const own = entries.get(key);
  if (own?.answered) return own.answered;
  if (own?.refused?.retryAfterMs === null) return null;
  return (
    nearestTo(orbit, { place: HELD_PLACE, speed: HELD_SPEED })?.answered ?? null
  );
}

/** Whether an ask is out that can be for `orbit`'s craft at an earlier reading: an orbit thrust could have moved to this one, and a place the craft could have come from since. */
function beingAsked(orbit: OrbitStatesInput): boolean {
  const seed = seedOf(orbit);
  if (seed === null || orbit.referenceBodyIndex == null) return false;
  const mu = buildElements(orbit).mu;
  const now = {
    bodyIndex: orbit.referenceBodyIndex,
    mu,
    ...seed,
    toUt: seed.ut,
    maxPoints: 2,
  };
  for (const { asking, lastAsk } of entries.values()) {
    if (!asking || lastAsk === null || !followsOn(lastAsk, now)) continue;
    const fastest = Math.max(
      Math.hypot(...lastAsk.vel),
      Math.hypot(...seed.vel),
    );
    const reach =
      MOST_SPEED_GAIN * fastest * Math.abs(seed.ut - lastAsk.ut) +
      HELD_PLACE * Math.hypot(...seed.pos);
    if (apart(lastAsk.pos, seed.pos) <= reach) return true;
  }
  return false;
}

function keyOf(orbit: OrbitStatesInput): string | null {
  if (orbit.referenceBodyIndex == null) return null;
  return arcKey(buildElements(orbit), orbit.referenceBodyIndex);
}

/** The radius of the sphere of influence `orbit` is flown in, or null where its body states none. */
function sphereOf(
  orbit: OrbitStatesInput,
  facts: CelestialFacts | undefined,
): number | null {
  return (
    facts?.bodies.find((b) => b.index === orbit.referenceBodyIndex)?.soi ?? null
  );
}

/** Whether a craft in `state` is past `soi` and moving away. One arriving can read just outside the edge, and is still coming in. */
function isLeaving(state: HermiteState, soi: number | null): boolean {
  if (soi === null) return false;
  const [x, y, z] = state.position;
  const [vx, vy, vz] = state.velocity;
  return Math.hypot(x, y, z) > soi && x * vx + y * vy + z * vz > 0;
}

/** Whether the provider's path has taken the craft out of its body's sphere by `ut`. */
function hasLeft(
  answered: Answered | null,
  ut: number,
  soi: number | null,
): boolean {
  return (
    answered !== null &&
    answered.states.some((s, i) => answered.uts[i] <= ut && isLeaving(s, soi))
  );
}

/** The craft at `ut` on the path answered, or null outside it and once the path has left the sphere. */
function stateIn(
  answered: Answered,
  ut: number,
  soi: number | null,
): HermiteState | null {
  if (hasLeft(answered, ut, soi)) return null;
  const state = readAt(answered, ut);
  return state === null || isLeaving(state, soi) ? null : state;
}

function readAt(answered: Answered, ut: number): HermiteState | null {
  const { uts, states } = answered;
  if (uts.length < 2 || ut < uts[0] || ut > uts[uts.length - 1]) return null;
  let hi = 1;
  while (hi < uts.length - 1 && uts[hi] < ut) hi++;
  const lo = hi - 1;
  if (uts[lo] === ut) return states[lo];
  if (uts[hi] === ut) return states[hi];
  return hermiteBetween(uts[lo], states[lo], uts[hi], states[hi], ut);
}

function covers(answered: Answered | null, ut: number): boolean {
  return answered !== null && ut >= answered.from && ut <= answered.to;
}

/** Whether `ut` falls before an answer asked from its curve's epoch, which the same ask would leave unanswered again. */
function beforeEpoch(answered: Answered | null, ut: number): boolean {
  return answered !== null && answered.fromEpoch && ut < answered.from;
}

/** Whether `ut` lies in a stretch the provider refused and said not to ask again yet. */
function heldBack(entry: Entry, ut: number): boolean {
  const { refused } = entry;
  if (refused === null || ut < refused.from || ut > refused.to) return false;
  return (
    refused.retryAfterMs === null || performance.now() < refused.retryAfterMs
  );
}

/**
 * How far past `from` to ask for: a quarter of a closed orbit's period, and
 * for an open one the longest any open orbit can stay inside its body's
 * sphere, each cut at the provider's stated horizon where that comes first.
 * Null where nothing bounds it.
 */
function askUntil(
  orbit: OrbitStatesInput,
  elements: OrbitElements,
  from: number,
  soi: number | null,
): number | null {
  const period = orbitalPeriod(elements);
  const horizon =
    orbit.horizon === undefined ? undefined : horizonUtOf(orbit.horizon);
  const until = Math.min(
    from +
      (period === null
        ? longestOpenPassage(soi, elements.mu)
        : period * SHARE_OF_PERIOD),
    horizon ?? Number.POSITIVE_INFINITY,
  );
  return Number.isFinite(until) && until > from ? until : null;
}

/**
 * The longest an open orbit can take from one edge of a sphere of radius `soi`
 * to the other. The slowest is the parabola whose low point is halfway out, and
 * every faster orbit is through sooner.
 */
function longestOpenPassage(soi: number | null, mu: number): number {
  return soi === null
    ? Number.POSITIVE_INFINITY
    : (4 / 3) * Math.sqrt((soi * soi * soi) / mu);
}

/**
 * Asks, in one call, for each orbit around `ut` that what is held does not
 * cover, whose craft has not left its body and no ask is out for. A batch holding a curve never asked before
 * waits out the least gap; a later stretch of a curve already asked does not.
 */
function ensure(
  source: PathSource,
  wanted: readonly { orbit: OrbitStatesInput; key: string }[],
  ut: number,
  facts: CelestialFacts | undefined,
): void {
  if (source !== answeredBy) {
    /* What another provider answered, and what it is still asked, is not this one's. */
    entries.clear();
    asked.clear();
    answeredBy = source;
  }
  const due = wanted.filter(({ orbit, key }) => {
    const entry = entryFor(orbit, key);
    if (entry === undefined) return !beingAsked(orbit);
    return (
      !entry.asking &&
      !covers(entry.answered, ut) &&
      !beforeEpoch(entry.answered, ut) &&
      !hasLeft(entry.answered, ut, sphereOf(orbit, facts)) &&
      !heldBack(entry, ut)
    );
  });
  if (due.length === 0) return;
  const since = performance.now() - lastAskAt;
  const isNew = ({ orbit, key }: (typeof due)[number]) =>
    !asked.has(key) && entryFor(orbit, key) === undefined;
  if (due.some(isNew) && since < LEAST_MS_BETWEEN_ASKS) {
    retryTimer ??= setTimeout(() => {
      retryTimer = null;
      notify();
    }, LEAST_MS_BETWEEN_ASKS - since);
    return;
  }
  const asks: CoastAsk[] = [];
  const askedFor: {
    entry: Entry;
    from: number;
    until: number;
    fromEpoch: boolean;
  }[] = [];
  for (const { orbit, key } of due) {
    if (orbit.referenceBodyIndex == null) continue;
    const elements = buildElements(orbit);
    const seed = seedOf(orbit);
    if (seed === null) continue;
    const from = Math.max(seed.ut, ut);
    const until = askUntil(orbit, elements, from, sphereOf(orbit, facts));
    if (until === null) continue;
    let entry = entryFor(orbit, key);
    /* Two orbits in one batch can be read from one path, which is asked for once. */
    if (entry?.asking) continue;
    if (entry === undefined) {
      entry = { answered: null, asking: false, refused: null, lastAsk: null };
      entries.set(key, entry);
      if (entries.size > MOST_ORBITS) {
        const oldest = entries.keys().next().value;
        if (oldest !== undefined) entries.delete(oldest);
      }
    }
    entry.asking = true;
    asked.add(key);
    askedFor.push({ entry, from, until, fromEpoch: from === seed.ut });
    entry.lastAsk = {
      bodyIndex: orbit.referenceBodyIndex,
      mu: elements.mu,
      ut: seed.ut,
      toUt: until,
      fromUt: from > seed.ut ? from : undefined,
      pos: seed.pos,
      vel: seed.vel,
      maxPoints: POINTS,
      analytic: true,
      spacing: PathSpacing.EvenAnomaly,
    };
    asks.push(entry.lastAsk);
  }
  if (asks.length === 0) return;
  lastAskAt = performance.now();
  ORBIT_STATES_ASKS.record(1, performance.now());
  source.paths(asks).then(
    (paths) => {
      askedFor.forEach(({ entry, from, until, fromEpoch }, i) => {
        entry.asking = false;
        const path = paths?.[i];
        if (path === undefined || path.kind === "refused") {
          entry.refused = {
            from,
            to: until,
            retryAfterMs:
              path?.kind === "refused" && path.stillWorking
                ? performance.now() + LEAST_MS_BETWEEN_ASKS
                : null,
          };
          return;
        }
        entry.refused = null;
        entry.answered = {
          from,
          to: until,
          fromEpoch,
          uts: path.states.map((s) => s.ut),
          states: path.states.map((s) => ({
            position: s.pos,
            velocity: s.vel,
          })),
        };
      });
      notify();
    },
    () => {
      for (const { entry, from, until } of askedFor) {
        entry.asking = false;
        entry.refused = {
          from,
          to: until,
          retryAfterMs: performance.now() + LEAST_MS_BETWEEN_ASKS,
        };
      }
    },
  );
}

/**
 * Where craft on `orbits` are around `ut`, from the propagation provider's
 * paths, asked together in one call. Useful for placing a craft, or several,
 * at the instant on screen from the provider's answer rather than moving an
 * orbit in the browser. Used by the phase angle and the system diagram's other
 * craft.
 *
 * Each orbit is asked from its elements' own epoch, a quarter of its period
 * ahead of `ut`, or for an open orbit long enough to cross its body's sphere of
 * influence, cut where the provider's stated horizon comes first; an open orbit
 * about a body with no sphere and no horizon is not asked. A craft has no state
 * from where the provider's path leaves the sphere. Asked again when `ut` leaves an answer or an orbit becomes another
 * curve. One table serves the page, so figures reading the same curve share
 * one ask. A craft the provider has not answered for has no state.
 *
 * @category Orbits and trajectories
 */
export function useOrbitStates(
  orbits: readonly (OrbitStatesInput | undefined)[],
  ut: number | undefined,
): OrbitStates {
  const source = usePathSource();
  // gonogo:reads trackingStation.bodies
  const facts = useProcessor(CELESTIAL_FACTS);
  const catalogue =
    facts?.state === "observed" || facts?.state === "held"
      ? facts.value
      : undefined;
  const seen = useSyncExternalStore(subscribe, versionNow, versionNow);
  const wanted = orbits.flatMap((orbit) => {
    const key = orbit === undefined ? null : keyOf(orbit);
    return orbit === undefined || key === null ? [] : [{ orbit, key }];
  });
  const wantedKeys = wanted.map((w) => w.key).join("\n");

  // biome-ignore lint/correctness/useExhaustiveDependencies: `wantedKeys` stands for the orbits, and `seen` is the table moving, which can make an ask that was held back due
  useEffect(() => {
    if (ut === undefined || source === undefined) return;
    ensure(source, wanted, ut, catalogue);
  }, [wantedKeys, ut, source, catalogue, seen]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: `seen` is the table moving under the same reader
  return useMemo(
    () => ({
      stateAt: (orbit, at) => {
        const key = keyOf(orbit);
        const answered = key === null ? null : pathFor(orbit, key);
        return answered === null
          ? null
          : stateIn(answered, at, sphereOf(orbit, catalogue));
      },
    }),
    [seen, catalogue],
  );
}

/**
 * Where a craft on `orbit` is at `ut`, for a caller with no component to hang
 * {@link useOrbitStates} on: the provider's answer where one is held, or null
 * after asking for it, so the caller reads again on its next tick. Shares that
 * hook's table, asks and gap between asks.
 */
export function orbitStateNow(
  orbit: OrbitStatesInput,
  ut: number,
  facts: CelestialFacts | undefined,
): { position: Vec3Tuple; velocity: Vec3Tuple } | null {
  const key = keyOf(orbit);
  if (key === null) return null;
  const answered = pathFor(orbit, key);
  const state =
    answered === null ? null : stateIn(answered, ut, sphereOf(orbit, facts));
  if (state !== null) return state;
  const source = getPathSource();
  if (source !== undefined) ensure(source, [{ orbit, key }], ut, facts);
  return null;
}
