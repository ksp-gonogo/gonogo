import { PREDICTION_FIELDS } from "../spine/prediction-adapter/table";
import type { TopicId, TopicPayload } from "../topics";
import type { UplinkClientIdentity } from "./types";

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
  /** Metres from the star's surface at which the panel makes its rate. The output elsewhere is the square of this over the distance from the star's surface, in place of `distanceCurve`. Absent leaves the panel to that curve. */
  ratedDistance?: number;
  /**
   * The line of sight the panel needs to the star, in the part's frame: the
   * panel makes nothing while another part of the craft lies on the line from
   * `origin`, moved `offset` metres toward the star, on toward the star.
   * `pivot` is a point on the axis a tracking panel turns about and that
   * axis, and `origin` turns with the panel about it. Absent, the panel sees
   * the star whenever its craft does.
   */
  ray?: {
    origin: readonly [x: number, y: number, z: number];
    offset: number;
    pivot?: {
      origin: readonly [x: number, y: number, z: number];
      axis: readonly [x: number, y: number, z: number];
    };
  };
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
  /**
   * Units a second the rate never runs above, made or drawn, however much
   * `when` scales it by, such as a lamp that makes up the light a greenhouse
   * lacks and no more. Absent leaves the rate unbounded.
   */
  upTo?: number;
  /**
   * The id of the {@link PredictionSwitch} that gates the rate: it runs while
   * the switch is on and not while it is off or not known. Absent runs it
   * whatever any switch says.
   */
  switch?: string;
  /** The id of a {@link PredictionGate} of the model: the rate runs only while the gate holds, and is not known while the gate is not known. Absent runs it wherever the craft is. */
  gate?: string;
}

/**
 * Where a rate or process may run, as plain facts of the craft's situation the
 * prediction knows at every step: it holds while any of `anyOf` holds, and a
 * term holds while every fact it gives holds. A fact the prediction does not
 * know at a step, such as the temperature where the surroundings are not known,
 * leaves a term that needs it not known, and a gate with no term that holds and
 * one not known is not known either. Useful for an experiment that runs only in
 * some situations, such as low over one body or in its shadow. Used by
 * {@link PredictionModel}.
 *
 * @category Prediction
 */
export interface PredictionGate {
  /** Stable id, unique within the model, that a rate's or process's `gate` names. */
  id: string;
  /** What the operator calls what it gates, such as an experiment's name. */
  label: string;
  /** The situations it holds in, any one of which is enough. */
  anyOf: readonly PredictionGateTerm[];
}

/**
 * One situation of a {@link PredictionGate}: every fact given must hold, and a
 * fact left out does not matter. Distances are metres above the body's datum,
 * speeds m/s, pressures kPa, density kg/m³, temperatures kelvin and angles
 * degrees.
 *
 * @category Prediction
 */
export interface PredictionGateTerm {
  /** The craft is about one of these bodies, by name. */
  bodyIn?: readonly string[];
  /** The craft is about none of these bodies, by name. */
  bodyNotIn?: readonly string[];
  /** The craft's height above the datum is at least this. */
  altitudeMin?: number;
  /** The craft's height above the datum is at most this. */
  altitudeMax?: number;
  /** The craft's height as a share of the depth of its body's air is at least this. Never holds about a body with no air. */
  atmosphereShareMin?: number;
  /** The craft's height as a share of the depth of its body's air is at most this. Never holds about a body with no air. */
  atmosphereShareMax?: number;
  /** True: the craft stands on the ground. False: it does not. */
  landed?: boolean;
  /** True: the craft is inside its body's air. False: it is not. */
  inAtmosphere?: boolean;
  /** True: the craft is in sunlight. False: it is in shadow. */
  sunlit?: boolean;
  /** The temperature of the craft's surroundings is at least this. */
  temperatureMin?: number;
  /** The temperature of the craft's surroundings is at most this. */
  temperatureMax?: number;
  /** The craft turns no faster than this, in rad/s. */
  angularVelocityMax?: number;
  /** The craft moves through the air, or over the surface, at least this fast. */
  airSpeedMin?: number;
  /** The craft moves through the air, or over the surface, at most this fast. */
  airSpeedMax?: number;
  /** The craft climbs at least this fast. */
  verticalSpeedMin?: number;
  /** The craft climbs at most this fast. */
  verticalSpeedMax?: number;
  /** The air presses on the craft from its motion with at least this. */
  dynamicPressureMin?: number;
  /** The air presses on the craft from its motion with at most this. */
  dynamicPressureMax?: number;
  /** The air's own pressure at the craft is at least this. */
  staticPressureMin?: number;
  /** The air's own pressure at the craft is at most this. */
  staticPressureMax?: number;
  /** The air's density at the craft is at least this. */
  densityMin?: number;
  /** The air's density at the craft is at most this. */
  densityMax?: number;
  /** The craft's orbit is inclined at least this. */
  inclinationMin?: number;
  /** The craft's orbit is inclined at most this. */
  inclinationMax?: number;
  /** The craft's orbit has at least this eccentricity. */
  eccentricityMin?: number;
  /** The craft's orbit has at most this eccentricity. */
  eccentricityMax?: number;
  /** The craft's orbit has an argument of periapsis of at least this. */
  argumentOfPeriapsisMin?: number;
  /** The craft's orbit has an argument of periapsis of at most this. */
  argumentOfPeriapsisMax?: number;
  /** The craft is at least this far from the centre of the star, in metres. */
  starDistanceMin?: number;
  /** The craft is at most this far from the centre of the star, in metres. */
  starDistanceMax?: number;
  /** These parts, by their ids in `editor.parts`, are all still on the craft. */
  partsAboard?: readonly string[];
  /** The craft's latitude, in degrees north, is greater than this. */
  latitudeAbove?: number;
  /** The craft's latitude, in degrees north, is at most this. */
  latitudeAtOrBelow?: number;
  /** The craft's latitude, in degrees, is a whole multiple of this, as at 0 or at a pole for 90. */
  latitudeMultipleOf?: number;
  /** The craft's latitude, in degrees, is not a whole multiple of this. */
  latitudeNotMultipleOf?: number;
}

/**
 * A device on a part that is on or off through a predicted flight, such as a
 * scanner, a light, a converter or a solar panel's extension. Its state starts
 * as the craft has it and changes where the plan, an action group or a pilot
 * says so, or by its own rule for running short of a resource. Useful for predicting what a craft draws, makes and claims as the
 * operator's plan switches its devices. Used by {@link PredictionModel}.
 *
 * @category Prediction
 */
export interface PredictionSwitch {
  /** Stable id, unique among the switches of a flight, that a rate's `switch` and a pilot command name. */
  id: string;
  /** The part the device is on, by its id in `editor.parts`. */
  partId: string;
  /** What the operator calls the device, such as `"R-EO-1 Radar Antenna"`. */
  label: string;
  /**
   * Whether the device starts on, as the craft file has it. Absent where the
   * craft does not say: the device is then neither on nor off, whatever it
   * gates does not run, and the model lists the gap.
   */
  initially?: boolean;
  /**
   * The part actions that set the switch, each by the label the part's menu
   * gives it and what it does to the switch. A fired action group sets the
   * switch through the action of the same part and label it is bound to.
   * Absent for a device no action group reaches.
   */
  actions?: readonly {
    label: string;
    sets: "on" | "off" | "toggle";
    /**
     * True for an action that, fired by an action group, does what the group
     * says: on when the group turns on and off when it turns off, as a light's
     * toggle does. Absent for one that flips the device whatever the group says.
     * Fired directly it is its `sets`.
     */
    followsGroup?: true;
  }[];
  /**
   * The device's own rule for running short of a resource: while on, it stops
   * itself once the craft holds `stopsAtOrBelow` units of `resource` or
   * fewer, and it starts again once the craft holds `restartsAtShare` of its
   * capacity. A device the plan, an action group or a pilot turned off while
   * it ran does not start again by this rule. While it is stopped by the
   * rule it does not hear them, and starts again when the resource recovers
   * whatever they asked. While the amount of `resource` is not
   * known, a device on or stopped by the rule is not known either. Absent for
   * a device that runs whatever the craft holds.
   */
  stopsWhenShort?: {
    /** The resource, by the game's name for it. */
    resource: string;
    /** Units. */
    stopsAtOrBelow: number;
    /** The share of the resource's capacity, from 0 to 1. */
    restartsAtShare: number;
  };
  /**
   * The device's own rule for running out of room: while on, it stops itself
   * once the craft has no room left for `resource`, and it starts again once
   * there is room, such as a scanner that halts when the drives are full.
   * While it is stopped by this rule it does not hear a plan step, an action
   * group or a pilot, and starts again when there is room whatever they
   * asked. While the amount of `resource` is not known, a device on or
   * stopped by the rule is not known either. Absent for a device that runs
   * however full the craft is.
   */
  stopsWhenFull?: {
    /** The resource, by the game's name for it or a model's own store. */
    resource: string;
    /**
     * A store holding what the device has made that has yet to go into
     * `resource`, such as the megabytes a scanner owes its drives. With it,
     * the device stops only while some is owed and `resource` is full, a
     * process behind its switch that draws `owed` keeps running while the
     * device is stopped by this rule, and the device starts again once none is
     * owed. While the amount owed is not known, a device on or stopped by the
     * rule is not known either. Absent for a device that starts again as soon
     * as there is room.
     */
    owed?: string;
  };
  /**
   * The words a Flight Plan note gives for why this device stopped itself, in
   * parentheses after its name, such as `"drives full"` for a device that
   * stops for want of room and `"not enough charge"` for one that stops for
   * want of a resource. Absent says only that it stopped. Used where an
   * action group's action reaches a device that has stopped itself and so is
   * not heard.
   */
  stopsBecause?: {
    /** For the stop `stopsWhenFull` describes. */
    full?: string;
    /** For the stop `stopsWhenShort` describes. */
    short?: string;
  };
  /**
   * What the device draws or makes while it moves between off and on, such
   * as landing gear that draws charge while it deploys or retracts: `perSecond`
   * units of `resource`, positive for what it makes and negative for what it
   * draws, for `seconds` after each change of its state. Absent draws nothing
   * for a change.
   */
  whileChanging?: {
    /** The resource, by the game's name for it. */
    resource: string;
    /** Units a second. Positive makes, negative draws. */
    perSecond: number;
    /** Seconds after each change. */
    seconds: number;
  };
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
  /** Units. The condition holds only at this level or above it, for a resource that does harm as it builds up. Absent has no lower limit. */
  atOrAbove?: number;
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
 * Something in the craft's surroundings that happens at a known time, such as
 * a solar storm reaching the body it is aimed at. Useful for placing an
 * arrival or a departure on the prediction's timeline, from the same run as
 * every other modelled figure. Listed by a {@link PredictionModel} and read
 * with `useEnvironmentEvents`.
 *
 * @category Prediction
 */
export interface PredictionEnvironmentEvent {
  /** Stable id, unique within the model. */
  id: string;
  /** What kind of event it is, in the model's own words, such as `"storm-arrives"`. */
  kind: string;
  /** The game time of the event in seconds, which is before the flight began for one that has already happened. */
  atUt: number;
}

/**
 * A level on the way to a {@link PredictionConsequence}: the flight shows
 * `mark` on the Timeline when what has built rises through the `at` share of
 * the arrival. Useful for predicting the warnings that come before a crew
 * member is lost. Used by {@link PredictionConsequence}.
 *
 * @category Prediction
 */
export interface PredictionConsequenceMark {
  /** The share, from 0 to 1, of the arrival at which the mark is shown. */
  at: number;
  /** The Timeline's mark, such as "Crew in danger, no Oxygen". */
  mark: string;
  /** How the Timeline colours the mark. Absent is `"caution"`. */
  tone?: "caution" | "no-go";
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
  /** Seconds the condition has held for when the consequence arrives, at a multiple of 1 where `scaledBy` is given. */
  afterSeconds: number;
  /** Factors whose product multiplies how fast the consequence builds, such as a temperature difference in kelvin. While the product is 0 it does not build. Absent builds at a multiple of 1. */
  scaledBy?: readonly PredictionFactor[];
  /** The share per second by which what has built falls away, continuously, while the condition does not hold or `scaledBy` comes to 0. Absent, what has built is lost at once. */
  recoversPerSecond?: number;
  /** The share, from 0 to 1, of the arrival that has already built when the flight begins, such as a crew member's level of a rule's accumulator in the save. Absent starts at 0. */
  startsAt?: number;
  /**
   * The `resource` of a store of the model, sized to the arrival, that holds
   * what has built: at each step the store's amount is the share built times
   * its capacity, so it rises while the condition holds and falls as the
   * consequence recovers. Useful for reading a building level, such as a crew
   * member's accumulator of a rule, as a figure through
   * {@link PredictionPublishedField}. Absent keeps the level to the
   * consequence alone.
   */
  store?: string;
  /** The shares of the arrival at which the flight shows a mark on the way, such as the warning and danger levels of a crew member's rule, each when what has built rises through its `at` and again after it has fallen below. */
  marks?: readonly PredictionConsequenceMark[];
  /**
   * a life-support mod's own recovery in place of `recoversPerSecond`: at each step of the game's clock of `s` seconds what has built is multiplied by 1 / (1 + `recoversPerStep` × `s`), while the condition does not hold. Because the factor depends on the size of the step, the flight takes the step from `gameStepSeconds` of each step where it is given. Where it is not, the amount built and the time of the arrival are each a range, between the step of a craft at normal speed and the largest step of time warp.
   */
  recoversPerStep?: number;
  /** Seconds. The least step the recovery of `recoversPerStep` is taken at, such as the interval of a rule that fires once per interval: a step of the game's clock shorter than this recovers as one of this length. Absent has no least step. */
  recoveryStepAtLeast?: number;
  /** How the Timeline colours the mark of the arrival: `"no-go"` for what ends the crew or the craft, `"caution"` for what does not, such as a breakdown. Absent is `"no-go"`. */
  tone?: "caution" | "no-go";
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
  /** For `"landed"`, `"zero-g"` and `"breathable"`: the multiplier where the condition holds, in place of 1, such as the share of a crew's comfort that a firm floor adds. Absent is 1. */
  valueWhere?: number;
  /** For `"landed"`, `"zero-g"` and `"breathable"`: the multiplier where the condition does not hold, in place of 0. Absent is 0. */
  valueElsewhere?: number;
  /** For `"temperature-difference"`: the temperature in kelvin a crew survives at, from which the difference is measured. */
  survival?: number;
  /** For `"temperature-difference"`: the kelvin either side of `survival` that count as no difference. */
  range?: number;
  /**
   * True applies the factor only while a route from the craft to a ground
   * station carries data, and false only while none does. While it does not
   * apply, the factor multiplies by 1. While the comms model cannot say, or
   * the flight has not been given the route's data rate, what the factor
   * scales is not known, unless `whileContactNotKnown` is given. Useful for
   * predicting what depends on a call home, such as the comfort of a crew that
   * can reach mission control. Absent applies the factor whatever the route
   * does.
   */
  inContact?: boolean;
  /**
   * What a factor that sets `inContact` takes the route as while it is not
   * known: `"in-contact"` as carrying data, and `"no-contact"` as carrying
   * none. Useful for giving what the factor scales as a range, with one in the
   * `least` of a model's `bounds` and the other in its `most`. Absent leaves
   * what the factor scales not known then.
   */
  whileContactNotKnown?: "in-contact" | "no-contact";
}

/**
 * The resource name of the data a craft holds that waits to be sent home, in
 * megabytes, 1 megabyte being 8,000,000 bits. A recipe of any model that
 * records data to be sent names it in its `outputs`, in megabytes a second,
 * and the model that sends it declares the store, with the space the craft has
 * for it as its capacity, and draws it down. Several models naming it share
 * the one store, so a full store holds back every recipe that makes into it.
 * Useful for predicting the charge a craft spends sending home what its
 * experiments and scanners record. Used in {@link PredictionProcess}.
 *
 * @category Prediction
 */
export const PREDICTION_DATA_TO_SEND = "data.toSend";

/**
 * How often a recipe of a predicted flight runs, for one that runs once every
 * `seconds` of game time in place of all the time, such as a crew member who
 * eats a whole meal every few hours. Useful for predicting what such a recipe
 * leaves in the craft's stores between one run and the next. Used by
 * {@link PredictionProcess}.
 *
 * @category Prediction
 */
export interface PredictionInterval {
  /** Seconds of game time from one run to the next. */
  seconds: number;
  /** The game time in seconds of the last run before the flight began. Absent counts from the start of the flight, so the first run is `seconds` after it. */
  lastUt?: number;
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
  /**
   * What it draws at full rate, by resource name, in units a second. A name
   * may hold `{biome}`, which stands for the biome of the body's map where the
   * craft is: it draws from the store of that biome, and while the biome is
   * not known, neither is what it draws.
   */
  inputs: Readonly<Record<string, number>>;
  /**
   * What it makes at full rate, by resource name, in units a second. A name
   * may hold `{biome}`, which stands for the biome of the body's map where the
   * craft is: it makes into the store of that biome, and while the biome is
   * not known, neither is what it makes.
   */
  outputs: Readonly<Record<string, number>>;
  /** The outputs thrown overboard, which never hold the recipe back. Absent dumps none. */
  dumps?: readonly string[];
  /** Conditions it runs under, all of which must hold. Absent runs it everywhere. */
  factors?: readonly PredictionFactor[];
  /**
   * True runs the recipe only while a route from the craft to a ground
   * station carries data. While the comms model cannot say, or the flight has
   * not been given the route's data rate, what the recipe draws and makes is
   * not known. Absent runs it whatever the route does.
   */
  inContact?: boolean;
  /**
   * The inputs, by resource name as in `inputs`, whose figures are for each
   * megabyte a second the route from the craft to a ground station carries, 1
   * megabyte being 8,000,000 bits: the recipe draws that many units a second
   * of them at full rate, and nothing else of it changes with the rate. Such
   * as a transmitter that draws its whole charge while it sends and takes
   * data out of a store as fast as the link carries it: the data is named
   * here and the charge is not. While the comms model cannot say, or gives no
   * data rate, as stock CommNet gives none, what the recipe draws and makes
   * is not known. Absent draws every input as given.
   */
  perLinkRate?: readonly string[];
  /**
   * What a recipe that sets `inContact` or `perLinkRate` does while the
   * route's data rate is not known: `"stopped"` does not run, and `"full"`
   * runs at full rate, drawing none of the `perLinkRate` inputs and every
   * other input as given. Useful for giving a draw as a range where the rate
   * is not known, with `"stopped"` in the `least` of a model's `bounds` and
   * `"full"` in its `most`. Absent leaves what the recipe draws and makes
   * not known then.
   */
  whileRateNotKnown?: "stopped" | "full";
  /** The id of the {@link PredictionSwitch} that gates it: it runs while the switch is on and not while it is off or not known. Absent runs it whatever any switch says. */
  switch?: string;
  /** The id of a {@link PredictionGate} of the model: it runs only while the gate holds, and what it draws and makes is not known while the gate is not known. Absent runs it wherever the craft is. */
  gate?: string;
  /**
   * A resource whose amount the recipe's rates are for each unit of: with it,
   * `inputs` and `outputs` are the units a second drawn and made for each unit
   * of this resource the craft holds, so the recipe runs faster the more is
   * held and slows as it is used, such as a lab that processes a share of the
   * data it holds. Absent runs the rates as given whatever is held.
   */
  scaledBy?: string;
  /** The ids of further switches that must all be on as well as `switch`, such as a drill that must be both deployed and running. While any of them is not known, neither is what it draws and makes. Absent needs no more. */
  alsoSwitches?: readonly string[];
  /**
   * Conditions under which what it draws and makes is not known, all of which
   * must hold, such as a drill that is landed where the ground's resource
   * is not known. From the first step it runs under them, where its switches,
   * its gate and its factors let it run, its resources are not known. Empty
   * makes them not known wherever it runs, for a device whose
   * draw depends on what the prediction cannot see. Absent leaves them known
   * wherever it runs.
   */
  notKnownWhile?: readonly PredictionFactor[];
  /**
   * Runs the recipe once every so often in place of all the time. At each run
   * it draws and makes in one go what its rates give over the whole interval,
   * at the share its switches, gate, factors and stores allow at that moment,
   * and between runs it draws and makes nothing. A stretch of the flight
   * predicted in steps longer than the interval takes the runs that fall in
   * each step across that step. Absent runs the recipe all the time.
   */
  every?: PredictionInterval;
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
  /** What the band says of the throttle, such as "throttle held", after its state, for a rule with `throttleHeld`. Absent says nothing of it. */
  throttleHeld?: string;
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
  /**
   * True when the game holds the throttle while the craft is not controlled: it
   * stays at the setting it had when control was lost until control returns, and
   * staging still works. A craft already not controlled when the prediction
   * starts holds the throttle the game reports for it, and a prediction that
   * cannot read that setting stops there. A rule that sets this and
   * `fullOrCutThrottle` holds the throttle. Absent leaves the throttle to the
   * pilot.
   */
  throttleHeld?: boolean;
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
 * The two ends of a figure a {@link PredictionModel} cannot read: the whole
 * model once with the figure at its least and once at its most. Useful for
 * predicting a flight whose result depends on a figure known only within
 * limits, such as how much of a supply each crew member draws. Used by
 * {@link PredictionModel}.
 *
 * @category Prediction
 */
export interface PredictionModelBounds {
  /** The model with the figure at its least, with the same ids as the model it bounds and no bounds of its own. */
  least: PredictionModel;
  /** The model with the figure at its most, with the same ids as the model it bounds and no bounds of its own. */
  most: PredictionModel;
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
  /**
   * The ids of other models' {@link PredictionGap}s this model answers, such
   * as the stock electric model's `transmission-draw` from a model that bills
   * the craft's antennas itself: those gaps are left out of what the
   * prediction lists. Useful for keeping the operator from reading two
   * contradicting notes about one figure. Applied only while this model is in
   * force, and only to gaps, never to another model's rates.
   */
  settles?: readonly string[];
  /** What each part draws and makes. */
  resources?: readonly PredictionResourceRate[];
  /** Recipes parts run, limited by what they are fed. */
  processes?: readonly PredictionProcess[];
  /** When each engine can light. */
  engines?: readonly PredictionEngineRule[];
  /** States that take something away from the craft. */
  conditions?: readonly PredictionCondition[];
  /** Things that happen around the craft at a known time, which the prediction lists on its timeline. */
  environmentEvents?: readonly PredictionEnvironmentEvent[];
  /**
   * The model as it would be at each end of a figure it cannot read, where the
   * figure is known to lie between two limits, such as a crew member's draw of
   * a supply when only its spread is known. The prediction flies the flight
   * once with `least`, once with `most` and once with the model itself, and
   * shows each time as the range the runs give and each amount with the band
   * between them. Absent flies the model alone.
   */
  bounds?: PredictionModelBounds;
  /**
   * The model to fly in place of this one once the flight has been given the
   * data rate of the route home along it, with the same id and no `linked` of
   * its own. The prediction first flies the model itself, then works out where
   * the craft is in contact and at what rate along that flight, and where the
   * comms model gives a rate for all of it flies the flight again with
   * `linked`, whose recipes may set `inContact` and `perLinkRate`. Where the comms model gives no rate, as stock CommNet gives
   * none, the model itself stays. Useful for a model that gives a draw as a
   * range, by `bounds`, until the link's rate is known. Absent flies the
   * model once.
   */
  linked?: PredictionModel;
  /** Rules that the craft is controlled only while the units on it cover its mass. */
  controlRules?: readonly PredictionControlRule[];
  /** The devices of the craft that are on or off, which the rates and processes name by `switch`. */
  switches?: readonly PredictionSwitch[];
  /**
   * Part actions a numbered action group fires beyond those the craft's own
   * bindings give, such as the groups above ten a mod adds. Each names the
   * group, the part by its id in `editor.parts` and the label the part's menu
   * gives the action. `activated` is whether the action itself stands
   * activated, which a plain toggle of the group flips: absent where it is not
   * known, and a toggle of an action whose state is not known leaves the
   * device it sets not known. Absent for a model that adds none.
   */
  groupActions?: readonly {
    group: number;
    partId: string;
    label: string;
    activated?: boolean;
  }[];
  /** What the model leaves out. */
  gaps?: readonly PredictionGap[];
  /** Where the model's rates and processes that name a gate may run. */
  gates?: readonly PredictionGate[];
  /**
   * Stores of a resource that no part of the craft carries, such as an
   * experiment's data or the room left on its drive, which hold `amount` of
   * `capacity` units at the start and fill and empty like a tank. A process
   * whose output has no room left stops, so a full store stops what fills
   * it. Several models naming one resource share the first store declared.
   */
  stores?: readonly {
    /** The resource, by a name unique to what it stores. */
    resource: string;
    /** Units it holds when full. */
    capacity: number;
    /** Units it holds at the start. Absent is empty. */
    amount?: number;
    /** What the operator calls what it stores, such as "Magnetometer Boom data", wherever the prediction names it. Absent names it by `resource`. */
    label?: string;
  }[];
  /** What the prediction needs to work out the temperature of the craft's surroundings, for a recipe under a `"temperature-difference"` factor. */
  environment?: PredictionEnvironment;
  /**
   * Every solar panel of the flight makes its rating times the square of
   * `referenceDistance` over its distance from the star, in place of its own
   * `distanceCurve` or `ratedDistance`, as a mod that takes over the game's panels has it.
   * Absent leaves each panel to its own curve.
   */
  panelFlux?: {
    /** Metres from the star's centre at which a panel makes its rating. */
    referenceDistance: number;
  };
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
  /**
   * The craft's own shape as a game's life support measures it in flight.
   * Present, the temperature off the home body's ground is the craft's own: it
   * radiates from `surfaceArea` what it absorbs of the star's light over
   * `solarCrossSection` and of the body's reflected light and heat over
   * `bodyCrossSection`, against the air's temperature inside the air and the
   * temperature of empty space outside it, with the body's light and heat
   * worked out from the body's figures in the prediction's system. Absent,
   * or where a figure that needs is not known (inside the air, the body's
   * `airDensity`), the surroundings are the black body above, as a game's
   * planner has them.
   */
  craft?: {
    /** The area in m² the craft shows the star, weighted by how well its parts absorb. Used where `parts` is absent. */
    solarCrossSection: number;
    /** The area in m² the craft shows the body below, weighted the same way. Used where `parts` is absent. */
    bodyCrossSection: number;
    /**
     * What each part shows by direction. Present, the area the craft shows the
     * star and the body is worked out at every step of the flight from the way
     * the craft is turned then. A part the craft does not have leaves the two
     * figures above in use for the whole flight.
     */
    parts?: readonly PredictionPartArea[];
    /** The craft's whole radiating surface in m². */
    surfaceArea: number;
    /** How well the craft radiates, from 0 to 1. */
    emissivity: number;
  };
}

/**
 * The area one part of a craft shows a star or a body from each side, how much
 * of the light falling on it the part absorbs, and the box by which it shades
 * the parts behind it. Useful for predicting the temperature of a craft that
 * turns as it flies. Used by {@link PredictionEnvironment}.
 *
 * Seen from a direction, the part shows the sum over the faces on that side of
 * the face's area times the cosine of the angle between the face and the
 * direction, less the share of its box that the boxes of nearer parts cover.
 * Every part that shades another belongs in the list, one that absorbs nothing
 * with an absorptivity of 0.
 *
 * @category Prediction
 */
export interface PredictionPartArea {
  /** The part, by its id in the craft's parts. */
  partId: string;
  /** The area in m² of the faces no joined part covers, toward the part's own right, left, up, down, forward and back, in that order: its +x, -x, +y, -y, +z and -z axes as the game has them. */
  faces: readonly [
    right: number,
    left: number,
    up: number,
    down: number,
    forward: number,
    back: number,
  ];
  /** The share of the light on the part that it absorbs, from 0 to 1. */
  absorptivity: number;
  /** The centre of the box the game takes the part to fill, in metres along the part's own x, y and z axes as the game has them. */
  boxCentre: readonly [x: number, y: number, z: number];
  /** The size of that box along the same axes, in metres. */
  boxSize: readonly [x: number, y: number, z: number];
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
  /** The air's density in kg/m³ at each of `airAltitude`. Inside the air it thins the star's light and the body's light and heat that reach a craft of known shape. Absent for a body with no air, or where the game's figures were not read. */
  airDensity?: readonly number[];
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
 * One Topic field a prediction model answers: the field, and the store of the
 * model whose predicted amount is its value. Useful for showing the operator
 * a figure a mod's model predicts as that Topic's own modelled value, in live
 * flight and in Planning alike. Listed in
 * {@link PredictionModelDefinition.publishes}.
 *
 * For a Topic whose payload is a list, `field` is a field of each entry and
 * `entryKey` names the entry field that tells the entries apart; `store` is
 * then called with that field's value. An entry the prediction holds no store
 * for keeps its last received value.
 *
 * @category Prediction
 */
export interface PredictionPublishedField {
  /** The id of the Topic the field is on. */
  topic: TopicId;
  /** The field of the payload, of each entry of a list payload, or, with `within`, of each item of a list inside each entry. */
  field: string;
  /** For a list payload: the field of each entry whose value names the entry. */
  entryKey?: string;
  /**
   * For a field of the items of a list inside each entry of a list payload (a
   * kerbal's rules, say): the entry's field that holds the list, and the
   * item's field whose value names the item.
   */
  within?: { list: string; key: string };
  /** The `resource` name of the store that answers the field, or for a list payload a function from an entry's name (and, with `within`, the item's name) to it. */
  store: string | ((entry: string, item: string) => string);
  /** The unit the store's amount is in. */
  unit: string;
  /** One sentence saying why the field has no predicted value, called with the last received payload when the prediction holds none of the stores. */
  notKnown?: (payload: unknown) => string;
}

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
 * Where the Topics it needs are not there, as in a scene that does not publish
 * them, it returns a model holding only a gap that says what is not predicted,
 * never `null`, which means it has nothing to add.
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
  /** The Uplink that registered the model: the handle {@link defineUplinkClient} returned. It names the model wherever the operator sees it, such as a gap the prediction lists for it. */
  owner?: UplinkClientIdentity;
  /** The Topic fields the model's stores answer. Each is shown as that Topic's modelled value wherever the prediction holds the store. */
  publishes?: readonly PredictionPublishedField[];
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
  /* A Topic field has one producer: the prediction's own figure, or one model's store. */
  for (const row of def.publishes ?? []) {
    const own: Readonly<Record<string, Readonly<Record<string, object>>>> =
      PREDICTION_FIELDS;
    if (!row.within && "column" in (own[row.topic]?.[row.field] ?? {}))
      throw new Error(
        `Prediction model "${def.id}" publishes ${row.topic} ${row.field}, which the prediction answers itself`,
      );
    for (const other of entries.values())
      if (
        other.model.publishes?.some(
          (r) =>
            r.topic === row.topic &&
            r.field === row.field &&
            r.within?.list === row.within?.list,
        )
      )
        throw new Error(
          `Prediction model "${def.id}" publishes ${row.topic} ${row.field}, which "${other.model.id}" already does`,
        );
  }
  entries.set(def.id, {
    def,
    model: {
      ...(def.requires ? { requires: def.requires } : {}),
      ...(def.owner ? { owner: def.owner } : {}),
      ...(def.publishes ? { publishes: def.publishes } : {}),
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
