import { Quality } from "../__generated__/contract";
import { PerfBudget } from "../perf/PerfBudget";
import type { TimelinePoint } from "../timeline";
import { isValue } from "../unit-system/value";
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
  /**
   * Whether only where the craft is will be read off the run, and nothing of
   * what it carries. On rails such a span is answered by a run flown on the
   * same orbit with other amounts stored. Absent means the run has to start
   * from the amounts stored when the span opened.
   */
  readonly pathOnly?: boolean;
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
/** The most runs flown on rails kept to answer later spans on the same orbit. */
const MOST_ON_RAILS = 8;
/** Runs flown on rails, by the statement of the orbit they were flown on, newest last. */
let onRails: { statement: string; run: LiveRun }[] = [];
/** Spans waiting to be flown, by key, and runs flown ahead of a chart on rails, which no span is waiting on yet and carry none, each with the {@link readRound} it was last read in. */
let waiting: { key: string | undefined; ask: SpanAsk; readIn: number }[] = [];
/**
 * Counts the landings that spans were read after. A landing changes every
 * answer, so a chart reads each span it still draws again before the next
 * landing, and a span waiting that was not read since the landing before the
 * last is off every chart and is not flown.
 */
let readRound = 0;
/** Whether a span has been read since the last landing. */
let readSinceLanding = false;
/** Runs on rails being flown, each with the spans it will answer. */
let flying: { keys: string[]; ask: SpanAsk; statement: string }[] = [];
/** The latest close asked, with when it was first asked on the monotonic clock, over about the last second. */
let closes: { ut: number; at: number }[] = [];
/** Game seconds the closes asked moved on by while the last run was flown, at most as far as the fastest warp goes in the time it was flown for. */
let flightUt = 0;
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
  onRails = [];
  flying = [];
  closes = [];
  flightUt = 0;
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

/* The elements that fix a conic; the patches' own start and end times move with every restatement. */
const ORBIT_ELEMENTS = [
  "referenceBodyIndex",
  "sma",
  "ecc",
  "inc",
  "lan",
  "argPe",
  "meanAnomalyAtEpoch",
  "epoch",
  "mu",
] as const;

/* What a craft on rails is flown from that stays the same while it coasts. Its flight, controls and attitude cannot change its path on rails, and its flight restates its place on every sample. */
const RAILS_CRAFT_TOPICS = [
  "vessel.parts",
  "vessel.flightModel",
  "vessel.structure",
  "vessel.identity",
  "trackingStation.bodies",
  "system.uplink.pending",
  "dv.stages",
] as const;

/* The Topics among those that restate what the craft has stored, which on rails moves with nearly every sample and cannot move the craft. */
const STORED_TOPICS: ReadonlySet<string> = new Set([
  "vessel.parts",
  "dv.stages",
]);

const written = new WeakMap<object, string>();

/** A payload as JSON, written once for each payload object. */
function writtenOf(payload: unknown): string {
  if (typeof payload !== "object" || payload === null)
    return JSON.stringify(payload) ?? "";
  let text = written.get(payload);
  if (text === undefined) {
    text = JSON.stringify(payload) ?? "";
    written.set(payload, text);
  }
  return text;
}

function elementsOf(orbit: unknown): string | undefined {
  if (typeof orbit !== "object" || orbit === null) return undefined;
  const fields = orbit as Record<string, unknown>;
  const figures = ORBIT_ELEMENTS.map((name) => fields[name]);
  return figures.every(
    (figure) => isValue(figure) || typeof figure === "number",
  )
    ? JSON.stringify(figures)
    : undefined;
}

/** The vessel or body a target payload aims at, with the orbit it is on, or "" where there is no target. */
function aimedAtOf(target: unknown): string {
  if (typeof target !== "object" || target === null) return "";
  const { vesselId, bodyIndex, orbit } = target as Record<string, unknown>;
  return `${String(vesselId)}/${String(bodyIndex)}/${elementsOf(orbit) ?? "?"}`;
}

/**
 * What a span on rails is flown from, written so that two spans opened on the
 * same orbit by the same craft write the same, or `undefined` for a span the
 * craft was not on rails when it opened. A run flown from one such span is the
 * run every other one would be flown on. A span read for the craft's path
 * alone leaves out what the craft had stored, and never writes the same as
 * one read for more.
 */
function railsStatementOf(ask: SpanAsk): string | undefined {
  const orbit = ask.readings["vessel.orbit"];
  if (!orbit || orbit.meta.quality !== Quality.OnRails) return undefined;
  const elements = elementsOf(orbit.payload);
  if (elements === undefined) return undefined;
  const aimedAt = aimedAtOf(ask.readings["vessel.target"]?.payload);
  return [
    ask.pathOnly ? "path" : "all",
    orbit.meta.source,
    orbit.epoch,
    elements,
    aimedAt,
    ...RAILS_CRAFT_TOPICS.map((topic) =>
      ask.pathOnly && STORED_TOPICS.has(topic)
        ? ""
        : writtenOf(ask.readings[topic]?.payload),
    ),
  ].join("\0");
}

/** A run already flown on rails that covers `ask` from its opening to its close. */
function onRailsAcross(ask: SpanAsk): LiveRun | undefined {
  if (onRails.length === 0) return undefined;
  const statement = railsStatementOf(ask);
  if (statement === undefined) return undefined;
  for (let i = onRails.length - 1; i >= 0; i--) {
    const { run } = onRails[i];
    if (
      onRails[i].statement === statement &&
      run.startUt <= ask.fromUt &&
      run.endUt >= ask.toUt
    )
      return run;
  }
  return undefined;
}

/** Over how many milliseconds the closes asked are timed to find how fast a chart moves. */
const CLOSES_OVER_MS = 1000;

function closeAsked(ut: number): void {
  const now = performance.now();
  if (ut <= (closes.at(-1)?.ut ?? Number.NEGATIVE_INFINITY)) return;
  closes.push({ ut, at: now });
  while (closes.length > 2 && now - closes[0].at > CLOSES_OVER_MS)
    closes.shift();
}

/** Game seconds the game moves on by in a millisecond at its fastest warp, 100000x. */
const FASTEST_CLOSES_PER_MS = 100;

/** Game seconds the closes asked move on by in each millisecond, at most the game's fastest warp, or 0 before they have been timed. */
function closesPerMs(): number {
  const first = closes[0];
  const last = closes.at(-1);
  if (!first || !last || last.at - first.at < ASK_SPACING_MS) return 0;
  return Math.min(
    (last.ut - first.ut) / (last.at - first.at),
    FASTEST_CLOSES_PER_MS,
  );
}

/** A run on rails being flown that will cover `ask` from its opening to its close, so the span is answered from it when it lands. */
function flyingAcross(ask: SpanAsk): { keys: string[] } | undefined {
  if (flying.length === 0) return undefined;
  const statement = railsStatementOf(ask);
  if (statement === undefined) return undefined;
  return flying.find(
    (flight) =>
      flight.statement === statement &&
      flight.ask.fromUt <= ask.fromUt &&
      flight.ask.toUt >= ask.toUt,
  );
}

function keysOf(entries: readonly { key: string | undefined }[]): string[] {
  return entries.flatMap(({ key }) => (key === undefined ? [] : [key]));
}

/** Game seconds a chart moves on by while two runs are flown one after the other, each sent an ask's spacing after the last. */
function leadUt(): number {
  return 2 * (flightUt + closesPerMs() * ASK_SPACING_MS);
}

/**
 * Sends for the run on past `run`, flown from the span `ask` it answered,
 * once a chart is within {@link leadUt} of its end, so the spans the chart
 * draws next are flown before it reaches them. Nothing is sent where a run
 * that far on has been flown, is being flown or is waiting to be.
 */
function flyAheadOf(ask: SpanAsk, run: LiveRun): void {
  if (run.endUt - ask.toUt > leadUt()) return;
  const statement = railsStatementOf(ask);
  if (statement === undefined) return;
  const beyond = (other: SpanAsk) =>
    other.toUt >= run.endUt && railsStatementOf(other) === statement;
  if (flying.some((flight) => beyond(flight.ask))) return;
  if (waiting.some((entry) => beyond(entry.ask))) return;
  if (
    onRails.some(
      (other) => other.statement === statement && other.run.endUt > run.endUt,
    )
  )
    return;
  /* On rails the orbit read when the span opened places the craft anywhere along it, so the run on starts a span's width before this run ends, rather than flying again what this run already flew. */
  const fromUt = Math.max(ask.fromUt, run.endUt - (ask.toUt - ask.fromUt));
  const orbit = ask.readings["vessel.orbit"];
  waiting.push({
    key: undefined,
    ask: {
      ...ask,
      fromUt,
      toUt: run.endUt,
      readings: {
        ...ask.readings,
        ...(orbit ? { "vessel.orbit": { ...orbit, validAt: fromUt } } : {}),
      },
    },
    readIn: readRound,
  });
  queueMicrotask(flyNext);
}

/**
 * The waiting spans flown with `first`: every one opened on the same orbit as
 * it that closes no further before it opens than {@link leadUt}, or than its
 * own width where that is further, taken out of the queue, with the orbit they
 * share. Flown alone where the craft was not on rails.
 */
function flownWith(first: (typeof waiting)[number]): {
  keys: string[];
  ask: SpanAsk;
  statement?: string;
} {
  const statement = railsStatementOf(first.ask);
  if (statement === undefined) return { keys: keysOf([first]), ask: first.ask };
  const members = [first];
  /* A span further back than a chart moves in two flights waits for a run of its own, so a chart that has swept far past it does not have the whole sweep flown. */
  const since =
    first.ask.fromUt - Math.max(first.ask.toUt - first.ask.fromUt, leadUt());
  waiting = waiting.filter((entry) => {
    if (railsStatementOf(entry.ask) !== statement) return true;
    if (entry.ask.toUt < since) return true;
    members.push(entry);
    return false;
  });
  let earliest = first.ask;
  let toUt = first.ask.toUt;
  let widest = 0;
  for (const { key, ask } of members) {
    if (ask.fromUt < earliest.fromUt) earliest = ask;
    toUt = Math.max(toUt, ask.toUt);
    /* A run sent for ahead of a chart reaches back to the span it was flown from, so it is no span's width. */
    if (key !== undefined) widest = Math.max(widest, ask.toUt - ask.fromUt);
  }
  /*
   * Flown on past the last close by the widest of the spans, or by as far as
   * the closes asked move on in two of these flights where that is further, so
   * the spans a chart at warp draws next are flown before it draws them.
   */
  const past = Math.max(widest, leadUt());
  return {
    keys: keysOf(members),
    ask: { ...earliest, toUt: toUt + past },
    statement,
  };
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
  waiting = waiting.filter((entry) => {
    if (entry.readIn >= readRound - 1) return true;
    if (entry.key !== undefined) held.delete(entry.key);
    return false;
  });
  /* The span asked last is flown first: it is the one a chart just drew. */
  const last = waiting.pop();
  if (!last) return;
  /* Spans on rails on one orbit are flown as one run from the earliest of them past the last to close, which is the run each would be flown on alone. */
  const next = flownWith(last);
  const generation = flyerGeneration;
  const flight =
    next.statement === undefined
      ? undefined
      : { keys: next.keys, ask: next.ask, statement: next.statement };
  if (flight) flying.push(flight);
  inFlight++;
  const sentAt = performance.now();
  lastAskAt = sentAt;
  const closedAtSend = closes.at(-1)?.ut;
  SPAN_RUN_ASKS.record();
  using(next.ask)
    .catch(() => undefined)
    .then((run) => {
      inFlight--;
      const closedAtLanding = closes.at(-1)?.ut;
      /* Closes that moved on further than the fastest warp goes while the run was flown were jumped to, not swept to. */
      flightUt =
        closedAtSend === undefined || closedAtLanding === undefined
          ? 0
          : Math.min(
              closedAtLanding - closedAtSend,
              FASTEST_CLOSES_PER_MS * (performance.now() - sentAt),
            );
      if (readSinceLanding) {
        readRound++;
        readSinceLanding = false;
      }
      if (generation !== flyerGeneration) return;
      flying = flying.filter((other) => other !== flight);
      for (const key of next.keys) hold(key, { kind: "flown", run });
      if (run && run.notKnown === undefined && next.statement !== undefined) {
        onRails.push({ statement: next.statement, run });
        if (onRails.length > MOST_ON_RAILS) onRails.shift();
        /* Spans that opened on this orbit while it was being flown are answered from it rather than flown again. */
        waiting = waiting.filter((entry) => {
          const across = onRailsAcross(entry.ask);
          if (across && entry.key !== undefined)
            hold(entry.key, { kind: "flown", run: across });
          return !across;
        });
      }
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
  readSinceLanding = true;
  const answer = held.get(key);
  if (answer?.kind === "flown") return answer.run;
  if (answer?.kind === "asking") {
    const entry = waiting.find((other) => other.key === key);
    if (entry) entry.readIn = readRound;
    return "asking";
  }
  if (!flyer) return undefined;
  const asked = ask();
  closeAsked(asked.toUt);
  const flown = onRailsAcross(asked);
  if (flown) {
    hold(key, { kind: "flown", run: flown });
    flyAheadOf(asked, flown);
    return flown;
  }
  hold(key, ASKING);
  const joined = flyingAcross(asked);
  if (joined) {
    joined.keys.push(key);
    return "asking";
  }
  waiting.push({ key, ask: asked, readIn: readRound });
  while (waiting.length > MOST_WAITING) {
    const dropped = waiting.shift();
    if (dropped?.key !== undefined) held.delete(dropped.key);
  }
  queueMicrotask(flyNext);
  return "asking";
}
