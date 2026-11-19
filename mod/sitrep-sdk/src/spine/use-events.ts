import { useCallback, useEffect, useMemo, useSyncExternalStore } from "react";
import { useModeTimeline } from "./mode-view";
import { useTelemetrySourceFor } from "./telemetry-overlay";

/**
 * Something that happened at one moment, in a few plain words, such as a stage
 * firing. Returned by {@link useEvents}.
 *
 * @category Reading telemetry
 */
export interface StreamEvent {
  /** When it happened, in UT seconds. */
  ut: number;
  /** What happened, such as "Stage 1". */
  label: string;
}

const STRUCTURE = "vessel.structure";

/* A sample read straight off the store: a decoded field is a quantity, an undecoded one a bare number. */
function count(v: unknown): number | undefined {
  if (typeof v === "number") return v;
  const m =
    v !== null && typeof v === "object"
      ? (v as { magnitude?: unknown }).magnitude
      : undefined;
  return typeof m === "number" ? m : undefined;
}

/**
 * The moments worth marking in the history the screen holds of the craft, in
 * time order: each stage the craft fired, and each moment the dashboard's mode
 * marks on its timeline. Useful for a widget that draws the craft over time
 * and wants to show where each of those fell, such as a tick across a path.
 * A widget that does not call it is given nothing.
 *
 * It reads the same history the range read does, from the mode's values while
 * a mode answers for the craft and from the live game otherwise. A stage is
 * taken from each change of the stage the craft says it is on, so it needs the
 * craft's structure to have been held over that stretch.
 *
 * @category Reading telemetry
 */
export function useEvents(): readonly StreamEvent[] {
  const { client, store } = useTelemetrySourceFor(STRUCTURE);
  // Held open for as long as the widget asks, since a store holds history only of what something is subscribed to.
  useEffect(() => client?.subscribe(STRUCTURE, () => {}), [client]);
  const marks = useModeTimeline()?.marks;
  const subscribe = useCallback(
    (cb: () => void) => (store ? store.subscribeFrame(cb) : () => {}),
    [store],
  );
  const held = useSyncExternalStore(subscribe, () =>
    store
      ? (store.sampleRange(STRUCTURE, -Infinity, Infinity)?.length ?? 0)
      : 0,
  );
  // biome-ignore lint/correctness/useExhaustiveDependencies: `held` changes when the store holds another sample, which is when the range must be read again
  return useMemo(() => {
    const events: StreamEvent[] = [...(marks ?? [])];
    const range =
      store?.sampleRange<{ currentStage?: unknown }>(
        STRUCTURE,
        -Infinity,
        Infinity,
      ) ?? [];
    let last: number | undefined;
    for (const point of range) {
      const stage = count(point.payload?.currentStage);
      if (stage === undefined) continue;
      if (last !== undefined && stage !== last) {
        events.push({ ut: point.validAt, label: `Stage ${stage}` });
      }
      last = stage;
    }
    return events.sort((a, b) => a.ut - b.ut);
  }, [store, marks, held]);
}
