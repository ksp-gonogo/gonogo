import type { TopicId } from "../topics";
import {
  builtPilotUrl,
  type PilotModule,
  type PilotSettingsTopics,
} from "./pilots";

/**
 * A place or direction in the run's axes, as `[x, y, z]` in metres. Used by
 * {@link CommsEnd} and {@link CommsFrames}.
 *
 * @category Prediction
 */
export type CommsVector = readonly [x: number, y: number, z: number];

/**
 * A turn as the unit quaternion `[x, y, z, w]` that carries a direction fixed
 * to a body into the run's axes. Returned by {@link CommsFrames.bodyOrientation}.
 *
 * @category Prediction
 */
export type CommsRotation = readonly [
  x: number,
  y: number,
  z: number,
  w: number,
];

/**
 * One end of a link at one instant: a craft or a ground station, with where it
 * is and what it stands on or orbits. Passed to {@link CommsConfiguration.linkAt}.
 *
 * @category Prediction
 */
export interface CommsEnd {
  /** The end's id: `"ground:<name>"` for a station, `"vessel:<guid>"` for a craft, or `"craft"` for the craft being predicted. */
  id: string;
  /** Where the end is, in metres, in the run's axes. */
  position: CommsVector;
  /** The craft's velocity relative to the body it orbits, in m/s, in the run's axes. Absent for a station and where it is not known. */
  velocity?: CommsVector;
  /** The body the end orbits or stands on, by the index the provider names it by. */
  bodyIndex?: number;
  /** True for a ground station, which is a destination and never relays. */
  isGroundStation: boolean;
  /**
   * True for the craft the route home starts from. A game can give a link a
   * different strength where one end starts the route than where both ends
   * pass it on, as stock CommNet does: the starting craft may use an antenna
   * that cannot relay. Absent or false for every other end.
   */
  isRouteStart?: boolean;
}

/**
 * Where the bodies are and how they turn at the instants a link is asked for,
 * as the propagation provider gives them. Passed to {@link CommsConfiguration.linkAt}.
 *
 * @category Prediction
 */
export interface CommsFrames {
  /**
   * Where a craft or ground station is at a time, in metres, in the run's axes, by
   * the id {@link CommsEnd} names it with. Useful for placing an antenna aimed at
   * a node other than the two ends of the link being asked. Used by a radio model
   * that aims dishes at craft. Absent where the provider places no node but the
   * two ends, and `undefined` for a node the run cannot place at that time, which
   * makes an aim at it not known.
   */
  nodePosition?(id: string, ut: number): CommsVector | undefined;
  /** A body's centre, in metres, in the run's axes. */
  bodyPosition(bodyIndex: number, ut: number): CommsVector;
  /** How the provider turns a body, or `undefined` where it does not model the turning, which makes any place fixed to the body not known. */
  bodyOrientation(bodyIndex: number, ut: number): CommsRotation | undefined;
  /** The radius of a body, in metres, or `undefined` for one the system does not list. */
  bodyRadius(bodyIndex: number): number | undefined;
}

/**
 * What a link is at one instant. Returned by {@link CommsConfiguration.linkAt}.
 *
 * @category Prediction
 */
export interface CommsLinkState {
  /** False where the model cannot say, because an aim cannot be placed or a body is not turned. Then `connected` and `rateBitsPerSecond` mean nothing. */
  known: boolean;
  /** True where the two ends can exchange data. */
  connected: boolean;
  /**
   * Why the ends do not exchange data, where the model knows: `"range"` when the
   * ends are too far apart or the signal too weak to carry, `"blocked"` when a body
   * is in the way. Null or absent where the link is connected or the model does not say.
   */
  reason?: "range" | "blocked" | null;
  /** The data rate the link carries, in bits per second; 0 where it does not connect. Null where the model has no data rate to give, as stock CommNet has none, which is not 0. */
  rateBitsPerSecond: number | null;
  /**
   * The link's strength as the game works it out and routes by, from 0 (nothing)
   * to 1 (full): the number a route's choice is made from. Stock CommNet multiplies
   * the strengths of a route's links and searches for the greatest product as
   * {@link CommsConfiguration.routeSearch} says, so a stock link gives
   * {@link stockLinkStrength}. Null, or absent, where the model does not state one or
   * cannot work it out, which is not 0: 0 is a link that does not carry.
   */
  strength?: number | null;
  /**
   * What a router that adds up the cost of a route pays to cross this link from
   * `from` to `to`; the route of least total cost is the game's. A mod that replaces the network
   * can route this way: each direction costs `(100000 / rate)²`, rate being that direction's
   * data rate in bits per second, and `strength` is only what it shows, not what it
   * routes by. Null, or absent, where the model routes by strength (stock) or cannot
   * work the cost out, which is not 0 and not infinite.
   */
  routeCost?: number | null;
  /**
   * The tech level of the antenna that receives on this link, from `from` to `to`.
   * A cost-adding router can cross a link toward a node only when that antenna is at or
   * above a minimum relay level, or the node is where the route ends. Null,
   * or absent, where the model has no such rule or cannot read the level.
   */
  receiverTechLevel?: number | null;
}

/**
 * The order the game holds each node's links in, for a model whose game
 * searches for the route home in link order. Given by
 * {@link CommsConfiguration.linkOrder}.
 *
 * @category Prediction
 */
export interface CommsLinkOrder {
  /** The game time the order was read at. It has stood from then until the model was set up. */
  ut: number;
  /**
   * Each node's links, by the node's id. `places` is the id of the node at the
   * other end of each link, in the order the search takes them, with `null`
   * for a place holding no link. `free` lists those empty places in the order
   * the node's next links fill them, the first by the next link; a link formed
   * when none is left takes a new place after the last.
   */
  nodes: Readonly<
    Record<
      string,
      { places: readonly (string | null)[]; free: readonly number[] }
    >
  >;
}

/**
 * A comms model set up for one set of antennas. Made by {@link CommsModel.configure}.
 *
 * @category Prediction
 */
export interface CommsConfiguration {
  /**
   * The lowest tech level of the receiving antenna at which a route crosses a
   * relay, for a model that routes by cost and states `receiverTechLevel`. Null
   * where the model's data states no minimum, which gates nothing; absent where
   * the model has no such rule.
   */
  minRelayTechLevel?: number | null;
  /**
   * How the game searches the open links for the route home, for a model that
   * states strengths. Absent, the route is the one whose links' strengths
   * multiply to the most, whatever order the links are searched in.
   *
   * `"linkOrder"` is one pass outward from the craft: each node is visited
   * once, in the order the pass first reached it, each node's links are taken
   * in the order they formed, and each link is crossed once, from the end
   * visited first. A node's strength is the product along the way the pass
   * reached it, and the route ends at the ground station with the greatest. A
   * station the craft links to directly is therefore not reached through a
   * relay the pass visits after it, however strong that way is. A link that
   * closes gives its place in the order to the next link its node forms.
   */
  routeSearch?: "linkOrder";
  /**
   * The order the game holds each node's links in now, for a model whose
   * `routeSearch` is `"linkOrder"`. Null, or absent, where the game's order is
   * not read: a route the order would decide is then not known.
   */
  linkOrder?: CommsLinkOrder | null;
  /**
   * The ids of the other craft the model holds antennas for, each
   * `"vessel:<guid>"`: the craft a signal can pass through on its way to a
   * ground station. A prediction asks the model about no craft it does not
   * list. Absent or empty where the model holds none, and the craft being
   * predicted then reaches a station directly or not at all.
   */
  relayIds?: readonly string[];
  /** The link between two ends at an instant. The same arguments must always give the same answer. */
  linkAt(
    from: CommsEnd,
    to: CommsEnd,
    ut: number,
    frames: CommsFrames,
  ): CommsLinkState;
}

/**
 * How a mod's radios link a craft to the ground and to other craft. Loaded by
 * the prediction worker. Useful for predicting contact and data rate the way
 * the mod's own link model works them out. Made by a
 * {@link CommsModelDefinition}'s module.
 *
 * @category Prediction
 */
export interface CommsModel {
  /** The id the Uplink registered the model under. */
  id: string;
  /** Called at the start of a run with the plain data the registration built. */
  configure(data: unknown): CommsConfiguration;
}

/**
 * The input a comms model links a craft by, with the craft revision it was
 * made for. Returned by a {@link CommsModelDefinition}'s `data`.
 *
 * @category Prediction
 */
export interface CommsModelInput {
  /** The revision of the editor craft the data was made for. Data for another revision is not used. */
  forRevision?: number;
  /** The plain data the model's `configure` receives. */
  value: unknown;
}

/**
 * A comms model an Uplink adds to the prediction of a flight, so the flight
 * knows where the craft is in contact and at what rate. Exactly one model
 * serves an install. Useful for predicting data returned and charge spent on
 * transmitting. Registered with {@link registerCommsModel}.
 *
 * @category Prediction
 */
export interface CommsModelDefinition<
  Deps extends readonly TopicId[] = readonly TopicId[],
> {
  /** Unique across every Uplink. */
  id: string;
  /** A Domain id: the model links only while that Domain is present. */
  requires?: string;
  /** Where the prediction worker finds the model. Built from the `gonogo.pilots` entry of the same id when it gives no url. */
  module: PilotModule;
  /** The Topics `data` reads. */
  deps: Deps;
  /** The model's input for the craft now, or `null` while the Topics give it none. */
  data: (topics: PilotSettingsTopics<Deps>) => CommsModelInput | null;
}

/**
 * A stock CommNet link's strength: one less the separation over the pair's longest
 * range, put through the smooth step the stock antennas' range curve is, so full
 * at no distance and nothing at the edge of range. A route's strength is the
 * product of its links'. Null where the range or the separation is not a usable
 * number, which is not 0. Useful for a stock comms model's {@link CommsLinkState}.
 *
 * @category Prediction
 */
export function stockLinkStrength(
  separationMeters: number,
  maxRangeMeters: number,
): number | null {
  if (
    !Number.isFinite(separationMeters) ||
    !Number.isFinite(maxRangeMeters) ||
    !(maxRangeMeters > 0) ||
    separationMeters < 0
  )
    return null;
  const inside = 1 - separationMeters / maxRangeMeters;
  return inside > 0 ? inside * inside * (3 - 2 * inside) : 0;
}

const COMMS_MODELS_KEY = "__GONOGO_COMMS_MODELS__" as const;

type RegisteredCommsModel = Omit<CommsModelDefinition, "module"> & {
  module: Required<PilotModule>;
};

interface CommsModelRegistry {
  entries: Map<string, { def: object; model: RegisteredCommsModel }>;
  listeners: Set<() => void>;
}

/* One global slot, so two copies of this package still share one registry. */
function state(): CommsModelRegistry {
  const slot = globalThis as typeof globalThis & {
    [COMMS_MODELS_KEY]?: CommsModelRegistry;
  };
  slot[COMMS_MODELS_KEY] ??= { entries: new Map(), listeners: new Set() };
  return slot[COMMS_MODELS_KEY];
}

function changed(): void {
  for (const cb of state().listeners) cb();
}

/**
 * Adds a comms model to the prediction of a flight, so the predicted flight
 * knows where the craft is in contact with the ground and at what data rate.
 * Useful for predicting what a mod's radios do to the data a craft returns and
 * the charge it spends transmitting. Used by Uplinks whose mod replaces the
 * game's communications.
 *
 * An id already registered throws, unless the same definition is registering
 * again, which is ignored.
 *
 * @category Prediction
 */
export function registerCommsModel<const Deps extends readonly TopicId[]>(
  def: CommsModelDefinition<Deps>,
): void {
  const entries = state().entries;
  const had = entries.get(def.id);
  if (had?.def === def) return;
  if (had) throw new Error(`Comms model "${def.id}" is already registered`);
  entries.set(def.id, {
    def,
    model: {
      ...(def.requires ? { requires: def.requires } : {}),
      id: def.id,
      module: {
        url: def.module.url ?? builtPilotUrl(def.id),
        export: def.module.export,
      },
      deps: def.deps,
      data: (topics) => def.data(topics as PilotSettingsTopics<Deps>),
    },
  });
  changed();
}

/**
 * Removes every registered comms model, so a test starts with none.
 *
 * @category Prediction
 */
export function clearCommsModels(): void {
  state().entries.clear();
  changed();
}

/** Every registered comms model, in the order registered. */
export function getCommsModels(): readonly RegisteredCommsModel[] {
  return [...state().entries.values()].map((e) => e.model);
}

/** Calls `cb` whenever an comms model is registered or they are cleared, and returns the function that stops it. */
export function onCommsModelsChange(cb: () => void): () => void {
  const listeners = state().listeners;
  listeners.add(cb);
  return () => {
    listeners.delete(cb);
  };
}
