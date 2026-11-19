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

export interface PredictionInput {
  craft: PredictionCraft;
  body: PredictionBody;
  launch: LaunchSite;
  plan: PredictionPlan;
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
      /** The craft came down to the body's datum. The ground's own height is not modelled. */
      kind: "impact";
      t: number;
      latitude: number;
      longitude: number;
      /** Speed over the ground at the end, in m/s. */
      speed: number;
    }
  | {
      kind: "orbit";
      t: number;
      /** Metres above the body's datum. */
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
  kind: "stage" | "throttle" | "steer" | "action" | "note" | "error";
  text: string;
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
 */
export type ModelGap =
  | "aerodynamics-differ"
  | "control-surfaces"
  | "parachute-safety"
  | "action-groups";

/** One flight of the craft through the plan. */
export interface PredictionRun {
  /** The multiple of the aero model's forces this run flew at. */
  aeroScale: number;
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
}

/** How many of the runs met a step, of those that could judge it. */
export interface StepFeasibility {
  stepId: string;
  met: number;
  of: number;
}

/** Every run of a prediction over one craft and plan. */
export interface Prediction {
  runs: readonly PredictionRun[];
  /** The index in `runs` of the run at the aero model's own forces. */
  centre: number;
  /** The aero model that flew the runs, by id. */
  aeroModel: string;
  /** The pilot that flew the runs, by id. */
  pilot: string;
  /** One entry per step the model can fly. A step it cannot is left out. */
  feasibility: readonly StepFeasibility[];
  gaps: readonly ModelGap[];
}
