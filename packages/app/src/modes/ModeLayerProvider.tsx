import {
  buildModeLayer,
  getModeLayer,
  onModeLayerChange,
  withModeRuns,
} from "@ksp-gonogo/sitrep-client";
import {
  type TelemetryOverlay,
  TelemetryOverlayProvider,
  useModeState,
  useModeTimeline,
  useSeat,
  useTelemetryClientOptional,
  useTelemetryStoreOptional,
} from "@ksp-gonogo/sitrep-sdk/spine";
import {
  type ReactNode,
  useEffect,
  useMemo,
  useSyncExternalStore,
} from "react";

/*
 * A mode's store has no stream driving it, so nothing starts its frames: each
 * move of this screen's place on the timeline moves the store's clock there
 * and starts the one frame that shows it. The timeline hook re-renders every
 * animation frame while playing, so a playing timeline moves the store too.
 */
function ModeCursor({ overlay }: { overlay: TelemetryOverlay }) {
  const at = useModeTimeline()?.at;
  useEffect(() => {
    if (at === undefined) return;
    overlay.store.clock.scrubTo(at);
    overlay.store.beginFrame();
  }, [overlay, at]);
  return null;
}

/**
 * Lays the dashboard's mode over the live stream for everything below it: a
 * Topic the mode answers is read from the mode's own store, at this screen's
 * place on the mode's timeline, and every other Topic from the live game.
 * Mount it once per screen, inside the telemetry provider and around the
 * tiles. In live mode, and at the pilot seat, it changes nothing.
 */
export function ModeLayerProvider({ children }: { children: ReactNode }) {
  const layer = useSyncExternalStore(onModeLayerChange, getModeLayer);
  const state = useModeState();
  const seat = useSeat();
  const mode = state?.mode;
  const entry = state ? Number(state.entry) : undefined;
  // gonogo:reads none
  const client = useTelemetryClientOptional();
  // gonogo:reads none
  const store = useTelemetryStoreOptional();
  const shown =
    layer &&
    seat === "mission-control" &&
    layer.mode === mode &&
    layer.entry === entry
      ? layer
      : undefined;
  /*
   * The store is built when the layer's frames change, and kept while only
   * its runs do: a prediction sends its runs in batches, and each batch must
   * leave every tile showing what it showed. A layer that counts its frames'
   * changes says so by number; one that does not is told apart by the frames
   * it holds.
   */
  const frames = shown?.revision ?? shown?.frames;
  // biome-ignore lint/correctness/useExhaustiveDependencies: built again when the frames change, which `frames` stands for; a change of runs alone must not build it again
  const built = useMemo(
    () =>
      shown
        ? buildModeLayer(
            { ...shown, runs: undefined },
            client && store
              ? { isWorld: store.isWorldTopic, held: client.heldFrames() }
              : undefined,
          )
        : undefined,
    [shown?.mode, shown?.entry, frames, client, store],
  );
  const runs = shown?.runs;
  const overlay = useMemo(
    () => (built ? withModeRuns(built, runs) : undefined),
    [built, runs],
  );
  return (
    <TelemetryOverlayProvider overlay={overlay}>
      {overlay ? <ModeCursor overlay={overlay} /> : null}
      {children}
    </TelemetryOverlayProvider>
  );
}
