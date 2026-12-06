import { PerfBudget } from "../perf/PerfBudget";
import type { TimelinePoint } from "../timeline";
import type { LiveRun } from "./live-run";
import { bumpReckonerGeneration } from "./reckoner-generation";

/*
 * What the craft did between two recorded samples, as the prediction engine
 * flies it from the readings that stood when the span opened. A span is asked
 * synchronously, once for each pair of samples a chart draws, and the engine
 * answers later, so each answer is held here by its span: a span not held yet
 * is sent for and reads as being asked, and the read is made again when the
 * answer lands.
 */

/** The Topics a span run is flown from, each read as it stood when the span opened. */
export const SPAN_RUN_TOPICS = [
  "vessel.orbit",
  "vessel.flight",
  "vessel.parts",
  "vessel.flightModel",
  "vessel.structure",
  "vessel.identity",
  "vessel.control",
  "vessel.attitude",
  "trackingStation.bodies",
  "system.uplink.pending",
  "dv.stages",
  "vessel.target",
] as const;

/** A span to fly: the readings that stood when it opened, by Topic, and the game time it closes at. */
export interface SpanAsk {
  readonly fromUt: number;
  readonly toUt: number;
  readonly readings: Readonly<
    Partial<Record<(typeof SPAN_RUN_TOPICS)[number], TimelinePoint<unknown>>>
  >;
}

/**
 * Flies a span, answering the run, or `undefined` where the readings that
 * stood then are not enough to fly the craft from. A run that could not be
 * flown carries its reason in `notKnown`.
 */
export type SpanFlyer = (ask: SpanAsk) => Promise<LiveRun | undefined>;

/** Spans sent to the prediction engine per second. */
export const SPAN_RUN_ASKS = new PerfBudget({
  name: "Span prediction asks/sec",
  threshold: 10,
  windowMs: 1000,
  unit: "asks",
});

/** The most spans held, which is several charts' worth at warp. The oldest go first. */
const MOST_HELD = 512;

/** The most spans waiting to be flown. The oldest are dropped and sent for again when next read. */
const MOST_WAITING = 64;

/** The most spans flown at once. */
const MOST_IN_FLIGHT = 2;

/** The least milliseconds between two spans sent to the engine, which keeps a chart at warp under {@link SPAN_RUN_ASKS}. Measured on the monotonic clock, since the wall date can be set or pinned. */
const ASK_SPACING_MS = 125;

type Held =
  | { readonly kind: "asking" }
  | { readonly kind: "flown"; readonly run: LiveRun | undefined };

const ASKING: Held = { kind: "asking" };

const held = new Map<string, Held>();
let waiting: { key: string; ask: SpanAsk }[] = [];
let inFlight = 0;
let lastAskAt = Number.NEGATIVE_INFINITY;
let paced = false;
let version = 0;
let flyer: SpanFlyer | undefined;
/** Counts each flyer set, so an answer from one taken away is not held. */
let flyerGeneration = 0;

function changed(): void {
  version++;
  bumpReckonerGeneration();
}

/**
 * Sets what flies a span between two recorded samples, or takes it away with
 * `undefined`, which leaves every span not carried. Called by the controller
 * that flies the live run, with the same engine. Returns a function that takes
 * this flyer away again.
 */
export function setSpanFlyer(next: SpanFlyer | undefined): () => void {
  flyer = next;
  flyerGeneration++;
  held.clear();
  waiting = [];
  changed();
  return () => {
    if (flyer === next) setSpanFlyer(undefined);
  };
}

/** Whether a flyer is set, so a span can be sent for at all. */
export function spanFlyerSet(): boolean {
  return flyer !== undefined;
}

/** Counts every change to what is held, so an answer worked out from it is worked out again. */
export function spanRunsVersion(): number {
  return version;
}

function hold(key: string, value: Held): void {
  held.delete(key);
  held.set(key, value);
  while (held.size > MOST_HELD) {
    const oldest = held.keys().next().value;
    if (oldest === undefined) break;
    held.delete(oldest);
  }
}

function flyNext(): void {
  const using = flyer;
  if (!using || paced || inFlight >= MOST_IN_FLIGHT || waiting.length === 0)
    return;
  const wait = lastAskAt + ASK_SPACING_MS - performance.now();
  if (wait > 0) {
    paced = true;
    setTimeout(() => {
      paced = false;
      flyNext();
    }, wait);
    return;
  }
  /* The span asked last is flown first: it is the one a chart just drew. */
  const next = waiting.pop();
  if (!next) return;
  const generation = flyerGeneration;
  inFlight++;
  lastAskAt = performance.now();
  SPAN_RUN_ASKS.record();
  using(next.ask)
    .catch(() => undefined)
    .then((run) => {
      inFlight--;
      if (generation !== flyerGeneration) return;
      hold(next.key, { kind: "flown", run });
      changed();
    })
    .finally(flyNext);
}

/**
 * The run that flies the span `key` names, `"asking"` while the engine is
 * working on it, or `undefined` where no run can be flown across it. `ask` is
 * built only for a span not yet held, and sent to the engine.
 */
export function spanRunFor(
  key: string,
  ask: () => SpanAsk,
): LiveRun | "asking" | undefined {
  const answer = held.get(key);
  if (answer?.kind === "flown") return answer.run;
  if (answer?.kind === "asking") return "asking";
  if (!flyer) return undefined;
  hold(key, ASKING);
  waiting.push({ key, ask: ask() });
  while (waiting.length > MOST_WAITING) {
    const dropped = waiting.shift();
    if (dropped) held.delete(dropped.key);
  }
  queueMicrotask(flyNext);
  return "asking";
}
