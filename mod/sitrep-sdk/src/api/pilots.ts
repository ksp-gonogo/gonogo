import type { TopicId, TopicPayload } from "../topics";
import type { Value } from "../value";
import type { PlanStepValue } from "./modes";
import type { PredictionEffect, PredictionSwitch } from "./prediction-models";

/**
 * A place or velocity in a predicted flight, as `[x, y, z]` in metres or m/s on
 * axes that do not turn with the body, with z toward its north pole. Used by
 * {@link PilotState}.
 *
 * @category Prediction
 */
export type PilotVector = readonly [x: number, y: number, z: number];

/**
 * What fires an action group inside a Flight Plan step: a time from lift-off,
 * or a value crossing a threshold. Used by {@link PilotPlanStep}.
 *
 * @category Prediction
 */
export type PilotTrigger =
  | {
      /** Fires at a time from lift-off. */
      kind: "time";
      /** The time from lift-off. */
      at: Value<"s" | "min">;
    }
  | {
      /** Fires when a value crosses a threshold. */
      kind: "value";
      /** The value watched, in metres. */
      quantity: "altitude" | "apoapsis";
      /** The side of `value` that fires the trigger. */
      op: ">=" | "<=";
      /** The threshold, a length above the body's datum. */
      value: Value<"m" | "km">;
      /** The body the threshold was set for, by name. */
      body?: string;
    };

/**
 * One step of the Flight Plan as a pilot is handed it: its id, its kind, the
 * values its inputs hold and the action groups it fires. Useful for a pilot
 * reading the plan it flies. Used by {@link Pilot.begin}.
 *
 * @category Prediction
 */
export interface PilotPlanStep {
  /** The step's id, unique within the plan. */
  id: string;
  /** The id of the step's kind. */
  kind: string;
  /** The values the step's inputs hold, by input id. */
  inputs: Readonly<Record<string, PlanStepValue>>;
  /** The action groups the step fires, each with what fires it. */
  intents?: ReadonlyArray<{
    group: number;
    label: string;
    trigger: PilotTrigger;
  }>;
}

/**
 * Something a pilot did during a predicted run, at the time it did it. The
 * Timeline shows each as a mark. Used by {@link PilotRun.events}.
 *
 * @category Prediction
 */
export interface PilotEvent {
  /** Seconds since the run began. */
  t: number;
  /** What sort of thing the pilot did. */
  kind:
    | "stage"
    | "throttle"
    | "steer"
    | "action"
    | "note"
    | "error"
    /** The craft entered or left a body's sphere of influence, or passed the periapsis it arrives at. */
    | "encounter"
    /** A model's condition began or ended, or is projected to begin past the end of the flight. */
    | "condition"
    /** An engine did not light. */
    | "ignition"
    /** Something around the craft that a model places at a known time, such as a storm arriving. */
    | "environment";
  /** The words the Timeline shows for the mark. */
  text: string;
  /** For an `"environment"` event: the model's id for it and its kind. */
  environment?: { id: string; kind: string };
  /** For a `"condition"` event: the id of the model condition it is about. */
  condition?: string;
  /** For a `"condition"` event about one thing on the craft: that thing's name as the game gives it, such as the title of the part that overheats. */
  subject?: string;
  /** For a `"condition"` event: true when it is the consequence that follows a condition, such as the crew lost after a supply runs out. */
  consequence?: boolean;
  /** For a `"condition"` event: true when it is projected past the end of the flight rather than flown. */
  projected?: boolean;
  /** For a `"condition"` consequence whose arrival depends on a step of the game's clock the flight does not know: the latest time in seconds since the run began it can arrive, `t` being the earliest. Absent when the time is one figure, or when the flight ends before the latest bound arrives. */
  latestT?: number;
  /** For a `"condition"` event of a prediction flown at the two ends of a figure it could not read: true when only one of the two flights reaches it, so it may never happen. */
  possible?: boolean;
  /** For a `"condition"` event: how the Timeline colours its mark, `"no-go"` for what ends the crew or the craft and `"caution"` for what does not. Absent is `"no-go"` for a consequence and `"caution"` for the condition itself. */
  tone?: "caution" | "no-go";
  /** A height the mark is about, in metres above the datum, for the label to write after the text in the reader's units. */
  height?: number;
  /** A reading the mark is about, such as a coverage in `"%"`, for the label to write after the text in the reader's units. */
  quantity?: { magnitude: number; unit: string };
  /** The id of the plan step the mark is for, when it is for one, such as a step that settles the propellant. */
  step?: string;
  /** True when the mark says a step cannot be judged because something it needs could not be read. The step then has no verdict. */
  unknown?: true;
  /** Seconds the thing the mark names lasted, for one that takes time, such as the burn of a settling motor. */
  seconds?: number;
  /**
   * For a pilot flying {@link Pilot.alongside} the plan's own: the controls
   * `source` holds from this moment until its next event that says, so the
   * Flight Plan can say which of its own steps those controls are taken from.
   * Empty when it holds none.
   */
  holds?: ReadonlyArray<"throttle" | "attitude">;
  /** What in the pilot did it, such as the file of a script, named in the Flight Plan's facts. */
  source?: string;
  /** True at the moment `source` stops running, such as a script's program ending. */
  ends?: boolean;
  /** For an `"error"`: the line of `source` it stopped at. The Flight Plan writes it on the step the error happened in. */
  line?: number;
  /** What `source` runs on, such as the name tag of the computer running a script. */
  runner?: string;
  /**
   * What `source` waits on from this moment until its next event, such as
   * "target", "maneuver node" or "action group 1". The Flight Plan writes it
   * after "gives" on the step named by `givenBy`, and under a step that
   * `stalls`.
   */
  waits?: string;
  /** For a wait: the id of the plan step that gives what is waited for. Absent when no step the plan has still to fly gives it. */
  givenBy?: string;
  /** For a wait: the id of the plan step that started `source`. The Flight Plan writes the wait on that step. */
  startedBy?: string;
  /**
   * True on a note for a plan step the pilot can never finish, such as a wait
   * for a script that itself waits for something no step before it gives. The
   * Flight Plan marks the step named by `step` "Stalls", with `source` and
   * `waits` beneath.
   */
  stalls?: true;
}

/**
 * The predicted craft at one step, as a pilot reads it to decide what to do.
 * Distances are in metres, speeds in m/s, mass in tonnes, thrust in kN,
 * pressure in kPa and angles in degrees. Useful for a pilot that flies the
 * craft as a mod's autopilot does. Passed to {@link PilotRun.step}.
 *
 * @category Prediction
 */
export interface PilotState {
  /** Seconds since the run began. */
  t: number;
  /** The body the craft is about, by name. */
  body: string;
  /** The body's gravitational parameter, in m³/s². */
  bodyMu: number;
  /** The body's radius, in metres. */
  bodyRadius: number;
  /** The depth of the body's air in metres above its datum, or 0 for a body with none. */
  atmosphereDepth: number;
  /** Seconds the body takes to turn once, or `undefined` for one that does not turn. */
  rotationPeriod: number | undefined;
  /** The craft's place and velocity relative to that body's centre, on axes that do not turn with it, in metres and m/s. */
  position: PilotVector;
  /** The craft's velocity relative to that body's centre, on the axes of `position`, in m/s. */
  velocity: PilotVector;
  /** The craft's velocity through the air at its place, which turns with the body, on the same axes as `position`. */
  surfaceVelocity: PilotVector;
  /** Seconds until the craft reaches its periapsis, or `undefined` on a path that has passed it for good. */
  timeToPeriapsis: number | undefined;
  /** What the craft cannot do now, from the conditions the models hold it to. */
  effects: readonly PredictionEffect[];
  /** Height above the body's datum, in metres. */
  altitude: number;
  /** Height of the apoapsis above the datum, in metres, or infinity on a path that does not close. */
  apoapsis: number;
  /** Height of the periapsis above the datum, in metres. */
  periapsis: number;
  /** Seconds until the craft reaches its apoapsis, or `undefined` on a path with none ahead. */
  timeToApoapsis: number | undefined;
  /** Speed away from the body's centre, in m/s, negative while descending. */
  verticalSpeed: number;
  /** Speed through the air at the craft's place, in m/s. */
  surfaceSpeed: number;
  /** Speed relative to the body's centre, in m/s. */
  orbitalSpeed: number;
  /** Latitude under the craft, in degrees. */
  latitude: number;
  /** Longitude under the craft, in degrees. */
  longitude: number;
  /** The craft's mass, in tonnes. */
  mass: number;
  /** The craft's mass with every resource it carries taken out, in tonnes. Absent reads as not given. */
  dryMass?: number;
  /** Thrust of every lit engine with propellant at full throttle, at this air pressure. */
  availableThrust: number;
  /** Thrust the engines give at the throttle the craft last flew, in kN. Absent while that throttle is not known. */
  thrust?: number;
  /** Height above the ground the prediction lands on, in metres. Absent reads as not given. */
  heightAboveGround?: number;
  /** The lit engines' thrust over their propellant flow at this air pressure, in m/s. Absent while no engine can burn. */
  exhaustVelocity?: number;
  /** The craft's mass once the lit engines have burned all the propellant they can reach, in tonnes. Absent while no engine can burn. */
  burnoutMass?: number;
  /** The next stage to fire is this number minus one, as in the game's staging list. */
  stage: number;
  /** Units of each propellant the lit engines can still draw, by resource name. */
  stageResources: Readonly<Record<string, number>>;
  /** Units of each resource on the whole craft, every stage counted, by resource name. Absent reads as not given. */
  craftResources?: Readonly<Record<string, number>>;
  /** True while a stage still to fire lights an engine. */
  enginesAhead: boolean;
  /** True while a stage still to fire holds a stowed parachute. */
  parachutesAhead: boolean;
  /** True while a stage still to fire releases a launch clamp that still holds the craft. Absent reads as false. */
  clampsAhead?: boolean;
  /** True while the next stage to fire separates only engines that have flamed out or drop tanks that have run dry, lights no engine or parachute itself, and an engine that stays on the craft still burns. Absent reads as false. */
  spentAhead?: boolean;
  /** Air pressure at the craft, in kPa. */
  pressure: number;
  /** Dynamic pressure on the craft, in kPa. */
  dynamicPressure: number;
  /** Where the craft points: compass heading and degrees above the horizon. */
  heading: number;
  /** Degrees the nose points above the horizon. */
  pitch: number;
  /** True while the craft rolls on its wheels. */
  onGround?: boolean;
  /** For a craft on a runway: the speed through the air, in m/s, at which its wings lift its weight at the nose-up pitch the roll allows. */
  liftOffSpeed?: number;
  /** Where the craft is in its flight. */
  status: "prelaunch" | "flying" | "sub-orbital" | "orbiting";
  /**
   * The id of the plan step this pilot is flying now, given while the plan is
   * in a step the pilot covers. Absent through the other steps, which a pilot
   * that flies {@link Pilot.alongside} is also asked through.
   */
  step?: string;
  /**
   * The target the plan has picked, where it is from the craft and how fast
   * it moves against it, on the axes of `position`. Absent before the plan
   * picks one, and for a target the prediction cannot place.
   */
  target?: PilotTarget;
  /**
   * The plan's manoeuvre nodes the craft has still to fly, soonest first.
   * Absent when there are none.
   */
  nodes?: readonly PilotNode[];
  /**
   * The craft's switchable devices as predicted at this step, each by the id
   * of its {@link PredictionSwitch}. `on` is absent for a device whose state
   * is not known, which is neither on nor off. `actions` are the part actions
   * that set it, as its switch declares them. Absent when no model declares a
   * device.
   */
  devices?: ReadonlyArray<{
    id: string;
    partId: string;
    label: string;
    on?: boolean;
    actions?: PredictionSwitch["actions"];
    /** True while the device is off because it stopped itself for want of a resource, by its switch's `stopsWhenShort` rule. */
    stoppedItself?: boolean;
  }>;
  /** The numbers of the action groups that are on at this step. Absent when the prediction does not track them, which says nothing about any group. */
  actionGroups?: readonly number[];
  /**
   * The craft's own orbit about `body` at this step. Absent reads as not
   * given. Worked out when read, so it is there only while `step` runs, and a
   * spread of the state does not carry it.
   */
  orbit?: PilotOrbit;
  /**
   * The craft's mass with every tank it carries full, in tonnes. Absent reads
   * as not given. Worked out when read, so it is there only while `step` runs,
   * and a spread of the state does not carry it.
   */
  wetMass?: number;
  /**
   * The Δv each stage still to burn gives, flown one after another from the
   * craft as it is now, in the order they fire. A stage that burns nothing
   * has no entry. Absent reads as not given. Worked out when read, so it is
   * there only while `step` runs, and a spread of the state does not carry it.
   */
  stageDeltaV?: readonly PilotStageDeltaV[];
  /**
   * Every part still on the craft, in the craft's own order with its root
   * first. Absent reads as not given. Worked out when read, so it is there only
   * while `step` runs, and a spread of the state does not carry it.
   */
  parts?: readonly PilotPart[];
}

/**
 * The craft's own orbit as a pilot reads it, in the game's terms: metres,
 * degrees and seconds. Its apoapsis and periapsis are those of
 * {@link PilotState}. Used by {@link PilotState}.
 *
 * @category Prediction
 */
export interface PilotOrbit {
  /** The semi-major axis, in metres, negative on a path that does not close. */
  sma: number;
  /** The eccentricity, 1 or more on a path that does not close. */
  ecc: number;
  /** The inclination, in degrees. */
  inc: number;
  /** The longitude of the ascending node, in degrees. */
  lan: number;
  /** The argument of periapsis, in degrees. */
  argPe: number;
  /** The angle from periapsis to the craft along the orbit, in degrees from 0 to 360. */
  trueAnomaly: number;
  /** The mean anomaly at this step, in degrees from 0 to 360 on a closed orbit. */
  meanAnomaly: number;
  /** Seconds for one turn of the orbit. Absent on a path that does not close. */
  period?: number;
}

/**
 * The Δv one stage still to burn gives, flown after the stages before it.
 * Used by {@link PilotState}.
 *
 * @category Prediction
 */
export interface PilotStageDeltaV {
  /** The stage's number, as the game's staging list numbers it: the stage the craft is in now is {@link PilotState.stage}. */
  stage: number;
  /** The Δv in vacuum, in m/s. */
  vacuum: number;
  /** The Δv at the air pressure the craft is in now, in m/s. */
  current: number;
  /** The Δv at the air pressure at the datum of the body the craft is about, in m/s. */
  seaLevel: number;
  /** Seconds the stage burns at full throttle. */
  duration: number;
}

/**
 * One part of the craft as a pilot reads it. Masses are in tonnes. Used by
 * {@link PilotState}.
 *
 * @category Prediction
 */
export interface PilotPart {
  /** The part's id, the same for the part at every step. */
  id: string;
  /** The part's internal name, such as `fuelTank.long`. */
  name: string;
  /** The part's name as the game shows it. */
  title: string;
  /** The id of the part it is attached to. Absent for the root part. */
  parentId?: string;
  /** The stage that activates the part, as the game's staging list numbers it, or -1. */
  stage: number;
  /** The stage that separates the part from the craft, or -1 for a part that stays on. */
  decoupledIn: number;
  /** The part's mass with what it holds now. */
  mass: number;
  /** The part's mass with nothing in it. */
  dryMass: number;
  /** The part's mass with every tank in it full. */
  wetMass: number;
  /** The units of each resource the part holds now, and the most it can hold, by resource name. */
  resources: Readonly<Record<string, { amount: number; capacity: number }>>;
  /** The part's engine. Absent for a part with none. */
  engine?: PilotEngine;
}

/**
 * One engine of the craft as a pilot reads it: thrust in kN, specific impulse
 * in seconds, mass flow in tonnes a second, all at the air pressure the craft
 * is in now. Used by {@link PilotPart}.
 *
 * @category Prediction
 */
export interface PilotEngine {
  /** `"inactive"` until its stage fires, `"flamed-out"` once it has no propellant to draw, otherwise `"active"`. */
  state: "inactive" | "active" | "flamed-out";
  /** Thrust at the throttle the craft last flew. 0 while that throttle is not known. */
  thrust: number;
  /** Thrust at full throttle with the thrust limiter as set, while the engine can burn, otherwise 0. */
  availableThrust: number;
  /** Thrust at full throttle with no thrust limiter, while the engine can burn, otherwise 0. */
  maxThrust: number;
  /** Mass flow at the throttle the craft last flew. */
  massFlow: number;
  /** Specific impulse at the air pressure the craft is in now. */
  isp: number;
  /** Specific impulse in vacuum. */
  ispVacuum: number;
  /** Specific impulse at one atmosphere of air pressure. */
  ispSeaLevel: number;
}

/**
 * A manoeuvre node of the plan as a pilot reads it: when it is and the Δv
 * still to burn there, in m/s. The orbit a node aims for stays as it was
 * planned, so the Δv shrinks as the craft burns toward it, wherever that burn
 * is made. Used by {@link PilotState}.
 *
 * @category Prediction
 */
export interface PilotNode {
  /** The id of the plan step the node is. */
  id: string;
  /** When the node is, in seconds since the run began. */
  at: number;
  /** The Δv still to burn, on the run's axes: the planned orbit's velocity at the node less the craft's own orbit's velocity there. */
  burnVector: PilotVector;
  /** That Δv along the craft's own orbit at the node: prograde, normal and radial out. */
  prograde: number;
  /** The part of that Δv along the orbit's normal, in metres per second. */
  normal: number;
  /** The part of that Δv along the orbit's radial direction, in metres per second. */
  radial: number;
}

/**
 * The plan's picked target as a pilot reads it, relative to the craft:
 * distances in metres, speeds in m/s. Used by {@link PilotState}.
 *
 * @category Prediction
 */
export interface PilotTarget {
  /** The target's name. */
  name: string;
  /** "body" for a planet or moon, "vessel" for another craft. */
  kind: "body" | "vessel";
  /** Where the target is from the craft. */
  position: PilotVector;
  /** The target's velocity less the craft's. */
  velocity: PilotVector;
  /** How far the target is from the craft. */
  distance: number;
  /** The target's own orbit about the body it is about. Absent for the star and for an orbit that does not close. */
  orbit?: PilotTargetOrbit;
}

/**
 * The orbit of a picked target about its own body, in the game's terms:
 * metres, degrees and seconds, apoapsis and periapsis as heights above that
 * body's surface. Used by {@link PilotTarget}.
 *
 * @category Prediction
 */
export interface PilotTargetOrbit {
  /** The body the target is about, by name. */
  body: string;
  /** The semi-major axis, in metres. */
  sma: number;
  /** The eccentricity. */
  ecc: number;
  /** The inclination, in degrees. */
  inc: number;
  /** The longitude of the ascending node, in degrees. */
  lan: number;
  /** The argument of periapsis, in degrees. */
  argPe: number;
  /** The apoapsis, as a height above the body's surface in metres. */
  apoapsis: number;
  /** The periapsis, as a height above the body's surface in metres. */
  periapsis: number;
  /** Seconds for one turn of the orbit. */
  period: number;
}

/**
 * Where a pilot wants the craft pointed. Used by {@link PilotCommand}.
 *
 * @category Prediction
 */
export type PilotAttitude =
  | {
      /** Points at a compass heading and a pitch. */
      kind: "heading";
      /** Compass heading, in degrees. */
      heading: number;
      /** Degrees above the horizon. */
      pitch: number;
    }
  | {
      /** Points along the direction of travel. */
      kind: "prograde";
      /** Whether travel is measured against the surface or the orbit. */
      frame: "surface" | "orbit";
    }
  | {
      /** Points against the direction of travel. */
      kind: "retrograde";
      /** Whether travel is measured against the surface or the orbit. */
      frame: "surface" | "orbit";
    }
  | {
      /** A direction fixed against the stars, as a maneuver node's burn is held. */
      kind: "direction";
      /** The direction, on the run's axes. */
      direction: PilotVector;
    };

/**
 * What a pilot asks of the craft for the coming step. Returned by
 * {@link PilotRun.step}.
 *
 * @category Prediction
 */
export interface PilotCommand {
  /** 0 to 1. */
  throttle: number;
  /** Absent leaves the craft with no steering input. */
  attitude?: PilotAttitude;
  /**
   * Counts the times this pilot has set its steering, as a script does with
   * each steering lock. A change of it makes the craft's steering start afresh
   * on the attitude asked for, keeping nothing it had built up toward the one
   * before. An attitude that moves by itself, such as one following the
   * craft's path, keeps the same count. Absent never starts it afresh.
   */
  steeringSet?: number;
  /** How many times to stage now. */
  stage?: number;
  /** True arms every parachute on the craft. */
  parachutes?: boolean;
  /** Action groups to fire now, by number. */
  actionGroups?: readonly number[];
  /** Devices to set now, each by the id of its {@link PredictionSwitch} and whether it is on. Absent sets none. */
  switches?: readonly { id: string; on: boolean }[];
  /**
   * Devices to set now through the device's own control, as an operator does
   * from the device's own panel, each by the id of its {@link PredictionSwitch}
   * and whether it is on. Unlike `switches`, this reaches a device that has
   * stopped itself and ends that stop, so the device stays off until it is
   * switched on. Absent sets none.
   */
  ownSwitches?: readonly { id: string; on: boolean }[];
  /** Action groups to set now, each by number and the state it is set to. A group already in that state does not fire. */
  groups?: readonly { group: number; on: boolean }[];
  /**
   * Part actions to run now, each by the id of the part in `editor.parts` and
   * the label its menu gives the action. `on` is the direction the action is
   * run in, and absent for an action run with no direction.
   */
  partActions?: readonly { partId: string; label: string; on?: boolean }[];
  /** The ids of devices whose state the pilot changed in a way it cannot say, each of which is not known from now on. */
  unknown?: readonly string[];
  /** Seconds the craft can fly on this command before the pilot needs asking again. Absent asks every step. */
  holdFor?: number;
  /**
   * The controls a pilot that flies {@link Pilot.alongside} the plan's own
   * leaves to it for this step, as a script that has not taken the throttle
   * leaves it to the person at the controls. Absent takes every control.
   */
  leaves?: ReadonlyArray<"throttle" | "attitude">;
  /**
   * True while a pilot that flies {@link Pilot.alongside} the plan's own is
   * going to stage, such as a script counting down to a `STAGE`. The plan's
   * own pilot then leaves every stage on the ground to it. Once this pilot has
   * staged, or the craft has left the ground, the plan's own pilot fires no
   * stage while this one holds a control.
   */
  willStage?: boolean;
  /**
   * True once nobody is to fly the craft, such as after a script holding a
   * control has stopped on an error. For a pilot that flies
   * {@link Pilot.alongside} the plan's own: the plan's own pilot then fires no
   * stage and meets no step that needs flying, while its waits for a time
   * still end. The command keeps whatever the pilot still holds.
   */
  abandoned?: boolean;
  /**
   * Seconds the prediction may fly ahead on this pilot's answers before it
   * asks {@link PilotRun.review} whether they stand. Every step in that time
   * is still asked, and the run answers at once from what it already knows.
   * Set by a pilot whose decisions are made outside the app, so that it is
   * asked once for many steps rather than once a step.
   */
  ahead?: number;
}

/**
 * How many of the steps flown ahead a pilot's answers stood for. Returned by
 * {@link PilotRun.review}.
 *
 * @category Prediction
 */
export interface PilotReview {
  /**
   * The steps, counted from the first asked after the command that set
   * {@link PilotCommand.ahead}, whose answers stand. Fewer than were asked
   * takes the prediction back to the first that does not, and asks it again.
   */
  held: number;
}

/**
 * One predicted flight under a pilot, from the pad. Made by
 * {@link Pilot.begin}.
 *
 * @category Prediction
 */
export interface PilotRun {
  /** The command for the coming step. A pilot that asks something outside the app for it may answer with a promise. */
  step(state: PilotState): PilotCommand | Promise<PilotCommand>;
  /** The steps of the plan this pilot has reached, by step id, with the time of each. */
  readonly reached: ReadonlyMap<string, number>;
  /** The ids of the plan's steps this pilot flies. */
  readonly covers: ReadonlySet<string>;
  /** What the pilot has done so far in this run, in order. */
  readonly events: readonly PilotEvent[];
  /** True once the pilot has nothing more to command. */
  readonly finished: boolean;
  /** Why the pilot stopped, when it reached something it cannot fly. */
  readonly error: string | undefined;
  /**
   * Why the prediction cannot say what the craft does after now, when the
   * pilot can no longer tell: the run ends at the step this is first set, with
   * it as the run's error, rather than flying on without the pilot.
   */
  readonly cannotFollow?: string;
  /**
   * What the pilot read that the prediction does not carry, in the pilot's
   * own words, such as "launch.ks, line 14: SHIP:SENSORS is not in the
   * prediction". Useful for showing the operator where a script stops being
   * predicted, at that moment on the flight, rather than no prediction at
   * all. The run ends at the step this is first set: the flight up to there
   * is flown and drawn, and each step not yet reached is not known. It is
   * not the run's error. A pilot that sets it also sets
   * {@link PilotRun.cannotFollow} to the same words, which an app that does
   * not read this one ends the run on.
   */
  readonly notPredicted?: string;
  /**
   * True while the plan's current step is one this pilot can take no further,
   * such as a wait for a script that never ends, or, for a pilot flying
   * {@link Pilot.alongside}, while it holds a control for good and so keeps
   * the plan's own pilot from flying its step. A craft in orbit is then flown
   * one orbit on and the run ends, rather than flying on for days. Absent is
   * false.
   */
  readonly stalled?: boolean;
  /**
   * Says how many of the steps asked since the last command that set
   * {@link PilotCommand.ahead} its answers stood for. After a review that
   * holds fewer than were asked, the run is asked those steps again and gives
   * the same answers, then answers the next step anew.
   */
  review?(): Promise<PilotReview>;
  /**
   * A copy of the run as it stands, which the prediction keeps to go back to
   * after a {@link PilotRun.review}. Absent copies every field. A run whose
   * state is kept outside the app returns itself.
   */
  snapshot?(): PilotRun;
  /**
   * Called once, when the prediction will ask the run nothing more: its
   * flight has ended, or the prediction was cancelled or replaced by a newer
   * one. A run that holds something outside the app for its flight lets it go
   * here, and a message it sends through its {@link PilotLink} from this call
   * is delivered though it gets no answer.
   */
  close?(): void;
}

/**
 * A person's slack at the controls over one flight, as a pilot that flies by
 * hand applies it. Passed to {@link Pilot.begin}.
 *
 * @category Prediction
 */
export interface PilotHandSlack {
  /** Seconds between the lit engines running dry and the press that stages on. */
  stageDelay: number;
  /** Seconds between the craft reaching a cutoff and the throttle closing. */
  throttleDelay: number;
  /** Degrees the nose is held above the pitch the pilot aims for. */
  pitchError: number;
  /** Degrees the nose is held clockwise of the heading the pilot aims for. */
  headingError: number;
  /** Metres a second above the planned speed at which the pilot starts to rotate on a runway. */
  rotationError?: number;
}

/**
 * A pilot run's way to the page that started its prediction, for a pilot
 * whose decisions are made outside the app. What it sends is answered by the
 * registration's {@link PilotDefinition.relay}. Passed to {@link Pilot.begin}.
 *
 * @category Prediction
 */
export interface PilotLink {
  /** Sends `message` to the page and answers with what the relay answered, or rejects with why it could not. */
  send(message: unknown): Promise<unknown>;
}

/**
 * Who flies a predicted craft. Core's own follows the Flight Plan's steps the
 * way a player flying by hand would. A mod that flies craft is modelled by
 * registering one with {@link registerPilot}, which then flies the steps it
 * covers in every run of the prediction. Useful for predicting a flight the
 * way a mod's autopilot would fly it. Runs inside the prediction, away from
 * the page.
 *
 * @category Prediction
 */
export interface Pilot {
  /** Stable id of the pilot. */
  id: string;
  /**
   * True for a pilot that flies as a person at the controls does. Each drawn
   * run of a prediction then hands it a different {@link PilotHandSlack}. A
   * pilot that runs a script leaves this out and flies every run the same.
   */
  flownByHand?: boolean;
  /**
   * True for a pilot that flies beside the plan's own from the pad, as a
   * script on the craft's computer runs while a person flies, rather than
   * only through the steps it covers. It is asked at every step, and flies
   * each control its command does not {@link PilotCommand.leaves | leave}.
   */
  alongside?: boolean;
  /**
   * A fresh run. Each run of a prediction gets its own. `hand` is given only
   * to a pilot that is {@link Pilot.flownByHand}. `flying` is true for a run
   * that starts from a craft already in flight rather than on the pad.
   * `settings` is what the registration's `settings` read built from the
   * Topics it names, or `undefined` when it built none. `link` reaches the
   * registration's {@link PilotDefinition.relay}, and is given only when it
   * has one.
   */
  begin(
    plan: readonly PilotPlanStep[],
    hand?: PilotHandSlack,
    flying?: boolean,
    settings?: unknown,
    link?: PilotLink,
  ): PilotRun;
}

/**
 * The address of a module the prediction worker loads for itself: the name of
 * the export that holds the provider and, optionally, its URL. The module runs
 * inside the worker, so it reaches no page state and can import nothing the
 * page's import map names. Used by {@link PilotDefinition}.
 *
 * @category Prediction
 */
export interface PilotModule {
  /**
   * The URL the prediction worker imports the module from. Left out, it is the
   * module `uplink-tools bundle` built for this pilot's id from the
   * `gonogo.pilots` entry of the Uplink's package.json, with every import
   * inlined.
   */
  url?: string;
  /** The name of the export that holds the provider. */
  export: string;
}

/**
 * Maps each Topic in `Deps` to its newest payload, or `undefined` before it
 * has said one. Passed to {@link PilotDefinition.settings}.
 *
 * @category Prediction
 */
export type PilotSettingsTopics<Deps extends readonly TopicId[]> = {
  [Topic in Deps[number]]: TopicPayload<Topic> | undefined;
};

/**
 * A pilot an Uplink adds to the prediction of a flight from the vehicle
 * editor. It flies the Flight Plan steps of the kinds in `steps`, from the
 * start of the plan, and core's own pilot flies the rest from the craft in
 * flight. `module` is loaded by the prediction worker; `settings`, called on
 * the page with the newest payload of each Topic in `deps` whenever one
 * changes, builds the plain data the pilot's runs begin with. Useful for
 * predicting a flight the way a mod's autopilot, set up on this craft, would
 * fly it. Registered with {@link registerPilot}.
 *
 * `settings` must return directly, not through a promise, and with `requires`
 * is called only once that Domain's `<domain>.available` Topic has said true.
 *
 * @category Prediction
 */
export interface PilotDefinition<
  Deps extends readonly TopicId[] = readonly TopicId[],
> {
  /** Stable id, unique across every Uplink. */
  id: string;
  /** A Domain id: the pilot flies only while that Domain is present. */
  requires?: string;
  /** The ids of the Flight Plan step kinds this pilot flies. */
  steps: readonly string[];
  /** Where the prediction worker finds the pilot. */
  module: PilotModule;
  /** The Topics `settings` reads. */
  deps: Deps;
  /** The data each run begins with, or `null` when these Topics give the pilot nothing to fly by. */
  settings: (topics: PilotSettingsTopics<Deps>) => unknown | null;
  /**
   * Answers, on the page, what the pilot's runs send through their
   * {@link PilotLink}, such as a request to a mod that decides what the pilot
   * does. A prediction whose pilot has one flies a batch's runs together, so
   * the answers can overlap.
   */
  relay?: (message: unknown) => Promise<unknown>;
  /**
   * A key for what {@link PilotDefinition.relay} will answer for this prediction, built
   * from the same Topics as `settings`: it must change whenever any answer
   * would. Return `null` when the answers cannot be summed up in a key. With a
   * key, a prediction asked again with everything else the same, as when an
   * edit is undone, is shown from the one already flown instead of flown
   * again. Without one, or with `null`, every prediction that uses the relay is
   * flown anew. Must return directly, not through a promise.
   */
  relayKey?: (topics: PilotSettingsTopics<Deps>) => string | null;
}

const PILOTS_KEY = "__GONOGO_PILOTS__" as const;
const PILOT_SOURCES_KEY = "__GONOGO_PILOT_SOURCES__" as const;

/*
 * `uplink-tools bundle` writes the self-contained source of each declared pilot
 * into this table, keyed by pilot id, ahead of the client's own code. The
 * source becomes a Blob URL, or a data URL where Blob URLs cannot be made.
 */
export function builtPilotUrl(id: string): string {
  const slot = globalThis as typeof globalThis & {
    [PILOT_SOURCES_KEY]?: Record<string, string | undefined>;
  };
  const source = slot[PILOT_SOURCES_KEY]?.[id];
  const text =
    source ??
    `throw new Error(${JSON.stringify(
      `Pilot "${id}" gives no module url and has no entry under "gonogo.pilots" in the Uplink's package.json, so no pilot module was built for it`,
    )});`;
  if (typeof URL.createObjectURL === "function")
    return URL.createObjectURL(new Blob([text], { type: "text/javascript" }));
  return `data:text/javascript;charset=utf-8,${encodeURIComponent(text)}`;
}

type RegisteredPilot = Omit<PilotDefinition, "module"> & {
  module: Required<PilotModule>;
};

interface PilotRegistry {
  entries: Map<string, { def: object; pilot: RegisteredPilot }>;
  listeners: Set<() => void>;
}

/* One global slot, so two copies of this package still share one registry. */
function state(): PilotRegistry {
  const slot = globalThis as typeof globalThis & {
    [PILOTS_KEY]?: PilotRegistry;
  };
  slot[PILOTS_KEY] ??= { entries: new Map(), listeners: new Set() };
  return slot[PILOTS_KEY];
}

function changed(): void {
  for (const cb of state().listeners) cb();
}

/**
 * Adds a pilot to the prediction of a flight from the vehicle editor, so the
 * predicted flight is flown by what an Uplink's mod would fly. Useful for
 * predicting a mod's autopilot against the craft as set up. Used by Uplinks
 * whose mod flies craft, such as an ascent autopilot.
 *
 * An id already registered throws, unless the same definition is registering
 * again, which is ignored.
 *
 * @category Prediction
 */
export function registerPilot<const Deps extends readonly TopicId[]>(
  def: PilotDefinition<Deps>,
): void {
  const entries = state().entries;
  const had = entries.get(def.id);
  if (had?.def === def) return;
  if (had) throw new Error(`Pilot "${def.id}" is already registered`);
  entries.set(def.id, {
    def,
    pilot: {
      ...(def.requires ? { requires: def.requires } : {}),
      id: def.id,
      steps: def.steps,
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
 * Removes every registered pilot, so a test starts with none.
 *
 * @category Prediction
 */
export function clearPilots(): void {
  state().entries.clear();
  changed();
}

/**
 * Every pilot registered so far, in the order registered. Useful for a test
 * that checks an Uplink registered the pilot that flies a predicted run for
 * the operator's Flight Plan. Used by the planning source that builds the
 * prediction.
 *
 * @category Prediction
 */
export function getPilots(): readonly (Omit<PilotDefinition, "module"> & {
  module: Required<PilotModule>;
})[] {
  return [...state().entries.values()].map((e) => e.pilot);
}

/** Calls `cb` whenever a pilot is registered or they are cleared, and returns the function that stops it. */
export function onPilotsChange(cb: () => void): () => void {
  const listeners = state().listeners;
  listeners.add(cb);
  return () => {
    listeners.delete(cb);
  };
}
