/* From the shared symbol registry, so a payload field can never have the name and two copies of this module agree on it. */
export const HELD_BY_SILENCE = Symbol.for("gonogo.reading.heldBySilence");

/** Marks `reading` as one `heldBySilence` answers true for, and returns it. */
export function markHeldBySilence<Held extends object>(reading: Held): Held {
  Object.defineProperty(reading, HELD_BY_SILENCE, {
    value: true,
    enumerable: true,
  });
  return reading;
}
