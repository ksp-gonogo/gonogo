import { orbitsBySentence } from "@ksp-gonogo/sitrep-sdk";
import { orbitPeriod } from "./bodyTransfer";
import { elementsOf, SolarSystem, stateOn } from "./conic";
import {
  type BodyAsk,
  type BodyPlace,
  type CoastAsk,
  type ListedBody,
  PathRefused,
  type PathSource,
} from "./flightPaths";
import { DEG, type Vec3 } from "./math";
import { amount } from "./pilot/inputs";
import { timedHold } from "./pilot/wait";
import type { PredictionEphemeris, PredictionInput, SystemBody } from "./types";

/** Points the path carrying a flying craft to the run's start is asked for: only its last is read. */
const CARRY_POINTS = 16;
/** Seconds short of the run's start the carried path may end and still stand for it. */
const CARRY_REACH = 1e-3;
/** Seconds a flight can coast on past each of its holds. */
const HOLD_SPAN = 72 * 3_600;
const POINTS_PER_ORBIT = 128;
const MOST_POINTS = 4_096;
/** Milliseconds before a provider still working on a body is first asked again, doubling to the most between two asks. */
const ASK_AGAIN_MS = 500;
const MOST_BETWEEN_ASKS_MS = 8_000;
/** Milliseconds by the clock a body or a carried path is asked for before it is given up on. */
const LONGEST_WAIT_MS = 300_000;

/**
 * Seconds of game time a flight of this plan can reach: an hour of ascent, the
 * longest a transfer can take, and every step of the plan holding as long as a
 * coast may go.
 */
export function flightSpan(input: PredictionInput): number {
  const bodies = input.system?.bodies ?? [];
  const longest = bodies.reduce((most, b) => {
    const parent = bodies.find((p) => p.name === b.parent);
    if (!b.orbit || !parent) return most;
    const period = orbitPeriod(b.orbit.sma, b.orbit.mu ?? parent.mu);
    return input.plan.steps.some((s) => s.inputs.to === b.name)
      ? Math.max(most, period)
      : most;
  }, 0);
  const timed = input.plan.steps.reduce((sum, step) => {
    const hold = timedHold(step);
    if (hold && "duration" in hold) return sum + hold.duration;
    if (hold) return Math.max(sum, hold.ut - (input.system?.ut ?? 0));
    const at = step.kind === "burn" ? amount(step, "at", "s") : undefined;
    return at === undefined ? sum : Math.max(sum, at);
  }, 0);
  return 3_600 + longest + timed + (input.plan.steps.length + 1) * HOLD_SPAN;
}

/**
 * A body's states from the provider, asked again while it is still working
 * them out, at a spacing that doubles from one ask to the next, until
 * {@link LONGEST_WAIT_MS} has passed by the clock or `signal` is aborted.
 * Throws {@link PathRefused} with its words.
 */
async function statesOf(
  source: PathSource,
  ask: BodyAsk,
  listed: ListedBody,
  signal?: AbortSignal,
): Promise<readonly BodyPlace[]> {
  const started = Date.now();
  for (
    let gap = ASK_AGAIN_MS;
    ;
    gap = Math.min(2 * gap, MOST_BETWEEN_ASKS_MS)
  ) {
    if (signal?.aborted) throw new PathRefused(NOT_WANTED);
    const answer = await source.bodies(ask, listed);
    if (answer.kind === "states") return answer.states;
    if (!answer.stillWorking || Date.now() - started >= LONGEST_WAIT_MS)
      throw new PathRefused(answer.refusal);
    await new Promise((resolve) => setTimeout(resolve, gap));
  }
}

const NOT_WANTED = "The places were no longer wanted.";

/** Where the provider puts each body by name, by its accurate answer and by its analytic one. */
export type BodyPlaces = Pick<PredictionEphemeris, "bodies" | "analyticBodies">;

/**
 * Asks the provider where every body of `system` will be from the system's
 * start, at the spacing a flight of `span` seconds is given, out to `reach`
 * seconds, which is `span` unless more is asked for the flights after this
 * one. Throws {@link PathRefused} with the provider's words.
 */
export async function loadBodyPlaces(
  system: NonNullable<PredictionInput["system"]>,
  source: PathSource,
  span: number,
  reach: number = span,
): Promise<BodyPlaces> {
  const indexed = system.bodies.filter((b) => b.index !== undefined);
  const places = (answer: BodyAsk["answer"]) =>
    Promise.all(
      indexed.flatMap((b) => {
        const parent = indexed.find((p) => p.name === b.parent);
        if (!b.orbit || parent?.index === undefined || b.index === undefined)
          return [];
        const period = orbitPeriod(b.orbit.sma, b.orbit.mu ?? parent.mu);
        const count = Math.min(
          MOST_POINTS,
          Math.max(16, Math.ceil((span / period) * POINTS_PER_ORBIT) + 1),
        );
        /* The grid keeps its spacing out to the reach, so a body at its most points over the span is placed as far as every other. */
        const length = Math.max(
          count,
          Math.ceil(((count - 1) * reach) / span - 1e-9) + 1,
        );
        const uts = Array.from(
          { length },
          (_, i) => system.ut + (span * i) / (count - 1),
        );
        const ask: BodyAsk = {
          bodyIndex: b.index,
          centreBodyIndex: parent.index,
          uts,
          answer,
        };
        const listed = { orbit: b.orbit, parentMu: b.orbit.mu ?? parent.mu };
        return [
          statesOf(source, ask, listed).then(
            (states) => [b.name, states] as const,
          ),
        ];
      }),
    );
  const [placed, analyticPlaced] = await Promise.all([
    places("accurate"),
    places("analytic"),
  ]);
  return {
    bodies: Object.fromEntries(placed),
    analyticBodies: Object.fromEntries(analyticPlaced),
  };
}

/**
 * Asks the provider where every body and every other craft of the input will
 * be over the flight, or over `span` seconds when that is given for a flight
 * with no plan to size it by. With `bodies`, the places of the bodies are
 * taken from there and only the craft are asked. Throws {@link PathRefused}
 * with the provider's words.
 */
export async function loadEphemeris(
  input: PredictionInput,
  source: PathSource,
  span: number = flightSpan(input),
  bodies?: (
    system: NonNullable<PredictionInput["system"]>,
  ) => Promise<BodyPlaces>,
): Promise<PredictionEphemeris> {
  const system = input.system;
  if (!system)
    throw new PathRefused(
      "The game has not said where the bodies are, so nothing can say where the craft goes.",
    );
  const placed = await (bodies
    ? bodies(system)
    : loadBodyPlaces(system, source, span));
  const vessels = await loadVesselPaths(
    system,
    source,
    input.vessels ?? [],
    span,
  );
  return { ...placed, vessels };
}

/**
 * Asks the provider where each of `vessels` will be over `span` seconds from
 * the system's start, by the name each is listed under. A craft whose body the
 * system does not list, whose orbit cannot be solved, or whose path the
 * provider refuses or does not give has no entry, so the rest are still placed
 * and a reader of that craft finds no place for it.
 */
export async function loadVesselPaths(
  system: NonNullable<PredictionInput["system"]>,
  source: PathSource,
  vessels: NonNullable<PredictionInput["vessels"]>,
  span: number,
): Promise<NonNullable<PredictionEphemeris["vessels"]>> {
  const placed = await Promise.all(
    vessels.map(async (vessel) => {
      try {
        return await vesselPath(system, source, vessel, span);
      } catch {
        return undefined;
      }
    }),
  );
  return Object.fromEntries(placed.flatMap((v) => (v ? [v] : [])));
}

/* One craft's path from the provider by its name, `undefined` where its body is not listed or the provider gives no path. Throws where its orbit cannot be solved. */
async function vesselPath(
  system: NonNullable<PredictionInput["system"]>,
  source: PathSource,
  vessel: NonNullable<PredictionInput["vessels"]>[number],
  span: number,
) {
  const about = system.bodies.find((b) => b.name === vessel.about);
  if (about?.index === undefined) return undefined;
  const at = stateOn(elementsOf(vessel.orbit, about.mu), vessel.orbit.epoch);
  const ask: CoastAsk = {
    bodyIndex: about.index,
    mu: about.mu,
    ut: vessel.orbit.epoch,
    toUt: Math.max(system.ut + span, vessel.orbit.epoch + 1),
    pos: at.pos,
    vel: at.vel,
    maxPoints: MOST_POINTS,
  };
  const [answer] = (await source.paths([ask])) ?? [];
  if (!answer || answer.kind === "refused") return undefined;
  return [vessel.name, answer.states] as const;
}

/**
 * How the provider turns each named body at each of the game times asked, one
 * batched ask for each body. A body the provider does not turn, refuses, or
 * that the system does not list with an orbit has no entry, so a caller finds
 * no orientation for it. Once `signal` is aborted no body is asked again, and
 * a body not yet answered has no entry.
 */
export async function loadOrientations(
  system: NonNullable<PredictionInput["system"]>,
  source: PathSource,
  wanted: Readonly<Record<string, readonly number[]>>,
  signal?: AbortSignal,
): Promise<NonNullable<PredictionEphemeris["orientations"]>> {
  const answers = await Promise.all(
    Object.entries(wanted).map(async ([name, uts]) => {
      const body = system.bodies.find((b) => b.name === name);
      const parent = system.bodies.find((b) => b.name === body?.parent);
      if (
        uts.length === 0 ||
        !body?.orbit ||
        !parent ||
        body.index === undefined ||
        parent.index === undefined
      )
        return undefined;
      try {
        const states = await statesOf(
          source,
          {
            bodyIndex: body.index,
            centreBodyIndex: parent.index,
            uts,
            answer: "accurate",
          },
          {
            orbit: body.orbit,
            parentMu: body.orbit.mu ?? parent.mu,
            ...(body.rotationPeriod
              ? {
                  turning: {
                    period: body.rotationPeriod,
                    initialRotation: body.initialRotation ?? 0,
                  },
                }
              : {}),
          },
          signal,
        );
        const samples = states.map((s) => ({
          ut: s.ut,
          q: s.orientation ?? null,
        }));
        return samples.some((s) => s.q !== null)
          ? ([name, samples] as const)
          : undefined;
      } catch (e) {
        if (e instanceof PathRefused) return undefined;
        throw e;
      }
    }),
  );
  return Object.fromEntries(answers.flatMap((a) => (a ? [a] : [])));
}

/**
 * A flying craft's orbit as the game reports it: the semi-major axis in
 * metres, the inclination, longitude of the ascending node and argument of
 * periapsis in degrees, the mean anomaly in radians at `epoch`, a UT, and the
 * gravitational parameter of the body it is about, in m³/s².
 */
export interface FlightOrbit {
  sma: number;
  ecc: number;
  inc: number;
  lan: number;
  argPe: number;
  meanAnomalyAtEpoch: number;
  epoch: number;
  mu: number;
}

/**
 * Where a craft on `orbit` is at the orbit's own epoch, and how fast it moves,
 * relative to the centre of the body it is about, on the game's own
 * non-rotating axes. Metres and m/s. The seed a propagation provider is asked
 * to carry the craft on from.
 */
export function stateAtEpoch(orbit: FlightOrbit): { pos: Vec3; vel: Vec3 } {
  return stateOn(
    {
      sma: orbit.sma,
      ecc: orbit.ecc,
      inc: orbit.inc * DEG,
      lan: orbit.lan * DEG,
      argPe: orbit.argPe * DEG,
      meanAnomalyAtEpoch: orbit.meanAnomalyAtEpoch,
      epoch: orbit.epoch,
      mu: orbit.mu,
    },
    orbit.epoch,
  );
}

/**
 * Where a craft on `orbit` is at the orbit's own epoch, and how fast it moves,
 * relative to the centre of `body`, the body it is about, on the axes a run
 * starting at `ut` flies on: +Z along the body's pole and +X through its
 * prime meridian at `ut`. Metres and m/s. The epoch comes back with it, for
 * {@link carryStart} to carry the craft from there to `ut`.
 */
export function flightState(
  orbit: FlightOrbit,
  body: SystemBody,
  ut: number,
): { position: Vec3; velocity: Vec3; epoch: number } {
  const s = stateAtEpoch(orbit);
  /* The body's prime meridian lies this far east of the game's reference direction at `ut`. */
  const turn = body.rotationPeriod
    ? ((body.initialRotation ?? 0) + (360 * ut) / body.rotationPeriod) * DEG
    : 0;
  const c = Math.cos(-turn);
  const sn = Math.sin(-turn);
  const spin = (v: Vec3): Vec3 => [
    v[0] * c - v[1] * sn,
    v[0] * sn + v[1] * c,
    v[2],
  ];
  return { position: spin(s.pos), velocity: spin(s.vel), epoch: orbit.epoch };
}

/**
 * The input with its flying craft carried by the provider from the epoch its
 * start holds at to the run's start, or the input as it is when the start
 * already holds there. Throws {@link PathRefused} with the provider's words.
 */
export async function carryStart(
  input: PredictionInput,
  source: PathSource,
): Promise<PredictionInput> {
  const start = input.start;
  if (start?.epoch === undefined) return input;
  const { epoch, ...held } = start;
  const system = SolarSystem.of(input);
  const about = input.system?.bodies.find((b) => b.name === input.body.name);
  if (!system || about?.index === undefined)
    throw new PathRefused(
      "The game has not said where the bodies are, so nothing can say where the craft goes.",
    );
  if (epoch >= system.ut) return { ...input, start: held };
  const seed = system.toGame({ pos: start.position, vel: start.velocity });
  const ask: CoastAsk = {
    bodyIndex: about.index,
    mu: about.mu,
    ut: epoch,
    toUt: system.ut,
    pos: seed.pos,
    vel: seed.vel,
    maxPoints: CARRY_POINTS,
  };
  /* A provider that integrates the path says it is still working on it at first, and is asked again as it is for a body. */
  const answered = async () => {
    const started = Date.now();
    for (
      let gap = ASK_AGAIN_MS;
      ;
      gap = Math.min(2 * gap, MOST_BETWEEN_ASKS_MS)
    ) {
      const [answer] = (await source.paths([ask])) ?? [];
      if (!answer) throw new PathRefused("No path was given for the craft.");
      if (answer.kind !== "refused") return answer;
      if (!answer.stillWorking || Date.now() - started >= LONGEST_WAIT_MS)
        throw new PathRefused(answer.refusal);
      await new Promise((resolve) => setTimeout(resolve, gap));
    }
  };
  const answer = await answered();
  const last = answer.states.at(-1);
  if (!last || last.ut < system.ut - CARRY_REACH)
    throw new PathRefused(
      `${orbitsBySentence()}'s path ends before the run's start.`,
    );
  const now = system.fromGame({ pos: last.pos, vel: last.vel });
  return { ...input, start: { ...held, position: now.pos, velocity: now.vel } };
}
