import { type Value, value } from "@ksp-gonogo/sitrep-sdk";
import {
  useTelemetryOverlayRouting,
  useTelemetryStoreOptional,
} from "@ksp-gonogo/sitrep-sdk/spine";
import { useCallback, useMemo, useSyncExternalStore } from "react";

const NO_FRAMES = () => {};

/**
 * The view time of the store's current frame, the one every `useTelemetry`
 * read on screen was taken at, or `undefined` with no provider mounted and
 * before the first sample. Useful for a figure worked out from readings and
 * the time together: it changes in the same draw as the readings do, where
 * `useViewUt` hears the clock directly and asks for a draw of its own. Used by
 * the Landing Status model and `useOrbitSolve`.
 */
export function useFrameViewUt(): Value<"ut"> | undefined {
  // gonogo:reads none
  const live = useTelemetryStoreOptional();
  const store = useTelemetryOverlayRouting()?.store ?? live;
  const subscribe = useCallback(
    (onFrame: () => void) => store?.subscribeFrame(onFrame) ?? NO_FRAMES,
    [store],
  );
  const read = useCallback(() => {
    const ut = store?.currentFrame().viewUt;
    return ut !== undefined && Number.isFinite(ut) ? ut : undefined;
  }, [store]);
  const ut = useSyncExternalStore(subscribe, read);
  return useMemo(() => (ut === undefined ? undefined : value("ut", ut)), [ut]);
}
