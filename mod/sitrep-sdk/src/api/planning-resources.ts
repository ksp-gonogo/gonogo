import { useSyncExternalStore } from "react";

/**
 * The amount of each resource the prediction's models change, at one moment
 * of the predicted flight: units on the craft and units it can hold, by the
 * game's name for the resource. Part of {@link PlanningResources}.
 *
 * @category Prediction
 */
export interface PlanningResourceSample {
  /** The moment, as game time in seconds. */
  ut: number;
  /** Units on the craft and units it can hold, by resource name, with `low` and `high` the least and most the amount takes across the flights at the two ends of a figure that could not be read, when there are such flights. */
  amounts: Readonly<
    Record<
      string,
      { current: number; max: number; low?: number; high?: number }
    >
  >;
}

/**
 * A moment of a predicted flight the Timeline marks. For one a model's
 * condition makes, `condition` names the condition by the id its model gave it,
 * so a section reads what a mark is about from the fields and never from the
 * words of `label`. Part of {@link PlanningResources}.
 *
 * @category Prediction
 */
export interface PlanningResourceMark {
  /** The moment, as game time in seconds. */
  ut: number;
  /** The mark as the Timeline writes it. */
  label: string;
  /** The id of the model condition the mark is about, absent for a mark no condition makes. */
  condition?: string;
  /** True for the mark of what follows a condition, such as the crew lost after a supply runs out, rather than the condition itself. */
  consequence?: boolean;
  /** True when the moment is projected past the end of the predicted flight from the last rates, rather than flown. */
  projected?: boolean;
  /** The latest game time in seconds the mark can arrive, where `ut` is the earliest because a step of the game's clock is not known. Absent when the moment is one figure, or when the flight ends before the latest bound arrives. */
  latestUt?: number;
  /** True when only one of the two flights at the ends of an unread figure reaches the mark, so it may never happen. Absent when every flight reaches it. */
  possible?: boolean;
  /** When the Timeline cannot print every label, a mark with a higher `priority` is labelled first. Absent counts as 0. */
  priority?: number;
  /** `"caution"` for a condition the plan runs into, `"no-go"` for a failure such as a step that could not be carried out; absent for an ordinary mark. The Timeline colours the mark by it. */
  tone?: "caution" | "no-go";
}

/**
 * The resources a predicted flight changes, through the flight and on along
 * the orbit it ends in: the series behind the figures planning mode's tiles
 * show, in time order. Returned by {@link usePlanningResources}.
 *
 * @category Prediction
 */
export interface PlanningResources {
  /** One entry a second through the flight, then ten seconds apart on the coast. */
  samples: readonly PlanningResourceSample[];
  /** The moments the Timeline marks, such as "Out of power" where a model's condition begins. */
  marks: readonly PlanningResourceMark[];
  /** The game time the Timeline counts as T+0, when the flight has a launch. */
  launchUt?: number;
  /** The game time the plan ends, which is when its last step is reached: the samples after it are the craft carrying on as the plan left it. Absent where the plan has no steps or the flight never reaches the last of them. */
  planEndUt?: number;
}

const KEY = "__GONOGO_PLANNING_RESOURCES__" as const;

interface Slot {
  value: PlanningResources | undefined;
  listeners: Set<() => void>;
}

/* One global slot, so two copies of this package still share one store. */
function slot(): Slot {
  const g = globalThis as typeof globalThis & { [KEY]?: Slot };
  g[KEY] ??= { value: undefined, listeners: new Set() };
  return g[KEY];
}

/**
 * Sets the resources of the predicted run the planning tiles read, or clears
 * them with `undefined`. Useful for a test that gives a Planning tile the
 * supplies the operator's plan predicts, with no planning source mounted. Called
 * by the planning source that builds the Flight Plan's prediction.
 *
 * @category Prediction
 */
export function setPlanningResources(
  next: PlanningResources | undefined,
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
 * The resources the predicted flight of the craft in the vehicle editor
 * changes, as a series, or `undefined` while there is no predicted flight or
 * no model changes a resource. Useful for drawing what a craft's power or
 * supplies do through the planned flight. Used by sections of planning mode's
 * pane, such as a supplies graph.
 *
 * @category Prediction
 */
export function usePlanningResources(): PlanningResources | undefined {
  return useSyncExternalStore(
    subscribe,
    () => slot().value,
    () => undefined,
  );
}
