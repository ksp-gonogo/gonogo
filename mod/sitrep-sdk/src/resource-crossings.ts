import { useSyncExternalStore } from "react";
import {
  type LiveRun,
  liveRunForReading,
  onLiveRunChange,
} from "./spine/live-run";
import { type Value, value } from "./unit-system/value";

/**
 * The moment a resource aboard the vessel first holds none of what it can
 * carry, or all of it, along the prediction of the flight. Useful for showing
 * the operator when a supply runs out or a battery is full, from the same
 * prediction that gives every other modelled figure. Read with
 * {@link useResourceCrossings}.
 *
 * @category Reckoners
 */
export interface ResourceCrossing {
  /** The resource's name as `vessel.resources` carries it. */
  readonly resource: string;
  /** `"empty"` when the resource first holds none, `"full"` when it first holds all the vessel can carry. */
  readonly boundary: "empty" | "full";
  /** The game time of the crossing. */
  readonly atUt: Value<"ut">;
}

/**
 * The first empty or full crossing of each resource in `run`, in the order
 * they happen. A resource the run never empties or fills is absent, and so is
 * every resource when the run has none or could not be flown.
 */
export function resourceCrossingsOf(
  run: LiveRun | undefined,
): readonly ResourceCrossing[] {
  if (!run || run.notKnown !== undefined) return [];
  const first = new Map<string, ResourceCrossing>();
  for (const event of run.events ?? []) {
    if (event.resource === undefined || first.has(event.resource)) continue;
    if (event.kind !== "resource-empty" && event.kind !== "resource-full")
      continue;
    first.set(event.resource, {
      resource: event.resource,
      boundary: event.kind === "resource-empty" ? "empty" : "full",
      atUt: value("ut", event.ut),
    });
  }
  return [...first.values()];
}

const NONE: readonly ResourceCrossing[] = [];

let cached: {
  run: LiveRun | undefined;
  crossings: readonly ResourceCrossing[];
} = { run: undefined, crossings: NONE };

function snapshot(): readonly ResourceCrossing[] {
  const run = liveRunForReading();
  if (cached.run !== run) {
    const crossings = resourceCrossingsOf(run);
    cached = { run, crossings: crossings.length === 0 ? NONE : crossings };
  }
  return cached.crossings;
}

/**
 * When each resource aboard the active vessel first runs out or fills, along
 * the prediction of the flight, empty until a prediction has been flown.
 * Useful for showing the operator the time to empty of a supply, which
 * accounts for the shadow and sunlight ahead of the vessel as the prediction
 * does.
 *
 * @category Reckoners
 */
export function useResourceCrossings(): readonly ResourceCrossing[] {
  return useSyncExternalStore(onLiveRunChange, snapshot, () => NONE);
}
