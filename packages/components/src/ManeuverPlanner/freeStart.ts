import type { ManeuverSequence } from "@ksp-gonogo/core";
import { value } from "@ksp-gonogo/sitrep-sdk";

/**
 * A Hohmann to altitude whose first burn is moved to `heldUt`, the start a
 * near-circular orbit was first planned at, carried by whole periods to the
 * first such instant at or after `nowUt`. Both burns move together, so the transfer keeps its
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
  /* The first such instant at or after now, whichever side of now the kept one lies: a load can put now long before it. */
  const start = heldUt + Math.ceil((nowUt - heldUt) / period) * period;
  const shift = value("s", start - first.ut.valueOf());
  return {
    ...sequence,
    burns: sequence.burns.map((burn) => ({ ...burn, ut: burn.ut.plus(shift) })),
  };
}
