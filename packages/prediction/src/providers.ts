import type {
  PilotHandSlack,
  Pilot as SdkPilot,
  PilotAttitude as SdkPilotAttitude,
  PilotCommand as SdkPilotCommand,
  PilotLink as SdkPilotLink,
  PilotNode as SdkPilotNode,
  PilotReview as SdkPilotReview,
  PilotRun as SdkPilotRun,
  PilotState as SdkPilotState,
  PilotTarget as SdkPilotTarget,
  PilotTargetOrbit as SdkPilotTargetOrbit,
} from "@ksp-gonogo/sitrep-sdk";
import type { Vec3 } from "./math";
import type { CraftPart } from "./types";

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
  /** The pitch control, -1 to 1, with a positive turn pitching the nose up about `pitchAxis`. Absent leaves every control surface neutral. */
  pitchControl?: number;
  /** The axis in the craft's frame a nose-up turn is about, for `pitchControl`. */
  pitchAxis?: Vec3;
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

/** The predicted craft at one step, as a pilot reads it to decide what to do. */
export type PilotState = SdkPilotState;

/** The plan's picked target as a pilot reads it, relative to the craft. */
export type PilotTarget = SdkPilotTarget;
export type PilotNode = SdkPilotNode;
export type PilotTargetOrbit = SdkPilotTargetOrbit;

/** Where a pilot wants the craft pointed. */
export type PilotAttitude = SdkPilotAttitude;

/** What a pilot asks of the craft for the coming step. */
export type PilotCommand = SdkPilotCommand;

/** One flight under a pilot, from the pad. Made by {@link Pilot.begin}. */
export type PilotRun = SdkPilotRun;

/** How many of the steps flown ahead a pilot's answers stood for. */
export type PilotReview = SdkPilotReview;

/** A person's slack at the controls over one flight, as a pilot that flies by hand applies it. */
export type HandSlack = PilotHandSlack;

/** A pilot run's way to the page that started its prediction. */
export type PilotLink = SdkPilotLink;

/** Who flies the predicted craft. */
export type Pilot = SdkPilot;
