/**
 * A label a recorded flight carries, such as "Simulation". Stored on the
 * mission's {@link MissionMeta.tags} and shown beside the flight's name.
 *
 * @category Flight recording
 */
export interface FlightTag {
  /** Identifies the tag, unique among the sources that can give it. */
  id: string;
  /** The tag's text, as the Flights manager prints it. */
  label: string;
}

/**
 * What decides that a flight is tagged: a Topic the recorder reads while a
 * flight is on, and a test of that Topic's payload. Passed to
 * {@link registerFlightTagSource}.
 *
 * @category Flight recording
 */
export interface FlightTagSource {
  /** The tag this source gives a flight it applies to. */
  tag: FlightTag;
  /** The Topic the recorder reads. Nothing is read, and no flight tagged, while it has no value. */
  topic: string;
  /** True when the payload says the flight in hand carries the tag. */
  applies: (payload: unknown) => boolean;
}

const SOURCES_KEY = "__GONOGO_FLIGHT_TAG_SOURCES__" as const;

type Holder = {
  sources: Map<string, FlightTagSource>;
  listeners: Set<() => void>;
  snapshot: readonly FlightTagSource[];
};

function holder(): Holder {
  const g = globalThis as typeof globalThis & { [SOURCES_KEY]?: Holder };
  g[SOURCES_KEY] ??= { sources: new Map(), listeners: new Set(), snapshot: [] };
  return g[SOURCES_KEY];
}

/**
 * Registers a reason for the recorder to tag the flights it keeps, such as a
 * mod that says the game is running a simulation. Useful for an Uplink whose
 * game mode makes recordings that should not read as real flights. Call it
 * once, when the module loads. Registering a tag id again replaces the
 * earlier source. Used by the recorder behind the Flights manager.
 *
 * @category Flight recording
 */
export function registerFlightTagSource(source: FlightTagSource): void {
  const h = holder();
  h.sources.set(source.tag.id, source);
  h.snapshot = [...h.sources.values()];
  for (const l of h.listeners) l();
}

/**
 * Every registered tag source, in registration order. The same array until
 * a source is registered. Useful for testing that an Uplink registered its
 * tag, and for the recorder.
 *
 * @category Flight recording
 */
export function getFlightTagSources(): readonly FlightTagSource[] {
  return holder().snapshot;
}

/**
 * Calls `cb` whenever a tag source is registered. Returns its own release.
 *
 * @category Flight recording
 */
export function onFlightTagSourcesChange(cb: () => void): () => void {
  const h = holder();
  h.listeners.add(cb);
  return () => h.listeners.delete(cb);
}
