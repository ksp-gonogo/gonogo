import type { SolarSystem } from "./conic";
import { stateOnCoast } from "./suppliedCoast";
import type { SuppliedCoast } from "./types";

/** Seconds the moment of a change is found to. */
const PRECISION = 0.01;

/**
 * The last moment before the craft passes between sunlight and its body's
 * shadow, along the coast the propagation provider gave, from `from` up to
 * `to`: `undefined` when the craft stays as lit or as shadowed as it is at
 * `from`. Taken from the provider's own points and the reading between them,
 * with no propagation of the prediction's own, so a recharge that begins at
 * sunrise is stepped to exactly there.
 */
export function lastMomentBeforeLightChanges(
  system: SolarSystem,
  body: string,
  coast: SuppliedCoast,
  from: number,
  to: number,
): number | undefined {
  const shadowedAt = (t: number): boolean | undefined => {
    const state = stateOnCoast(coast, t);
    return state && system.star(body, state.pos, t)?.shadowed;
  };
  const start = shadowedAt(from);
  if (start === undefined || !system.body(body)?.parent) return undefined;
  const times = [
    ...coast.states.map((s) => s.t).filter((t) => t > from && t < to),
    to,
  ];
  let before = from;
  for (const t of times) {
    const now = shadowedAt(t);
    if (now === undefined) return undefined;
    if (now !== start) {
      let lo = before;
      let hi = t;
      while (hi - lo > PRECISION) {
        const mid = (lo + hi) / 2;
        if (shadowedAt(mid) === start) lo = mid;
        else hi = mid;
      }
      return lo;
    }
    before = t;
  }
  return undefined;
}
