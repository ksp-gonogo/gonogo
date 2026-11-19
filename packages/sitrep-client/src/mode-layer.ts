import { enumerateTopicFields, type ModeSample } from "@ksp-gonogo/sitrep-sdk";
import {
  isDashboardTopic,
  type TelemetryOverlay,
} from "@ksp-gonogo/sitrep-sdk/spine";
import { buildFullHistory } from "./full-history-replay";

/**
 * Everything a mode shows on one screen: the mode, whether its values are a
 * model's, and the frames its source supplied, as the mod's own `stream-data` frames with
 * the mode's id in `meta.mode`. The hosting screen makes one from its source's
 * output and sends the same value to every station.
 */
export interface ModeLayer {
  mode: string;
  /** `mode.state`'s `entry` when the frames were supplied, so a layer from an earlier time the mode was on is not shown. */
  entry: number;
  /** True when the values are worked out by a model, false when they were observed in a game at some time. */
  modelled: boolean;
  frames: readonly string[];
}

/**
 * The first field `topic`'s contract gives its payload that `payload` lacks,
 * or `undefined` when it has them all. A field that is present and null counts
 * as given: the contract says which fields may be null, and a null is an
 * answer.
 */
export function missingTopicField(
  topic: string,
  payload: unknown,
): string | undefined {
  if (payload === null || typeof payload !== "object") return "(the payload)";
  const has = payload as Record<string, unknown>;
  const fields = new Set(
    enumerateTopicFields(topic).map((field) => field.path.split(".")[0] ?? ""),
  );
  return [...fields].find((field) => has[field] === undefined);
}

/**
 * A source's samples as the frames a store is filled from, each carrying the
 * mode's id. Returns the reason instead when a sample is for one of the
 * dashboard's own Topics, or lacks a field its Topic's contract gives it.
 */
export function modeFrames(
  mode: string,
  samples: readonly ModeSample[],
): { frames: string[] } | { refused: string } {
  const frames: string[] = [];
  const ordered = [...samples].sort((a, b) => a.validAt - b.validAt);
  for (const [index, sample] of ordered.entries()) {
    if (isDashboardTopic(sample.topic)) {
      return {
        refused: `${sample.topic} is the dashboard's own, which no mode answers`,
      };
    }
    const missing = missingTopicField(sample.topic, sample.payload);
    if (missing !== undefined) {
      return {
        refused: `a ${sample.topic} sample has no ${missing}, which its contract gives it`,
      };
    }
    frames.push(
      JSON.stringify({
        type: "stream-data",
        topic: sample.topic,
        payload: sample.payload,
        meta: {
          source: "mode",
          validAt: sample.validAt,
          seq: index + 1,
          deliveredAt: sample.validAt,
          vantage: "meta",
          active: true,
          staleness: 0,
          timelineEpoch: 0,
          sampleId: index + 1,
          ...(sample.quality === undefined ? {} : { quality: sample.quality }),
          mode,
        },
      }),
    );
  }
  return { frames };
}

/**
 * Frames recorded off the stream as a layer's frames: each stamped with the
 * mode's id, and the dashboard's own Topics left out, since a screen reads
 * those from the live game whatever the mode. Anything that is not a reading
 * or an event is left out too.
 */
export function recordedModeFrames(
  mode: string,
  frames: readonly string[],
): string[] {
  const kept: string[] = [];
  for (const raw of frames) {
    const message = JSON.parse(raw) as {
      type?: string;
      topic?: string;
      meta?: Record<string, unknown>;
    };
    if (message.type !== "stream-data" && message.type !== "event") continue;
    if (!message.topic || isDashboardTopic(message.topic)) continue;
    kept.push(JSON.stringify({ ...message, meta: { ...message.meta, mode } }));
  }
  return kept;
}

/**
 * A layer as the second stream a screen reads the game from, or `undefined`
 * when the layer holds no sample at all. A mode answers for the whole craft
 * or for none of it: with any sample, every Topic about the game is read from
 * the layer and one it has no sample for is not known; with none, the mode
 * has nothing to show and every tile stays on the live game.
 */
export function buildModeLayer(layer: ModeLayer): TelemetryOverlay | undefined {
  if (layer.frames.length === 0) return undefined;
  const topics = [
    ...new Set(
      layer.frames.map(
        (frame) => (JSON.parse(frame) as { topic: string }).topic,
      ),
    ),
  ];
  const built = buildFullHistory(
    { subscribedTopics: topics, frames: [...layer.frames] },
    { id: layer.mode, modelled: layer.modelled },
  );
  return {
    mode: layer.mode as TelemetryOverlay["mode"],
    topics,
    wholeCraft: true,
    client: built.client,
    store: built.store,
  };
}

let current: ModeLayer | undefined;
const listeners = new Set<() => void>();

/** The layer this screen shows, or `undefined` in live mode or before the mode's source has supplied anything. */
export function getModeLayer(): ModeLayer | undefined {
  return current;
}

/** Sets the layer this screen shows. The hosting screen calls it with its source's output, a station with what the host sent. */
export function setModeLayer(layer: ModeLayer | undefined): void {
  if (current === layer) return;
  current = layer;
  for (const l of listeners) l();
}

export function onModeLayerChange(cb: () => void): () => void {
  listeners.add(cb);
  return () => listeners.delete(cb);
}
