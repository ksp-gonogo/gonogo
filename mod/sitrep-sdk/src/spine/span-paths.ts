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
let version = 0;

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
  const batch = queue.slice(0, MOST_ASKS_PER_CALL);
  queue = queue.slice(MOST_ASKS_PER_CALL);
  if (queue.length > 0) queueFlush();
  const source = getPathSource();
  if (!source) {
    for (const { key } of batch) places.delete(key);
    return;
  }
  SPAN_PATH_ASKS.record(1, performance.now());
  const askAgain: string[] = [];
  const settle = () => {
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
  queueMicrotask(flush);
}

/* A provider elected in place of another answers differently, so nothing held from the earlier one stands. */
subscribePathSource(() => {
  places.clear();
  queue = [];
  changed();
});

/**
 * Where a craft on `elements` about the body `bodyIndex` is at `ut`, relative
 * to that body's centre in metres and m/s, from the elected propagation
 * provider. At the elements' own epoch the elements place it and nothing is
 * asked. An instant not held is asked for and declines as waiting until the
 * provider answers. An instant before the epoch, a refusal and an absent
 * provider each decline with the reason.
 */
export function spanPlace(
  elements: OrbitElements,
  bodyIndex: number,
  ut: number,
): SpanPlace {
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
