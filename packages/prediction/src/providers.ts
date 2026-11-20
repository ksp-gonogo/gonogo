import type { PredictionEffect } from "@ksp-gonogo/sitrep-sdk";
import type { Vec3 } from "./math";
import type { CraftPart, PilotEvent, PlanStep } from "./types";

/** A part still on the craft, with the state that changes how the air meets it. */
export interface AeroPartState {
  part: CraftPart;
  parachute?: "stowed" | "semi-deployed" | "deployed";
}

/**
 * The air meeting the craft at one instant. Vectors are in the craft's frame.
 * Speeds are in m/s, density in kg/m³, pressure in kPa and masses in tonnes.
 */
export interface AirFlow {
  /** The craft's velocity through the air, at its centre of mass. */
  velocity: Vec3;
  /** The craft's rate of turn, in rad/s. */
  angularVelocity: Vec3;
  centreOfMass: Vec3;
  density: number;
  pressure: number;
  mach: number;
  /** Each part's mass now, in the order the parts were given to {@link AeroModel.configure}. */
  partMass: readonly number[];
}

/** The air's push on the craft, in the craft's frame: force in kN and torque about the centre of mass in kN·m. */
export interface AeroLoads {
  force: Vec3;
  torque: Vec3;
}

/** An aero model set up for one arrangement of the craft's parts. Made by {@link AeroModel.configure}. */
export interface AeroConfiguration {
  /** The loads for this flow, or `undefined` where the model has no answer, which ends the run there. */
  loads(flow: AirFlow): AeroLoads | undefined;
}

/**
 * How the air acts on a craft. Core's own follows the game's stock
 * aerodynamics. A mod that replaces the game's aerodynamics is modelled by
 * registering one under the id the editor craft reports as its
 * `aerodynamics`.
 */
export interface AeroModel {
  id: string;
  /** Called at the start of a run and again whenever a part leaves or a parachute changes state. */
  configure(parts: readonly AeroPartState[]): AeroConfiguration;
}

/**
 * The predicted craft at one step, as a pilot reads it to decide what to do.
 * Distances are in metres, speeds in m/s, mass in tonnes, thrust in kN,
 * pressure in kPa and angles in degrees.
 */
export interface PilotState {
  /** Seconds since the run began. */
  t: number;
  /** The body the craft is about, by name. */
  body: string;
  /** The craft's place and velocity relative to that body's centre, on axes that do not turn with it, in metres and m/s. */
  position: Vec3;
  velocity: Vec3;
  /** Seconds until the craft reaches its periapsis, or `undefined` on a path that has passed it for good. */
  timeToPeriapsis: number | undefined;
  /** What the craft cannot do now, from the conditions the models hold it to. */
  effects: readonly PredictionEffect[];
  altitude: number;
  apoapsis: number;
  periapsis: number;
  /** Seconds until the craft reaches its apoapsis, or `undefined` on a path with none ahead. */
  timeToApoapsis: number | undefined;
  verticalSpeed: number;
  surfaceSpeed: number;
  orbitalSpeed: number;
  latitude: number;
  longitude: number;
  mass: number;
  /** Thrust of every lit engine with propellant at full throttle, at this air pressure. */
  availableThrust: number;
  /** The next stage to fire is this number minus one, as in the game's staging list. */
  stage: number;
  /** Units of each propellant the lit engines can still draw, by resource name. */
  stageResources: Readonly<Record<string, number>>;
  /** True while a stage still to fire lights an engine. */
  enginesAhead: boolean;
  /** True while a stage still to fire holds a stowed parachute. */
  parachutesAhead: boolean;
  pressure: number;
  dynamicPressure: number;
  /** Where the craft points: compass heading and degrees above the horizon. */
  heading: number;
  pitch: number;
  status: "prelaunch" | "flying" | "sub-orbital" | "orbiting";
}

/** Where a pilot wants the craft pointed. */
export type PilotAttitude =
  | { kind: "heading"; heading: number; pitch: number }
  | { kind: "prograde"; frame: "surface" | "orbit" }
  | { kind: "retrograde"; frame: "surface" | "orbit" }
  /** A direction fixed against the stars, on the run's axes, as a manoeuvre node's burn is held. */
  | { kind: "direction"; direction: Vec3 };

/** What a pilot asks of the craft for the coming step. */
export interface PilotCommand {
  /** 0 to 1. */
  throttle: number;
  /** Absent leaves the craft with no steering input. */
  attitude?: PilotAttitude;
  /** How many times to stage now. */
  stage?: number;
  /** True arms every parachute on the craft. */
  parachutes?: boolean;
  /** Action groups to fire now, by number. */
  actionGroups?: readonly number[];
  /** Seconds the craft can fly on this command before the pilot needs asking again. Absent asks every step. */
  holdFor?: number;
}

/** One flight under a pilot, from the pad. Made by {@link Pilot.begin}. */
export interface PilotRun {
  /** The command for the coming step. A pilot that asks something outside the app for it may answer with a promise. */
  step(state: PilotState): PilotCommand | Promise<PilotCommand>;
  /** The steps of the plan this pilot has reached, by step id, with the time of each. */
  readonly reached: ReadonlyMap<string, number>;
  /** The ids of the plan's steps this pilot can fly. */
  readonly covers: ReadonlySet<string>;
  readonly events: readonly PilotEvent[];
  /** True once the pilot has nothing more to command. */
  readonly finished: boolean;
  /** Why the pilot stopped, when it reached something it cannot fly. */
  readonly error: string | undefined;
}

/**
 * A person's slack at the controls over one flight, as a pilot that flies by
 * hand applies it.
 */
export interface HandSlack {
  /** Seconds between the lit engines running dry and the press that stages on. */
  stageDelay: number;
  /** Seconds between the craft reaching a cutoff and the throttle closing. */
  throttleDelay: number;
  /** Degrees the nose is held above the pitch the pilot aims for. */
  pitchError: number;
  /** Degrees the nose is held clockwise of the heading the pilot aims for. */
  headingError: number;
}

/**
 * Who flies the predicted craft. Core's own follows the Flight Plan's steps
 * the way a player flying by hand would. A mod that flies craft is modelled
 * by registering one, which then flies every run of the prediction.
 */
export interface Pilot {
  id: string;
  /**
   * True for a pilot that flies as a person at the controls does. Each drawn
   * run of a prediction then hands it a different {@link HandSlack}. A pilot
   * that runs a script leaves this out and flies every run the same.
   */
  flownByHand?: boolean;
  /**
   * A fresh run. Each run of a prediction gets its own. `hand` is given only
   * to a pilot that is {@link Pilot.flownByHand}. `flying` is true for a run
   * that starts from a craft already in flight rather than on the pad.
   */
  begin(
    plan: readonly PlanStep[],
    hand?: HandSlack,
    flying?: boolean,
  ): PilotRun;
}
