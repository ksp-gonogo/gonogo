import type { TargetListEntry } from "../__generated__/contract";
import { Situation, TargetKnowledge } from "../__generated__/contract";
import { systemPosesAt } from "../spine/body-pose";
import type { CelestialFacts } from "../spine/celestial-facts";
import type { CommsPeerOrbit } from "../spine/comms-path-geometry";
import type { OrbitElements, Vec3Tuple } from "../spine/kepler";
import { buildElements, magnitude, trySolve } from "../spine/kepler-reckoning";
import { systemInstantOf } from "../spine/reference-frame";
import { value } from "../unit-system/value";

/**
 * The range from the active vessel to a vessel it only knows of, at an instant
 * after it last heard or sighted it. Useful for showing the operator a modelled
 * range to a vessel that is no longer measured. Produced by {@link knownCraftOrbits}.
 *
 * `target.available` gives such a vessel no range, because a range is something
 * the active vessel measures and it cannot measure this one. What it does hold is
 * the orbit that vessel was on when it was last heard or seen, and its own orbit,
 * so where both are at a later instant follows from the two conics and the bodies
 * they are round. That is a model, and the reading says so.
 *
 * The other vessel is assumed to have coasted since. Nothing on the wire can say
 * otherwise: a burn it made after the news left is exactly what the active vessel
 * does not know yet.
 */
export interface KnownCraftOrbit {
  /** Position in `entries`, which is how the model's claim names the row. */
  readonly index: number;
  readonly bodyIndex: number;
  readonly elements: OrbitElements;
}

const ON_THE_SURFACE: ReadonlySet<Situation> = new Set([
  Situation.Landed,
  Situation.Splashed,
  Situation.PreLaunch,
]);

/**
 * Every entry whose place can be carried forward: known only by word or by sight,
 * off the surface, with an orbit that stays above the surface of a body the
 * catalogue gives a gravitational parameter for. Useful for finding which targets a modelled range can be shown for. Used by
 * the SDK's built-in target range reckoner. An entry the vessel sees as it is
 * keeps its measured range.
 */
export function knownCraftOrbits(
  entries: readonly TargetListEntry[],
  facts: CelestialFacts,
): KnownCraftOrbit[] {
  const known: KnownCraftOrbit[] = [];
  entries.forEach((entry, index) => {
    if (entry?.source == null || entry.source === TargetKnowledge.InRange) {
      return;
    }
    /* A craft on the surface is carried round by its body, and the conic the game reports for it is the free fall it is not in. */
    if (entry.situation != null && ON_THE_SURFACE.has(entry.situation)) return;
    const orbit = entry.orbit;
    const bodyIndex = entry.orbitBodyIndex;
    if (orbit == null || bodyIndex == null) return;
    const body = facts.bodies.find((b) => b.index === bodyIndex);
    const mu = body?.gravParameter;
    if (mu == null || !(mu > 0)) return;
    if (
      orbit.sma == null ||
      orbit.ecc == null ||
      orbit.inc == null ||
      orbit.meanAnomalyAtEpoch == null ||
      orbit.epoch == null
    ) {
      return;
    }
    const elements = buildElements({
      sma: orbit.sma,
      ecc: orbit.ecc,
      inc: orbit.inc,
      lan: orbit.lan,
      argPe: orbit.argPe,
      meanAnomalyAtEpoch: orbit.meanAnomalyAtEpoch,
      epoch: orbit.epoch,
      mu: value("m³/s²", mu),
    });
    const defined = [
      elements.sma,
      elements.ecc,
      elements.inc,
      elements.meanAnomalyAtEpoch,
      elements.epoch,
    ].every((n) => Number.isFinite(n));
    if (!defined || elements.ecc === 1) return;
    /* An orbit that dips under the surface ends there, and nothing here says when. */
    if (
      body?.radius != null &&
      elements.sma * (1 - elements.ecc) < body.radius
    ) {
      return;
    }
    known.push({ index, bodyIndex, elements });
  });
  return known;
}

/**
 * The distance in metres between the active vessel and one known vessel at `at`,
 * or NaN where either cannot be placed. Useful for showing the operator how far
 * away a vessel they only know of is. Used by the SDK's built-in target range
 * reckoner.
 */
export function knownCraftRangeAt(
  craft: CommsPeerOrbit,
  known: KnownCraftOrbit,
  facts: CelestialFacts,
  at: number,
): number {
  const system = systemInstantOf(facts, systemPosesAt(facts, at, null));
  const here = placed(
    system.positionByIndex.get(craft.referenceBodyIndex),
    buildElements(craft),
    at,
  );
  const there = placed(
    system.positionByIndex.get(known.bodyIndex),
    known.elements,
    at,
  );
  if (here === null || there === null) return Number.NaN;
  return magnitude([
    here[0] - there[0],
    here[1] - there[1],
    here[2] - there[2],
  ]);
}

function placed(
  centre: Vec3Tuple | undefined,
  elements: OrbitElements,
  at: number,
): Vec3Tuple | null {
  if (centre === undefined) return null;
  const state = trySolve(elements, at);
  return state === null
    ? null
    : [
        centre[0] + state.position[0],
        centre[1] + state.position[1],
        centre[2] + state.position[2],
      ];
}
