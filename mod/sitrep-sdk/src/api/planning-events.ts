import { useSyncExternalStore } from "react";
import type { PilotEvent } from "./pilots";

/**
 * Something a pilot did during the predicted flight, with the game time it did
 * it at. Returned by {@link usePlanningPilotEvents}.
 *
 * @category Prediction
 */
export interface PlanningPilotEvent extends PilotEvent {
  /** The moment, as game time in seconds. */
  ut: number;
}

const KEY = "__GONOGO_PLANNING_PILOT_EVENTS__" as const;

interface Slot {
  value: readonly PlanningPilotEvent[] | undefined;
  listeners: Set<() => void>;
}

/* One global slot, so two copies of this package still share one store. */
function slot(): Slot {
  const g = globalThis as typeof globalThis & { [KEY]?: Slot };
  g[KEY] ??= { value: undefined, listeners: new Set() };
  return g[KEY];
}

/**
 * Sets the pilot events of the predicted run the planning tiles read, or
 * clears them with `undefined`. Called by the planning source.
 */
export function setPlanningPilotEvents(
  next: readonly PlanningPilotEvent[] | undefined,
): void {
  const s = slot();
  s.value = next;
  for (const cb of s.listeners) cb();
}

const subscribe = (cb: () => void) => {
  const { listeners } = slot();
  listeners.add(cb);
  return () => {
    listeners.delete(cb);
  };
};

/**
 * What the pilots of the predicted flight of the craft in the vehicle editor
 * did, in time order, or `undefined` while there is no predicted flight.
 * Useful for showing what a craft's own computers are doing at the moment the
 * Timeline stands at, read from `useViewUt`. Used by sections of planning
 * mode's pane.
 *
 * @category Prediction
 */
export function usePlanningPilotEvents():
  | readonly PlanningPilotEvent[]
  | undefined {
  return useSyncExternalStore(
    subscribe,
    () => slot().value,
    () => undefined,
  );
}
