import { logger } from "@ksp-gonogo/logger";
import {
  joinedSummary,
  type LayerSummary,
  type ModeLayer,
  modeFrames,
  modeRuns,
  recordedModeFrames,
  setModeLayer,
  stampedSummary,
  useTelemetryClientOptional,
} from "@ksp-gonogo/sitrep-client";
import {
  getModeSource,
  type ModeSourceOutput,
  Staleness,
} from "@ksp-gonogo/sitrep-sdk";
import {
  sendModeCommand,
  setScreenModeRange,
  useModeState,
  useScreenMode,
} from "@ksp-gonogo/sitrep-sdk/spine";
import { useEffect, useRef } from "react";

/** The part of the peer host the mode host sends through. */
interface LayerRelay {
  setModeLayer(layer: ModeLayer | null): void;
}

/**
 * Runs the source of the mode the dashboard is in, on the main screen. What
 * the source publishes becomes this screen's mode layer, is sent to every
 * station through `relay`, and its range is told to the mod, which holds the
 * timeline. Mount it once, inside the telemetry provider. In live mode, or in
 * a mode with no source registered, it holds nothing.
 *
 * A mode this screen entered by itself is run here too, for this screen only:
 * its layer is sent to no station and its range is held on this screen. With
 * `ownOnly`, as on a station, that is the only mode it runs.
 */

/* The summary of a layer made of `parts` in order, where every part with frames has one. */
function layerSummary(
  parts: readonly [readonly string[], LayerSummary | undefined][],
): LayerSummary | undefined {
  let joined: LayerSummary | undefined;
  for (const [frames, summary] of parts) {
    if (frames.length === 0) continue;
    if (!summary) return undefined;
    joined = joined ? joinedSummary(joined, summary) : summary;
  }
  return joined;
}
export function ModeHost({
  relay,
  ownOnly = false,
}: {
  relay?: LayerRelay;
  ownOnly?: boolean;
}) {
  const client = useTelemetryClientOptional();
  const state = useModeState();
  const own = useScreenMode() === state && state !== undefined;
  const mode = state?.mode;
  const entry = state ? Number(state.entry) : undefined;
  const modelled = state?.modelled === true;
  // Read by the effect as they stand when it starts the source.
  const inputsNow = useRef(state?.inputs ?? []);
  inputsNow.current = state?.inputs ?? [];
  const inputsKey = JSON.stringify(inputsNow.current);
  /*
   * The relay is read where it is used, and a relay that takes another's
   * place is given the layer the mode has now. The source keeps running
   * through the change: starting it again would have a prediction fly every
   * run again.
   */
  const relayNow = useRef(relay);
  const layerNow = useRef<ModeLayer | undefined>(undefined);
  const ownNow = useRef(own);
  ownNow.current = own;
  useEffect(() => {
    relayNow.current = relay;
    if (layerNow.current && !ownNow.current)
      relay?.setModeLayer(layerNow.current);
  }, [relay]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: `inputsKey` changes when what the inputs say changes, which is when the source must start again
  useEffect(() => {
    if (!client || !mode || entry === undefined || mode === "live") return;
    if (ownOnly && !own) return;
    const relayed = own ? undefined : relayNow;
    const source = getModeSource(mode);
    if (!source) return;
    const inputs = Object.fromEntries(
      inputsNow.current.map((i) => [i.key, i.value]),
    );

    /* What the source last published, so that publishing again with the same samples and more runs sends on only what changed. */
    let last:
      | {
          samples: ModeSourceOutput["samples"];
          recorded: ModeSourceOutput["frames"];
          frames: string[];
          summary: LayerSummary | undefined;
          revision: number;
          range: string;
        }
      | undefined;
    const publish = (output: ModeSourceOutput): string | undefined => {
      let frames = last?.frames;
      let summary = last?.summary;
      let revision = last?.revision ?? 0;
      if (
        !last ||
        last.samples !== output.samples ||
        last.recorded !== output.frames
      ) {
        const built = modeFrames(mode, output.samples);
        if ("refused" in built) {
          logger.warn(`[modes] ${mode} source refused: ${built.refused}`);
          return built.refused;
        }
        const recorded = output.frames ?? [];
        frames = [...recordedModeFrames(mode, recorded), ...built.frames];
        summary = layerSummary([
          [recorded, stampedSummary(mode, recorded)],
          [built.frames, built.summary],
        ]);
        revision += 1;
      }
      const runs = modeRuns(output.runs);
      const layer: ModeLayer = {
        mode,
        entry,
        modelled,
        frames: frames ?? [],
        revision,
        ...(summary ? { summary } : {}),
        ...(runs.length > 0 ? { runs } : {}),
        ...(output.forming ? { forming: output.forming } : {}),
        ...(output.bands && output.bands.length > 0
          ? { bands: output.bands }
          : {}),
        ...(output.subsolar && output.subsolar.length > 0
          ? { subsolar: output.subsolar }
          : {}),
        ...(output.steps && output.steps.length > 0
          ? { steps: output.steps }
          : {}),
      };
      setModeLayer(layer);
      layerNow.current = layer;
      relayed?.current?.setModeLayer(layer);
      const range = {
        mode,
        startUt: output.startUt,
        endUt: output.endUt,
        launchUt: output.launchUt ?? null,
        marks: output.marks ?? [],
        rates: [...(output.rates ?? [])],
        noTimeline: output.noTimeline ?? "",
      };
      const said = JSON.stringify(range);
      // The range is told when it changes, not with every batch of runs: to the mod, or to this screen for a mode it is in by itself.
      if (said !== last?.range) {
        if (own) setScreenModeRange(range);
        else sendModeCommand(client, "mode.timeline.setRange", range);
      }
      last = {
        samples: output.samples,
        recorded: output.frames,
        frames: frames ?? [],
        summary,
        revision,
        range: said,
      };
      return undefined;
    };

    const stop = source.start({
      inputs,
      watch: (topic, onValue) =>
        client.subscribeFrames(topic, (payload, meta) =>
          onValue(
            payload,
            meta?.validAt,
            (meta?.staleness ?? Staleness.Fresh) === Staleness.Fresh,
          ),
        ),
      publish,
    });
    return () => {
      stop();
      setModeLayer(undefined);
      layerNow.current = undefined;
      relayed?.current?.setModeLayer(null);
    };
  }, [client, mode, entry, modelled, inputsKey, own, ownOnly]);

  return null;
}
