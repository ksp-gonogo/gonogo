import { PathSpacing } from "../__generated__/contract";
import { PerfBudget } from "../perf/PerfBudget";
import type { CelestialFacts } from "./celestial-facts";
import type { OrbitElements } from "./kepler";
import { mag } from "./kepler-reckoning";
import { canPropagatePatch, type PropagablePatch } from "./orbit-patches";
import type { PatchArcLookup, PatchChainPatch } from "./patch-chain";
import type { CoastAnswer, CoastAsk, PathState } from "./path-source";
import { seedAtEpoch } from "./state-at-epoch";

/** Patch chains asked of the provider per second: one ask for the whole chain each time it changes, at most once a second. */
export const PATCH_CHAIN_ASKS = new PerfBudget({
  name: "Patch chain provider path asks/sec",
  threshold: 5,
  windowMs: 1000,
  unit: "asks",
});

const DEG = Math.PI / 180;

/** A patch's elements as the solver takes them, or null where it carries no gravitational parameter or period to move by. */
function elementsOfPatch(patch: PropagablePatch): OrbitElements | null {
  const sma = mag(patch.sma);
  const period = patch.period == null ? undefined : mag(patch.period);
  const mu =
    patch.mu != null
      ? mag(patch.mu)
      : period !== undefined && period > 0
        ? (4 * Math.PI * Math.PI * Math.abs(sma) ** 3) / (period * period)
        : undefined;
  if (mu === undefined || !(mu > 0)) return null;
  return {
    sma,
    ecc: mag(patch.ecc),
    inc: mag(patch.inc) * DEG,
    lan: mag(patch.lan) * DEG,
    argPe: mag(patch.argPe) * DEG,
    meanAnomalyAtEpoch: mag(patch.meanAnomalyAtEpoch),
    epoch: mag(patch.epoch),
    mu,
  };
}

/** The asks for a whole chain, and which patch each answer belongs to. */
export interface PatchChainAsks {
  /** The chain's content, so the same chain is not asked again. */
  key: string;
  asks: CoastAsk[];
  /** The patch index of each ask, in order. */
  patchIndex: number[];
}

/**
 * One ask per patch that has not ended by `ut`: the craft at the patch's own
 * epoch, carried by the provider's analytic answer across the patch's whole
 * window, its points spread evenly along the patch. The whole window, so the
 * chain is asked once rather than every time the current patch's start moves.
 */
export function patchChainAsks(
  patches: readonly PatchChainPatch[],
  facts: CelestialFacts,
  ut: number,
  steps: number,
): PatchChainAsks {
  const asks: CoastAsk[] = [];
  const patchIndex: number[] = [];
  patches.forEach((patch, i) => {
    if (!canPropagatePatch(patch)) return;
    const end = mag(patch.endUt);
    if (end < ut) return;
    const bodyIndex = facts.indexByName[patch.referenceBody];
    const elements = elementsOfPatch(patch);
    const seed = elements === null ? null : seedAtEpoch(elements);
    if (bodyIndex === undefined || elements === null || seed === null) return;
    const from = Math.max(mag(patch.startUt), seed.ut);
    if (!(end > from)) return;
    asks.push({
      bodyIndex,
      mu: elements.mu,
      ut: seed.ut,
      toUt: end,
      fromUt: from > seed.ut ? from : undefined,
      pos: seed.pos,
      vel: seed.vel,
      maxPoints: steps + 1,
      analytic: true,
      spacing: PathSpacing.EvenAnomaly,
    });
    patchIndex.push(i);
  });
  const key = JSON.stringify(
    asks.map((a, n) => [
      patchIndex[n],
      a.ut,
      a.toUt,
      a.pos,
      a.vel,
      a.bodyIndex,
    ]),
  );
  return { key, asks, patchIndex };
}

/** The answered states of each patch, by its index in the chain. */
export type AnsweredPatches = ReadonlyMap<number, readonly PathState[]>;

/** The provider's answers to a chain's asks, by patch; a refused patch has none. */
export function answeredPatches(
  asked: PatchChainAsks,
  answers: readonly (CoastAnswer | undefined)[] | undefined,
): AnsweredPatches {
  const byPatch = new Map<number, readonly PathState[]>();
  asked.patchIndex.forEach((patch, n) => {
    const answer = answers?.[n];
    if (answer === undefined || answer.kind === "refused") return;
    if (answer.states.length >= 2) byPatch.set(patch, answer.states);
  });
  return byPatch;
}

/**
 * A {@link PatchArcLookup} over answered states: each patch's states from the
 * last at or before `notBeforeUt` on, so the current patch's arc meets the
 * craft. A patch with no answer has no arc.
 */
export function lookupAnswered(
  patches: readonly PatchChainPatch[],
  answered: AnsweredPatches,
): PatchArcLookup {
  return (patch, _steps, notBeforeUt) => {
    const states = answered.get(patches.indexOf(patch));
    if (states === undefined) return [];
    let first = 0;
    if (notBeforeUt !== undefined) {
      while (first + 1 < states.length && states[first + 1].ut <= notBeforeUt)
        first++;
    }
    const kept = states.slice(first);
    if (kept.length < 2) return [];
    return kept.map((s) => ({
      ut: s.ut,
      state: { x: s.pos[0], y: s.pos[1], z: s.pos[2] },
    }));
  };
}
