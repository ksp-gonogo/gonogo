import { logger } from "@ksp-gonogo/logger";
import {
  type ModeLayer,
  modeFrames,
  modeRuns,
  recordedModeFrames,
  setModeLayer,
  useTelemetryClientOptional,
} from "@ksp-gonogo/sitrep-client";
import {
  getModeSource,
  type ModeSourceOutput,
  Staleness,
} from "@ksp-gonogo/sitrep-sdk";
import { sendModeCommand, useModeState } from "@ksp-gonogo/sitrep-sdk/spine";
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
 */
export function ModeHost({ relay }: { relay?: LayerRelay }) {
  const client = useTelemetryClientOptional();
  const state = useModeState();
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
  useEffect(() => {
    relayNow.current = relay;
    if (layerNow.current) relay?.setModeLayer(layerNow.current);
  }, [relay]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: `inputsKey` changes when what the inputs say changes, which is when the source must start again
  useEffect(() => {
    if (!client || !mode || entry === undefined || mode === "live") return;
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
          revision: number;
          range: string;
        }
      | undefined;
    const publish = (output: ModeSourceOutput): string | undefined => {
      let frames = last?.frames;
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
        frames = [
          ...recordedModeFrames(mode, output.frames ?? []),
          ...built.frames,
        ];
        revision += 1;
      }
      const runs = modeRuns(output.runs);
      const layer: ModeLayer = {
        mode,
        entry,
        modelled,
        frames: frames ?? [],
        revision,
        ...(runs.length > 0 ? { runs } : {}),
      };
      setModeLayer(layer);
      layerNow.current = layer;
      relayNow.current?.setModeLayer(layer);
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
      // The mod is told the range when it changes, not with every batch of runs.
      if (said !== last?.range) {
        sendModeCommand(client, "mode.timeline.setRange", range);
      }
      last = {
        samples: output.samples,
        recorded: output.frames,
        frames: frames ?? [],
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
      relayNow.current?.setModeLayer(null);
    };
  }, [client, mode, entry, modelled, inputsKey]);

  return null;
}
