import { orbitPeriod } from "./bodyTransfer";
import { elementsOf, stateOn } from "./conic";
import {
  type BodyAsk,
  type CoastAsk,
  type ListedBody,
  PathRefused,
  type PathSource,
} from "./flightPaths";
import { amount } from "./pilot/inputs";
import { timedHold } from "./pilot/wait";
import type { PredictionEphemeris, PredictionInput } from "./types";

/** Seconds a flight can coast on past each of its holds. */
const HOLD_SPAN = 72 * 3_600;
const POINTS_PER_ORBIT = 128;
const MOST_POINTS = 4_096;
/** Milliseconds between two asks of a provider still working on a body, and the longest it is given. */
const ASK_AGAIN_MS = 500;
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
    const period = orbitPeriod(b.orbit.sma, parent.mu);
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

/** A body's states from the provider, asked again while it is still working them out. Throws {@link PathRefused} with its words. */
async function statesOf(source: PathSource, ask: BodyAsk, listed: ListedBody) {
  for (let waited = 0; ; waited += ASK_AGAIN_MS) {
    const answer = await source.bodies(ask, listed);
    if (answer.kind === "states") return answer.states;
    if (!answer.stillWorking || waited >= LONGEST_WAIT_MS)
      throw new PathRefused(answer.refusal);
    await new Promise((resolve) => setTimeout(resolve, ASK_AGAIN_MS));
  }
}

/**
 * Asks the provider where every body and every other craft of the input will
 * be over the flight. Throws {@link PathRefused} with the provider's words.
 */
export async function loadEphemeris(
  input: PredictionInput,
  source: PathSource,
): Promise<PredictionEphemeris> {
  const system = input.system;
  if (!system)
    throw new PathRefused(
      "The game has not said where the bodies are, so nothing can say where the craft goes.",
    );
  const span = flightSpan(input);
  const indexed = system.bodies.filter((b) => b.index !== undefined);
  const places = (answer: BodyAsk["answer"]) =>
    Promise.all(
      indexed.flatMap((b) => {
        const parent = indexed.find((p) => p.name === b.parent);
        if (!b.orbit || parent?.index === undefined || b.index === undefined)
          return [];
        const period = orbitPeriod(b.orbit.sma, parent.mu);
        const count = Math.min(
          MOST_POINTS,
          Math.max(16, Math.ceil((span / period) * POINTS_PER_ORBIT) + 1),
        );
        const uts = Array.from(
          { length: count },
          (_, i) => system.ut + (span * i) / (count - 1),
        );
        const ask: BodyAsk = {
          bodyIndex: b.index,
          centreBodyIndex: parent.index,
          uts,
          answer,
        };
        const listed = { orbit: b.orbit, parentMu: parent.mu };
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
  const vessels = await Promise.all(
    (input.vessels ?? []).map(async (vessel) => {
      const about = system.bodies.find((b) => b.name === vessel.about);
      if (about?.index === undefined) return undefined;
      const at = stateOn(
        elementsOf(vessel.orbit, about.mu),
        vessel.orbit.epoch,
      );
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
      if (!answer)
        throw new PathRefused(`No path was given for ${vessel.name}.`);
      if (answer.kind === "refused") throw new PathRefused(answer.refusal);
      return [vessel.name, answer.states] as const;
    }),
  );
  return {
    bodies: Object.fromEntries(placed),
    analyticBodies: Object.fromEntries(analyticPlaced),
    vessels: Object.fromEntries(vessels.flatMap((v) => (v ? [v] : []))),
  };
}
