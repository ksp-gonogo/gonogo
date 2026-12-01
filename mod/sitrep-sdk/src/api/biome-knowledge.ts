import type { UplinkClientIdentity } from "./types";

/**
 * Which cells of a body's surface the operator knows the biome of, as a grid of
 * equal cells in longitude and latitude. Row 0 is the northernmost, and column
 * 0 begins at longitude -180 degrees, so the cell at `column` and `row` covers
 * longitudes from `-180 + column * 360 / width` and latitudes down from
 * `90 - row * 180 / height`. A nonzero entry of `cells` means the biome is
 * known in that cell. Useful for letting a mod that earns the operator's
 * knowledge of the biomes, such as a scanning mod, say where that knowledge
 * reaches. Used by {@link BiomeKnowledgeDefinition}.
 *
 * @category Prediction
 */
export interface BiomeCoverage {
  /** Cells around the body, in longitude. */
  width: number;
  /** Cells from pole to pole, in latitude. */
  height: number;
  /** One byte for each cell, `width * height` of them, row by row from the north. Nonzero is known. */
  cells: Uint8Array;
}

/**
 * What an Uplink says of where the operator knows the biomes of a body. `topicsFor`
 * names the Topics the answer is read from, `known` turns their newest payloads
 * into a {@link BiomeCoverage}, and the planning run asks for the biome of a step
 * only where the coverage holds. While a definition's Domain is present, a body
 * it gives no coverage for has no known biome anywhere. With no definition whose
 * Domain is present, the biome of every body is known everywhere, as it is in a
 * game where nothing is earned. Useful for a prediction that records by biome to
 * claim only what the operator could know. Registered with
 * {@link registerBiomeKnowledge}.
 *
 * `known` must return directly, not through a promise, and returns `undefined`
 * while the payloads it needs have not arrived.
 *
 * @category Prediction
 */
export interface BiomeKnowledgeDefinition {
  /** Stable id, unique across every Uplink. */
  id: string;
  /** A Domain id: the definition counts only while that Domain's `<domain>.available` Topic says true. */
  requires?: string;
  /** The Topics to read for the body named `body`. */
  topicsFor: (body: string) => readonly string[];
  /** The coverage of `body` from the newest payload of each Topic `topicsFor` named, or `undefined` while it is not known. */
  known: (
    body: string,
    payloads: Readonly<Record<string, unknown>>,
  ) => BiomeCoverage | undefined;
  /** The Uplink that registered the definition: the handle {@link defineUplinkClient} returned. */
  owner?: UplinkClientIdentity;
}

const BIOME_KNOWLEDGE_KEY = "__GONOGO_BIOME_KNOWLEDGE__" as const;

interface BiomeKnowledgeState {
  entries: Map<string, BiomeKnowledgeDefinition>;
  listeners: Set<() => void>;
}

/* One global slot, so two copies of this package still share one registry. */
function state(): BiomeKnowledgeState {
  const slot = globalThis as typeof globalThis & {
    [BIOME_KNOWLEDGE_KEY]?: BiomeKnowledgeState;
  };
  slot[BIOME_KNOWLEDGE_KEY] ??= { entries: new Map(), listeners: new Set() };
  return slot[BIOME_KNOWLEDGE_KEY];
}

function changed(): void {
  for (const cb of state().listeners) cb();
}

/**
 * Says where the operator knows the biomes of a body, so a prediction that
 * records by biome claims only that. Useful for a mod that scans bodies and
 * reveals their biomes a stretch at a time. Used by Uplinks whose mod earns the
 * operator's knowledge of the biomes, such as a scanning mod.
 *
 * An id already registered throws, unless the same definition is registering
 * again, which is ignored.
 *
 * @category Prediction
 */
export function registerBiomeKnowledge(def: BiomeKnowledgeDefinition): void {
  const entries = state().entries;
  const had = entries.get(def.id);
  if (had === def) return;
  if (had) throw new Error(`Biome knowledge "${def.id}" is already registered`);
  entries.set(def.id, def);
  changed();
}

/**
 * Removes every registered definition of biome knowledge, so a test starts with none.
 *
 * @category Prediction
 */
export function clearBiomeKnowledge(): void {
  state().entries.clear();
  changed();
}

/**
 * Every definition of biome knowledge registered so far, in the order
 * registered. Useful for a test that checks an Uplink registered the read of
 * which biomes of a body the operator has surveyed. Used by the planning source
 * that offers biome targets in the Flight Plan.
 *
 * @category Prediction
 */
export function getBiomeKnowledge(): readonly BiomeKnowledgeDefinition[] {
  return [...state().entries.values()];
}

/** Calls `cb` whenever a definition is registered or they are cleared, and returns the function that stops it. */
export function onBiomeKnowledgeChange(cb: () => void): () => void {
  const listeners = state().listeners;
  listeners.add(cb);
  return () => {
    listeners.delete(cb);
  };
}
