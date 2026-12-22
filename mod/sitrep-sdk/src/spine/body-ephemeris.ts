import { useSyncExternalStore } from "react";
import { PerfBudget } from "../perf/PerfBudget";
import { finite, placedUntil } from "./catalogue-elements";
import { type CelestialBody, orbitGravParameterOf } from "./celestial-facts";
import { hermiteBetween as between } from "./hermite";
import type { Vec3Tuple } from "./kepler";
import {
  getPathSource,
  type ListedBody,
  orbitsBySentence,
  type PathSource,
  subscribePathSource,
} from "./path-source";

/**
 * A body's position and velocity relative to its parent at one instant, in
 * metres and m/s, in the non-rotating Z-up frame centred on the parent.
 *
 * @category Solar system and fleet
 */
export interface EphemerisState {
  /** Position relative to the parent, metres. */
  position: Vec3Tuple;
  /** Velocity relative to the parent, m/s. */
  velocity: Vec3Tuple;
}

/**
 * One body the ephemeris needs the propagation provider to place, and the
 * instant it needs. The provider is asked for every instant of
 * {@link ephemerisGrid} around `ut`, relative to `parent`.
 *
 * @category Solar system and fleet
 */
export interface BodyEphemerisDemand {
  /** The body to place. */
  body: CelestialBody;
  /** The body its states are relative to. */
  parent: CelestialBody;
  /** The instant a reader needed it at. */
  ut: number;
  /** The earliest instant the provider holds for the body, where it has said so; the grid asked starts there. Absent where it has not. */
  knownFromUt?: number;
}

/**
 * What answers the ephemeris's demands: the elected propagation provider in the
 * app, a stand-in under test. It answers through {@link BodyEphemeris.answer} and
 * {@link BodyEphemeris.refuse}, whenever it has the answer.
 *
 * @category Solar system and fleet
 */
export interface BodyEphemerisSource {
  /** Ask for each demand's grid. Never called with an empty list. */
  ask(demands: readonly BodyEphemerisDemand[]): void;
  /**
   * True for a source that answers before `ask` returns and touches nothing but
   * the ephemeris, which is then asked during the read itself so the same read
   * sees the answer. A source that dispatches anything is asked on a microtask.
   */
  answersInline?: boolean;
}

/**
 * Grid instants per period of the orbit that sets a body's spacing: its own for
 * a body on rails, and the shortest of its system's for a body moving under its
 * neighbours' pull. Between them a stock body is read within 700 m of the
 * provider's own answer (Eeloo, the worst; Kerbin within 13 m, every moon
 * within 5 m), which `body-ephemeris-error.test.ts` measures. Half as many
 * leaves Eeloo 11 km out, since the error grows with the fourth power of the step.
 */
export const EPHEMERIS_SAMPLES_PER_ORBIT = 256;

/** Grid instants asked behind the instant a reader needed, so a short step back stays answered. */
const BEHIND = 2;

/** Grid instants asked ahead of it: a quarter of an orbit. */
const AHEAD = 64;

/** How close to the far end of what is held a read may come before the next stretch is asked. */
const REFILL_MARGIN = 16;

/**
 * The most instants held per body. An instant is two three-vectors and a
 * number, about 150 bytes held, so a body at the bound is about 0.6 MB. Only
 * bodies a reader has asked about hold anything, and a stock system has
 * seventeen, so the whole table stays near 10 MB; {@link MOST_BODIES} bounds
 * the worst case a catalogue could force.
 *
 * Four thousand instants cover a craft's whole orbit about any moon in the
 * rotating frame of the planet's pair (a Minmus-sized orbit is about 2100 steps
 * of a planet's grid). A reader that needs more is answered for the part that
 * fits and not at all for the rest, and is not asked again until room is free.
 */
const MOST_HELD = 4096;

/**
 * How long an instant counts as in use after it was last read. An instant read
 * within this is never evicted to make room for another, so a reader that
 * needs more than the table holds cannot evict what it has just read and ask
 * for it again.
 */
const IN_USE_MS = 2000;

/** The most bodies held, which a catalogue that changes under the page could otherwise grow without end. */
const MOST_BODIES = 256;

/** How soon a provider that said it is still working is asked again. */
const STILL_WORKING_RETRY_MS = 1000;

/** How soon an ask that never reached the game is tried again. */
const UNSENT_RETRY_MS = 5000;

/**
 * Bodies asked of the provider per second. A cold start asks once for every
 * body in the system (about forty in a large planet pack); at the highest warp
 * a fast moon needs its next stretch a few times a second.
 */
const BODY_EPHEMERIS_ASKS = new PerfBudget({
  name: "Body ephemeris statesAt asks/sec",
  threshold: 150,
  windowMs: 1000,
  unit: "asks",
});

/** The orbital period of the body about its parent, seconds, or null when it has no orbit. */
function ownPeriod(body: CelestialBody, parent: CelestialBody): number | null {
  const mu = orbitGravParameterOf(body, parent);
  const period = finite(body.period)
    ? body.period
    : finite(body.semiMajorAxis) &&
        body.semiMajorAxis > 0 &&
        finite(mu) &&
        mu > 0
      ? 2 * Math.PI * Math.sqrt(body.semiMajorAxis ** 3 / mu)
      : null;
  return period === null || !(period > 0) ? null : period;
}

/**
 * The spacing of a body's grid, in seconds, or null when it has no orbit to
 * space it by. A body on rails moves on its own conic, so its own period sets
 * it. Where bodies move under one another's pull, the body and the parent it is
 * placed against each wobble about the centre of mass of their satellites with
 * those satellites' periods, so the shortest of them sets it.
 *
 * Such a body's period is that of the conic fitted to where it is now, which
 * is fitted again with every catalogue, so its spacing is the power of two
 * seconds at or below the 256th of it. The instants asked are then the same
 * from one catalogue to the next, and the answers held stay one step apart.
 * Where the period crosses a power of two the instants of the wider spacing
 * are among those of the narrower.
 */
function gridStep(body: CelestialBody, parent: CelestialBody): number | null {
  const own = ownPeriod(body, parent);
  if (own === null) return null;
  const system = body.systemPeriod;
  if (body.deterministic) return own / EPHEMERIS_SAMPLES_PER_ORBIT;
  const period = finite(system) && system > 0 ? Math.min(own, system) : own;
  return 2 ** Math.floor(Math.log2(period / EPHEMERIS_SAMPLES_PER_ORBIT));
}

/**
 * The instants the provider is asked for when a reader needs `body` at `ut`:
 * whole multiples of the body's step, from a little behind `ut` to a stretch
 * ahead. For a body on a fixed orbit they are cut at the last instant its
 * catalogue entry answers for, which is then asked for itself. Empty when the
 * body has no orbit to space a grid by.
 *
 * With `knownFromUt`, the earliest instant the provider holds for the body, no
 * instant before it is asked: the grid starts at that instant itself and goes
 * on with the whole multiples after it.
 *
 * @category Solar system and fleet
 */
export function ephemerisGrid(
  body: CelestialBody,
  parent: CelestialBody,
  ut: number,
  knownFromUt?: number,
): number[] {
  const step = gridStep(body, parent);
  if (step === null || !Number.isFinite(ut)) return [];
  const until = placedUntil(body);
  const centre = until === null ? ut : Math.min(ut, until);
  const first = Math.floor(centre / step) - BEHIND;
  const last = Math.ceil(centre / step) + AHEAD;
  const from = finite(knownFromUt) ? knownFromUt : null;
  const instants: number[] = [];
  if (from !== null && first * step < from && (until === null || from < until))
    instants.push(from);
  for (let k = first; k <= last; k++) {
    const at = k * step;
    if (from !== null && at <= from && instants.length > 0) continue;
    if (until !== null && at >= until) {
      instants.push(until);
      break;
    }
    instants.push(at);
  }
  return instants;
}

interface Held {
  /** Ascending. */
  uts: number[];
  states: EphemerisState[];
  asking: boolean;
  /** The instants a refusal covered, which are not asked again unless the refusal said to retry. */
  refused: { from: number; to: number; why: string } | null;
  /** `performance.now()` after which a refused or unsent ask may be made again. */
  retryAfterMs: number | null;
  /** The instant the ask to make again was made for, so the provider is asked the same thing again whichever read comes first. */
  retryUt: number | null;
  /** The earliest instant the provider said it holds for the body, before which nothing is asked. */
  knownFrom: number | null;
  /** {@link kindOf} the body when the provider last refused or said where it holds from. */
  refusedAs: string | null;
  /** `performance.now()` at the last read of each instant in `uts`, or minus infinity for one never read. */
  readAt: number[];
  /**
   * The stretch an answer had no room for, because every instant held was read
   * within {@link IN_USE_MS}. It is not asked for again until room is free,
   * which is looked for at most once per {@link IN_USE_MS}.
   */
  full: { from: number; to: number; checkedAt: number } | null;
}

/**
 * What kind of answer a body's catalogue entry says it has. A refusal was given
 * for a body of one kind, and says nothing about the body once the entry
 * changes kind, as when another provider takes over the bodies.
 */
function kindOf(body: CelestialBody): string {
  return `${body.horizon.kind}|${body.deterministic}`;
}

/**
 * What a body's answers depend on, as the key they are held under. A body on rails is answered from its fixed
 * elements, so new elements are a different body (another save, another
 * planet pack). A body whose elements are only the conic tangent to a model
 * gets fresh elements every catalogue, and the provider's answer does not move
 * with them, so only its parent counts.
 */
function identityOf(body: CelestialBody, parent: CelestialBody): string {
  if (!body.deterministic) return `${body.index}|${parent.index}`;
  return [
    body.index,
    parent.index,
    orbitGravParameterOf(body, parent),
    body.semiMajorAxis,
    body.eccentricity,
    body.inclination,
    body.lan,
    body.argumentOfPeriapsis,
    body.meanAnomalyAtEpoch,
    body.epoch,
  ].join("|");
}

/**
 * Where the propagation provider has placed each body, at the instants it was
 * asked, and between them. Useful for placing a body at the instant on screen
 * without moving its orbit in the browser. Read by the body poses; filled by
 * whatever {@link BodyEphemerisSource} is installed.
 *
 * Between two neighbouring answers a body is read by cubic Hermite
 * interpolation of the provider's own positions and velocities: no dynamics are
 * applied, and nothing is read outside what was answered. Where nothing was
 * answered, or the provider refused, there is no state.
 *
 * @category Solar system and fleet
 */
export interface BodyEphemeris {
  /** Bumped by every answer, refusal and reset, so a reader can tell the table moved. */
  revision(): number;
  /** Calls `listener` after every answer, refusal and reset, and returns the call that stops it. */
  subscribe(listener: () => void): () => void;
  /**
   * Installs the source the demands go to, and returns the call that removes
   * it. Demands made with no source installed are dropped, and made again by
   * the next read.
   */
  setSource(source: BodyEphemerisSource): () => void;
  /** Forgets every answer and refusal, as when the provider or the game changes under them. */
  clear(): void;
  /**
   * `body`'s state relative to `parent` at `ut`, or null when the provider has
   * not answered for that instant. A read the table cannot answer, or one near
   * the end of what it holds, asks the source for the stretch around it.
   */
  read(
    body: CelestialBody,
    parent: CelestialBody,
    ut: number,
  ): EphemerisState | null;
  /** Records the provider's states for the demand's body at `uts`, in the same order. */
  answer(
    demand: BodyEphemerisDemand,
    uts: readonly number[],
    states: readonly EphemerisState[],
  ): void;
  /**
   * Records that the provider would not place the demand's body at `uts`.
   * With `retryInMs`, the same instants are asked again after that long;
   * without, they are not asked again until the table is cleared or the body's
   * catalogue entry changes its horizon kind or whether it is deterministic.
   * With `knownFromUt`, the earliest instant the provider holds for the body,
   * the next read at or after it asks a grid that starts there, and nothing
   * before it is asked.
   */
  refuse(
    demand: BodyEphemerisDemand,
    uts: readonly number[],
    why: string,
    retryInMs: number | null,
    knownFromUt?: number,
  ): void;
}

/**
 * A new, empty {@link BodyEphemeris} with no source. Useful for a test that
 * wants a table of its own rather than the page's {@link BODY_EPHEMERIS}.
 *
 * @category Solar system and fleet
 */
export function createBodyEphemeris(): BodyEphemeris {
  return new EphemerisTable();
}

class EphemerisTable implements BodyEphemeris {
  /** By {@link identityOf}, so two catalogues on one page keep apart. */
  private readonly held = new Map<string, Held>();
  private source: BodyEphemerisSource | undefined;
  private pending = new Map<string, BodyEphemerisDemand>();
  private flushQueued = false;
  private revisionCount = 0;
  private readonly listeners = new Set<() => void>();

  revision(): number {
    return this.revisionCount;
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private notifyQueued = false;

  /* Told on a microtask: an inline source answers during a read, which can be inside a render. */
  private moved(): void {
    this.revisionCount++;
    if (this.notifyQueued) return;
    this.notifyQueued = true;
    queueMicrotask(() => {
      this.notifyQueued = false;
      for (const listener of this.listeners) listener();
    });
  }

  setSource(source: BodyEphemerisSource): () => void {
    this.source = source;
    return () => {
      if (this.source === source) this.source = undefined;
    };
  }

  clear(): void {
    this.held.clear();
    this.pending.clear();
    this.moved();
  }

  read(
    body: CelestialBody,
    parent: CelestialBody,
    ut: number,
  ): EphemerisState | null {
    if (!Number.isFinite(ut)) return null;
    const identity = identityOf(body, parent);
    const entry = this.held.get(identity);
    if (
      entry !== undefined &&
      entry.refusedAs !== null &&
      entry.refusedAs !== kindOf(body)
    ) {
      entry.refused = null;
      entry.retryAfterMs = null;
      entry.retryUt = null;
      entry.knownFrom = null;
      entry.refusedAs = null;
    }
    const step = gridStep(body, parent);
    const now = performance.now();
    const found =
      entry === undefined || step === null
        ? null
        : stateIn(entry, ut, step, now);
    if (
      step !== null &&
      this.needsAsking(entry, ut, step, found !== null, placedUntil(body), now)
    ) {
      const knownFromUt = entry?.knownFrom ?? undefined;
      const again =
        entry?.refused != null &&
        ut >= entry.refused.from &&
        ut <= entry.refused.to
          ? entry.retryUt
          : null;
      const askUt = again ?? ut;
      this.demand(
        knownFromUt === undefined
          ? { body, parent, ut: askUt }
          : { body, parent, ut: askUt, knownFromUt },
      );
      if (found === null && this.source?.answersInline) {
        const answered = this.held.get(identity);
        return answered === undefined ? null : stateIn(answered, ut, step, now);
      }
    }
    return found;
  }

  answer(
    demand: BodyEphemerisDemand,
    uts: readonly number[],
    states: readonly EphemerisState[],
  ): void {
    const nearUt = demand.ut;
    const entry = this.entryFor(demand);
    entry.asking = false;
    entry.retryAfterMs = null;
    entry.retryUt = null;
    const byUt = new Map<number, { state: EphemerisState; readAt: number }>();
    for (let i = 0; i < entry.uts.length; i++)
      byUt.set(entry.uts[i], {
        state: entry.states[i],
        readAt: entry.readAt[i],
      });
    const arrived = new Set<number>();
    for (let i = 0; i < uts.length && i < states.length; i++) {
      const was = byUt.get(uts[i]);
      if (was === undefined) arrived.add(uts[i]);
      byUt.set(uts[i], {
        state: states[i],
        readAt: was?.readAt ?? Number.NEGATIVE_INFINITY,
      });
    }
    let ordered = [...byUt.keys()].sort((a, b) => a - b);
    if (ordered.length > MOST_HELD) {
      /*
       * Only instants not read lately make room, the furthest from this ask
       * first. The ones in use are at most what was held before, so there are
       * always enough of the rest. An arrived instant that made no room is
       * left out, and the stretch it was for is noted as full.
       */
      const idleBefore = performance.now() - IN_USE_MS;
      const idle = ordered
        .filter(
          (ut) => (byUt.get(ut) as { readAt: number }).readAt < idleBefore,
        )
        .sort((a, b) => Math.abs(b - nearUt) - Math.abs(a - nearUt));
      const out = new Set(idle.slice(0, ordered.length - MOST_HELD));
      const left = [...out].filter((ut) => arrived.has(ut));
      ordered = ordered.filter((ut) => !out.has(ut));
      if (left.length > 0) {
        const from = Math.min(...left, entry.full?.from ?? Infinity);
        const to = Math.max(...left, entry.full?.to ?? -Infinity);
        entry.full = { from, to, checkedAt: performance.now() };
      }
    }
    entry.uts = ordered;
    entry.states = ordered.map(
      (ut) => (byUt.get(ut) as { state: EphemerisState }).state,
    );
    entry.readAt = ordered.map(
      (ut) => (byUt.get(ut) as { readAt: number }).readAt,
    );
    if (
      entry.refused !== null &&
      uts.length > 0 &&
      uts[0] <= entry.refused.to &&
      uts[uts.length - 1] >= entry.refused.from
    ) {
      entry.refused = null;
    }
    this.moved();
  }

  refuse(
    demand: BodyEphemerisDemand,
    uts: readonly number[],
    why: string,
    retryInMs: number | null,
    knownFromUt?: number,
  ): void {
    const entry = this.entryFor(demand);
    entry.asking = false;
    entry.refusedAs = kindOf(demand.body);
    /*
     * A provider that says where it holds the body from has not refused the
     * instants from there on, only the earlier ones, so the next read asks a
     * grid starting there. One that says so about a grid already starting
     * there has refused it like any other.
     */
    if (
      finite(knownFromUt) &&
      uts.length > 0 &&
      uts[0] < knownFromUt &&
      (entry.knownFrom === null || knownFromUt > entry.knownFrom)
    ) {
      entry.knownFrom = knownFromUt;
      entry.refused = null;
      entry.retryAfterMs = null;
      entry.retryUt = null;
      this.moved();
      return;
    }
    entry.refused =
      uts.length === 0 ? null : { from: uts[0], to: uts[uts.length - 1], why };
    entry.retryAfterMs =
      retryInMs === null ? null : performance.now() + retryInMs;
    entry.retryUt = retryInMs === null ? null : demand.ut;
    this.moved();
  }

  private entryFor({ body, parent }: BodyEphemerisDemand): Held {
    const identity = identityOf(body, parent);
    const existing = this.held.get(identity);
    if (existing !== undefined) return existing;
    const fresh: Held = {
      uts: [],
      states: [],
      asking: false,
      refused: null,
      retryAfterMs: null,
      retryUt: null,
      knownFrom: null,
      refusedAs: null,
      readAt: [],
      full: null,
    };
    this.held.set(identity, fresh);
    // Map order is insertion order, so the first key is the body asked about longest ago.
    if (this.held.size > MOST_BODIES) {
      const oldest = this.held.keys().next().value;
      if (oldest !== undefined) this.held.delete(oldest);
    }
    return fresh;
  }

  private needsAsking(
    entry: Held | undefined,
    ut: number,
    step: number,
    answered: boolean,
    until: number | null,
    now: number,
  ): boolean {
    if (entry === undefined) return true;
    if (entry.asking) return false;
    if (entry.knownFrom !== null && ut < entry.knownFrom) return false;
    if (entry.refused !== null && ut >= entry.refused.from) {
      if (ut <= entry.refused.to) {
        return (
          entry.retryAfterMs !== null && performance.now() >= entry.retryAfterMs
        );
      }
    }
    if (entry.full !== null && this.stillFull(entry, now)) {
      if (!answered && ut >= entry.full.from && ut <= entry.full.to)
        return false;
    }
    if (!answered) return true;
    const last = entry.uts[entry.uts.length - 1];
    const first = entry.uts[0];
    const endsAtHorizon = until !== null && last >= until;
    const startsWhereKnown =
      entry.knownFrom !== null && first <= entry.knownFrom;
    /* The side a full table had no room for is not refilled, which would only be refused again. */
    const fullAhead = entry.full !== null && entry.full.to > last;
    const fullBehind = entry.full !== null && entry.full.from < first;
    return (
      (!endsAtHorizon && !fullAhead && ut > last - REFILL_MARGIN * step) ||
      (!startsWhereKnown && !fullBehind && ut < first + step)
    );
  }

  /**
   * Whether the table is still too full to answer the stretch it had no room
   * for. It looks again at most once per {@link IN_USE_MS}, and lifts the note
   * once a whole ask's worth of instants has gone unread for that long.
   */
  private stillFull(entry: Held, now: number): boolean {
    const full = entry.full;
    if (full === null) return false;
    if (now - full.checkedAt < IN_USE_MS) return true;
    const idleBefore = now - IN_USE_MS;
    const room = entry.readAt.filter((at) => at < idleBefore).length;
    if (room >= BEHIND + AHEAD + 1) {
      entry.full = null;
      return false;
    }
    full.checkedAt = now;
    return true;
  }

  private demand(demand: BodyEphemerisDemand): void {
    const source = this.source;
    if (source === undefined) return;
    const entry = this.entryFor(demand);
    entry.asking = true;
    BODY_EPHEMERIS_ASKS.record();
    if (source.answersInline) {
      source.ask([demand]);
      return;
    }
    this.pending.set(identityOf(demand.body, demand.parent), demand);
    if (this.flushQueued) return;
    this.flushQueued = true;
    queueMicrotask(() => {
      this.flushQueued = false;
      const demands = [...this.pending.values()];
      this.pending.clear();
      if (demands.length > 0) this.source?.ask(demands);
    });
  }
}

/** The state at `ut` from the held answers, or null when `ut` is not between two neighbouring ones. */
function stateIn(
  entry: Held,
  ut: number,
  step: number,
  now: number,
): EphemerisState | null {
  const { uts, states, readAt } = entry;
  if (uts.length === 0 || ut < uts[0] || ut > uts[uts.length - 1]) return null;
  let lo = 0;
  let hi = uts.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (uts[mid] <= ut) lo = mid;
    else hi = mid;
  }
  if (uts[lo] === ut) {
    readAt[lo] = now;
    return states[lo];
  }
  if (uts[hi] === ut) {
    readAt[hi] = now;
    return states[hi];
  }
  // Two answers further apart than one step came from separate asks with a gap between them, and nothing is read across it.
  if (uts[hi] - uts[lo] > step * 1.0001) return null;
  readAt[lo] = now;
  readAt[hi] = now;
  return between(uts[lo], states[lo], uts[hi], states[hi], ut);
}

/**
 * The ephemeris the body poses read. Useful for installing the source that
 * fills it. One per page: the app installs the propagation provider as its
 * source, and a test installs a stand-in.
 *
 * @category Solar system and fleet
 */
export const BODY_EPHEMERIS: BodyEphemeris = createBodyEphemeris();

/**
 * The body as the catalogue lists it, for a path source that holds no list of
 * its own: its orbit about `parent` when the catalogue gives one, and its
 * turning when the catalogue gives that. Undefined when it gives neither.
 * Useful as the `listed` argument of a {@link PathSource} body ask. Used by the
 * body poses and the ground track.
 *
 * @category Solar system and fleet
 */
export function listedBodyOf(
  body: CelestialBody,
  parent: CelestialBody | null | undefined,
): ListedBody | undefined {
  const mu = orbitGravParameterOf(body, parent);
  const orbit =
    parent != null &&
    finite(body.semiMajorAxis) &&
    finite(body.eccentricity) &&
    finite(body.inclination) &&
    finite(body.lan) &&
    finite(body.argumentOfPeriapsis) &&
    finite(body.meanAnomalyAtEpoch) &&
    finite(body.epoch) &&
    finite(mu)
      ? {
          orbit: {
            sma: body.semiMajorAxis,
            ecc: body.eccentricity,
            inc: body.inclination,
            lan: body.lan,
            argPe: body.argumentOfPeriapsis,
            meanAnomalyAtEpoch: body.meanAnomalyAtEpoch,
            epoch: body.epoch,
          },
          parentMu: mu,
        }
      : undefined;
  const turning =
    finite(body.rotationPeriod) &&
    body.rotationPeriod !== 0 &&
    finite(body.initialRotation)
      ? { period: body.rotationPeriod, initialRotation: body.initialRotation }
      : undefined;
  if (orbit === undefined && turning === undefined) return undefined;
  return { ...orbit, turning };
}

const subscribeEphemeris = (listener: () => void) =>
  BODY_EPHEMERIS.subscribe(listener);
const ephemerisRevision = () => BODY_EPHEMERIS.revision();

/**
 * A number that changes whenever the propagation provider's answers about the
 * bodies change, re-rendering the caller. Useful as a memo dependency for
 * anything placing bodies with {@link systemPosesFrom} or `bodyOffsetAt`, which
 * otherwise would not see an answer that arrives while the instant on screen
 * stands still.
 *
 * @category Solar system and fleet
 */
export function useBodyEphemerisRevision(): number {
  return useSyncExternalStore(
    subscribeEphemeris,
    ephemerisRevision,
    ephemerisRevision,
  );
}

/*
 * A body on rails is asked for by the provider's analytic answer, which is exact
 * for it. Any other body is asked for by the accurate one: the analytic answer
 * for such a body is a conic fitted to where the body is now, so it gives a
 * different place for the same instant each time it is asked. A provider still
 * working on the accurate answer leaves the body with no state until it lands.
 */
function sourceOverPaths(
  paths: PathSource,
  ephemeris: BodyEphemeris,
): BodyEphemerisSource {
  return {
    ask(demands) {
      for (const demand of demands) {
        const { body, parent, ut } = demand;
        const uts = ephemerisGrid(body, parent, ut, demand.knownFromUt);
        paths
          .bodies(
            {
              bodyIndex: body.index,
              centreBodyIndex: parent.index,
              uts,
              answer: body.deterministic ? "analytic" : "accurate",
            },
            listedBodyOf(body, parent),
          )
          .then(
            (answer) => {
              if (answer.kind === "refused") {
                ephemeris.refuse(
                  demand,
                  uts,
                  answer.refusal,
                  answer.stillWorking ? STILL_WORKING_RETRY_MS : null,
                  answer.knownFromUt,
                );
                return;
              }
              if (answer.states.length !== uts.length) {
                ephemeris.refuse(
                  demand,
                  uts,
                  `${orbitsBySentence()} did not place the body at every time asked.`,
                  null,
                );
                return;
              }
              ephemeris.answer(
                demand,
                uts,
                answer.states.map((s) => ({
                  position: s.pos,
                  velocity: s.vel,
                })),
              );
            },
            () =>
              ephemeris.refuse(
                demand,
                uts,
                "The request did not reach the game.",
                UNSENT_RETRY_MS,
              ),
          );
      }
    },
  };
}

let releaseOverPaths: (() => void) | undefined;

/*
 * The page's path source is the ephemeris's source. A new one, or none, means
 * the answers held came from a provider no longer asked, so they go.
 */
function followPathSource(): void {
  releaseOverPaths?.();
  releaseOverPaths = undefined;
  BODY_EPHEMERIS.clear();
  const paths = getPathSource();
  if (paths !== undefined) {
    releaseOverPaths = BODY_EPHEMERIS.setSource(
      sourceOverPaths(paths, BODY_EPHEMERIS),
    );
  }
}

followPathSource();
subscribePathSource(followPathSource);
