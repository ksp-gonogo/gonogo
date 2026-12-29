import type { BurnStateAt } from "@ksp-gonogo/core";
import {
  type PathSource,
  ProviderRefused,
  Unanswered,
} from "@ksp-gonogo/prediction";
import {
  DROP_TOLERANCE,
  NOISE_TOLERANCE,
  type OrbitShape,
  sameOrbit,
} from "../shared/orbitDrift";
import { type SearchRules, useHeldSearch } from "../shared/useHeldSearch";
import { askBurnPath, type BurnPathSeed, pathEnd } from "./burnPath";

/** The least real time between two asks for the same orbit, since under time warp game seconds pass far faster than a provider answers. */
const LEAST_MS_BETWEEN_ASKS = 5000;

/** How soon to ask again when the provider says it is still working. */
const RETRY_MS = 1000;

/**
 * Where the path a burn is projected from stands: not needed, waiting on the
 * provider, refused in its own words, or answered.
 */
export type HeldBurnPath =
  | { kind: "idle" }
  | { kind: "waiting" }
  | { kind: "refused"; refusal: string; stillWorking: boolean }
  | { kind: "ready"; at: BurnStateAt };

type Answer = Exclude<HeldBurnPath, { kind: "idle" } | { kind: "waiting" }>;

/** What a path is asked about: the craft's orbit and place now, and the burn it has to reach. */
interface Wanted {
  seed: BurnPathSeed;
  burnUt: number | null;
}

const periodOf = (s: BurnPathSeed) =>
  2 * Math.PI * Math.sqrt(s.sma ** 3 / s.mu);

const shapeOf = (s: BurnPathSeed): OrbitShape => ({
  sma: s.sma,
  ecc: s.ecc,
  inc: (s.inclination * Math.PI) / 180,
  lan: (s.lan * Math.PI) / 180,
  argPe: (s.argPe * Math.PI) / 180,
});

const samePath = (a: Wanted, b: Wanted, tolerance: number): boolean =>
  a.seed.orbitedIndex === b.seed.orbitedIndex &&
  a.seed.mu === b.seed.mu &&
  sameOrbit(shapeOf(a.seed), shapeOf(b.seed), tolerance);

/** Whether a path asked from `asked` still reaches a period ahead of `now` and past its burn. */
function covers(asked: Wanted, answer: Answer, now: Wanted): boolean {
  if (answer.kind !== "ready") return false;
  const { seed } = asked;
  const until = pathEnd(seed.ut, periodOf(seed), asked.burnUt ?? seed.ut);
  const needed = Math.max(now.burnUt ?? 0, now.seed.ut + periodOf(now.seed));
  return seed.ut <= now.seed.ut + 1 && until >= needed;
}

async function askPath(
  { seed, burnUt }: Wanted,
  source: PathSource,
): Promise<Answer> {
  try {
    const until = pathEnd(seed.ut, periodOf(seed), burnUt ?? seed.ut);
    const { at } = await askBurnPath(source, seed, until);
    return { kind: "ready", at };
  } catch (error) {
    if (error instanceof ProviderRefused)
      return {
        kind: "refused",
        refusal: error.refusal,
        stillWorking: error.stillWorking,
      };
    if (error instanceof Unanswered)
      return { kind: "refused", refusal: error.message, stillWorking: false };
    return {
      kind: "refused",
      refusal:
        error instanceof Error
          ? `The request did not reach the game: ${error.message}`
          : "The request did not reach the game.",
      stillWorking: false,
    };
  }
}

const RULES: SearchRules<Wanted, Answer> = {
  holdStillMs: 0,
  same: (held, now) => samePath(held, now, DROP_TOLERANCE),
  usable: covers,
  askAgainIn: ({ input, result, tookMs }, now) => {
    if (result.kind === "refused" && result.stillWorking) return RETRY_MS;
    if (!covers(input, result, now)) return LEAST_MS_BETWEEN_ASKS;
    return samePath(input, now, NOISE_TOLERANCE)
      ? null
      : Math.max(LEAST_MS_BETWEEN_ASKS, tookMs);
  },
  run: askPath,
};

/**
 * The craft's path from now over at least a period, asked of the propagation
 * provider and held while the orbit stays close to the one asked about. It is
 * asked again behind the held answer when the orbit has moved at all, and when
 * the answer no longer reaches a period ahead or the burn is moved past its
 * end; an orbit that has changed drops the answer at once. The burn state at
 * any instant the answer covers is read from it with no further ask, so a burn
 * dragged along the orbit stays live. `seed` is the craft's orbit and place
 * now, or `null` when no burn needs the path; with no source the path stays
 * waiting.
 */
export function useBurnPath(
  seed: BurnPathSeed | null,
  burnUt: number | null,
  source: PathSource | undefined,
): HeldBurnPath {
  const held = useHeldSearch(
    seed && periodOf(seed) > 0 ? { seed, burnUt } : null,
    source,
    RULES,
  );
  if (!seed) return { kind: "idle" };
  return held ? held.result : { kind: "waiting" };
}
