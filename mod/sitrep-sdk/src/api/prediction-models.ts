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
 * - `"on-rails"`: while the craft coasts in vacuum along its orbit with no
 *   engine lit, where the game holds a craft on rails under time warp
 * - `"off-rails"`: at every step that `"on-rails"` does not hold
 * - `"plan-step"`: while the Flight Plan's step the craft is flying is of one
 *   named kind, such as a scanner that draws charge only through a scan step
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
    }
  | {
      /** Runs while the craft coasts in vacuum with no engine lit. */
      kind: "on-rails";
    }
  | {
      /** Runs at every step the craft is not coasting in vacuum with no engine lit. */
      kind: "off-rails";
    }
  | {
      /** Runs while the plan's current step is of one kind. */
      kind: "plan-step";
      /** The id of the {@link PlanStepKind}. The current step is the first of the plan not yet reached. */
      stepKind: string;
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
 * The settings of the game's propellant simulation for an engine whose
 * propellant can unsettle in free fall: how fast it drifts while the craft is
 * at rest, how far an acceleration or a turn moves it, and how steeply an
 * unsettled propellant fails a light. Useful for predicting how likely a relight
 * in free fall is to fail. Used by {@link PredictionUllage}.
 *
 * @category Prediction
 */
export interface PredictionUllageSettings {
  /** The power the stability is raised to for the chance an engine keeps running a frame. */
  stabilityPower: number;
  /** The acceleration, in m/s², below which the propellant drifts. */
  naturalDiffusionAccThreshold: number;
  /** The drift rate of the radial bounds, per second of drift. */
  naturalDiffusionRateX: number;
  /** The drift rate of the height bounds, per second of drift. */
  naturalDiffusionRateY: number;
  /** How far the radial bounds move per m/s of velocity gained along the engine's axis. */
  translateAxialCoefficientX: number;
  /** How far the height bounds move per m/s of velocity gained along the engine's axis. */
  translateAxialCoefficientY: number;
  /** How far the radial bounds move per m/s of velocity gained across the engine's axis. */
  translateSidewayCoefficientX: number;
  /** How far the height bounds move per m/s of velocity gained across the engine's axis. */
  translateSidewayCoefficientY: number;
  /** How far the radial bounds move each frame, per rad/s of turn about an axis across the engine's. */
  rotateYawPitchCoefficientX: number;
  /** How far the height bounds move each frame, per rad/s of turn about an axis across the engine's. */
  rotateYawPitchCoefficientY: number;
  /** How far the radial bounds move per radian of turn about the engine's axis. */
  rotateRollCoefficientX: number;
  /** How far the height bounds move per radian of turn about the engine's axis. */
  rotateRollCoefficientY: number;
}

/**
 * How an engine's thrust builds after it lights, from the game's own throttle
 * response: the figures that move its throttle from closed to open a physics
 * frame at a time. Useful for predicting how long the propellant stays
 * unsettled while a relit engine is still building thrust. Used by
 * {@link PredictionUllage}.
 *
 * @category Prediction
 */
export interface PredictionThrottleResponse {
  /** How fast the throttle moves toward open, per second, before the start-up and started factors scale it. */
  responseRate: number;
  /** The factor on the throttle fraction, in hundredths, below which the engine counts as just lit. */
  igniteLevelMultiplier: number;
  /** The factor on the response rate while the engine is just lit. */
  startupMultiplier: number;
  /** The factor on the response rate once the engine is past just lit. */
  startedMultiplier: number;
  /** The gap to fully open, below which the throttle snaps open. */
  clamp: number;
  /** The extra factor on the start-up rate of a pressure-fed engine. */
  pressureFedStartupMultiplier: number;
  /** True for a pressure-fed engine. */
  pressureFed: boolean;
  /** True for an engine whose throttle opens at once. */
  instant: boolean;
}

/**
 * How an engine's propellant settles, for a predicted relight. The flight
 * follows the propellant of each engine through its own acceleration and turning,
 * frame by frame as the game does: a burn settles it against the outlet, a
 * coast lets it drift, and the chance a light fails reads how far it has
 * drifted and how the thrust then builds. While the craft carries any of the
 * propellants in `ventedBy`, the tanks that hold them boil off and the venting
 * stops the propellant drifting, until the craft no longer has them aboard (a
 * stage that carried them separates, or they are used up). Useful for
 * predicting how likely a relight in free fall is to fail. Used by
 * {@link PredictionEngineRule}.
 *
 * @category Prediction
 */
export interface PredictionUllage {
  /** The game's settings for the propellant simulation. */
  settings: PredictionUllageSettings;
  /** How the engine's thrust builds after a light. Absent reads the thrust as full from the first frame. */
  throttle?: PredictionThrottleResponse;
  /** Names of the propellants whose tanks boil off, as the craft's resources name them. Absent is none. */
  ventedBy?: readonly string[];
}

/**
 * What limits when an engine can light in a predicted flight. An engine
 * lights each time its throttle opens from closed, which spends one of its
 * ignitions. One with none left, or one that lights on a launch clamp only and
 * has none holding the craft, does not light, and the flight shows a mark where it did not. Useful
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
  /** True for an engine that lights only while a launch clamp holds the craft. */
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
 * - `"no-scan"`: scanners take no data, and a step that waits for coverage
 *   gains none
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
  | "no-transmit"
  | "no-scan";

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
  /** A consequence that follows once the condition has held for a time. Absent has none. */
  followedBy?: PredictionConsequence;
}

/**
 * What follows a {@link PredictionCondition} that keeps holding: once it has
 * held for `afterSeconds`, the flight shows `mark` on the Timeline. Useful for
 * predicting a consequence that takes time to arrive, such as a crew member
 * dying some time after their supply of oxygen runs out. A flight that ends
 * before it shows the mark where the resource's rate over the last of the
 * flight would bring it on, with ", projected" after it. Used by
 * {@link PredictionCondition}.
 *
 * @category Prediction
 */
export interface PredictionConsequence {
  /** Seconds the condition has held for when the consequence arrives. */
  afterSeconds: number;
  /** The Timeline's mark where it arrives, such as "Crew lost, no Oxygen". */
  mark: string;
}

/**
 * A condition of the craft's surroundings a {@link PredictionProcess} runs
 * only while it holds, or only while it does not with `invert`:
 *
 * - `"landed"`: the craft stands on the ground
 * - `"zero-g"`: the craft is off the ground and outside the air of the body it is about
 * - `"breathable"`: the craft is in air a crew can breathe, which is the air of a body that holds oxygen, where it presses on the craft with more than 25 kPa
 * - `"temperature-difference"`: not a condition but a multiplier. The recipe runs at a share of its rate equal to how many kelvin the temperature of the craft's surroundings is outside the band of `range` kelvin either side of `survival`, and not at all while the surroundings' temperature is not known. `invert` does not apply
 *
 * Useful for predicting a recipe that depends on where the craft is, such as a
 * crew's breathing, which draws oxygen only where the air is not breathable,
 * or a habitat's climate control, which draws more the further the
 * surroundings are from a temperature a crew survives.
 * Used by {@link PredictionProcess}.
 *
 * @category Prediction
 */
export interface PredictionFactor {
  /** The condition, or the multiplier for `"temperature-difference"`. */
  kind: "landed" | "zero-g" | "breathable" | "temperature-difference";
  /** True runs the recipe while the condition does not hold. */
  invert?: boolean;
  /** For `"temperature-difference"`: the temperature in kelvin a crew survives at, from which the difference is measured. */
  survival?: number;
  /** For `"temperature-difference"`: the kelvin either side of `survival` that count as no difference. */
  range?: number;
}

/**
 * A recipe a part of the craft runs in a predicted flight, such as a life
 * support scrubber, a crew member's need for food or a fuel cell: each of
 * `inputs` it draws and each of `outputs` it makes, in units a second, while
 * it runs at full rate. The recipes of a craft run one after another within
 * each step, and what one makes is there for the ones after it, whether or
 * not the craft has room to store it. A recipe that makes something runs at
 * the share of its rate its inputs allow: with an input the craft holds none
 * of it does not run, and its outputs stop with it. A recipe that draws
 * something runs at the share the room for its outputs allows, except for
 * outputs in `dumps`, which are thrown overboard and never hold it back. A
 * recipe that only draws, or only makes, is held back by neither. A part that
 * has left the craft stops. Useful for predicting a craft's life support or
 * power conversion through a flight. Used by {@link PredictionModel}.
 *
 * @category Prediction
 */
export interface PredictionProcess {
  /** The part, by its id in `editor.parts`. */
  partId: string;
  /** What it draws at full rate, by resource name, in units a second. */
  inputs: Readonly<Record<string, number>>;
  /** What it makes at full rate, by resource name, in units a second. */
  outputs: Readonly<Record<string, number>>;
  /** The outputs thrown overboard, which never hold the recipe back. Absent dumps none. */
  dumps?: readonly string[];
  /** Conditions it runs under, all of which must hold. Absent runs it everywhere. */
  factors?: readonly PredictionFactor[];
}

/**
 * A part of the craft that gives it control, up to a mass: while it is on the
 * craft and works, the craft is controlled if it weighs no more than
 * `massLimit`. Useful for predicting a career game's rule that a craft heavier
 * than the control units fitted to it cannot be steered. Used by
 * {@link PredictionControlRule}.
 *
 * @category Prediction
 */
export interface PredictionControlUnit {
  /** The part, by its id in `editor.parts`. */
  partId: string;
  /** The craft mass in tonnes the unit controls. Absent controls any mass. */
  massLimit?: number;
  /** Where the unit works. Absent works everywhere. Outside it the unit controls nothing. */
  within?: PredictionControlRange;
  /** True when the craft can still move forward and reverse, and not be steered or rolled, while this unit is on it and the craft is over the limit. */
  allowsAxial?: boolean;
}

/**
 * Where a {@link PredictionControlUnit} works: about the body named `body`, up
 * to `altitude` metres above its datum. Elsewhere the unit controls nothing,
 * which the flight shows as a Timeline mark where the craft first leaves it.
 * Useful for units rated for the neighbourhood of the launch body only. Used
 * by {@link PredictionControlUnit}.
 *
 * @category Prediction
 */
export interface PredictionControlRange {
  /** The body, by name. */
  body: string;
  /** Metres above the body's datum. */
  altitude: number;
}

/**
 * The words a {@link PredictionControlRule} puts on the Timeline, such as
 * "No control" and "no control unit left on the craft". The band reads
 * `"<state>: <cause>"`. A cause may hold `{mass}` and `{limit}`, which are
 * written as the craft's mass and the most mass the units still working
 * control, each with its unit. Useful for telling the operator why a craft
 * cannot be controlled. Used by {@link PredictionControlRule}.
 *
 * @category Prediction
 */
export interface PredictionControlWords {
  /** The band's state when nothing steers or rolls the craft, such as "No control". */
  locked: string;
  /** The band's state when the craft can move forward and reverse only, such as "Axial only". */
  axialOnly: string;
  /** The cause when the craft is heavier than the units on it control, such as "{mass} against the {limit} the control units hold". */
  overLimit: string;
  /** The cause when no unit is left on the craft. */
  noUnits: string;
  /** The cause when every unit left is out of its range. */
  outOfRange: string;
  /** The cause when the units are on the craft and in range but the resource they need is gone. Absent reads as `noUnits`. */
  unpowered?: string;
  /** The mark where the craft first leaves the range of a unit that is on it. Absent marks nothing. */
  leavesRange?: string;
  /** What the band says of the throttle, such as "throttle full or cut only", after its state, for a rule with `fullOrCutThrottle`. Absent says nothing of it. */
  fullOrCut?: string;
}

/**
 * A rule that a craft is controlled only while the units that give it control
 * cover its mass: the craft is not controlled while its mass, with launch
 * clamps left out, is over the most the working units control, unless a part of
 * `unlimitedBy` is on it or it is still on the pad, where its launch clamps hold
 * it. While it is not controlled the craft cannot be steered and its SAS holds
 * nothing, and with `fullOrCutThrottle` its throttle can only be full or cut.
 * The flight shows a Timeline band over each such stretch, with its cause, and a mark where the craft leaves the range of
 * a unit. Useful for predicting a career game that grounds a craft heavier than
 * its control units rate. Used by {@link PredictionModel}.
 *
 * @category Prediction
 */
export interface PredictionControlRule {
  /** Stable id, unique within the model. */
  id: string;
  /** The units that give control. */
  units: readonly PredictionControlUnit[];
  /** Parts, by their ids in `editor.parts`, that give control at any mass while they are on the craft. */
  unlimitedBy?: readonly string[];
  /** A resource a unit needs to work, by the game's name for it: no unit works while the craft holds none. Absent needs none. */
  needs?: string;
  /** True when the game also limits the throttle while the craft is not controlled: full and cut are honoured, a setting between them is refused, and staging still works. The prediction reads a setting between as the nearer of the two. Absent leaves the throttle to the pilot. */
  fullOrCutThrottle?: boolean;
  /** The words shown. */
  words: PredictionControlWords;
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
 * engines, conditions that take something away from the craft, rules for
 * the control it keeps, and what it leaves out. Every part is optional. Useful for predicting the effects of a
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
  /** Recipes parts run, limited by what they are fed. */
  processes?: readonly PredictionProcess[];
  /** When each engine can light. */
  engines?: readonly PredictionEngineRule[];
  /** States that take something away from the craft. */
  conditions?: readonly PredictionCondition[];
  /** Rules that the craft is controlled only while the units on it cover its mass. */
  controlRules?: readonly PredictionControlRule[];
  /** What the model leaves out. */
  gaps?: readonly PredictionGap[];
  /** What the prediction needs to work out the temperature of the craft's surroundings, for a recipe under a `"temperature-difference"` factor. */
  environment?: PredictionEnvironment;
}

/**
 * The figures that give the temperature of a craft's surroundings along a
 * predicted flight, as a game's own life support works it out: the star's flux
 * at a distance, the cosmic background, and for each body its albedo, the height
 * of its air and the heat it gives off. The surroundings are a black body in
 * the sum of the star's light, the light the body reflects and the body's heat,
 * where the star's light and the reflected light stop in the body's shadow.
 * Landed on the home body the temperature difference is none, and landed on a
 * body with air the surroundings are that body's surface air. Useful for
 * predicting a habitat's climate control. Used by {@link PredictionModel}.
 *
 * @category Prediction
 */
export interface PredictionEnvironment {
  /** The temperature in kelvin a crew survives at, taken as the surroundings' temperature landed on the home body. */
  survivalTemperature: number;
  /** The body where a landed craft has no temperature difference. */
  homeBody: string;
  /** The star's flux in W/m² at `starFluxDistance` from its centre. It falls with the square of the distance. */
  starFlux: number;
  /** The distance in metres from the star's centre that `starFlux` is given at. */
  starFluxDistance: number;
  /** The cosmic background's flux in W/m². */
  backgroundFlux: number;
  /** The Stefan-Boltzmann constant in W/m²/K⁴. */
  stefanBoltzmann: number;
  /** Each body's figures, by name. A body with none is taken to have no known surroundings. */
  bodies: Readonly<Record<string, PredictionBodyThermal>>;
}

/**
 * One body's figures for the temperature of a craft about it. Used by
 * {@link PredictionEnvironment}.
 *
 * @category Prediction
 */
export interface PredictionBodyThermal {
  /** The share of sunlight the body reflects, 0 to 1. */
  albedo: number;
  /** The height of the body's air in metres, 0 for none. */
  atmosphereDepth: number;
  /** The heat the body gives off at its surface in W/m², falling with the square of the distance from the centre past the air. */
  bodyFlux: number;
  /** The air's temperature at the surface in kelvin, absent for a body with no air. */
  surfaceTemperature?: number;
  /** The heights in metres, lowest first, that `airTemperature` is given at. Absent for a body with no air. */
  airAltitude?: readonly number[];
  /** The air's temperature in kelvin at each of `airAltitude`, as the game's own temperature curve for the body gives it, with no time of day or latitude in it. A craft inside the air has its surroundings' temperature mixed toward this. */
  airTemperature?: readonly number[];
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
