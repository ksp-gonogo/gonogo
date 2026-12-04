import type { TopicId, TopicPayload } from "../topics";
import {
  builtPilotUrl,
  type PilotLink,
  type PilotModule,
  type PilotVector,
} from "./pilots";
import type { UplinkClientIdentity } from "./types";

/**
 * Where the craft is at one step of a predicted flight, and which of its
 * devices are on, as a flight source reads it. Passed to
 * {@link FlightSourceRun.step}.
 *
 * @category Prediction
 */
export interface FlightSourceState {
  /** Seconds since the run began, at the end of the step. */
  t: number;
  /** The body the craft is about, by name. */
  body: string;
  /** The craft's height above the body's datum, in metres. */
  altitude: number;
  /**
   * The craft's latitude and longitude about its body, in degrees north and
   * east. Absent where the prediction does not place the craft, as in the
   * coast past the end of the plan, where a source answers `null` for what it
   * cannot work out without a place.
   */
  place?: { latitude: number; longitude: number };
  /** The unit vector from the body's centre to the craft, on the run's axes. Absent where the craft is not placed. */
  up?: PilotVector;
  /** The unit vector from the craft toward the star, on the run's axes. Absent where the bodies are not known. */
  sunDirection?: PilotVector;
  /** Whether the device with this {@link PredictionSwitch} id is on: `undefined` where its state is not known or no model declares it. */
  on(switchId: string): boolean | undefined;
}

/**
 * One run of a flight source, through one predicted flight from its start.
 * Returned by {@link FlightSource.begin}.
 *
 * @category Prediction
 */
export interface FlightSourceRun {
  /**
   * Called, and waited for, before the first step and again each time the
   * craft comes about another body, with that body's name. Useful for reading
   * what the steps about that body need, since `step` cannot wait.
   */
  prepare?(body: string): void | Promise<void>;
  /**
   * What the source makes over the `seconds` that end at `state.t`, in units
   * a second by resource name, into the stores the models declare. A resource
   * answered `null` is not known from this step on. A resource left out is
   * made none of. Must answer directly, not through a promise.
   */
  step(
    state: FlightSourceState,
    seconds: number,
  ): Readonly<Record<string, number | null>>;
}

/**
 * Something a mod makes through a predicted flight at a rate that follows
 * where the craft is, worked out by the mod's own model at every step of the
 * flight. Runs inside the prediction, away from the page. Useful for a
 * resource no recipe can state as a rate, such as the ground a scanner newly
 * covers. Registered with {@link registerFlightSource}.
 *
 * @category Prediction
 */
export interface FlightSource {
  /**
   * A fresh run for one flight. `settings` is what the registration's
   * `settings` built from the Topics it names. `link` reaches the
   * registration's {@link FlightSourceDefinition.relay}, and is given only
   * when it has one.
   */
  begin(settings?: unknown, link?: PilotLink): FlightSourceRun;
}

/**
 * Maps each Topic in `Deps` to its newest payload, or `undefined` before it
 * has said one. Passed to {@link FlightSourceDefinition.settings}.
 *
 * @category Prediction
 */
export type FlightSourceSettingsTopics<Deps extends readonly TopicId[]> = {
  [Topic in Deps[number]]: TopicPayload<Topic> | undefined;
};

/**
 * A flight source an Uplink adds to the prediction of a flight. `module` is
 * loaded by the prediction worker; `settings`, called on the page with the
 * newest payload of each Topic in `deps` whenever one changes, builds the
 * plain data each run begins with. Useful for predicting what a device of the
 * mod makes along the craft's path. Registered with
 * {@link registerFlightSource}.
 *
 * `settings` must return directly, not through a promise, and with `requires`
 * is called only once that Domain's `<domain>.available` Topic has said true.
 *
 * @category Prediction
 */
export interface FlightSourceDefinition<
  Deps extends readonly TopicId[] = readonly TopicId[],
> {
  /** Stable id, unique across every Uplink. */
  id: string;
  /** The Uplink that registered the source: the handle {@link defineUplinkClient} returned. It names the source wherever the operator or the log sees it. */
  owner?: UplinkClientIdentity;
  /** A Domain id: the source runs only while that Domain is present. */
  requires?: string;
  /** Where the prediction worker finds the source. */
  module: PilotModule;
  /** The Topics `settings` reads. */
  deps: Deps;
  /** The data each run begins with, or `null` when these Topics give the source nothing to run by. */
  settings: (topics: FlightSourceSettingsTopics<Deps>) => unknown | null;
  /** Answers, on the page, what the source's runs send through their {@link PilotLink}, such as a read of a Topic the module cannot reach. */
  relay?: (message: unknown) => Promise<unknown>;
  /**
   * A key for what {@link FlightSourceDefinition.relay} will answer for this prediction, built
   * from the same Topics as `settings`: it must change whenever any answer
   * would. Return `null` when the answers cannot be summed up in a key. With a
   * key, a prediction asked again with everything else the same, as when an
   * edit is undone, is shown from the one already flown instead of flown
   * again. Without one, or with `null`, every prediction that uses the relay is
   * flown anew. Must return directly, not through a promise.
   */
  relayKey?: (topics: FlightSourceSettingsTopics<Deps>) => string | null;
}

type RegisteredFlightSource = Omit<FlightSourceDefinition, "module"> & {
  module: Required<PilotModule>;
};

const FLIGHT_SOURCES_KEY = "__GONOGO_FLIGHT_SOURCES__" as const;

interface FlightSourceRegistry {
  entries: Map<string, { def: object; source: RegisteredFlightSource }>;
  listeners: Set<() => void>;
}

/* One global slot, so two copies of this package still share one registry. */
function state(): FlightSourceRegistry {
  const slot = globalThis as typeof globalThis & {
    [FLIGHT_SOURCES_KEY]?: FlightSourceRegistry;
  };
  slot[FLIGHT_SOURCES_KEY] ??= { entries: new Map(), listeners: new Set() };
  return slot[FLIGHT_SOURCES_KEY];
}

function changed(): void {
  for (const cb of state().listeners) cb();
}

/**
 * Adds a flight source to the prediction of a flight, so what the mod makes
 * along the craft's path is made into the models' stores at every step.
 * Useful for predicting a figure that follows the ground under the craft.
 * Used by Uplinks whose mod has such a figure, such as a scanner's coverage.
 *
 * An id already registered throws, unless the same definition is registering
 * again, which is ignored.
 *
 * @category Prediction
 */
export function registerFlightSource<const Deps extends readonly TopicId[]>(
  def: FlightSourceDefinition<Deps>,
): void {
  const entries = state().entries;
  const had = entries.get(def.id);
  if (had?.def === def) return;
  if (had) throw new Error(`Flight source "${def.id}" is already registered`);
  entries.set(def.id, {
    def,
    source: {
      ...(def.requires ? { requires: def.requires } : {}),
      ...(def.owner ? { owner: def.owner } : {}),
      id: def.id,
      module: {
        url: def.module.url ?? builtPilotUrl(def.id),
        export: def.module.export,
      },
      deps: def.deps,
      settings: (topics) => def.settings(topics),
      ...(def.relay ? { relay: def.relay } : {}),
      ...(def.relayKey
        ? { relayKey: (topics) => def.relayKey?.(topics) ?? null }
        : {}),
    },
  });
  changed();
}

/**
 * Removes every registered flight source, so a test starts with none.
 *
 * @category Prediction
 */
export function clearFlightSources(): void {
  state().entries.clear();
  changed();
}

/**
 * Every flight source registered so far, in the order registered. Useful for a
 * test that checks an Uplink registered the source that flies a craft along a
 * step the operator planned. Used by the planning source that builds the
 * Flight Plan's prediction.
 *
 * @category Prediction
 */
export function getFlightSources(): readonly (Omit<
  FlightSourceDefinition,
  "module"
> & {
  module: Required<PilotModule>;
})[] {
  return [...state().entries.values()].map((e) => e.source);
}

/** Calls `cb` whenever a source is registered or they are cleared, and returns the function that stops it. */
export function onFlightSourcesChange(cb: () => void): () => void {
  const listeners = state().listeners;
  listeners.add(cb);
  return () => {
    listeners.delete(cb);
  };
}
