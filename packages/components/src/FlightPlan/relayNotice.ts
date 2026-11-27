import type { PlanningContacts } from "@ksp-gonogo/core";

/**
 * What Planning says of the other craft a predicted flight's signal passes
 * through, among what its models leave out: each is taken to keep its charge
 * for the whole flight. `undefined` where no other craft carries the signal
 * anywhere in the flight.
 */
export function relayNotice(
  contacts: PlanningContacts | undefined,
): { id: string; label: string } | undefined {
  return contacts?.relays.some((r) => r.spans.some((s) => s.inContact))
    ? {
        id: "comms.relays-keep-charge",
        label: "Other craft are assumed to keep their charge",
      }
    : undefined;
}
