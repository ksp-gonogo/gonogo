import { orbitsBySentence } from "@ksp-gonogo/sitrep-sdk";
import {
  CRAFT_ANSWERS_PER_ORBIT,
  type CraftSpan,
  type EncounterAsk,
  MOST_CRAFT_ANSWERS,
  type StateLike,
  type StateReader,
} from "./bodyTransfer";
import { type Encounter, encounterOn } from "./encounter";
import type {
  BodyAsk,
  CoastAnswer,
  ListedBody,
  PathSource,
} from "./flightPaths";
import { type AnsweredState, gridUts, readBetween } from "./stateTable";
import type { CoastReader } from "./transfer";

/** Thrown where what works out orbits said no, carrying its words and whether asking again shortly may find an answer. */
export class ProviderRefused extends Error {
  override name = "ProviderRefused";
  constructor(
    readonly refusal: string,
    readonly stillWorking: boolean,
  ) {
    super(refusal);
  }
}

/** Thrown where a search needed the craft or a body at a time no answer covers, or no provider answered at all. */
export class Unanswered extends Error {
  override name = "Unanswered";
}

/** Answers asked for per orbit of a body, enough that reading between them stays within two metres for a body on any stock-like orbit. */
export const BODY_ANSWERS_PER_ORBIT = 512;

/** Answers asked for along a candidate path a search reads an encounter from. */
const ENCOUNTER_ANSWERS = 512;

/** Two answers this close in time are the same answer. */
const SAME_INSTANT = 1e-3;

/** What a stretch of answers is read through: between two answers, and never outside the first and last. */
function reading(answers: readonly AnsweredState[], what: string): StateReader {
  const read = readBetween(answers);
  return (ut) => {
    const state = read(ut);
    if (!state) throw new Unanswered(`${what} is not answered at ${ut}`);
    return state;
  };
}

/** A path answer's states as answered states, or the refusal as a thrown {@link ProviderRefused}. */
function answered(reply: CoastAnswer | undefined): AnsweredState[] {
  if (!reply)
    throw new Unanswered(`${orbitsBySentence()} gave no answer for the path`);
  if (reply.kind === "refused")
    throw new ProviderRefused(reply.refusal, reply.stillWorking);
  return reply.states.map((s) => ({
    ut: s.ut,
    position: s.pos,
    velocity: s.vel,
  }));
}

export interface BodyTableAsk {
  bodyIndex: number;
  centreBodyIndex: number;
  from: number;
  to: number;
  /** The body's orbital period about the centre, seconds. */
  period: number;
  /** Which of the provider's answers to ask for. Absent is the analytic one. */
  answer?: BodyAsk["answer"];
}

/**
 * Where a body is across `from` to `to` about `centreBodyIndex`, as the
 * propagation provider's answer at {@link BODY_ANSWERS_PER_ORBIT} instants an
 * orbit, read between them. A search over many candidate burns asks for the
 * analytic answer, and a path really flown is read against the accurate one.
 * Throws
 * {@link ProviderRefused} with the provider's own words on a refusal, and
 * {@link Unanswered} where nothing answers or the answers do not line up with
 * the instants asked.
 */
export async function askBodyTable(
  source: PathSource,
  ask: BodyTableAsk,
  listed: ListedBody,
  onAsk?: () => void,
): Promise<StateReader> {
  if (!(ask.period > 0) || !(ask.to > ask.from))
    throw new Unanswered("There is no span of time to place the body over");
  const uts = gridUts(
    ask.from,
    ask.to,
    Math.ceil(((ask.to - ask.from) / ask.period) * BODY_ANSWERS_PER_ORBIT) + 1,
  );
  const asked: BodyAsk = {
    bodyIndex: ask.bodyIndex,
    centreBodyIndex: ask.centreBodyIndex,
    uts,
    answer: ask.answer ?? "analytic",
  };
  onAsk?.();
  const reply = await source.bodies(asked, listed);
  if (reply.kind === "refused")
    throw new ProviderRefused(reply.refusal, reply.stillWorking === true);
  if (reply.states.length !== uts.length)
    throw new Unanswered(
      `${orbitsBySentence()} answered for a different number of instants than were asked`,
    );
  return reading(
    reply.states.map((s, i) => ({
      ut: uts[i],
      position: s.pos,
      velocity: s.vel,
    })),
    "The body",
  );
}

/**
 * The craft's path about its body, as the propagation provider answers it
 * from a state it was given. Every answer it has received is kept, so a later
 * stretch is asked from the answer nearest before it and never from the
 * state the craft started in.
 */
export class CraftPath {
  private nodes: AnsweredState[];

  constructor(
    private readonly source: PathSource,
    private readonly body: { index: number; mu: number },
    seed: AnsweredState,
    private readonly onAsk?: () => void,
  ) {
    this.nodes = [seed];
  }

  /**
   * The craft's path over `span`: answers at `span.from` and every
   * `span.spacing` after it, at most {@link MOST_CRAFT_ANSWERS} of them. The
   * first answer is asked for exactly at `span.from` when no earlier one fell
   * there.
   */
  async over(span: CraftSpan): Promise<StateReader> {
    let start = this.nodes.find(
      (n) => Math.abs(n.ut - span.from) < SAME_INSTANT,
    );
    if (!start) {
      const before = this.latestAtOrBefore(span.from);
      if (!before)
        throw new Unanswered(
          "No answer for the craft is held at or before the start of the stretch",
        );
      const hop = await this.ask(before, span.from, 2);
      start = hop[hop.length - 1];
      this.keep([start]);
    }
    const count = Math.min(
      MOST_CRAFT_ANSWERS,
      Math.ceil((span.to - span.from) / span.spacing - 1e-9) + 1,
    );
    const along = await this.ask(
      start,
      span.from + (count - 1) * ((span.to - span.from) / (count - 1)),
      count,
    );
    this.keep(along);
    return reading(along, "The craft");
  }

  private latestAtOrBefore(ut: number): AnsweredState | undefined {
    let found: AnsweredState | undefined;
    for (const n of this.nodes) if (n.ut <= ut + SAME_INSTANT) found = n;
    return found;
  }

  private keep(more: readonly AnsweredState[]): void {
    for (const n of more)
      if (!this.nodes.some((k) => Math.abs(k.ut - n.ut) < SAME_INSTANT))
        this.nodes.push(n);
    this.nodes.sort((a, b) => a.ut - b.ut);
  }

  private async ask(
    from: AnsweredState,
    toUt: number,
    maxPoints: number,
  ): Promise<AnsweredState[]> {
    this.onAsk?.();
    const replies = await this.source.paths([
      {
        bodyIndex: this.body.index,
        mu: this.body.mu,
        ut: from.ut,
        toUt,
        pos: from.position,
        vel: from.velocity,
        maxPoints,
        analytic: true,
      },
    ]);
    const states = answered(replies?.[0]);
    if (states.length < 2)
      throw new Unanswered(
        `${orbitsBySentence()} answered with fewer than two states`,
      );
    return states;
  }
}

/**
 * How a moon search has each candidate path's meeting with the moon read: the
 * path from the candidate's state asked of the provider, and the first entry
 * into the moon's sphere of influence found along it.
 */
export function encounterThrough(
  source: PathSource,
  body: { index: number; mu: number },
  onAsk?: () => void,
): (ask: EncounterAsk) => Promise<Encounter | undefined> {
  return async (ask) => {
    onAsk?.();
    const replies = await source.paths([
      {
        bodyIndex: body.index,
        mu: body.mu,
        ut: ask.t,
        toUt: ask.t + ask.within,
        pos: ask.from.pos,
        vel: ask.from.vel,
        maxPoints: ENCOUNTER_ANSWERS,
        analytic: true,
      },
    ]);
    const states = answered(replies?.[0]);
    const read = reading(states, "The candidate path");
    return encounterOn(
      ask.body,
      (at): { pos: StateLike["position"]; vel: StateLike["velocity"] } => {
        const s = read(at);
        return { pos: s.position, vel: s.velocity };
      },
      ask.t,
      ask.within,
    );
  };
}

/** Answers asked for along a path really flown, the most a provider gives one. */
const FLOWN_ANSWERS = 1_024;
/** The most answers one path is followed through, each asked for from the end of the last. */
const FLOWN_STRETCHES = 64;

/**
 * How a path really flown about `body` is read: the provider's own answer from
 * a state at a game time, integrated where every body pulls on the craft and
 * analytic where the game flies conics. Throws {@link ProviderRefused} with
 * the provider's words on a refusal. A path longer than one answer covers is
 * asked for on from where the answer ends. The path is read about `centre`, or
 * about `body` itself where that is absent.
 */
export function flownThrough(
  source: PathSource,
  body: { index: number; mu: number },
  onAsk?: () => void,
  centre: { index: number; mu: number } = body,
): CoastReader {
  return async (_, s, t, until) => {
    if (!(until > t)) return () => s;
    const states: AnsweredState[] = [];
    let from = { about: body, ut: t, pos: s.pos, vel: s.vel };
    let integrated = false;
    for (
      let n = 0;
      n < FLOWN_STRETCHES && until - from.ut > SAME_INSTANT;
      n++
    ) {
      onAsk?.();
      const replies = await source.paths([
        {
          bodyIndex: from.about.index,
          mu: from.about.mu,
          ut: from.ut,
          toUt: until,
          pos: from.pos,
          vel: from.vel,
          maxPoints: FLOWN_ANSWERS,
          centreBodyIndex: centre.index,
        },
      ]);
      const reply = replies?.[0];
      const more = answered(reply);
      integrated = reply?.kind === "integrated";
      const end = more[more.length - 1];
      if (!end || !(end.ut > from.ut)) break;
      states.push(...(states.length > 0 ? more.slice(1) : more));
      from = {
        about: centre,
        ut: end.ut,
        pos: end.position,
        vel: end.velocity,
      };
    }
    if (states.length === 0)
      throw new Unanswered("The craft's path has no answers");
    const read = reading(states, "The craft's path");
    const last = states[states.length - 1].ut;
    return Object.assign(
      (at: number) => {
        const state = read(Math.min(at, last));
        return { pos: state.position, vel: state.velocity };
      },
      {
        integrated: () => integrated,
        end: () => last,
      },
    );
  };
}

export { CRAFT_ANSWERS_PER_ORBIT };
