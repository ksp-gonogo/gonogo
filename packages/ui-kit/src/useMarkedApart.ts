import { useEffect, useState } from "react";

/** How long a model's figure and the observation must read the same, without a break, before the mark comes off. */
const AGREEMENT_MS = 5_000;

/**
 * Whether a model's figure is drawn apart from the observation: from the moment
 * the two stand apart until they have read the same for five seconds without a
 * break. Takes what {@link standsApart} says now, or `undefined` where there is
 * no model, which ends it at once. Useful for keeping a mark still while a
 * figure moves back and forth across a rounding boundary. Used by
 * {@link Countdown}, {@link ModelledAlongside}, {@link Unit}, {@link Meter},
 * {@link Dial} and {@link Tape}.
 *
 * A caller that is handed another vessel's or body's reading in place of the
 * last one, with no render between them that has no model, takes a `key` for
 * the vessel or body, so the mark starts afresh.
 */
export function useMarkedApart(apart: boolean | undefined): boolean {
  const [marked, setMarked] = useState(apart === true);
  /* Set while rendering, so the frame drawn never carries a mark that has ended. */
  const settled = apart === undefined ? false : apart || marked;
  if (settled !== marked) setMarked(settled);
  const agreeing = settled && apart === false;
  useEffect(() => {
    if (!agreeing) return;
    const timer = setTimeout(() => setMarked(false), AGREEMENT_MS);
    return () => clearTimeout(timer);
  }, [agreeing]);
  return settled;
}
