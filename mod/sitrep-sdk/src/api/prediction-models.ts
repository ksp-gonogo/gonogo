import type { TopicId, TopicPayload } from "../topics";

/**
 * When a resource rate of a {@link PredictionModel} runs, from a fixed set the
 * prediction checks at every step of a predicted flight:
 *
 * - `"always"`: at every step
 * - `"sunlit"`: in sunlight. A rate with a `panel` makes the rate times how
 *   that panel faces the star and its output at the star's distance. A rate
 *   without one makes the rate times the light at the craft's distance from
 *   the star, where 1 is the launch body's distance
 * - `"engine-lit"`: while the engine on the part `partId` is burning
 * - `"below-altitude"`: while the craft is below `altitude` metres above the
 *   datum of the body named `body`
 * - `"steering"`: the rate times how hard the craft is being turned, the sum of
 *   its steering commands about its three axes, each from 0 to 1
 *
 * Useful for saying when a part draws or makes a resource. Used by
 * {@link PredictionResourceRate}.
 *
 * @category Prediction
 */
export type PredictionWhen =
  | {
      /** Runs at every step. */
      kind: "always";
    }
  | {
      /** Runs in sunlight, scaled by how much falls on the craft. */
      kind: "sunlit";
    }
  | {
      /** Runs while an engine burns. */
      kind: "engine-lit";
      /** The engine's part, by its id in `editor.parts`. */
      partId: string;
    }
  | {
      /** Runs while the craft is low over a body. */
      kind: "below-altitude";
      /** Metres above the body's datum. */
      altitude: number;
      /** The body, by name. */
      body: string;
    }
  | {
      /** Runs as hard as the craft is being turned. */
      kind: "steering";
    };

/**
 * How a solar panel meets the light, for a `"sunlit"` rate: the panel's shape
 * and the way it faces, in the part's own frame. Useful for predicting a
 * panel's output through a flight as the craft turns. Used by
 * {@link PredictionResourceRate}.
 *
 * A `"flat"` panel makes the cosine of the angle between `normal` and the star,
 * and nothing facing away. A `"cylindrical"` panel takes `normal` as its axis
 * and makes one minus the size of that cosine, over pi. A `"spherical"` panel
 * makes a quarter, whichever way it faces. One with `tracking` makes the whole
 * rate, as it turns to the star itself.
 *
 * @category Prediction
 */
export interface PredictionPanel {
  /** How the panel's output follows the way it faces the star. */
  shape: "flat" | "cylindrical" | "spherical";
  /** True for a panel that turns to face the star by itself. */
  tracking: boolean;
  /** The panel's face, or a cylindrical panel's axis, as a unit vector in the part's frame. */
  normal: readonly [x: number, y: number, z: number];
  /** The output against distance from the star in metres, as points joined by straight lines, in rising distance. Absent reads as 1 everywhere. */
  distanceCurve?: readonly { x: number; y: number }[];
}

/**
 * A resource a part of the craft draws or makes while a predicted flight runs:
 * units of `resource` a second, positive for what it makes and negative for
 * what it draws, while `when` holds. A part that has left the craft stops. The
 * resource is shared by the whole craft, as electric charge is. Useful for
 * predicting a craft's power or supplies through a flight. Used by
 * {@link PredictionModel}.
 *
 * @category Prediction
 */
export interface PredictionResourceRate {
  /** The part, by its id in `editor.parts`. */
  partId: string;
  /** The resource's name, as the game names it, such as `ElectricCharge`. */
  resource: string;
  /** Units a second. Positive makes, negative draws. */
  perSecond: number;
  /** When the rate runs. Absent runs it at every step. */
  when?: PredictionWhen;
  /** The panel that makes it, for a `"sunlit"` rate that depends on how the craft faces. */
  panel?: PredictionPanel;
}

/**
 * How an engine's propellant settles, for a predicted relight: the chance the
 * engine fails to light, against how settled the propellant is. Settled is 1
 * while the craft accelerates at `settledAbove` m/s² or more along any axis
 * (another engine burning, the air pushing on it, or the pad holding it), and
 * falls as `exp(-coast / unsettleSeconds)` over the seconds the craft has
 * coasted since. `failChance` maps that figure, from 0 to 1, to the chance of
 * a failed light, as points joined by straight lines. Useful for predicting
 * how likely a relight in free fall is to fail. Used by
 * {@link PredictionEngineRule}.
 *
 * @category Prediction
 */
export interface PredictionUllage {
  /** m/s². */
  settledAbove: number;
  /** Seconds. */
  unsettleSeconds: number;
  /** Points of stability `x`, from 0 to 1, against the chance of failing `y`, from 0 to 1, in rising `x`. */
  failChance: readonly { x: number; y: number }[];
}

/**
 * What limits when an engine can light in a predicted flight. An engine
 * lights each time its throttle opens from closed, which spends one of its
 * ignitions. One with none left, or one that lights on the ground only and is
 * off it, does not light, and the flight shows a mark where it did not. Useful
 * for predicting a flight with engines that have a set number of ignitions.
 * Used by {@link PredictionModel}.
 *
 * @category Prediction
 */
export interface PredictionEngineRule {
  /** The engine's part, by its id in `editor.parts`. */
  partId: string;
  /** How many times the engine can light. Absent is no limit. */
  ignitions?: number;
  /** True for an engine that lights only while the craft is on the ground. */
  groundOnly?: boolean;
  /** How its propellant settles. Absent is an engine that lights whatever the craft is doing. */
  ullage?: PredictionUllage;
}

/**
 * What a craft cannot do while a {@link PredictionCondition} holds:
 *
 * - `"no-control"`: the craft takes no command: nothing turns it, nothing
 *   stages and its throttle stays where it was
 * - `"no-steering"`: nothing turns the craft: no reaction wheel, gimbal or
 *   control surface
 * - `"no-sas"`: reaction wheels give no torque and SAS holds nothing
 * - `"no-staging"`: the next stage does not fire
 * - `"no-relight"`: no engine lights
 * - `"no-transmit"`: antennas send nothing
 *
 * Useful for saying what running out of a resource costs the craft. Used by
 * {@link PredictionCondition}.
 *
 * @category Prediction
 */
export type PredictionEffect =
  | "no-control"
  | "no-steering"
  | "no-sas"
  | "no-staging"
  | "no-relight"
  | "no-transmit";

/**
 * A state of the craft in a predicted flight that takes something away from
 * it: while the craft holds `atOrBelow` units of `resource` or fewer, and with
 * `supplyBelow` makes less than that share of what it draws, each of
 * `effects` holds. The flight shows `mark`, when given, on the Timeline at the
 * moment it begins, and `restoredMark` at the moment it ends. Useful for
 * predicting when a craft runs out of power or supplies and what that does.
 * Used by {@link PredictionModel}.
 *
 * While a part in `controlKeptBy` is on the craft, `"no-control"` and
 * `"no-steering"` do not hold: such a part, such as a crewed pod that draws no
 * charge, gives control without the resource. A flight that ends before a
 * condition with a `mark` begins shows the mark where the resource's rate over
 * the last of the flight would bring it on, with ", projected" after it.
 *
 * @category Prediction
 */
export interface PredictionCondition {
  /** Stable id, unique within the model. */
  id: string;
  /** The resource it watches, by the game's name for it. */
  resource: string;
  /** Units. */
  atOrBelow: number;
  /** What the craft cannot do while it holds. */
  effects: readonly PredictionEffect[];
  /** The share, from 0 to 1, of what is drawn that the craft must make for the condition not to hold once the resource is gone. Absent holds at the level alone. */
  supplyBelow?: number;
  /** The Timeline's mark where it begins, such as "Out of power". Absent marks nothing. */
  mark?: string;
  /** The Timeline's mark where it ends. Absent marks nothing there. */
  restoredMark?: string;
  /** Parts, by their ids in `editor.parts`, that keep the craft under control while the condition holds. */
  controlKeptBy?: readonly string[];
}

/**
 * Something a {@link PredictionModel} knows it leaves out, as the prediction
 * lists it beside its own, such as random failures. Useful for telling the
 * operator what a prediction cannot see coming.
 *
 * @category Prediction
 */
export interface PredictionGap {
  /** Stable id, unique within the model. */
  id: string;
  /** The words shown, such as "Random engine failures are not predicted". */
  label: string;
}

/**
 * What one model adds to the prediction of a flight from the vehicle editor,
 * as plain data the prediction runs at every step: resource rates, limits on
 * engines, conditions that take something away from the craft, and what it
 * leaves out. Every part is optional. Useful for predicting the effects of a
 * mod that changes how a craft flies, such as a power or life support model
 * or engines with a set number of ignitions. Returned by a
 * {@link PredictionModelDefinition}'s `build`.
 *
 * @category Prediction
 */
export interface PredictionModel {
  /** Stable id. The prediction's own electric charge model is `stock.electric`. */
  id: string;
  /** The ids of models this one stands in for: theirs are left out of the flight. */
  replaces?: readonly string[];
  /** What each part draws and makes. */
  resources?: readonly PredictionResourceRate[];
  /** When each engine can light. */
  engines?: readonly PredictionEngineRule[];
  /** States that take something away from the craft. */
  conditions?: readonly PredictionCondition[];
  /** What the model leaves out. */
  gaps?: readonly PredictionGap[];
  /** How the craft is pulled once it coasts clear of the air. Absent leaves the flight on patched conics. */
  gravity?: PredictionGravity;
}

/**
 * The bodies whose pull a predicted flight's coasts and transfers feel, each
 * a point mass, for a mod whose orbits are not patched conics, such as an
 * n-body physics mod. With it, a coast is flown under every listed body's
 * pull at once, and the transfer and its corrections are aimed on that path.
 * The climb from the pad and the descent to the ground stay under the
 * launch or target body alone. Useful for predicting a flight the way such a
 * mod will fly it. Used by {@link PredictionModel}.
 *
 * A body is placed from its orbit in `trackingStation.bodies` at the moment
 * the flight starts, and from there each body moves under the pull of the
 * rest. When every listed body gives a `state` at one same game time, the
 * bodies start from those instead.
 *
 * @category Prediction
 */
export interface PredictionGravity {
  /** Every listed body pulls on the craft and on each other. */
  kind: "n-body";
  /** The bodies that pull, each a point mass. */
  bodies: readonly PredictionGravityBody[];
}

/**
 * One body of a {@link PredictionGravity}: its name as `trackingStation.bodies`
 * gives it, its gravitational parameter, and where it is, when the model knows.
 * Useful for giving the prediction a mod's own figures for a body.
 *
 * @category Prediction
 */
export interface PredictionGravityBody {
  /** The body's name, as `trackingStation.bodies` gives it. */
  name: string;
  /** The gravitational parameter, in m³/s². */
  mu: number;
  /**
   * Where the body is at the game time `ut`, from the star, in metres and
   * m/s, on the axes the bodies' orbits are measured on. Absent places it
   * from its orbit.
   */
  state?: {
    ut: number;
    position: readonly [x: number, y: number, z: number];
    velocity: readonly [x: number, y: number, z: number];
  };
}

/**
 * Each Topic of a {@link PredictionModelDefinition}'s `deps` with its newest
 * payload, or `undefined` before one has arrived.
 *
 * @category Prediction
 */
export type PredictionModelTopics<Deps extends readonly TopicId[]> = {
  [Topic in Deps[number]]: TopicPayload<Topic> | undefined;
};

/**
 * A model an Uplink adds to the prediction of a flight from the vehicle
 * editor. `build` is called with the newest payload of each Topic in `deps`
 * whenever one changes, and returns the model for the craft as it stands, or
 * `null` for none. The model is plain data and runs inside the prediction,
 * away from the page, so `build` is the only code of the Uplink that is
 * called. Useful for giving the prediction what a mod knows of the craft in
 * the editor. Registered with {@link registerPredictionModel}.
 *
 * `build` must return directly, not through a promise. With `requires`, it is
 * called only once that Domain's `<domain>.available` Topic has said true.
 *
 * @category Prediction
 */
export interface PredictionModelDefinition<
  Deps extends readonly TopicId[] = readonly TopicId[],
> {
  /** Stable id, unique across every Uplink. */
  id: string;
  /** A Domain id: the model is built only while that Domain is present. */
  requires?: string;
  /** The Topics `build` reads. */
  deps: Deps;
  /** The model for the craft as `deps` describe it, or `null` for none. */
  build: (topics: PredictionModelTopics<Deps>) => PredictionModel | null;
}

const PREDICTION_MODELS_KEY = "__GONOGO_PREDICTION_MODELS__" as const;

interface PredictionModelState {
  /* Each model as registered, beside the same model reading every Topic, which is how the planning source calls it. */
  entries: Map<string, { def: object; model: PredictionModelDefinition }>;
  listeners: Set<() => void>;
}

/* One global slot, so two copies of this package still share one registry. */
function state(): PredictionModelState {
  const slot = globalThis as typeof globalThis & {
    [PREDICTION_MODELS_KEY]?: PredictionModelState;
  };
  slot[PREDICTION_MODELS_KEY] ??= { entries: new Map(), listeners: new Set() };
  return slot[PREDICTION_MODELS_KEY];
}

function changed(): void {
  for (const cb of state().listeners) cb();
}

/**
 * Adds a model to the prediction of a flight from the vehicle editor, so the
 * predicted flight runs what an Uplink's mod does to the craft. Useful for
 * predicting a mod's power, supplies or engine limits. Used by Uplinks whose
 * mod changes how a craft flies, such as a life support mod or an engine
 * ignition mod.
 *
 * An id already registered throws, unless the same definition is registering
 * again, which is ignored.
 *
 * @category Prediction
 */
export function registerPredictionModel<const Deps extends readonly TopicId[]>(
  def: PredictionModelDefinition<Deps>,
): void {
  const entries = state().entries;
  const had = entries.get(def.id);
  if (had?.def === def) return;
  if (had)
    throw new Error(`Prediction model "${def.id}" is already registered`);
  entries.set(def.id, {
    def,
    model: {
      ...(def.requires ? { requires: def.requires } : {}),
      id: def.id,
      deps: def.deps,
      build: (topics) => def.build(topics),
    },
  });
  changed();
}

/**
 * Removes every registered prediction model, so a test starts with none.
 *
 * @category Prediction
 */
export function clearPredictionModels(): void {
  state().entries.clear();
  changed();
}

/** Every registered prediction model, in the order registered. */
export function getPredictionModels(): readonly PredictionModelDefinition[] {
  return [...state().entries.values()].map((e) => e.model);
}

/** Calls `cb` whenever a prediction model is registered or they are cleared, and returns the function that stops it. */
export function onPredictionModelsChange(cb: () => void): () => void {
  const listeners = state().listeners;
  listeners.add(cb);
  return () => {
    listeners.delete(cb);
  };
}
