import type {
  BiomeCoverage,
  PilotAttitude,
  PilotPlanStep,
  PilotTrigger,
  PredictionGap,
  PredictionModel,
  PilotEvent as SdkPilotEvent,
} from "@ksp-gonogo/sitrep-sdk";
import type { BiomeMap } from "./biomeMap";
import type { CurveKey } from "./curve";
import type { Quat, Vec3 } from "./math";
import type { NavballSpeed } from "./navball";
import type { BodyThermalFigures } from "./thermal";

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
  /** The middle of the cube's box in the part's frame, in metres. Absent when the game gave no box. */
  center?: Vec3;
  /** The size of the cube's box along the part's axes, in metres. Absent when the game gave no box. */
  size?: Vec3;
}

export interface PartResource {
  name: string;
  /** Units stocked. */
  amount: number;
  maxAmount: number;
  /** Tonnes per unit. */
  density: number;
  /** The heat one tonne of it takes to warm by a kelvin, in kJ/(t·K). Absent when the game did not say. */
  specificHeatCapacity?: number;
}

/**
 * How a part takes and gives up heat, as the game's own part fields hold
 * them. Temperatures are in kelvin and areas in m².
 */
export interface PartThermal {
  /** The highest internal temperature the part survives. */
  maxTemp: number;
  /** The highest skin temperature the part survives. */
  skinMaxTemp: number;
  /** The part's internal temperature when the run starts. Absent for a craft in the editor, which starts at the air's temperature. */
  temperature?: number;
  /** The part's skin temperature when the run starts, absent as `temperature` is. */
  skinTemperature?: number;
  thermalMassModifier: number;
  skinThermalMassModifier: number;
  /** Tonnes of skin per 1000 m² of surface. */
  skinMassPerArea: number;
  heatConductivity: number;
  skinInternalConductionMult: number;
  skinSkinConductionMult: number;
  heatConvectiveConstant: number;
  /** How well the skin radiates, from 0 to 1. */
  emissiveConstant: number;
  /** How well the skin takes in sunlight and the body's heat, from 0 to 1. */
  absorptiveConstant: number;
  /** True for a part inside a fairing or cargo bay, which the air and light do not reach. */
  shieldedFromAirstream: boolean;
  /** The part's heat shield, absent for a part without one. */
  ablator?: PartAblator;
}

/** A heat shield's ablator: the resource it burns off and how fast. */
export interface PartAblator {
  /** The resource burned, by name, one of the part's own. */
  resource: string;
  lossExp: number;
  lossConst: number;
  pyrolysisLossFactor: number;
  /** The skin temperature the shield starts to burn at. */
  ablationTempThresh: number;
  /** The part's heat conductivity while the shield faces the air. */
  reentryConductivity: number;
  /**
   * The outward direction, in the part's frame, of the attach node that faces
   * the air while nothing is attached there. Absent for a shield that faces the
   * air while more than a tenth of its downward face is uncovered.
   */
  nodeDirection?: Vec3;
}

/** How far a gimbal turns about one of its axes each way, in degrees. */
export interface GimbalRange {
  positive: number;
  negative: number;
}

/** How an engine's gimbal turns its thrust. */
export interface PartGimbal {
  /** The first axis it turns the thrust about, as a unit vector in the part's frame. */
  axisX: Vec3;
  /** The second axis, across the first. */
  axisY: Vec3;
  rangeX: GimbalRange;
  rangeY: GimbalRange;
  /** The share of its range the player lets it use, 0 to 1. */
  limiter: number;
  /** True when the player has locked it, which holds it centred. */
  locked: boolean;
  /** The fraction of the swing asked of it that it closes a second. Absent for one that answers at once. */
  responseSpeed?: number;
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
  /** The point the gimbal turns the thrust about, in the part's frame. Absent when it is not known, and the thrust then swings about `thrustPosition`. */
  gimbalPosition?: Vec3;
  /** How the gimbal is set and which ways it turns. Absent when it is not known, and the thrust then swings `gimbalRange` each way about any axis, at once. */
  gimbal?: PartGimbal;
  /** Where the thrust acts with the gimbal centred, in the part's frame. */
  thrustPosition: Vec3;
  /** The way the thrust pushes the craft with the gimbal centred, as a unit vector in the part's frame. */
  thrustDirection: Vec3;
  /** An air-breathing engine's fuel flow against the air's density as a fraction of sea level at Kerbin. Absent for an engine that does not follow the air. */
  atmCurve?: readonly CurveKey[];
  /** An air-breathing engine's fuel flow against Mach number. Absent for an engine that does not follow speed. */
  velCurve?: readonly CurveKey[];
  /** The share of its full fuel flow below which thin air or speed puts the engine out. Absent when it is not known. */
  flameoutFlow?: number;
  /** How fast the thrust follows a rising throttle, as the share of the gap still left that closes a second. Absent for an engine that answers at once. */
  accelerationSpeed?: number;
  /** How fast the thrust follows a falling throttle. Absent for an engine that answers at once. */
  decelerationSpeed?: number;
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
  /** The share of a control surface's lift that turns with its deflection, 0 to 1. Absent for a fixed surface. */
  controlArea?: number;
  /** True for a control surface that ignores pitch. */
  ignorePitch?: boolean;
  /** The game's name for the curve the lift follows, as `CapsuleBottom`. Absent, or a name the model has no curve for, for a wing's. */
  curve?: string;
  /** True for a surface that lifts only when the air meets the side its normal points to. */
  oneSided?: boolean;
  /** True for a surface whose lift acts across the flow only, with no share along it. */
  acrossFlowOnly?: boolean;
  /** True for a part that has the body lift of an ordinary part as well as this surface's. */
  keepsBodyLift?: boolean;
  /** The id of the part attached over the surface. It neither lifts nor drags while that part is on the craft. */
  coveredBy?: string;
  /** An airbrake's flap. Absent for any other surface. */
  airbrake?: PartAirbrake;
}

export interface PartAirbrake {
  /** The normal the air meets while the flap is closed, as a unit vector in the part's frame. */
  retractedNormal: Vec3;
  /** The normal the air meets while the flap is open, as a unit vector in the part's frame. */
  deployedNormal: Vec3;
  /** True while the flap is open. */
  deployed: boolean;
}

/** A wheel on the craft, with the place it meets the ground. */
export interface PartWheel {
  /** Metres. */
  radius: number;
  /** The wheel's centre, in the part's frame. */
  centre: Vec3;
  /** The brake torque at full brakes, in kN·m. Absent for a wheel with no brake. */
  brakeTorque?: number;
  /** False for a retractable wheel that is up. */
  deployed: boolean;
}

export interface PartParachute {
  /** The lowest air pressure the canopy opens in, in atmospheres. */
  minPressure: number;
  /** The height above the ground the canopy opens fully at, in metres. */
  deployAltitude: number;
  semiDeployed: DragCube;
  deployed: DragCube;
  /**
   * How long the canopy takes to open part way and then fully, in seconds,
   * and the power of the animation's progress its drag grows with. Absent for
   * a canopy taken to open at once.
   */
  opening?: { semiSeconds: number; fullSeconds: number; curve: number };
  /**
   * What the game holds an armed canopy shut by. The air ahead of the craft
   * is taken as hotter than the air it flies through by `machBase` plus the
   * Mach number, to the power `machPower`, brought in from 1 as the Mach
   * number times `machScalar` goes from 0.8 to 1.5 and by the air's density,
   * and the canopy opens once that is no hotter than `maxTemperature` times
   * `safeShare`. Absent for a canopy whose figures are not known, which is
   * held shut above 250 m/s.
   */
  safeDeploy?: {
    /** The temperature the canopy survives, in kelvin. */
    maxTemperature: number;
    safeShare: number;
    machBase: number;
    machScalar: number;
    machPower: number;
    /** The risk the player lets it open at: 0 only when the game calls it safe, 1 when risky too, 2 at any speed. */
    automatic: number;
  };
}

/**
 * A canopy whose drag is its own area's, whichever way the craft faces, where a
 * stock parachute's is the drag cube its part has open. It opens part way first
 * where the air lets it above `opensFullyBelow`, and straight to open below it.
 */
export interface PartCanopy {
  dragCoefficient: number;
  /** Its area part open, in m². */
  partOpenArea: number;
  /** Its area fully open, in m². */
  openArea: number;
  /** How long it takes to open part way, in seconds. */
  partOpenSeconds: number;
  /** How long it takes from part open to fully open, in seconds. */
  openSeconds: number;
  /** The lowest air pressure it opens in, in atmospheres. Absent for one that opens at a height instead. */
  minPressure?: number;
  /** The height above the ground it may open below, in metres, for one with no `minPressure`. */
  opensBelow?: number;
  /** The height above the ground it opens fully at, in metres. */
  opensFullyBelow: number;
  /** The height above the ground it is cut away at, in metres. Absent for one that is never cut. */
  cutsBelow?: number;
  /** How long it stays packed after it is armed, in seconds. */
  delaySeconds?: number;
  /** True for one that stays packed while the craft climbs. */
  descendingOnly?: boolean;
}

/**
 * One part of the craft in the vehicle editor, with what the flight model
 * needs of it. Positions are in metres and masses in tonnes. `position` and
 * `rotation` place the part's frame in the craft's frame.
 */
/** One RCS module of a part, as the game states it. */
export interface PartRcs {
  /** The thrust of one thruster at full power, in kN. */
  thrusterPower: number;
  /** The thrust limiter, from 0 to 1. */
  thrustLimiter: number;
  /** True when a thruster asked for `fullThrustMin` of its power or more fires at full power. */
  fullThrust: boolean;
  fullThrustMin: number;
  /** Specific impulse against air pressure in atmospheres, in seconds. */
  isp: readonly CurveKey[];
  propellants: readonly { name: string; ratio: number }[];
  /** The way each thruster pushes the craft, as unit vectors in the part's frame. */
  thrusterDirections: readonly Vec3[];
}

/** The panels a fairing base carries. */
export interface PartFairingPanels {
  /** Their mass in tonnes, which the part's `dryMass` includes. */
  mass: number;
  /** True for a fairing whose own stage throws the panels off, which leaves what was inside in the open. */
  jettisonedByStage: boolean;
}

/** The shroud round an engine, which stands on the part mounted below it. */
export interface PartShroud {
  /** The part's drag cube once the shroud is gone. */
  bareDragCube: DragCube;
  /** The id of the part the shroud stands on: the shroud comes off as that part leaves the craft. Absent when there is none. */
  belowPartId?: string;
  /** Whether the shroud comes off as the part's own stage fires. */
  jettisonedByStage: boolean;
}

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
  /**
   * The part's inertia about its centre of mass for each tonne of its mass, in
   * its own frame, in m²: xx, yy, zz, xy, xz, yz. A part lighter than one tonne
   * turns as if it weighed one. Absent, the part is a uniform box of its size.
   */
  inertia?: readonly number[];
  centreOfPressureOffset?: Vec3;
  centreOfLiftOffset?: Vec3;
  /** The stage that activates the part, as the game's staging list numbers it, or -1. */
  stage: number;
  resources: readonly PartResource[];
  /** False for a part that fuel does not flow across, such as a decoupler. */
  crossfeed?: boolean;
  /** The part's drag cube. Absent for a part with no cube drag, such as a fin. */
  dragCube?: DragCube;
  /** The shroud round the part's engine while it is on, which `dragCube` then counts. Absent for a part with none, and the part keeps its `dragCube` throughout. */
  shroud?: PartShroud;
  /** The speed in m/s the part can meet the ground at without being destroyed. Absent when the game did not say. */
  crashTolerance?: number;
  /**
   * The actions bound to action groups on the part, each by the label its menu
   * gives it and the groups it fires with as the game's bit mask (`Custom01` is
   * 128, `Custom02` 256, and so on). Absent for a part with none.
   */
  actions?: readonly { label: string; mask: number }[];
  /** The part's `angularDrag`. */
  angularDrag: number;
  /** The part's `bodyLiftMultiplier`. */
  bodyLiftMultiplier?: number;
  /** The id of the part that lifts in this one's place: this part has no body lift while that part's lifting surface is lifting. */
  bodyLiftProvider?: string;
  /** Parts attached at this part's stack nodes, each with the node's outward direction in the part's frame. */
  stackAttachments: ReadonlyArray<{ partId: string; direction: Vec3 }>;
  /** For a fuel line, the id of the part it feeds: the line carries propellant from the part it is attached to, its parent, to this one. Absent for any other part. */
  fuelLineTargetId?: string;
  engine?: PartEngine;
  /** The mode `engine` changes to by itself when it goes out, and back from. Absent for an engine with one mode, and for one only the player changes. */
  otherMode?: PartEngine;
  liftingSurface?: PartLiftingSurface;
  /** Reaction wheel torque about each axis, in kN·m. */
  reactionWheel?: { pitch: number; yaw: number; roll: number };
  /** The part's reaction-control modules, each with the thrusters it fires. */
  rcs?: PartRcs[];
  /** True for a part that separates the craft when its stage fires. */
  decoupler?: boolean;
  /** True for a part that holds the craft on the pad until its stage fires. */
  launchClamp?: boolean;
  parachute?: PartParachute;
  /** The part's canopies that drag by their own area, in place of `parachute`. */
  canopies?: readonly PartCanopy[];
  wheel?: PartWheel;
  /**
   * The ids of the parts whose closed fairing or cargo bay keeps the air off
   * this one, empty for a part in the open. Absent when the game named none,
   * and `thermal.shieldedFromAirstream` then holds for the whole run.
   */
  shieldedBy?: readonly string[];
  /** The panels of a fairing that still has them. Absent for any other part. */
  fairingPanels?: PartFairingPanels;
  /** How the part heats and cools. Absent when the game did not give every figure, and the part then has no temperature in the run. */
  thermal?: PartThermal;
  /** The part's solid shapes as it stands, each convex, in the part's frame as the game's own axes have it. Absent when they are not known, and the part then shades nothing. */
  colliders?: readonly PartSolid[];
}

/** One convex solid of a part: its points as `x, y, z` in metres one after another, and its faces as three point numbers each. */
export interface PartSolid {
  points: readonly number[];
  triangles: readonly number[];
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
    /** True when the air holds oxygen. Absent when the game did not say. */
    hasOxygen?: boolean;
    /** The body's `convectionMultiplier`. Absent when the game did not say, and the run then predicts no heating. */
    convectionMultiplier?: number;
    /** The body's `shockTemperatureMultiplier`. Absent as `convectionMultiplier` is. */
    shockTemperatureMultiplier?: number;
    /** The save's re-entry heating setting, from 0 to 1. Absent as `convectionMultiplier` is. */
    reentryHeatScale?: number;
  };
}

export interface LaunchSite {
  /** Degrees. */
  latitude: number;
  longitude: number;
  /** The craft's height above the body's datum as it stands on the pad, in metres. */
  altitude: number;
  /**
   * Present for a craft that starts on a runway: the craft is placed level on
   * its wheels, pointing along `heading`, with `length` metres of runway ahead.
   * Absent for a craft that stands on a pad.
   */
  runway?: Runway;
}

/** A runway a craft starts on. */
export interface Runway {
  /** The compass heading of take-off, in degrees clockwise from north. */
  heading: number;
  /** Metres of runway from where the craft stands. */
  length: number;
}

/** What fires an action group inside a step: a time from lift-off, or a value crossing a threshold. */
export type PlanTrigger = PilotTrigger;

/** One step of the Flight Plan, as the plan records it. */
export type PlanStep = PilotPlanStep;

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
  /**
   * The body's air: `null` for a body with none, and absent when it is not
   * known whether it has any. `depth` is the height the air ends at, in
   * metres, absent when not known. A flight is flown in a body's air only
   * with the launch body's figures, so a craft that goes lower than `depth`
   * about any other body with air ends its run there.
   */
  atmosphere?: { depth?: number } | null;
  /** The heat the body gives off and the light it reflects, as the game works them out. Absent when the game did not give them. */
  thermal?: BodyThermalFigures;
  /** The body's orbit about its parent: the mean anomaly in radians at `epoch`, a UT. */
  orbit?: {
    sma: number;
    ecc: number;
    inc: number;
    lan: number;
    argPe: number;
    meanAnomalyAtEpoch: number;
    epoch: number;
    /** The gravitational parameter this orbit is a conic about, in m³/s², where it is not the parent's alone. */
    mu?: number;
  };
}

/** Another craft a plan can pick as its target: its name, the body it is about and its orbit about that body. */
export interface PredictionVessel {
  name: string;
  /** The body it orbits, by name, one of the system's bodies. */
  about: string;
  /** Its orbit, in the units of a body's: the mean anomaly in radians at `epoch`, a UT. */
  orbit: NonNullable<SystemBody["orbit"]>;
}

/** The bodies a run can fly among, at the game time the run starts. */
export interface PredictionSystem {
  /** The game time of the pad, in UT seconds. */
  ut: number;
  /** Every body, the launch body among them. */
  bodies: readonly SystemBody[];
  /** The star's output the game heats craft with, in watts. Absent when the game did not give it, and the run then predicts no heating. */
  solarLuminosity?: number;
  /** The temperature of empty space, in kelvin. Absent as `solarLuminosity` is. */
  spaceTemperature?: number;
  /** Where the propagation provider puts the bodies and other craft over the flight. A flight reads them from here. */
  ephemeris?: PredictionEphemeris;
}

/**
 * The propagation provider's places over a flight, each list in rising game
 * time on the game's non-rotating axes, metres and m/s: each body about its
 * parent, by name, and each other craft about the body it orbits, by name.
 */
export interface PredictionEphemeris {
  /** Where each body is, by the provider's accurate answer, which a flight flies among. */
  bodies: Readonly<
    Record<string, readonly { ut: number; pos: Vec3; vel: Vec3 }[]>
  >;
  /** Where each body is, by the provider's analytic answer. */
  analyticBodies: Readonly<
    Record<string, readonly { ut: number; pos: Vec3; vel: Vec3 }[]>
  >;
  vessels: Readonly<
    Record<string, readonly { ut: number; pos: Vec3; vel: Vec3 }[]>
  >;
  /**
   * How the provider turns a body, by name, at the game times it was asked:
   * the unit quaternion `[x, y, z, w]` carrying a direction fixed to the body
   * into the game's axes, or `null` at a time the provider gave none for. A
   * body with no entry, a time outside its samples, and a time beside a `null`
   * sample have no orientation from the provider.
   */
  orientations?: Readonly<
    Record<
      string,
      readonly {
        ut: number;
        q: readonly [number, number, number, number] | null;
      }[]
    >
  >;
}

/** A parachute as the game reports it on a flying craft. `open` covers a canopy part or fully open. */
export type StatedChute = "stowed" | "armed" | "open" | "cut";

/**
 * A craft already flying, as a run starts from it: its place and velocity
 * relative to the centre of the body it is about, on the run's axes (centred
 * on that body, +Z along its pole and +X through its prime meridian at the
 * run's start), in metres and m/s, and the stage it is on.
 */
export interface FlightStart {
  position: Vec3;
  velocity: Vec3;
  /**
   * The game time, in UT seconds, `position` and `velocity` hold at, when
   * that is earlier than the run's start. The propagation provider carries the
   * craft from there to the run's start before the run flies, and a run handed
   * a start nothing carried is refused. Absent, they hold at the run's start.
   */
  epoch?: number;
  /** The next stage to fire is this minus one, as in the game's staging list. */
  stage: number;
  /**
   * Each stock parachute's state as the game reports it, by part id. One
   * left out is taken as armed once its stage has fired.
   */
  chutes?: Readonly<Record<string, StatedChute>>;
  /** The throttle setting the craft holds now, 0 to 1. Absent where it is not known. */
  throttle?: number;
  /**
   * Where the craft points at the start, as the game states it, in degrees:
   * the compass heading and the height above the horizon of its nose, and its
   * roll about the nose with a bank to the right positive. Absent starts it
   * pointing along its path.
   */
  attitude?: { heading: number; pitch: number; roll: number };
  /**
   * How fast the craft turns at the start against the stars, in rad/s about
   * its own axes: `pitch` positive with the nose rising toward the craft's
   * top, `yaw` with the nose going to its right, `roll` banking to the right.
   * A craft nothing steers goes on turning through its coasts. Absent holds it
   * still.
   */
  turn?: { pitch: number; yaw: number; roll: number };
  /**
   * The height in metres below which the game turns its scene with the body
   * the run starts about. A craft its SAS holds steady turns with the scene
   * there, and stands still against the stars above it. Absent stands it still
   * at every height.
   */
  sceneTurnsBelow?: number;
  /** What the craft's controls hold now and what is still on its way to it. Absent leaves the controls to the plan's own pilot. */
  hold?: LiveHold;
  /**
   * True for a craft the game reports at rest on the ground or afloat. The
   * run holds it where it is, turning with the body, until its thrust lifts
   * it, and ends as `"resting"` if nothing does.
   */
  resting?: boolean;
}

/**
 * One change to a craft's controls that reaches it `t` seconds after the run's
 * start, from a command already sent. A field left out leaves that control as
 * it was.
 */
export interface LiveChange {
  t: number;
  throttle?: number;
  /** Where to point the craft. `null` takes the pointing away. */
  attitude?: PilotAttitude | null;
  /** True where `attitude` is SAS in Stability Assist, as {@link LiveHold.steady} has it. */
  steady?: boolean;
  /** How many times to stage. */
  stage?: number;
}

/**
 * The controls of a craft already flying, held as its last reading says, with
 * the commands sent to it that have not yet arrived. A run with one and no
 * plan steps is flown by a pilot that keeps them, and nothing more.
 */
export interface LiveHold {
  /** Where the craft is pointed now. Absent leaves it with no steering input. */
  attitude?: PilotAttitude;
  /**
   * True where `attitude` is SAS in Stability Assist, which keeps the craft
   * from turning and follows no direction: through a coast the craft stays as
   * it is turned while the horizon passes under it.
   */
  steady?: boolean;
  /**
   * The velocity the navball shows now. SAS's prograde and retrograde follow
   * it, and the game switches it as the craft climbs or falls past a height
   * over the body, so with it the run points along whichever the navball shows
   * then. Absent keeps each attitude to its own `frame`.
   */
  navball?: NavballSpeed;
  /** The changes still to arrive, in any order. */
  changes: readonly LiveChange[];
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
  /**
   * The biome map of each body a model names biomes for, by the body's name,
   * as the game holds it. A body with no entry, or with `null`, has no map the
   * game can read, and a run about it knows no biome.
   */
  biomeMaps?: Readonly<Record<string, BiomeMap | null>>;
  /**
   * Where the operator knows the biome of each body, by the body's name: a
   * body with no entry has its biome known everywhere, and one with `null`
   * nowhere. A run gives a step a biome only in a cell known here.
   */
  biomeKnown?: Readonly<Record<string, BiomeCoverage | null>>;
  /** The other craft the plan picks as a target, by name. A craft is placed on its orbit, so only with `system`. */
  vessels?: readonly PredictionVessel[];
  /** What core and the Uplinks add to the flight: resource rates, engine limits, conditions and what they leave out. */
  models?: readonly PredictionModel[];
  /** The game's own display name of each resource, by the resource's name, in the game's language. A resource with none is called by its name. */
  resourceNames?: Readonly<Record<string, string>>;
  /**
   * The height of the ground each run comes down on, in metres above sea
   * level, by the run's own number. A run with none comes down at sea level.
   * The draws of a prediction are the same with it as without it.
   */
  ground?: readonly (number | undefined)[];
  /**
   * The data rate of the route from the craft to a ground station along the
   * flight, as a sweep of an earlier flight of the same input found it: each
   * entry holds from its `t`, in seconds since the run began, to the next
   * entry's, in megabytes a second, 0 where there is no contact and `null`
   * where the comms model cannot say. Before the first entry and past the
   * last the rate is not known. With it, each model that has a `linked`
   * variant is flown as that variant. Absent flies the models as they are.
   */
  linkRate?: readonly { t: number; megabytesPerSecond: number | null }[];
}

/**
 * One window of a burn in vacuum: from run time `t`, the engines' force in kN
 * on the run's axes, held constant across the window, with the craft's mass in
 * tonnes at its start and the mass it loses each second.
 */
export interface BurnWindow {
  t: number;
  force: Vec3;
  mass: number;
  massFlow: number;
}

/** Where a burn in vacuum begins in a run, as a {@link CoastSeed} does for a coast, with the windows it was flown in. */
export interface BurnSeed extends CoastSeed {
  windows: readonly BurnWindow[];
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
  /** True when the provider integrated this path rather than answering it analytically. */
  integrated?: boolean;
  /**
   * The same coast relative to a body it falls towards, from the same
   * provider. An integrated path goes on along this one about that body once
   * the craft is inside its sphere of influence. An analytic one only places
   * the crossing.
   */
  about?: {
    body: string;
    states: readonly { t: number; pos: Vec3; vel: Vec3 }[];
    /** True when the path feels the body it is read about, so the craft can ride it inside that body's sphere. An analytic path is the old conic seen from the body, and only places the crossing. */
    feelsBody: boolean;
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
  /** Each resource aboard during the stage's burn, by name: the units held as it starts and the capacity, over every part still on the craft. */
  resources: Readonly<Record<string, { current: number; max: number }>>;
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
  /** Where the craft is and how it moves, relative to `body`'s centre on the run's axes, in metres and m/s. */
  state: { position: Vec3; velocity: Vec3 };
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
    /** Degrees the craft is turned about its nose from level, a bank to the right positive. */
    roll: number;
    /**
     * Degrees between where the craft points and the way it moves through the air, in
     * the plane of the craft's nose and its up, positive when the nose is above the
     * airflow. `null` while the craft is not moving through the air.
     */
    angleOfAttack: number | null;
  };
  structure: { currentStage: number; partCount: number };
  /** What each engine and parachute still on the craft is doing. One object stands for every sample in a row it is true of. */
  modules?: PredictedModules;
  /** Units of each resource on the craft, and how many it could hold, by resource name. */
  resources: Readonly<Record<string, { current: number; max: number }>>;
  /** Units of each resource in each part still on the craft that holds any, by part id and resource name. A part that has left the craft is not listed. */
  tanks: Readonly<Record<string, Readonly<Record<string, number>>>>;
  dv: {
    stages: readonly PredictedStageDv[];
    summary: { stageCount: number; totalDvVac: number; totalDvActual: number };
    /**
     * The vacuum Δv of each stage with every engine in the mode it has in
     * space, where `stages` and `summary` count one breathing air for nothing
     * as the game does. Present for a craft with an engine that changes to a
     * jet and back by itself.
     */
    inSpace?: readonly { stage: number; dvVac: number }[];
  };
  /** The craft's temperatures. Absent when the run predicts no heating. */
  thermal?: PredictedThermal;
}

/** The state of a craft's engines and parachutes at one moment, by part id. */
export interface PredictedModules {
  /** An engine is inactive until its stage fires, and flamed out once its stage has fired and it has no propellant to draw. */
  engines: Readonly<Record<string, "inactive" | "active" | "flamed-out">>;
  /** A parachute is armed once its stage fires, and waits there for the air and height it opens in. */
  parachutes: Readonly<
    Record<string, "stowed" | "armed" | "semi-deployed" | "deployed">
  >;
}

/** The temperatures of a craft's parts at one moment, in kelvin. */
export interface PredictedThermal {
  /** Each part's internal and skin temperature, by part id, for the parts the game gave thermal figures for that are still on the craft. */
  parts: Readonly<
    Record<string, { temperature: number; skinTemperature: number }>
  >;
  /** The highest share of its skin limit any part's skin is at. */
  maxSkinTempRatio: number;
  /** The highest share of its internal limit any part is at. */
  maxInternalTempRatio: number;
  /** The part whose insides are nearest their limit, by id. */
  hottestPartId: string;
  /** The internal temperature of the heat shield whose insides are hottest. Absent when the craft has no heat shield. */
  heatShieldTemp?: number;
  /** The heat the hottest heat shield's ablator carries away, in kW. Absent as `heatShieldTemp` is. */
  heatShieldFlux?: number;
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

/** A parachute opening further in a run: when, on which part, how far and where the craft was. */
export interface ParachuteMark {
  /** Seconds since the run began. */
  t: number;
  partId: string;
  state: "semi-deployed" | "deployed";
  /** Metres above the datum. */
  altitude: number;
  /** Speed through the air, in m/s. */
  speed: number;
  /**
   * The most the air loads the craft by from this opening until the next one,
   * or until the run ends, and when. Absent where an engine burns throughout.
   */
  peakLoad?: {
    /** Seconds since the run began. */
    t: number;
    /** In g. */
    load: number;
  };
}

/** The greatest speed through the air, in m/s, the game calls it safe to open every parachute still closed at, at one height in metres above the datum. */
export interface ChuteSafeSpeed {
  altitude: number;
  speed: number;
}

/** The moment of a run a part came nearest a temperature it survives. */
export interface PeakHeat {
  /** Seconds since the run began. */
  t: number;
  partId: string;
  /** The part's title. */
  title: string;
  /** The part's skin or its insides, in kelvin, whichever is nearer its own limit. */
  temperature: number;
  /** The share of that limit it is at, above 1 for a part past it. */
  share: number;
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
      /** The speed in m/s the craft survives touching down at: the smallest crash tolerance of the parts that meet the ground first. Absent when the game gave a tolerance for none of them or one is missing. */
      touchdownLimit?: number;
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
  | {
      kind: "flying";
      t: number;
      /** Present when the run ended with a step still waiting on a script that had not finished. */
      scriptRunning?: true;
      /** True when the run was stopped at its time limit with the craft still flying, so what it had not done by then is not known. Absent for a run that ended for any other reason. */
      timeCapped?: true;
    }
  | {
      /** The craft was held at rest on the ground from a `resting` start and nothing in the run lifted it. */
      kind: "resting";
      t: number;
    }
  | {
      /** The craft rolled past the end of the runway without leaving it. */
      kind: "off-runway";
      t: number;
      /** Speed over the ground at the end, in m/s. */
      speed: number;
    };

/** One moment of a take-off: seconds from the start of the roll, metres covered along the runway's line, speed through the air in m/s and height above the runway in metres. */
export interface TakeoffPoint {
  t: number;
  along: number;
  speed: number;
  height: number;
}

/** How a run's take-off went, for a craft that started on a runway. */
export interface Takeoff {
  /** Seconds from the start of the roll to lift-off. Absent when the craft never left the ground. */
  liftOffAt?: number;
  /** Metres rolled to lift-off, or to the end of the run. */
  distance: number;
  /** Speed through the air at lift-off, in m/s. Absent when the craft never left the ground. */
  liftOffSpeed?: number;
  /** Metres of runway left at lift-off. Zero when the craft ran off the end. */
  runwayLeft: number;
  /** True when the nose came up at all: the craft rotated about its main wheels. */
  rotated: boolean;
  /** True when the craft rolled at its lift-off speed for some seconds without its nose coming up. */
  willNotRotate: boolean;
  /** True when the tail met the runway during the roll. */
  tailStrike: boolean;
  /** A point every quarter second from the start of the roll to the end of the run. */
  profile: readonly TakeoffPoint[];
}

/** Where the craft was at one moment of a run: run time `t`, place in metres and velocity in m/s relative to `body`. */
export interface BurnStart {
  t: number;
  body: string;
  pos: Vec3;
  vel: Vec3;
}

/** A pilot that says where the craft was as each of its nodes' burns began, by step id. A node not yet lit holds where the craft was at the pilot's latest look. */
export interface ReportsBurnStarts {
  readonly burnStarts?: ReadonlyMap<string, BurnStart>;
}

/** The orbit a step began on: run time `t`, the body it is about, and the elements as a sample carries them. */
export interface StepOrbit {
  t: number;
  body: string;
  orbit: PredictedSample["orbit"];
}

/** A step of the plan in one run. `reachedAt` is absent when the run did not reach it. */
export interface RunStep {
  stepId: string;
  /** False for a step the model cannot fly, which the run neither meets nor fails. */
  covered: boolean;
  /** True when the run does not know whether it met the step, because a resource it depends on stopped being known before the step ended. */
  unknown?: boolean;
  /** The resources the step's result can rest on that stopped being known before the step ended. Absent when there are none. */
  restsOn?: readonly string[];
  reachedAt?: number;
  /** The orbit the craft was on as a manoeuvre node's burn began, before the burn changed it. Absent for any other step, and for a node the run never came to. */
  orbitBefore?: StepOrbit;
  /** The craft's remaining Δv in vacuum, in m/s, at the moment the run reached the step. Absent when the run did not reach it. */
  dvLeft?: number;
  /** The Δv in vacuum, in m/s, the run used between the step before and this one, or from the start for the first. Absent when the run did not reach the step. */
  dvUsed?: number;
  /** The Δv in vacuum, in m/s, the craft lost over the step with stages it dropped still holding propellant, after a landing's burn was over. Absent where it dropped none. */
  dvDropped?: number;
  /** The Δv in vacuum, in m/s, that went from the figure over the step without being used, as an engine stopped breathing air and its fuel came to count for less. Negative where one began to. Absent where none changed. */
  dvSwitched?: number;
}

/** Something a pilot did during a run, at the time it did it. */
export type PilotEvent = SdkPilotEvent & {
  /** True for something under way, which is no state to act on and no step of the plan, such as a burn ending or a switch turning off: the Timeline does not mark it. */
  passing?: true;
  /** True for a note that stops the plan though it names no step, such as the craft running out of propellant: the Timeline marks it as a failure. */
  critical?: true;
};

/**
 * Something about this craft or plan the model leaves out, which makes the
 * prediction less sure:
 *
 * - `"control-surfaces"`: the craft's control surfaces turn for pitch only, and fly as fixed ones for roll and yaw
 * - `"parachute-safety"`: a parachute opens whatever the airspeed
 * - `"action-groups"`: the plan's action groups are timed and change nothing on the craft
 * - `"parts-without-drag"`: a part came with no drag figures of any kind, and flew as if the air did not touch it
 * - `"intake-air"`: a jet engine never runs short of intake air
 * - `"ground-handling"`: the roll is straight along the runway, with no steering, skids or uneven gear
 * - `"heating"`: parts heat and cool on their own, with no heat passed between touching parts and none from their engines, and hold their temperatures through a coast out of the air. A part with no thermal figures or no drag cube has no temperature, and no part heats while any heated part's drag cube has no box
 */
export type ModelGap =
  | "control-surfaces"
  | "parachute-safety"
  | "action-groups"
  | "parts-without-drag"
  | "intake-air"
  | "ground-handling"
  | "heating";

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
  /** The resistance of the wheels to the craft's roll. */
  rolling: number;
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
  amounts: Readonly<
    Record<
      string,
      { current: number; max: number; low?: number; high?: number }
    >
  >;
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

/**
 * A correction on the way to a target that a pilot did not fly, because it was
 * no smaller than the one before it, with the arrival periapsis miss the pilot
 * left by not flying it.
 */
export interface DeclinedCorrection {
  /** The correction's size, in m/s. */
  dv: number;
  /** How far the arrival periapsis moved per m/s along the craft's path when it was declined, in metres. */
  missPerDv: number;
  /** The arrival periapsis the pilot reckoned the craft would reach without it, less the one the step asks for, in metres. */
  miss: number;
  /** How closely the correction was found, in m/s: its size is within half of this of the one that brings the miss to nothing. */
  resolution: number;
}

/** A pilot's run that may say which correction it declined. Read with {@link declinedCorrectionOf}. */
export interface CorrectingRun {
  readonly declinedCorrection?: DeclinedCorrection;
}

const isCorrecting = (run: object): run is CorrectingRun =>
  "declinedCorrection" in run;

/** The correction `run` declined, where it is a run that says so. */
export const declinedCorrectionOf = (
  run: object,
): DeclinedCorrection | undefined =>
  isCorrecting(run) ? run.declinedCorrection : undefined;

/**
 * The burn a run planned for a Transfer step, as a manoeuvre node holds it:
 * `t`, the run second the burn is centred on, and its Δv in m/s along the
 * craft's path, its orbit normal and away from the body, at the burn.
 */
export interface TransferBurn {
  step: string;
  t: number;
  prograde: number;
  normal: number;
  radial: number;
}

/** A pilot's run that may say which burn it planned for a transfer. Read with {@link transferBurnOf}. */
export interface TransferringRun {
  readonly transferBurn?: TransferBurn;
}

const isTransferring = (run: object): run is TransferringRun =>
  "transferBurn" in run;

/** The transfer burn `run` planned, where it is a run that says so. */
export const transferBurnOf = (run: object): TransferBurn | undefined =>
  isTransferring(run) ? run.transferBurn : undefined;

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
  /** Each parachute opening in the order flown, whatever armed it. Absent for a run in which none opened. */
  parachutes?: readonly ParachuteMark[];
  /**
   * The greatest speed every parachute still closed when the run began is safe
   * to open at, height by height up through the air of the body the run ends at, by the same rule the
   * run opens them by. Absent for a run flown for its track alone, for a craft
   * with no parachute left to open, and where the rule of one is not known.
   */
  chuteSafe?: readonly ChuteSafeSpeed[];
  /** The moment a part came nearest its limit. Absent for a run with no temperatures. */
  peakHeat?: PeakHeat;
  /** The highest point of the run. */
  apex: { t: number; altitude: number };
  outcome: RunOutcome;
  steps: readonly RunStep[];
  events: readonly PilotEvent[];
  /**
   * The first time the craft pointed more than 30° off its path through the
   * air while the dynamic pressure was above 5 kPa and its nose had gone more
   * than 40° back away from the attitude the pilot was asking for. Absent for a
   * run that stayed pointed along its path, for one turned off it because the
   * pilot asked, and for a craft left to follow its aerodynamics with nothing
   * steering it.
   */
  departedAt?: number;
  /** The largest angle between where the craft pointed and its path through the air, in degrees, while the dynamic pressure was above 5 kPa. */
  maxAngleOfAttack: number;
  /** Why the pilot stopped, when it reached something it cannot fly. */
  error?: string;
  /** The periapsis at the body the plan transfers to, for a run that reached its sphere of influence. */
  arrival?: Arrival;
  /** The correction on the way to a transfer's target the pilot judged not worth flying, for a run whose pilot stopped correcting for that reason. */
  declinedCorrection?: DeclinedCorrection;
  /** The burn the pilot planned for the plan's Transfer step, for a run that planned one. */
  transferBurn?: TransferBurn;
  /**
   * The resources the models change, a second apart through the flight and
   * on along the orbit it ended in, ten seconds apart, until a marked
   * condition begins or the coast's horizon passes. Absent for a run flown for
   * its track alone, and for a craft with no model that changes a resource.
   */
  resources?: readonly ResourceSample[];
  /** Why the propagation provider would not answer, in its own words, when that ended the flight or stopped it being followed on. */
  refused?: string;
  /**
   * Where the run stopped being predicted: `t`, the run second its pilot read
   * something the prediction does not carry, and `text`, what it read, in the
   * pilot's words. The run ends there, flown up to it, and each step not yet
   * reached is not known. Absent for a run predicted to its end.
   */
  notPredicted?: { t: number; text: string };
  /** The time from which the craft coasts past the end of the flight with its attitude held, as nothing steers it there. */
  attitudeHeldFrom?: number;
  /**
   * How the models were carried on past the end of the flight: `to`, the run
   * second they were carried to, and `end`, why they stopped there. `"failed"`
   * is a failure the models mark arriving. `"steady"` is nothing left that
   * could change, so what lasts to `to` lasts. `"horizon"` and `"events"` are
   * a coast that could not go on, and `"none"` a flight that ended where the
   * craft's place afterwards is not known. Past `to` nothing is stated, except
   * after `"steady"`.
   */
  coast?: {
    to: number;
    end: "none" | "failed" | "steady" | "horizon" | "events";
  };
  /** Where each coast in vacuum began, in the order flown. Absent for a run with none. */
  coasts?: readonly CoastSeed[];
  /** Where each burn in vacuum began, with its windows, in the order flown. Absent for a run with none. */
  burns?: readonly BurnSeed[];
  /** How the take-off went, for a run that began on a runway. */
  takeoff?: Takeoff;
  /** The stretches a model's control rule finds the craft not controlled. Absent when there are none. */
  controlBands?: readonly ControlBand[];
  /** Each switchable device of the craft as the run had it: the stretches it was on, in run seconds, and from when its state was not known. Absent when no model declares a device. */
  devices?: readonly RunDevice[];
  /** The resources whose amount the run does not know, each from when, because a device a rate or process on it depends on has no known state. No condition or verdict that rests on one is given. Absent when every amount is known. */
  unknown?: readonly { resource: string; name?: string; from: number }[];
}

/** One switchable device through a run. */
export interface RunDevice {
  /** The device's shared id. */
  id: string;
  /** The device's name as the part names it. */
  label: string;
  /** The stretches it was on, in run seconds, in order. */
  on: readonly { from: number; to: number }[];
  /** The run second from which its state was not known. Absent while it is known to the end of the run. */
  unknownFrom?: number;
}

/** How many of the runs met a step, of those that could judge it. The drawn runs are counted once any has flown, and the main run alone until then. */
export interface StepFeasibility {
  stepId: string;
  met: number;
  /** How many runs the count is taken over: the drawn runs that flew the plan, or the main run alone until any has. */
  of: number;
  /** How many of the `of` runs were stopped at their time limit before they met the step, which says nothing of whether they would have. Absent when none was. */
  cut?: number;
  /** True when `of` counts the drawn runs, which leave out the main run; absent when it counts the main run alone, or every run where a provider refused them all. */
  drawn?: true;
  /** True when a run does not know whether it met the step, because a resource it depends on stopped being known before the step ended. The step is then given no verdict. */
  unknown?: true;
  /** The Δv left in vacuum, in m/s, at the moment the runs that met the step reached it: their median and the lowest and highest. Absent when none did. */
  dvLeft?: { median: number; min: number; max: number };
  /** The Δv used in vacuum, in m/s, by the runs that met the step since the step before it: their median and the lowest and highest. Absent when none did. */
  dvUsed?: { median: number; min: number; max: number };
  /** The Δv left in vacuum, in m/s, when the step began, for the runs that met it: the median, lowest and highest of each run's own figure. Absent when none did. */
  dvLeftAtStart?: { median: number; min: number; max: number };
}

/**
 * A stretch of a run over which a control rule finds the craft not controlled,
 * with what it was found against at the start: the craft's mass and the most
 * mass the units still working control, both in tonnes.
 */
export interface ControlBand {
  /** Seconds since the run began. */
  from: number;
  to: number;
  /** The id of the rule that found it. */
  rule: string;
  /** `"locked"` when nothing steers or rolls the craft, `"axial-only"` when it can still move forward and reverse. */
  state: "locked" | "axial-only";
  cause: "over-limit" | "no-units" | "out-of-range" | "unpowered";
  /** Tonnes. */
  mass: number;
  /** Tonnes. */
  limit: number;
}

/** What a page reads of one sample of a run handed on as frames: its time, body, height, speeds and the ends of its orbit. */
export interface MomentSample {
  t: number;
  body: string;
  flight: { altitudeAsl: number; surfaceSpeed: number; orbitalSpeed: number };
  orbit: { apoapsis: number; periapsis: number };
}

/**
 * A run as the worker hands it to a page that asked for frames: each sample
 * cut to a {@link MomentSample}, and a run flown with full samples carrying
 * the frames a recorded flight of it is made of, built from those samples
 * whole. A run flown without full samples has none and no frames.
 */
export interface FramedRun extends Omit<PredictionRun, "samples"> {
  samples: readonly MomentSample[];
  frames?: readonly string[];
  /** What `frames` hold, from the frame builder: the Topics in the order they first appear and the earliest `validAt`. */
  frameSummary?: FrameSummary;
}

/** What a run's frames hold, as their builder worked it out. */
export interface FrameSummary {
  topics: readonly string[];
  firstValidAt: number;
}

/** The runs of a prediction over one craft and plan, finished or still arriving. */
export interface Prediction<Run = PredictionRun> {
  /** The runs flown so far: the main run first, then the drawn runs in the order they flew. */
  runs: readonly Run[];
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
  /** What the aero model that flew the runs leaves out for this craft, each once, kept apart from the other models' so a contribution of the model's own can show them. */
  aeroGaps?: readonly PredictionGap[];
}
