import { useTelemetryStoreOptional } from "@ksp-gonogo/sitrep-client";
import { useCallback, useSyncExternalStore } from "react";

type Store = NonNullable<ReturnType<typeof useTelemetryStoreOptional>>;

/* Counted for the page, so a key is never given to two timelines. */
let count = 0;
const keys = new WeakMap<Store, { epoch: number; key: number }>();

function keyOf(store: Store): number {
  const epoch = store.clock.getEpoch();
  const held = keys.get(store);
  if (held?.epoch === epoch) return held.key;
  count += 1;
  keys.set(store, { epoch, key: count });
  return count;
}

/**
 * A number for the timeline the nearest `TelemetryProvider` is showing, which
 * goes up each time the game starts a new one (a revert, a quickload, another
 * save) and each time the game itself is restarted, or `undefined` with no
 * provider mounted. Useful for a widget that keeps something of the flight,
 * which must be dropped once that flight is not the one shown.
 *
 * The number means something on this page only. To store a timeline or compare
 * it with another screen's, use `useTimelineEpoch`, which a restart of the
 * game starts again from zero.
 */
export function useTimelineKey(): number | undefined {
  const store = useTelemetryStoreOptional();
  const subscribe = useCallback(
    (onChange: () => void) =>
      store ? store.subscribeFrame(onChange) : () => {},
    [store],
  );
  const read = useCallback(() => (store ? keyOf(store) : undefined), [store]);
  return useSyncExternalStore(subscribe, read, read);
}
