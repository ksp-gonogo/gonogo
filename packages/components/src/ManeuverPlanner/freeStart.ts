import type { ManeuverSequence } from "@ksp-gonogo/core";
import { value } from "@ksp-gonogo/sitrep-sdk";

/**
 * A Hohmann to altitude whose first burn is moved to `heldUt`, the start a
 * near-circular orbit was first planned at, carried on by whole periods once
 * it has passed `nowUt`. Both burns move together, so the transfer keeps its
 * shape. Returns the sequence unchanged when it has no burns or the period is
 * not a positive number.
 *
 * On an orbit too nearly circular for its apsis to be located, every point is
 * at the same radius to within the noise, so the start is free: the Δv is the
 * same wherever it is placed, and only the instant moves. Following the apsis
 * there moves the burn by tens of seconds with each sample, which is noise.
 */
export function holdFreeStart(
  sequence: ManeuverSequence,
  heldUt: number,
  nowUt: number,
  period: number,
): ManeuverSequence {
  const first = sequence.burns[0];
  if (!first || !(period > 0)) return sequence;
  const behind = nowUt - heldUt;
  const start =
    behind > 0 ? heldUt + Math.ceil(behind / period) * period : heldUt;
  const shift = value("s", start - first.ut.valueOf());
  return {
    ...sequence,
    burns: sequence.burns.map((burn) => ({ ...burn, ut: burn.ut.plus(shift) })),
  };
}
