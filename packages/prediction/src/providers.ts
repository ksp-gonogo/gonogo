import type {
  AeroFlow,
  PilotHandSlack,
  AeroConfiguration as SdkAeroConfiguration,
  AeroLoads as SdkAeroLoads,
  AeroModel as SdkAeroModel,
  AeroPartState as SdkAeroPartState,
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
import type { CraftPart } from "./types";

/** A part still on the craft, with the state that changes how the air meets it. */
export interface AeroPartState extends SdkAeroPartState<CraftPart> {
  /** True while a closed fairing or cargo bay keeps the air off the part. Absent reads the part's own `thermal.shieldedFromAirstream`. */
  shielded?: boolean;
  /** True once the part's shroud has come off, and its drag is the bare engine's. */
  bare?: boolean;
  /** How far the canopy's drag has got from the state before to `parachute`, 0 to 1. Absent is all the way. */
  canopyOpen?: number;
}

/** True for a part the air does not reach, which the game gives no drag, no lift and no heat from the air. */
export const isShielded = ({ part, shielded }: AeroPartState): boolean =>
  shielded ?? part.thermal?.shieldedFromAirstream ?? false;

/**
 * The air meeting the craft at one instant. Vectors are in the craft's frame.
 * Speeds are in m/s, density in kg/m³, pressure in kPa and masses in tonnes.
 */
export type AirFlow = AeroFlow;

/** The air's push on the craft, in the craft's frame: force in kN and torque about the centre of mass in kN·m. */
export type AeroLoads = SdkAeroLoads;

/** An aero model set up for one arrangement of the craft's parts. Made by {@link AeroModel.configure}. */
export type AeroConfiguration = SdkAeroConfiguration;

/**
 * How the air acts on a craft. Core's own follows the game's stock
 * aerodynamics. A mod that replaces the game's aerodynamics is modelled by
 * registering one under the id the editor craft reports as its
 * `aerodynamics`.
 */
export type AeroModel = SdkAeroModel<CraftPart>;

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
