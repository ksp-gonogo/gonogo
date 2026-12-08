import { PerfBudget } from "../perf/PerfBudget";
import type { ReckoningDecline } from "../reading";
import type { OrbitElements, Vec3Tuple } from "./kepler";
import {
  type CoastAsk,
  getPathSource,
  orbitsBy,
  subscribePathSource,
} from "./path-source-state";
import { noPathSource, waitingForPath } from "./provider-declines";
import { bumpReckonerGeneration } from "./reckoner-generation";
import { seedAtEpoch } from "./state-at-epoch";

/*
 * Where a craft was at instants between two recorded samples, as the elected
 * propagation provider answers it. A span model is asked synchronously, once
 * for each instant a chart draws, and the provider answers later, so the
 * answers are held here: an instant not held yet is asked for and reads as
 * waiting, and the read is made again when the answer lands.
 *
 * Each instant is its own ask from the elements' epoch, the way
 * `solveOrbitViaProvider` asks, because a span several orbits wide cannot be
 * read between a path's points. Every instant missed in one pass over a chart
 * goes to the provider in one call.
 */

/** A craft's place at one instant of a past span, or why it is not known there. */
export type SpanPlace =
  | { readonly position: Vec3Tuple; readonly velocity: Vec3Tuple }
  | { readonly declined: ReckoningDecline };

/** Batches of past-span instants asked of the provider per second: one for each pass over a chart that found an instant not held. */
export const SPAN_PATH_ASKS = new PerfBudget({
  name: "Past span provider path asks/sec",
  threshold: 10,
  windowMs: 1000,
  unit: "asks",
});

/** The most instants held, which is a few hundred spans. The oldest go first. */
const MOST_PLACES = 16_384;

/** The most instants in one call to the provider. */
const MOST_ASKS_PER_CALL = 1_024;

/** Milliseconds before an instant the provider is still working on, or gave no answer for, is asked again. */
const ASK_AGAIN_MS = 1_000;

/** The least milliseconds between two calls to the provider. Warp brings ten new spans a second, and the ones that arrive inside this go in one call. */
const ASK_SPACING_MS = 250;

/** The most milliseconds a call to the provider is waited on before the next one is sent beside it. */
const CALL_WAIT_MS = 5_000;

/**
 * How far two sets of elements may differ and still be read as one orbit: as a
 * fraction of the semi-major axis, and in the units the eccentricity, the
 * angles and the mean anomaly are published in. The game restates a coasting
 * craft's elements from a new epoch at every keyframe, and the restatements
 * differ by less than this.
 */
const SAME_ORBIT = 1e-5;

/** Seconds a path's last state may fall short of the instant asked and still be read as that instant. */
const INSTANT_TOLERANCE = 1e-6;

type Held =
  | {
      readonly kind: "place";
      readonly position: Vec3Tuple;
      readonly velocity: Vec3Tuple;
    }
  | { readonly kind: "asking" }
  | { readonly kind: "refused"; readonly words: string };

const ASKING: Held = { kind: "asking" };

const places = new Map<string, Held>();
let queue: { key: string; ask: CoastAsk }[] = [];
let flushQueued = false;
let lastAskAt = Number.NEGATIVE_INFINITY;
let callsOut = 0;
let version = 0;

/*
 * The elements every later statement of the same orbit is answered from, so
 * instants asked on behalf of different spans of one coast are the same asks.
 * `restated` is set once a statement made at a later instant has agreed with
 * them, which is what shows the orbit is holding still. The epoch cannot show
 * it: on rails the game states the same elements from the same epoch at every
 * keyframe.
 */
let orbitHeld:
  | {
      bodyIndex: number;
      elements: OrbitElements;
      statedAt: number;
      restated: boolean;
    }
  | undefined;
let askingAhead = false;

function angleApart(a: number, b: number): number {
  const turn = 2 * Math.PI;
  const d = (((a - b) % turn) + turn) % turn;
  return d > Math.PI ? turn - d : d;
}

function sameOrbit(held: OrbitElements, stated: OrbitElements): boolean {
  if (held.mu !== stated.mu) return false;
  if (!(held.sma > 0) || !(stated.sma > 0)) return false;
  if (Math.abs(held.sma - stated.sma) > SAME_ORBIT * held.sma) return false;
  const near = (a: number, b: number) => angleApart(a, b) <= SAME_ORBIT;
  if (
    Math.abs(held.ecc - stated.ecc) > SAME_ORBIT ||
    !near(held.inc, stated.inc) ||
    !near(held.lan, stated.lan) ||
    !near(held.argPe, stated.argPe)
  ) {
    return false;
  }
  const meanMotion = Math.sqrt(held.mu / held.sma ** 3);
  const carried =
    held.meanAnomalyAtEpoch + meanMotion * (stated.epoch - held.epoch);
  return angleApart(stated.meanAnomalyAtEpoch, carried) <= SAME_ORBIT;
}

/* The elements `stated` is answered from: the ones held where they are the same orbit and start no later, else `stated`, which are then held. */
function orbitFor(
  bodyIndex: number,
  stated: OrbitElements,
  statedAt: number,
): OrbitElements {
  const held = orbitHeld;
  if (
    held &&
    held.bodyIndex === bodyIndex &&
    stated.epoch >= held.elements.epoch &&
    sameOrbit(held.elements, stated)
  ) {
    if (statedAt > held.statedAt) held.restated = true;
    return held.elements;
  }
  orbitHeld = { bodyIndex, elements: stated, statedAt, restated: false };
  return stated;
}

/**
 * Runs `read` with every instant it asks about treated as one a span may need
 * shortly, which is sent for only along an orbit the game has restated
 * unchanged. Useful for having the path ahead of the newest sample held before
 * the next sample arrives.
 */
export function askingSpanPathsAhead(read: () => void): void {
  askingAhead = true;
  try {
    read();
  } finally {
    askingAhead = false;
  }
}

/** Counts every change to what is held, so an answer worked out from it is worked out again. */
export function spanPathsVersion(): number {
  return version;
}

function changed(): void {
  version++;
  bumpReckonerGeneration();
}

function forget(keys: readonly string[]): void {
  for (const key of keys) places.delete(key);
  changed();
}

function flush(): void {
  flushQueued = false;
  /*
   * The provider answers one call at a time, so a second call sent beside the
   * first only waits behind it, and at warp each later one waits longer. What
   * arrives meanwhile goes in the next call.
   */
  if (callsOut > 0 && performance.now() - lastAskAt < CALL_WAIT_MS) return;
  const batch = queue.slice(0, MOST_ASKS_PER_CALL);
  queue = queue.slice(MOST_ASKS_PER_CALL);
  const source = getPathSource();
  if (!source) {
    for (const { key } of batch) places.delete(key);
    for (const { key } of queue) places.delete(key);
    queue = [];
    return;
  }
  lastAskAt = performance.now();
  SPAN_PATH_ASKS.record(1, lastAskAt);
  callsOut++;
  const askAgain: string[] = [];
  const settle = () => {
    callsOut = Math.max(0, callsOut - 1);
    if (queue.length > 0) queueFlush();
    if (askAgain.length > 0) setTimeout(() => forget(askAgain), ASK_AGAIN_MS);
    changed();
  };
  source.paths(batch.map(({ ask }) => ask)).then(
    (answers) => {
      batch.forEach(({ key, ask }, i) => {
        const answer = answers?.[i];
        if (answer === undefined) {
          askAgain.push(key);
          return;
        }
        if (answer.kind === "refused") {
          if (answer.stillWorking) askAgain.push(key);
          else places.set(key, { kind: "refused", words: answer.refusal });
          return;
        }
        const last = answer.states.at(-1);
        if (answer.centreBodyIndex !== ask.bodyIndex) {
          places.set(key, {
            kind: "refused",
            words: "The craft has left the body the orbit is about.",
          });
          return;
        }
        if (!last || last.ut < ask.toUt - INSTANT_TOLERANCE) {
          places.set(key, {
            kind: "refused",
            words: `${orbitsBy()}'s path ends before that instant.`,
          });
          return;
        }
        places.set(key, {
          kind: "place",
          position: last.pos,
          velocity: last.vel,
        });
      });
      settle();
    },
    () => {
      for (const { key } of batch) askAgain.push(key);
      settle();
    },
  );
}

function queueFlush(): void {
  if (flushQueued) return;
  flushQueued = true;
  const wait = lastAskAt + ASK_SPACING_MS - performance.now();
  if (wait > 0) setTimeout(flush, wait);
  else queueMicrotask(flush);
}

/* A provider elected in place of another answers differently, so nothing held from the earlier one stands. */
subscribePathSource(() => {
  places.clear();
  queue = [];
  lastAskAt = Number.NEGATIVE_INFINITY;
  callsOut = 0;
  orbitHeld = undefined;
  changed();
});

/**
 * Where a craft on `elements` about the body `bodyIndex` is at `ut`, relative
 * to that body's centre in metres and m/s, from the elected propagation
 * provider. `statedAt` is the instant of the sample that stated the elements.
 * At the elements' own epoch the elements place it and nothing is
 * asked. An instant not held is asked for and declines as waiting until the
 * provider answers. An instant before the epoch, a refusal and an absent
 * provider each decline with the reason.
 */
export function spanPlace(
  stated: OrbitElements,
  bodyIndex: number,
  ut: number,
  statedAt: number,
): SpanPlace {
  const elements =
    Number.isFinite(ut) && ut >= stated.epoch
      ? orbitFor(bodyIndex, stated, statedAt)
      : stated;
  const seed = seedAtEpoch(elements);
  if (seed === null || !Number.isFinite(ut)) {
    return {
      declined: {
        reason: "model-inapplicable",
        input: "@vessel.orbit",
        note: "the orbit's elements place the craft nowhere finite",
      },
    };
  }
  if (ut === seed.ut) return { position: seed.pos, velocity: seed.vel };
  if (ut < seed.ut) {
    return {
      declined: {
        reason: "model-inapplicable",
        input: "@vessel.orbit#epoch",
        note: "that instant is before the orbit's own epoch",
      },
    };
  }
  if (!getPathSource()) return { declined: noPathSource() };
  const key = [
    bodyIndex,
    elements.sma,
    elements.ecc,
    elements.inc,
    elements.lan,
    elements.argPe,
    elements.meanAnomalyAtEpoch,
    elements.epoch,
    elements.mu,
    ut,
  ].join("|");
  const held = places.get(key);
  if (held?.kind === "place") return held;
  if (held?.kind === "refused") {
    return {
      declined: {
        reason: "model-inapplicable",
        input: "system.trajectory.fromState",
        note: held.words,
      },
    };
  }
  if (held === undefined) {
    /* The path ahead is sent for only along an orbit that is holding still: one that moves at every sample would have its whole path ahead asked afresh ten times a second. */
    if (
      askingAhead &&
      !(orbitHeld?.elements === elements && orbitHeld.restated)
    ) {
      return { declined: waitingForPath() };
    }
    places.set(key, ASKING);
    if (places.size > MOST_PLACES) {
      const oldest = places.keys().next().value;
      if (oldest !== undefined) places.delete(oldest);
    }
    queue.push({
      key,
      ask: {
        bodyIndex,
        mu: elements.mu,
        ut: seed.ut,
        toUt: ut,
        pos: seed.pos,
        vel: seed.vel,
        maxPoints: 2,
      },
    });
    queueFlush();
  }
  return { declined: waitingForPath() };
}
