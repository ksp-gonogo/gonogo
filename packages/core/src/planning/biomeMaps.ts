import type { PlanStep } from "@ksp-gonogo/prediction";
import {
  type BiomeMap,
  decodeBiomeMap,
  type PublishedBiomeMap,
} from "@ksp-gonogo/prediction";
import type { PredictionModel } from "@ksp-gonogo/sitrep-sdk";

/** The namespace each body's biome map is published under. */
const BIOME_TOPIC_PREFIX = "bodies.biomes.";

const KEPT_AS_IS = /^[A-Za-z0-9_-]$/;

/**
 * The topic carrying the biome map of the body the stream names `body`: its
 * UTF-8 bytes, letters, digits, `_` and `-` as they are and every other byte as
 * `%XX`, as the mod writes it.
 */
export function biomeTopic(body: string): string {
  let key = "";
  for (const byte of new TextEncoder().encode(body)) {
    const char = String.fromCharCode(byte);
    key += KEPT_AS_IS.test(char)
      ? char
      : `%${byte.toString(16).toUpperCase().padStart(2, "0")}`;
  }
  return BIOME_TOPIC_PREFIX + key;
}

/** Whether any model names a store by the biome, so a run is worth giving the maps. */
export function modelsNameBiomes(models: readonly PredictionModel[]): boolean {
  return models.some((m) =>
    (m.processes ?? []).some((p) =>
      [...Object.keys(p.inputs), ...Object.keys(p.outputs)].some((k) =>
        k.includes("{biome}"),
      ),
    ),
  );
}

/**
 * The bodies a plan flies about: the launch body, and every body a step names
 * in any of its text inputs, such as a transfer's target or an orbit's body,
 * out of the bodies the game has.
 */
export function bodiesOfPlan(
  steps: readonly PlanStep[] | undefined,
  launchBody: string | undefined,
  known: readonly string[],
): string[] {
  const names = new Set<string>(launchBody ? [launchBody] : []);
  for (const step of steps ?? [])
    for (const input of Object.values(step.inputs ?? {}))
      if (typeof input === "string" && known.includes(input)) names.add(input);
  return [...names].sort();
}

/**
 * Watches the biome maps of the bodies asked for, each once for the whole run
 * of the source: a map never changes while the game runs. `want` names the
 * bodies a run needs and `maps` gives what has arrived, a body the mod said it
 * has no map for as `null`. `onChange` is called when a map arrives so the run
 * can be flown again with it.
 */
export function watchBiomes(
  watch: (
    topic: string,
    onValue: (
      payload: unknown,
      validAt: number | undefined,
      current: boolean,
    ) => void,
  ) => () => void,
  onChange: () => void,
) {
  const releases = new Map<string, () => void>();
  const heard = new Map<string, PublishedBiomeMap | null>();
  return {
    want(bodies: readonly string[]): void {
      for (const body of bodies) {
        if (releases.has(body)) continue;
        releases.set(
          body,
          /* The map is the game's own whether or not the craft's link is current, so the flag is not read. */
          watch(biomeTopic(body), (payload) => {
            const segments = Array.isArray(payload)
              ? (payload as Uint8Array[])
              : undefined;
            heard.set(body, decodeBiomeMap(segments));
            onChange();
          }),
        );
      }
    },
    /** What has arrived for these bodies, by name. */
    maps(bodies: readonly string[]): Record<string, BiomeMap | null> {
      const out: Record<string, BiomeMap | null> = {};
      for (const body of bodies) {
        const map = heard.get(body);
        if (map !== undefined) out[body] = map;
      }
      return out;
    },
    stop(): void {
      for (const release of releases.values()) release();
      releases.clear();
    },
  };
}

/** What names the maps a run was given, for the key that decides whether it is flown again. */
export function mapsKey(maps: Record<string, BiomeMap | null>): unknown {
  return Object.entries(maps).map(([body, map]) => [
    body,
    map === null ? null : (map as PublishedBiomeMap).contentHash,
  ]);
}
