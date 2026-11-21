import type { PredictionGap, PredictionModel } from "@ksp-gonogo/sitrep-sdk";
import type { CurveKey } from "./curve";
import type { Quat, Vec3 } from "./math";

/** Six numbers, one per face of a part's drag cube, in the game's order: +X, -X, +Y, -Y, +Z, -Z. */
export type Six = readonly [number, number, number, number, number, number];

/**
 * A part's drag cube as the game weights it for the part's present state:
 * the area in m², drag coefficient and depth in metres of each face.
 */
export interface DragCube {
  area: Six;
  drag: Six;
  depth: Six;
}

export interface PartResource {
  name: string;
  /** Units stocked. */
  amount: number;
  maxAmount: number;
  /** Tonnes per unit. */
  density: number;
}

export interface PartEngine {
  /** Thrust in vacuum at full throttle, in kN. */
  maxThrust: number;
  /** The thrust limiter, 0 to 1. */
  thrustLimiter: number;
  /** True for an engine that burns at full thrust whatever the throttle, such as a solid booster. */
  throttleLocked: boolean;
  /** Specific impulse in seconds against air pressure in atmospheres. */
  isp: readonly CurveKey[];
  propellants: ReadonlyArray<{ name: string; ratio: number }>;
  /** The gimbal's range each way, in degrees. Zero for a fixed engine. */
  gimbalRange: number;
  /** Where the thrust acts, in the part's frame. */
  thrustPosition: Vec3;
  /** The way the thrust pushes the craft, as a unit vector in the part's frame. */
  thrustDirection: Vec3;
}

export interface PartLiftingSurface {
  /** The lift coefficient the game gives the surface. */
  liftCoefficient: number;
  /** The surface's normal, as a unit vector in the part's frame. */
  normal: Vec3;
  /** True when the surface makes its own drag in place of a drag cube. */
  internalDrag: boolean;
  /** How far the surface deflects under control, in degrees. Absent for a fixed surface. */
  controlRange?: number;
}

export interface PartParachute {
  /** The lowest air pressure the canopy opens in, in atmospheres. */
  minPressure: number;
  /** The height above the ground the canopy opens fully at, in metres. */
  deployAltitude: number;
  semiDeployed: DragCube;
  deployed: DragCube;
}

/**
 * One part of the craft in the vehicle editor, with what the flight model
 * needs of it. Positions are in metres and masses in tonnes. `position` and
 * `rotation` place the part's frame in the craft's frame.
 */
export interface CraftPart {
  id: string;
  parentId: string | null;
  /** The part's internal name, such as `fuelTank.long`. */
  name: string;
  /** The part's name as the game shows it. */
  title: string;
  position: Vec3;
  rotation: Quat;
  dryMass: number;
  /** The part's bounding box, in its own frame. */
  size: Vec3;
  centreOfMassOffset?: Vec3;
  centreOfPressureOffset?: Vec3;
  centreOfLiftOffset?: Vec3;
  /** The stage that activates the part, as the game's staging list numbers it, or -1. */
  stage: number;
  resources: readonly PartResource[];
  /** False for a part that fuel does not flow across, such as a decoupler. */
  crossfeed?: boolean;
  /** The part's drag cube. Absent for a part with no cube drag, such as a fin. */
  dragCube?: DragCube;
  /** The part's `angularDrag`. */
  angularDrag: number;
  /** The part's `bodyLiftMultiplier`. */
  bodyLiftMultiplier?: number;
  /** Parts attached at this part's stack nodes, each with the node's outward direction in the part's frame. */
  stackAttachments: ReadonlyArray<{ partId: string; direction: Vec3 }>;
  engine?: PartEngine;
  liftingSurface?: PartLiftingSurface;
  /** Reaction wheel torque about each axis, in kN·m. */
  reactionWheel?: { pitch: number; yaw: number; roll: number };
  /** True for a part that separates the craft when its stage fires. */
  decoupler?: boolean;
  /** True for a part that holds the craft on the pad until its stage fires. */
  launchClamp?: boolean;
  parachute?: PartParachute;
}

/** The craft in the vehicle editor. */
export interface PredictionCraft {
  name: string;
  rootPartId: string;
  parts: readonly CraftPart[];
  /**
   * The aerodynamics the game flies the craft with: `"stock"`, or the id an
   * aero model registers under for a mod that replaces the game's own.
   */
  aerodynamics: string;
}

/** The air over the launch site: one row per altitude, lowest first. */
export interface AtmosphereTable {
  /** Metres above the body's datum. */
  altitude: readonly number[];
  /** kPa. */
  pressure: readonly number[];
  /** Kelvin. */
  temperature: readonly number[];
}

export interface PredictionBody {
  name: string;
  /** Metres. */
  radius: number;
  /** The gravitational parameter, in m³/s². */
  mu: number;
  /** Seconds per turn. */
  rotationPeriod: number;
  /** Absent for a body with no air. */
  atmosphere?: {
    /** The height the air ends at, in metres. */
    depth: number;
    /** kg/mol. */
    molarMass: number;
    adiabaticIndex: number;
    table: AtmosphereTable;
  };
}

export interface LaunchSite {
  /** Degrees. */
  latitude: number;
  longitude: number;
  /** The craft's height above the body's datum as it stands on the pad, in metres. */
  altitude: number;
}

/** What fires an action group inside a step: a time from lift-off, or a value crossing a threshold. */
export type PlanTrigger =
  | { kind: "time"; at: number }
  | {
      kind: "value";
      quantity: "altitude" | "apoapsis";
      op: ">=" | "<=";
      value: number;
      body?: string;
    };

/** One step of the Flight Plan, as the plan records it. */
export interface PlanStep {
  id: string;
  kind: string;
  inputs: Readonly<Record<string, number | string>>;
  intents?: ReadonlyArray<{
    group: number;
    label: string;
    trigger: PlanTrigger;
  }>;
}

/** The Flight Plan the prediction follows. */
export interface PredictionPlan {
  steps: readonly PlanStep[];
}

/**
 * A body of the solar system as a run flies among them. Distances are in
 * metres, angles in degrees and times in seconds.
 */
export interface SystemBody {
  name: string;
  /** The body's index in the game's list of bodies, which a propagation provider names it by. */
  index?: number;
  /** The body it orbits, by name. Absent for the root star. */
  parent?: string;
  radius: number;
  /** The gravitational parameter, in m³/s². */
  mu: number;
  /** The sphere of influence's radius. Absent for the root star. */
  soi?: number;
  /** Seconds per turn, or absent for a body that does not turn. */
  rotationPeriod?: number;
  /** The body's turn at UT 0, east of the reference direction. */
  initialRotation?: number;
  /** The body's orbit about its parent: the mean anomaly in radians at `epoch`, a UT. */
  orbit?: {
    sma: number;
    ecc: number;
    inc: number;
    lan: number;
    argPe: number;
    meanAnomalyAtEpoch: number;
    epoch: number;
  };
}

/** The bodies a run can fly among, at the game time the run starts. */
export interface PredictionSystem {
  /** The game time of the pad, in UT seconds. */
  ut: number;
  /** Every body, the launch body among them. */
  bodies: readonly SystemBody[];
}

/**
 * A craft already flying, as a run starts from it: its place and velocity
 * relative to the centre of the body it is about, on the run's axes (centred
 * on that body, +Z along its pole and +X through its prime meridian at the
 * run's start), in metres and m/s, and the stage it is on.
 */
export interface FlightStart {
  position: Vec3;
  velocity: Vec3;
  /** The next stage to fire is this minus one, as in the game's staging list. */
  stage: number;
}

export interface PredictionInput {
  craft: PredictionCraft;
  /** The body the run starts about: the launch body from the pad, or the body a flying craft is about. */
  body: PredictionBody;
  /** Where the craft stands for a run from the pad. Not read for a run from `start`. */
  launch: LaunchSite;
  plan: PredictionPlan;
  /** The craft as it flies now, for a run that starts in flight. Absent stands the craft on `launch`. */
  start?: FlightStart;
  /** The other bodies, for a plan that leaves the launch body. Without them a run flies about the launch body alone. */
  system?: PredictionSystem;
  /** What core and the Uplinks add to the flight: resource rates, engine limits, conditions and what they leave out. */
  models?: readonly PredictionModel[];
  /**
   * The height of the ground each run comes down on, in metres above sea
   * level, by the run's own number. A run with none comes down at sea level.
   * The draws of a prediction are the same with it as without it.
   */
  ground?: readonly (number | undefined)[];
  /**
   * Coasts a propagation provider integrated, each from a {@link CoastSeed}
   * of an earlier flight of the same input. A coast of a run that begins at a
   * seed's time and place is carried along the supplied path in place of the
   * conic. The draws of a prediction are the same with them as without them.
   */
  coasts?: readonly SuppliedCoast[];
}

/**
 * Where a coast in vacuum begins in a run, on the run's axes and relative to
 * `body`: run time `t`, place in metres and velocity in m/s, and `until`, the
 * run time it ended at. What a propagation provider is asked to integrate.
 */
export interface CoastSeed {
  t: number;
  body: string;
  pos: Vec3;
  vel: Vec3;
  until: number;
  /** The body whose sphere of influence the coast ended by entering, when it did. */
  entered?: string;
}

/**
 * A coast a propagation provider integrated from a {@link CoastSeed}: the
 * craft's states relative to `body` on the run's axes, in rising run time,
 * the first at the seed's own time `t`.
 */
export interface SuppliedCoast {
  t: number;
  body: string;
  states: readonly { t: number; pos: Vec3; vel: Vec3 }[];
  /**
   * The same coast relative to a body it falls towards, from the same
   * provider: where the craft passes inside that body's sphere of influence on
   * this path, it goes on along this one about that body.
   */
  about?: {
    body: string;
    states: readonly { t: number; pos: Vec3; vel: Vec3 }[];
  };
}

/** One stage's remaining Δv at a moment of a run, with the fields of a `dv.stages` row the model covers. */
export interface PredictedStageDv {
  stage: number;
  dvVac: number;
  dvActual: number;
  burnTime: number;
  thrustVac: number;
  thrustActual: number;
  startMass: number;
  endMass: number;
}

/**
 * A run's state at one moment, grouped and named as the vessel and Δv Topics
 * name their fields, in the units those Topics carry on the wire. A field the
 * model does not cover is absent, never filled in.
 */
export interface PredictedSample {
  /** Seconds since the run began on the pad. */
  t: number;
  /** The body the craft is about, by name: the one its place and orbit are measured over. */
  body: string;
  flight: {
    latitude: number;
    longitude: number;
    altitudeAsl: number;
    verticalSpeed: number;
    surfaceSpeed: number;
    orbitalSpeed: number;
    gForce: number;
    dynamicPressureKPa: number;
    mach: number;
    atmDensity: number;
    atmosphericTemperature?: number;
  };
  orbit: {
    sma: number;
    ecc: number;
    inc: number;
    lan: number;
    argPe: number;
    /** The mean anomaly at the sample's own time, in radians. */
    meanAnomalyAtEpoch: number;
    /** Seconds to the next apoapsis and periapsis. Absent on an orbit that does not close. */
    timeToAp?: number;
    timeToPe?: number;
    apoapsis: number;
    periapsis: number;
    mu: number;
  };
  propulsion: {
    totalMass: number;
    dryMass: number;
    currentThrust: number;
    availableThrust: number;
    massFlow: number;
  };
  control: { throttle: number; pitch: number; yaw: number; roll: number };
  attitude: {
    /** Compass heading the craft points along, in degrees. */
    heading: number;
    /** Degrees above the horizon the craft points. */
    pitch: number;
    /** Degrees between where the craft points and the way it moves through the air. */
    angleOfAttack: number;
  };
  structure: { currentStage: number; partCount: number };
  /** Units of each resource on the craft, and how many it could hold, by resource name. */
  resources: Readonly<Record<string, { current: number; max: number }>>;
  /** Units of each resource in each part still on the craft that holds any, by part id and resource name. A part that has left the craft is not listed. */
  tanks: Readonly<Record<string, Readonly<Record<string, number>>>>;
  dv: {
    stages: readonly PredictedStageDv[];
    summary: { stageCount: number; totalDvVac: number; totalDvActual: number };
  };
}

/** A stage firing in a run: when, where, and the parts it lit and dropped by id. */
export interface StageMark {
  t: number;
  stage: number;
  latitude: number;
  longitude: number;
  altitude: number;
  activated: readonly string[];
  dropped: readonly string[];
}

/** How a run ended. */
export type RunOutcome =
  | {
      /** The craft came down to the ground the run was given, or to the body's datum without one. */
      kind: "impact";
      t: number;
      latitude: number;
      longitude: number;
      /** Speed over the ground at the end, in m/s. */
      speed: number;
      /** The body it came down on, by name, when that is not the launch body. */
      body?: string;
    }
  | {
      kind: "orbit";
      t: number;
      /** The body the orbit is about, by name, when that is not the launch body. */
      body?: string;
      /** Metres above the body's datum. Infinite for a path that does not close. */
      apoapsis: number;
      periapsis: number;
      /** Degrees. */
      inclination: number;
    }
  | { kind: "flying"; t: number };

/** A step of the plan in one run. `reachedAt` is absent when the run did not reach it. */
export interface RunStep {
  stepId: string;
  /** False for a step the model cannot fly, which the run neither meets nor fails. */
  covered: boolean;
  reachedAt?: number;
}

/** Something a pilot did during a run, at the time it did it. */
export interface PilotEvent {
  t: number;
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
    | "ignition";
  text: string;
  /** A height the mark is about, in metres above the datum, for the label to write after the text in the reader's units. */
  height?: number;
}

/**
 * Something about this craft or plan the model leaves out, which makes the
 * prediction less sure:
 *
 * - `"aerodynamics-differ"`: the game flies the craft with aerodynamics no
 *   model is registered for, so the stock model flew the runs
 * - `"control-surfaces"`: the craft's control surfaces fly as fixed ones
 * - `"parachute-safety"`: a parachute opens whatever the airspeed
 * - `"action-groups"`: the plan's action groups are timed and change nothing on the craft
 * - `"parts-without-drag"`: a part came with no drag figures of any kind, and flew as if the air did not touch it
 */
export type ModelGap =
  | "aerodynamics-differ"
  | "control-surfaces"
  | "parachute-safety"
  | "action-groups"
  | "parts-without-drag";

/**
 * What one run flies at in place of the model's own figures, each a multiple
 * of the model's: 1 is the model's own.
 */
export interface RunConditions {
  /** The aero model's forces and torques. */
  aero: number;
  /** Every engine's thrust, at the same specific impulse. */
  thrust: number;
  /** Every engine's specific impulse, at the same thrust. */
  isp: number;
  /** The air's temperature in kelvin at every height, at the same pressure. */
  temperature: number;
}

/** Where a run was at one moment: seconds from the pad, degrees, and metres above the body's datum. */
export interface TrackPoint {
  t: number;
  latitude: number;
  longitude: number;
  altitude: number;
  /** The body the place is on, by name, when it is not the launch body. */
  body?: string;
}

/** The resources the models change, at one moment of a run. */
export interface ResourceSample {
  /** Seconds since the run began on the pad. */
  t: number;
  /** Units on the craft and units it can hold, by resource name. */
  amounts: Readonly<Record<string, { current: number; max: number }>>;
  /** Units a second each part makes (positive) or draws (negative), by part id and resource name, for the parts that do either. */
  parts: Readonly<Record<string, Readonly<Record<string, number>>>>;
  /** False in the shadow of the body the craft is about. Absent when the star's place is not known. */
  sunlit?: boolean;
}

/** The periapsis a run passes on reaching the body a transfer is to: its time, its height above the body's datum, and how fast the craft passes it. */
export interface Arrival {
  body: string;
  t: number;
  /** Metres above the datum. Below zero for a path that meets the surface first. */
  periapsis: number;
  speed: number;
}

/** One flight of the craft through the plan. */
export interface PredictionRun {
  /** The run's place in the prediction: 0 for the main run, then the drawn runs in the order they flew. */
  run: number;
  /** The run's share of the spread, against the other runs' weights. 0 for the main run, which is not a draw. */
  weight: number;
  /** The value each error source took in this run, by the source's id. Empty for the main run, which flies every source at its nominal value. */
  draws: Readonly<Record<string, number>>;
  /** The run's path, a point a second, ending with its last moment. */
  track: readonly TrackPoint[];
  /** The run's full samples. Empty for a run flown for its track alone, as the drawn runs of a prediction are. */
  samples: readonly PredictedSample[];
  stages: readonly StageMark[];
  /** The highest point of the run. */
  apex: { t: number; altitude: number };
  outcome: RunOutcome;
  steps: readonly RunStep[];
  events: readonly PilotEvent[];
  /**
   * The first time the craft pointed more than 30° off its path through the
   * air while the dynamic pressure was above 5 kPa. Absent for a run that
   * stayed pointed along its path.
   */
  departedAt?: number;
  /** The largest angle between where the craft pointed and its path through the air, in degrees, while the dynamic pressure was above 5 kPa. */
  maxAngleOfAttack: number;
  /** Why the pilot stopped, when it reached something it cannot fly. */
  error?: string;
  /** The periapsis at the body the plan transfers to, for a run that reached its sphere of influence. */
  arrival?: Arrival;
  /**
   * The resources the models change, a second apart through the flight and
   * on along the orbit it ended in, ten seconds apart, until a marked
   * condition begins or the coast's horizon passes. Absent for a run flown for
   * its track alone, and for a craft with no model that changes a resource.
   */
  resources?: readonly ResourceSample[];
  /** The time from which the craft coasts past the end of the flight with its attitude held, as nothing steers it there. */
  attitudeHeldFrom?: number;
  /** Where each coast in vacuum began, in the order flown. Absent for a run with none. */
  coasts?: readonly CoastSeed[];
}

/** How many of the runs met a step, of those that could judge it. The drawn runs are counted once any has flown, and the main run alone until then. */
export interface StepFeasibility {
  stepId: string;
  met: number;
  of: number;
}

/** The runs of a prediction over one craft and plan, finished or still arriving. */
export interface Prediction {
  /** The runs flown so far: the main run first, then the drawn runs in the order they flew. */
  runs: readonly PredictionRun[];
  /** The index in `runs` of the main run, which flies every error source at its nominal value and carries full samples. */
  centre: number;
  /** How many runs the prediction has when it is finished. Until then `runs` holds fewer. */
  planned: number;
  /** The aero model that flew the runs, by id. */
  aeroModel: string;
  /** The pilot that flew the runs, by id. */
  pilot: string;
  /** One entry per step the model can fly. A step it cannot is left out. */
  feasibility: readonly StepFeasibility[];
  gaps: readonly ModelGap[];
  /** What the models in the input leave out, each once. */
  modelGaps?: readonly PredictionGap[];
}
