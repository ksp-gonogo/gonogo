import { getModes, modeOnSeat } from "@ksp-gonogo/core";
import {
  buildModeLayer,
  getModeLayer,
  onModeLayerChange,
  withModeRuns,
} from "@ksp-gonogo/sitrep-client";
import {
  heldFrames,
  isKeptAtHomeTopicFor,
  isWorldTopicFor,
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
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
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

/*
 * What the link to the craft is doing now is a fact of the live game that a
 * prediction does not model, so planning leaves it on the live stream where a
 * run holds no value of it. Under planning's whole-craft answer it would
 * otherwise read as not known, and a widget that waits on the first report
 * would show the awaiting notice beside a link that is up.
 */
const LIVE_LINK = "comms.link";

/**
 * Lays the dashboard's mode over the live stream for everything below it: a
 * Topic the mode answers is read from the mode's own store, at this screen's
 * place on the mode's timeline, and every other Topic from the live game.
 * Mount it once per screen, inside the telemetry provider and around the
 * tiles. In live mode, and on a seat the mode opts out of, it changes nothing.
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
    modeOnSeat(
      getModes().find((m) => m.id === mode),
      seat,
    ) &&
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
              ? {
                  isWorld: (topic: string) => isWorldTopicFor(store, topic),
                  isKeptAtHome: (topic: string) =>
                    (shown.mode === "planning" && topic === LIVE_LINK) ||
                    isKeptAtHomeTopicFor(store, topic),
                  held: heldFrames(client),
                }
              : undefined,
          )
        : undefined,
    [shown?.mode, shown?.entry, frames, client, store],
  );
  /*
   * A store built in place of another while the mode stays on starts at the
   * moment the one before it stood at, so tiles do not show the start of the
   * timeline for a frame before the cursor moves it.
   */
  const before = useRef<TelemetryOverlay | undefined>(undefined);
  if (built && before.current && before.current !== built) {
    if (before.current.mode === built.mode) {
      built.store.clock.scrubTo(before.current.store.clock.viewUt());
      built.store.beginFrame();
    }
  }
  before.current = built;
  const runs = shown?.runs;
  /* The paths still forming change what a map draws and nothing a store holds, so they are laid on the overlay without building it again. */
  const forming = shown?.forming;
  /*
   * Handing a store its runs starts a frame, which updates every tile reading
   * it, so it waits for the render to be committed. The overlay a reader sees
   * is made there with the runs and the forming paths together, so a batch of
   * both reaches readers as one change. Until then a store just built is shown
   * as it is, and one already shown keeps the runs it had.
   */
  const [applied, setApplied] = useState<TelemetryOverlay>();
  useLayoutEffect(() => {
    setApplied(built ? { ...withModeRuns(built, runs), forming } : undefined);
  }, [built, runs, forming]);
  const overlay = built && applied?.store === built.store ? applied : built;
  return (
    <TelemetryOverlayProvider overlay={overlay}>
      {overlay ? <ModeCursor overlay={overlay} /> : null}
      {children}
    </TelemetryOverlayProvider>
  );
}
