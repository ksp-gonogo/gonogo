import type { PlanStep } from "@ksp-gonogo/prediction";
import {
  type BiomeMap,
  decodeBiomeMap,
  type PublishedBiomeMap,
} from "@ksp-gonogo/prediction";
import type { BiomeCoverage, PredictionModel } from "@ksp-gonogo/sitrep-sdk";
import { wrapTopicPayload } from "@ksp-gonogo/sitrep-sdk";
import {
  getBiomeKnowledge,
  onBiomeKnowledgeChange,
} from "@ksp-gonogo/sitrep-sdk/registry";

/** The namespace each body's biome map is published under. */
export const BIOME_TOPIC_PREFIX = "bodies.biomes.";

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
        /* Claimed before the watch starts: a map already held answers at once, and the run asks again from onChange. */
        releases.set(body, () => {});
        /* The map is the game's own whether or not the craft's link is current, so the flag is not read. */
        const release = watch(biomeTopic(body), (payload) => {
          const segments = Array.isArray(payload)
            ? (payload as Uint8Array[])
            : undefined;
          heard.set(body, decodeBiomeMap(segments));
          onChange();
        });
        releases.set(body, release);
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

/** The coverages of one body from every active definition, as the cells any of them knows. */
function merged(coverages: readonly BiomeCoverage[]): BiomeCoverage | null {
  const first = coverages[0];
  if (!first) return null;
  const same = coverages.filter(
    (c) => c.width === first.width && c.height === first.height,
  );
  if (same.length === 1) return first;
  const cells = new Uint8Array(first.cells.length);
  for (const c of same)
    for (let i = 0; i < cells.length; i++) if (c.cells[i] !== 0) cells[i] = 1;
  return { width: first.width, height: first.height, cells };
}

/**
 * Watches what the registered definitions of biome knowledge say of the bodies
 * a run needs. With no definition whose Domain is present, `known` is
 * `undefined` and the biome is known everywhere. With one, it names for each
 * body the cells known, `null` where the definition has not said yet.
 * `onChange` is called when a Topic they read, or the registered definitions,
 * change, so the run can be flown again.
 */
export function watchBiomeKnowledge(
  watch: Parameters<typeof watchBiomes>[0],
  onChange: () => void,
) {
  const heard = new Map<string, unknown>();
  const watches = new Map<string, () => void>();
  const follow = (topic: string, available: boolean) => {
    if (watches.has(topic)) return;
    /* Claimed before the watch starts: a payload already held answers at once, and the run asks again from onChange. */
    watches.set(topic, () => {});
    const release = watch(topic, (payload) => {
      heard.set(
        topic,
        available && payload != null
          ? wrapTopicPayload(topic as never, payload as never)
          : payload,
      );
      onChange();
    });
    watches.set(topic, release);
  };
  const active = () =>
    getBiomeKnowledge().filter(
      (d) => !d.requires || heard.get(`${d.requires}.available`) === true,
    );
  const stopRegistry = onBiomeKnowledgeChange(onChange);
  return {
    /** Starts reading what is needed for these bodies. */
    want(bodies: readonly string[]): void {
      for (const def of getBiomeKnowledge()) {
        if (def.requires) follow(`${def.requires}.available`, true);
      }
      for (const def of active())
        for (const body of bodies)
          for (const topic of def.topicsFor(body)) follow(topic, false);
    },
    /** `undefined` where the biome is known everywhere, else the cells known of each body. */
    known(
      bodies: readonly string[],
    ): Record<string, BiomeCoverage | null> | undefined {
      const defs = active();
      if (defs.length === 0) return undefined;
      const out: Record<string, BiomeCoverage | null> = {};
      for (const body of bodies) {
        const found = defs.flatMap((def) => {
          const payloads = Object.fromEntries(
            def.topicsFor(body).map((t) => [t, heard.get(t)]),
          );
          const known = def.known(body, payloads);
          return known ? [known] : [];
        });
        out[body] = merged(found);
      }
      return out;
    },
    stop(): void {
      stopRegistry();
      for (const release of watches.values()) release();
      watches.clear();
    },
  };
}

/** What names the coverage a run was given, for the key that decides whether it is flown again. */
export function knownKey(
  known: Record<string, BiomeCoverage | null> | undefined,
): unknown {
  if (known === undefined) return null;
  return Object.entries(known).map(([body, c]) => {
    if (c === null) return [body, null];
    let ones = 0;
    let hash = 0;
    for (let i = 0; i < c.cells.length; i++)
      if (c.cells[i] !== 0) {
        ones++;
        hash = (hash * 31 + i) | 0;
      }
    return [body, c.width, c.height, ones, hash];
  });
}
