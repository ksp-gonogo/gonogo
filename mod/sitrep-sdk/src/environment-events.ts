import { useSyncExternalStore } from "react";
import {
  type LiveRun,
  liveRunForReading,
  onLiveRunChange,
} from "./spine/live-run";
import { type Value, value } from "./unit-system/value";

/**
 * Something around the vessel that a prediction model places at a known game
 * time, such as a solar storm leaving its star or reaching the body it is
 * aimed at. Useful for showing the operator when it happens, from the same
 * prediction that gives every other modelled figure. Read with
 * {@link useEnvironmentEvents}.
 *
 * @category Reckoners
 */
export interface EnvironmentEvent {
  /** The id the model gave the event, unique within that model. */
  readonly id: string;
  /** The model's own word for what kind of event it is, such as `"storm-arrives"`. */
  readonly kind: string;
  /** The game time of the event, which is before now for one that has happened. */
  readonly atUt: Value<"ut">;
}

/**
 * The environment events in `run`, in the order they happen. Empty when the run
 * has none or could not be flown.
 */
export function environmentEventsOf(
  run: LiveRun | undefined,
): readonly EnvironmentEvent[] {
  if (!run || run.notKnown !== undefined) return [];
  return (run.events ?? []).flatMap((event): EnvironmentEvent[] =>
    event.kind === "environment" && event.environment
      ? [
          {
            id: event.environment.id,
            kind: event.environment.kind,
            atUt: value("ut", event.ut),
          },
        ]
      : [],
  );
}

const NONE: readonly EnvironmentEvent[] = [];

let cached: {
  run: LiveRun | undefined;
  events: readonly EnvironmentEvent[];
} = { run: undefined, events: NONE };

function snapshot(): readonly EnvironmentEvent[] {
  const run = liveRunForReading();
  if (cached.run !== run) {
    const events = environmentEventsOf(run);
    cached = { run, events: events.length === 0 ? NONE : events };
  }
  return cached.events;
}

/**
 * The events around the active vessel that the prediction's models place in
 * time, empty until a prediction has been flown. Useful for showing the
 * operator when a storm that has left its star reaches the vessel.
 *
 * @category Reckoners
 */
export function useEnvironmentEvents(): readonly EnvironmentEvent[] {
  return useSyncExternalStore(onLiveRunChange, snapshot, () => NONE);
}
