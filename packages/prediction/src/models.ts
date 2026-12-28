import type {
  PredictionBodyThermal,
  PredictionCondition,
  PredictionConsequence,
  PredictionControlRule,
  PredictionEffect,
  PredictionEngineRule,
  PredictionEnvironment,
  PredictionFactor,
  PredictionGap,
  PredictionGate,
  PredictionGateTerm,
  PredictionInterval,
  PredictionModel,
  PredictionPanel,
  PredictionProcess,
  PredictionResourceRate,
  PredictionSwitch,
} from "@ksp-gonogo/sitrep-sdk";
import { areaByDirection, type ShadedPart } from "./areaShown";
import { flipped } from "./frame";
import { solarAirFactor } from "./heating";
import type { LiveCraft } from "./liveCraft";
import {
  add,
  clamp,
  conjugate,
  cross,
  dot,
  normalize,
  type Quat,
  rotate,
  scale,
  sub,
  type Vec3,
  ZERO,
} from "./math";
import { PartState } from "./partState";
import { amount, count as numberOf, text as textOf } from "./pilot/inputs";
import { TurnKeeper } from "./resourceTurns";
import { settleSource } from "./settle";
import { CraftSolids } from "./shading";
import {
  type CraftGeometry,
  densityThermalLerp,
  temperatureWithGeometry,
} from "./thermal";
import type {
  ControlBand,
  CraftPart,
  PilotEvent,
  PlanStep,
  ResourceSample,
  RunDevice,
} from "./types";
import {
  advanceTrack,
  motionAlong,
  PHYSICS_STEP_SECONDS,
  relightFailChance,
  settledTrack,
  type UllageTrack,
} from "./ullage";

/** Where the star is from the craft, in the frame the run is flown in. */
export interface StarSight {
  /** A unit vector from the craft toward the star. */
  direction: Vec3;
  /** Metres from the star's centre. */
  distance: number;
  /** The star's radius in metres. */
  radius: number;
  /** True while the craft is about the star itself rather than one of its planets. */
  circled?: boolean;
  /** True while the body the craft is about stands between it and the star. */
  shadowed: boolean;
  /** The light at the craft against the launch body's distance from the star, which is 1. */
  light: number;
}

/** The share of a star's light the game takes air of the home body's sea-level density to stop, with the star overhead. */
const HOME_AIR_STOPS = 0.15;
/** The density of the home body's air at sea level, in kg/m³. */
const HOME_AIR_DENSITY = 1.225;

/**
 * The share of the star's light that reaches a craft through the air above
 * it, as the game dims the light a panel rated by distance is paid for: by
 * the air's density at the craft and how much air the light crosses, which
 * is once the air's depth with the star overhead and many times it with the
 * star on the horizon. 1 out of the air, and where the air or the body is
 * not known.
 */
function lightThroughAir(step: ModelStep, star: StarSight): number {
  const { density, up, bodyRadius, atmosphereDepth } = step;
  if (!density || !(density > 0) || !up || !bodyRadius || !atmosphereDepth)
    return 1;
  const reach = (bodyRadius / atmosphereDepth) * Math.log(1e6);
  const toward = reach * dot(star.direction, up);
  const airMass =
    toward < 0
      ? Math.sqrt(2 * reach + 1)
      : Math.sqrt(toward * toward + 2 * reach + 1) - toward;
  const through = (1 - HOME_AIR_STOPS) * HOME_AIR_DENSITY;
  return through / (through + density * airMass * HOME_AIR_STOPS);
}

/** The light the body below reflects at the craft and the heat it gives off there, each in W/m², as the game works them out at a step. `undefined` where the body's figures are not known. */
export type BodyHeatAt = (
  step: ModelStep,
) => { albedo: number; emissive: number } | undefined;

/** The home body's sea-level density the game measures sunlight through air against when the home body has none, in kg/m³. */
const HOME_DENSITY_WITHOUT_AIR = 1.225;

/** What the models see of the run at one step. */
export interface ModelStep {
  t: number;
  /** The body the craft is about, by name. */
  body: string;
  altitude: number;
  /** Where the star is. Absent when the bodies are not known, and a panel is then taken to face the light. */
  star?: StarSight;
  /** The craft's attitude, taking the craft's frame to the run's. */
  attitude: Quat;
  /** The sum of the steering commands about the three axes, each from 0 to 1. */
  steering: number;
  /** The name of the biome in the body's biome map at the craft's latitude and longitude. Absent when the map of the body is not known, or the step has no position. */
  biome?: string;
  /** The craft's latitude about its body, in degrees north. Absent when the step has no position. */
  latitude?: number;
  /** The kind of the plan's current step, the first not yet reached. Absent when the models name no plan step. */
  planKind?: string;
  /** True while the craft stands on the pad. */
  onPad: boolean;
  /** True while the craft stands on the ground. */
  landed: boolean;
  /** True while the craft is off the ground and outside the air of its body. */
  zeroG: boolean;
  /** True while the craft is in air a crew can breathe. */
  breathable: boolean;
  /** The temperature in kelvin of the craft's surroundings. Absent when it is not known, and then worked out from the models' environment when they have one. */
  temperature?: number;
  /** The temperature in kelvin of the body's air at the craft's height as the flight model has it, absent in vacuum. Used where the environment gives no temperature curve of its own. */
  airTemperature?: number;
  /** A unit vector from the centre of the body the craft is about to the craft. */
  up?: Vec3;
  /** The radius in metres of the body the craft is about. */
  bodyRadius?: number;
  /** True while a launch clamp still holds the craft. */
  clamped: boolean;
  /** The size of the acceleration the craft feels, gravity aside, in m/s². */
  felt: number;
  /** True while the craft coasts in vacuum with no engine lit, where the game holds it on rails under time warp. */
  onRails?: boolean;
  /** The seconds of game time the game's own clock advances in one step of a craft's rules at this step, such as the physics step at normal speed or the step of time warp. Absent when the plan does not say, and a consequence that depends on it is then given as a range. */
  gameStepSeconds?: number;
  /** The acceleration the craft's engines give it at the step's throttle, in m/s², as an engine lights. */
  burnAcceleration: number;
  /** What the craft feels, gravity aside, as an acceleration in the run's axes in m/s². */
  pushed: Vec3;
  /**
   * The lag of the game's average of the craft's last velocity changes behind
   * gravity, as an acceleration in the run's axes in m/s²: the part of the
   * acceleration the game reports that free fall leaves.
   */
  lag: Vec3;
  /** The craft's turn in its own frame, in rad/s. */
  rate: Vec3;
  /** The craft's mass, in tonnes. */
  mass: number;
  /** The plan step in flight: the first not yet reached. Absent once every step is. */
  inFlight?: string;
  /** The height in metres of the air of the body the craft is about, 0 for none. Absent when not known. */
  atmosphereDepth?: number;
  /** The craft's speed through the body's air, or over its surface where it has none, in m/s. Absent when not known. */
  airSpeed?: number;
  /** The megabytes a second the route from the craft to a ground station carries, 0 where there is no contact and `null` where the comms model cannot say or gives no rate. Absent when the flight was given no link rate, which is not known either. */
  linkRate?: number | null;
  /** What the flight's sources make over the step, in units a second by resource name, `null` for a resource that is not known from this step on. Absent when no source answered for the step. */
  sourced?: Readonly<Record<string, number | null>>;
  /** The craft's longitude about its body, in degrees east. Absent when the step has no position. */
  longitude?: number;
  /** The craft's speed straight up from the body, in m/s. Absent when not known. */
  verticalSpeed?: number;
  /** The air's pressure on the craft from its motion, in kPa. Absent when not known. */
  dynamicPressure?: number;
  /** The air's own pressure at the craft, in kPa. Absent when not known. */
  staticPressure?: number;
  /** The air's density at the craft, in kg/m³. Absent when not known. */
  density?: number;
  /** The orbit the craft is on about its body: inclination and argument of periapsis in degrees. Absent when not known. */
  orbit?: {
    inclination: number;
    eccentricity: number;
    argumentOfPeriapsis: number;
  };
}

/**
 * A plan step that settles the propellant ahead of a light in the step after
 * it. Settling steps in a row are used one to a light, in the order they stand,
 * each fired whether or not its light needed it, as a player who plans an
 * ullage motor for a light fires it.
 */
interface Settle {
  /** The id of the settling step. */
  id: string;
  /** The step the light belongs to: the first that is not a settling step. */
  next: string;
  source: string;
  duration: number;
  /** How many of a motor's parts are fired. */
  count: number;
}

/** The kind of plan step that settles the propellant. */
export const SETTLE_STEP = "settle-propellant";

/** The velocity changes the game averages for the craft's acceleration, one for each physics frame. */
/** The seconds of game time a craft's rules take in one step at the largest time warp: 100000 times the 0.02 s physics step, which is 2000 s. */
const WARP_STEP_MAX_SECONDS = 2_000;
const SMOOTHING_FRAMES = 20;

/** The longest a settling burn is kept the propellant's state ahead of, in seconds. */
const HISTORY_SECONDS = 600;

/** The passes a step makes over the processes, and the share below which one is taken as not running. */
const PROCESS_PASSES = 5;
const SHARE_EPSILON = 1e-9;
/** A net rate this small a second does not empty or fill a store in any time that matters. */
const STORE_EDGE = 1e-12;

/** Seconds between two entries of the resource series while the craft flies. */
const SERIES_EVERY = 1;
/* A store counts as full or empty in the series within this share of what it holds. */
const EDGE_SHARE = 1e-9;

/** Whether a store holds nothing, all it can, or something between. */
const edgeOf = ({ current, max }: { current: number; max: number }) => {
  if (current <= max * EDGE_SHARE) return "empty";
  return max - current <= max * EDGE_SHARE ? "full" : undefined;
};

/** The value at `x` of points joined by straight lines, held flat past either end. */
function interpolate(
  points: readonly { x: number; y: number }[],
  x: number,
): number {
  if (points.length === 0) return 0;
  if (x <= points[0].x) return points[0].y;
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1];
    const b = points[i];
    if (x <= b.x) return a.y + ((b.y - a.y) * (x - a.x)) / (b.x - a.x || 1);
  }
  return points[points.length - 1].y;
}

/** Numbers from 0 up to 1, the same every time for the same start. */
/* A class rather than a closure, so a copy of the run carries where the sequence has got to. */
class Sequence {
  private state: number;

  constructor(start: number) {
    this.state = Math.floor(start * 4294967296) >>> 0;
  }

  next(): number {
    this.state = (this.state + 0x6d2b79f5) >>> 0;
    let x = this.state;
    x = Math.imul(x ^ (x >>> 15), x | 1);
    x ^= x + Math.imul(x ^ (x >>> 7), x | 61);
    return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
  }
}

/** The models in force: every model given, less those another stands in for. */
export function modelsInForce(
  models: readonly PredictionModel[],
): PredictionModel[] {
  const replaced = new Set(models.flatMap((m) => m.replaces ?? []));
  return models.filter((m) => !replaced.has(m.id));
}

/** Whether a model in force settles propellant: one of its engine rules says how an engine's propellant settles, so a relight can fail unsettled. */
export function settlesPropellant(models: readonly PredictionModel[]): boolean {
  return modelsInForce(models).some((m) =>
    (m.engines ?? []).some((e) => e.ullage),
  );
}

/** Every gap the models in force list, each once, less those another model in force settles. */
export function modelGaps(models: readonly PredictionModel[]): PredictionGap[] {
  const seen = new Map<string, PredictionGap>();
  const inForce = modelsInForce(models);
  const settled = new Set(inForce.flatMap((m) => m.settles ?? []));
  for (const m of inForce)
    for (const g of m.gaps ?? [])
      if (!seen.has(g.id) && !settled.has(g.id)) seen.set(g.id, g);
  /* A device no model gates a rate or process on has nothing charged to it, which is said only when no model at all does, whichever Uplink declares it. */
  const gated = new Set([
    ...inForce.flatMap((m) => m.resources ?? []).map((r) => r.switch),
    ...inForce.flatMap((m) => m.processes ?? []).map((p) => p.switch),
  ]);
  for (const m of inForce)
    for (const d of m.switches ?? []) {
      const id = `no-draw:${d.id}`;
      if (!gated.has(d.id) && !seen.has(id))
        seen.set(id, {
          id,
          label: `${d.label} declares no charge draw, so it is not charged`,
        });
    }
  return [...seen.values()];
}

/**
 * The models of one run as it flies: the resources they draw and make, the
 * engines they limit and the conditions they hold the craft to.
 */
/** What fell short of a settling burn, as a mark: the words and the figure the Timeline writes after them. */
interface SettleReason {
  text: string;
  quantity?: { magnitude: number; unit: string };
  /** Set when the reason is a figure the model could not read. */
  unknown?: true;
}

/** A device an action group reached while it had stopped itself, which did not hear the action, with the model's words for why it stopped. */
export interface UnheardDevice {
  id: string;
  label: string;
  because?: string;
}

/**
 * Amounts of resources by name, read and written as a map of numbers is, and
 * iterated in the order the names were first set. They are held in one typed
 * array, so adding to an amount puts no new number on the heap; every set of
 * one model run shares its slots, so a name is looked up and never copied.
 */
class Amounts {
  private values = new Float64Array(0);
  private held = new Uint8Array(0);
  private readonly order: string[] = [];

  constructor(private readonly slots: Map<string, number>) {}

  get(name: string): number | undefined {
    const i = this.slots.get(name);
    return i !== undefined && this.held[i] === 1 ? this.values[i] : undefined;
  }

  set(name: string, amount: number): void {
    let i = this.slots.get(name);
    if (i === undefined) {
      i = this.slots.size;
      this.slots.set(name, i);
    }
    if (i >= this.values.length) {
      const size = Math.max(16, (i + 1) * 2);
      const values = new Float64Array(size);
      values.set(this.values);
      this.values = values;
      const held = new Uint8Array(size);
      held.set(this.held);
      this.held = held;
    }
    if (this.held[i] !== 1) {
      this.held[i] = 1;
      this.order.push(name);
    }
    this.values[i] = amount;
  }

  /** Empties the set, keeping its room. */
  clear(): void {
    for (const name of this.order) {
      const i = this.slots.get(name);
      if (i !== undefined) this.held[i] = 0;
    }
    this.order.length = 0;
  }

  *[Symbol.iterator](): IterableIterator<[string, number]> {
    for (const name of this.order) yield [name, this.get(name) ?? 0];
  }
}

export class ModelRun {
  private readonly rates: PredictionResourceRate[];
  /** The craft's switchable devices, which a rate or process names by `switch`. */
  readonly devices: PartState;
  /* The state each action group has taken: all start off, and each firing flips it. */
  private readonly groupsOn = new Map<number, boolean>();
  /* Whether each named action stands activated, by group, part and label, as firings flip it. */
  private readonly activated = new Map<string, boolean | undefined>();
  /* The part actions the models name for a numbered group, beyond the craft's own bindings. */
  private readonly groupActions: NonNullable<PredictionModel["groupActions"]>;
  private readonly environment: PredictionEnvironment | undefined;
  /** What each part of the craft shows by direction, from the environment. Absent where it gives none, or names a part the craft does not have. */
  private readonly shadedParts:
    | readonly (ShadedPart & { partId: string })[]
    | undefined;
  /** The absorbing area by direction of the parts aboard, for as long as the same parts are. */
  private shownArea:
    | { live: LiveCraft; shape: number; toward: (direction: Vec3) => number }
    | undefined;
  private readonly panelFlux: PredictionModel["panelFlux"];
  private readonly stores: NonNullable<PredictionModel["stores"]>;
  /** The conditions a step has looked at. */
  private readonly met = new Set<string>();
  /* Devices that draw while they change state, each with the state it was last seen in and when it last changed. */
  private readonly changers: PredictionSwitch[];
  /* The gate each gated rate and process runs under, from its own model's gates; a gate the model does not declare is taken as not known. */
  private readonly gateOf = new Map<object, PredictionGate | null>();
  /* What each gate answered at the step and craft it was last asked for. */
  private readonly gatesAt: {
    step?: ModelStep;
    live?: LiveCraft;
    shape?: number;
  } = {};
  /**
   * What each gate held, as the stamp of the step it was read at times four,
   * plus 0 for false, 1 for true and 2 for not known. An answer from an
   * earlier stamp is stale. Stamped rather than cleared, since clearing makes
   * a new table at every step and the table outlives a step awaiting a pilot.
   */
  private readonly gatesHeld = new Map<PredictionGate, number>();
  private gatesStamp = 0;
  /* The step last given a temperature, and the step it became. */
  private warmed: { from: ModelStep; to: ModelStep } | undefined;
  /* The points of each body's air temperature curve, by the body's name. */
  private readonly airCurves = new Map<string, { x: number; y: number }[]>();
  private readonly densityCurves = new Map<
    string,
    { x: number; y: number }[]
  >();
  private bodyHeat: { at: BodyHeatAt; spaceTemperature: number } | undefined;
  /* The stores each process key stands for, by the step's biome and then the key. */
  private readonly storesNamed = new Map<
    string | undefined,
    Map<string, string[]>
  >();
  /* What each process draws and makes with the biome put in its keys, by the step's biome, in the order of the processes. */
  private readonly recipes = new Map<string | undefined, Recipe[]>();
  private readonly storeNames: ReadonlySet<string>;
  private readonly lastSeen = new Map<string, boolean | undefined>();
  private readonly changedAt = new Map<string, number>();
  private readonly processes: PredictionProcess[];
  /* The game time the run starts at, and for each process that runs once every so often, how many runs it had made by the last step. */
  private readonly startUt: number;
  private readonly runsMade = new Map<PredictionProcess, number>();
  /* What the processes that run once every so often make of each resource a second, less what they draw, taken as running all the time: worked by untilNextCondition. */
  private readonly ratesInRuns = new Map<string, number>();
  /* The most those processes move of each resource when all of them run at once. */
  private readonly unitsARun = new Map<string, number>();
  private readonly rotations: Map<string, Quat>;
  private readonly solids: CraftSolids;
  /* The resources the models change, and the conditions that hold now with whether a part keeps control under each. */
  private readonly tracked: string[];
  private readonly kept = new Set<string>();
  /* The resources the craft has held any of in this run, which are the only ones it can run out of. */
  private readonly stocked = new Set<string>();
  /** The resources whose amount is not known, and the moment each stopped being: a device that a rate or process on it depends on has no known state. */
  private readonly unknownSince = new Map<string, number>();
  /* The series as recorded: kept to its turns, or whole for a test that needs every second of it. */
  private readonly turns = new TurnKeeper();
  private readonly whole: ResourceSample[] = [];
  /** The models' resources through the run, when it records them, kept to its turns as {@link keepTurns} keeps them. */
  get series(): readonly ResourceSample[] {
    return this.recording === "whole" ? this.whole : this.turns.kept;
  }
  private readonly rules = new Map<string, PredictionEngineRule>();
  /** Each process's share still to run, worked in place by `executeProcesses` at every tick. */
  private shareLeft = new Float64Array(0);
  /** The slot each resource's amount takes in every {@link Amounts} of the run. */
  private readonly slots = new Map<string, number>();
  /** What a tick makes and draws, a second, cleared and filled again at every tick. */
  private readonly tickMade = new Amounts(this.slots);
  private readonly tickDrawn = new Amounts(this.slots);
  /** The same, for working out rates away from a tick. */
  private readonly ratesMade = new Amounts(this.slots);
  private readonly ratesDrawn = new Amounts(this.slots);
  private readonly conditions: PredictionCondition[];
  private readonly ignitionsLeft = new Map<string, number>();
  /* Engines burning at the last step, and those held dark until their throttle next closes. */
  private readonly burning = new Set<string>();
  private readonly holding = new Set<string>();
  /* Where the propellant of each engine with an ullage rule has got to, and the direction each pushes the craft in the craft's frame. */
  private readonly tracks = new Map<string, UllageTrack>();
  private readonly trackHistory = new Map<
    string,
    { t: number; track: UllageTrack }[]
  >();
  private readonly settles: Settle[];
  /* How many of the settling steps before each step have been used. */
  private readonly settled = new Map<string, number>();
  /* What the craft felt over its last frames, as the game's twenty-frame average of its acceleration keeps it, and the acceleration the game reports from it. */
  private readonly felt: Vec3[] = [];
  private feltOwed = 0;
  private perturbation: Vec3 = ZERO;
  private readonly parts: readonly CraftPart[];
  private readonly axes = new Map<string, Vec3>();
  private readonly active = new Set<string>();
  /* When each condition that holds began, and the conditions whose consequence has been marked. */
  private readonly since = new Map<string, number>();
  private readonly consequent = new Set<string>();
  /* How far each building consequence has got, where 1 arrives, its rate at the last step, and those whose amount is no longer known. */
  private readonly built = new Map<string, number>();
  private readonly buildRate = new Map<string, number>();
  private readonly buildUnknown = new Set<string>();
  /* The later bound of a building consequence whose step is not known, the marks it has risen through, and the event whose latest time waits for the later bound. */
  private readonly builtLate = new Map<string, number>();
  private readonly crossed = new Map<string, Set<number>>();
  private readonly arrival = new Map<string, PilotEvent>();
  /* The step of the game's clock the last step named, which a projection past the end of the flight goes on with. */
  private lastGameStep: number | undefined;
  private readonly history: { t: number; amounts: Map<string, number> }[] = [];
  private readonly roll: Sequence;
  private rolled = false;
  readonly events: PilotEvent[] = [];
  private readonly controlRules: PredictionControlRule[];
  /* The control rules that find the craft not controlled now, the band each has open, and the rules whose range mark has been shown. */
  private readonly locking = new Set<string>();
  private readonly open = new Map<string, Omit<ControlBand, "to">>();
  private readonly outOfRange = new Set<string>();
  /** The stretches the control rules found the craft not controlled, closed ones only until {@link closeBands}. */
  readonly controlBands: ControlBand[] = [];
  /* The display name of each resource: the game's, and a model's own for a store it declares. */
  private readonly names: Readonly<Record<string, string>>;

  constructor(
    models: readonly PredictionModel[],
    parts: readonly CraftPart[],
    /** The run's draw of the ullage error source, or `undefined` for the main run, which takes the middle. */
    private readonly ullageDraw: number | undefined,
    /** True records the resource series, as a run flown for its samples does, and `"whole"` records every entry of it. */
    private readonly recording: boolean | "whole" = false,
    /** The plan's steps, for the ones that settle the propellant. */
    plan: readonly PlanStep[] = [],
    /** The game's display name of each resource, by its name. */
    names: Readonly<Record<string, string>> = {},
    /** The game time the run starts at, which the models' own game times are measured from. */
    startUt = 0,
  ) {
    this.parts = parts;
    this.startUt = startUt;
    this.settles = plan.flatMap((step, i) => {
      const next = plan.slice(i + 1).find((x) => x.kind !== SETTLE_STEP)?.id;
      const source = textOf(step, "source");
      const duration = amount(step, "duration", "s");
      const count = numberOf(step, "count");
      return step.kind === SETTLE_STEP &&
        next !== undefined &&
        source !== undefined &&
        duration !== undefined
        ? [
            {
              id: step.id,
              next,
              source,
              duration,
              count: count === undefined ? 1 : Math.max(1, Math.round(count)),
            },
          ]
        : [];
    });
    const inForce = modelsInForce(models);
    this.environment = inForce.find((m) => m.environment)?.environment;
    this.panelFlux = inForce.find((m) => m.panelFlux)?.panelFlux;
    /* A consequence that builds and names no store of its model is given one of its own, sized to the arrival, so that the run holds its level at every sample as it holds any other store. */
    this.stores = [
      ...inForce.flatMap((m) => m.stores ?? []),
      ...inForce.flatMap((m) =>
        (m.conditions ?? []).flatMap((c) =>
          builds(c) && c.followedBy?.store === undefined
            ? [{ resource: levelStoreOf(c.id), capacity: 1 }]
            : [],
        ),
      ),
    ];
    this.storeNames = new Set(this.stores.map((st) => st.resource));
    this.names = {
      ...Object.fromEntries(
        this.stores.flatMap((st) =>
          st.label ? [[st.resource, st.label]] : [],
        ),
      ),
      ...names,
    };
    this.rates = inForce.flatMap((m) => m.resources ?? []);
    this.devices = new PartState(inForce.flatMap((m) => m.switches ?? []));
    this.groupActions = inForce.flatMap((m) => m.groupActions ?? []);
    for (const m of inForce)
      for (const x of [...(m.resources ?? []), ...(m.processes ?? [])])
        if (x.gate !== undefined)
          this.gateOf.set(x, m.gates?.find((g) => g.id === x.gate) ?? null);
    this.changers = inForce
      .flatMap((m) => m.switches ?? [])
      .filter((s) => s.whileChanging);
    for (const s of this.changers)
      this.lastSeen.set(s.id, this.devices.state(s.id));
    this.processes = inForce.flatMap((m) => m.processes ?? []);
    this.conditions = inForce.flatMap((m) => m.conditions ?? []);
    this.controlRules = inForce.flatMap((m) => m.controlRules ?? []);
    this.rotations = new Map(parts.map((p) => [p.id, p.rotation]));
    this.shadedParts = this.partsShaded(parts);
    this.solids = new CraftSolids(parts);
    for (const p of parts)
      if (p.engine)
        this.axes.set(
          p.id,
          normalize(rotate(p.rotation, p.engine.thrustDirection)),
        );
    this.tracked = [
      ...new Set([
        ...this.rates.map((r) => r.resource),
        ...this.processes.flatMap((p) =>
          [...Object.keys(p.inputs), ...Object.keys(p.outputs)].filter(
            (k) => !k.includes(BIOME_KEY),
          ),
        ),
        ...this.conditions.map((c) => c.resource),
        ...this.stores.map((s) => s.resource),
        ...this.changers.flatMap((s) =>
          s.whileChanging ? [s.whileChanging.resource] : [],
        ),
      ]),
    ];
    for (const m of inForce)
      for (const rule of m.engines ?? []) {
        this.rules.set(rule.partId, rule);
        if (rule.ignitions !== undefined)
          this.ignitionsLeft.set(rule.partId, rule.ignitions);
      }
    this.roll = new Sequence(ullageDraw ?? 0.5);
    for (const m of inForce)
      for (const e of m.environmentEvents ?? []) {
        this.environmentCount++;
        this.events.push({
          t: e.atUt - startUt,
          kind: "environment",
          text: e.kind,
          environment: { id: e.id, kind: e.kind },
          passing: true,
        });
      }
  }

  private environmentCount = 0;

  /** True when a resource rate runs only through a kind of plan step, so the run must say which step it is in. */
  get followsPlan(): boolean {
    return this.rates.some((r) => r.when?.kind === "plan-step");
  }

  /** True when the models do anything to a run. */
  get any(): boolean {
    return (
      this.rates.length > 0 ||
      this.processes.length > 0 ||
      this.rules.size > 0 ||
      this.conditions.length > 0 ||
      this.environmentCount > 0 ||
      this.controlRules.length > 0
    );
  }

  /** What the craft cannot do now, from the conditions that hold, less the control a part keeps under one. */
  effects(): Set<PredictionEffect> {
    const out = new Set<PredictionEffect>();
    for (const c of this.conditions) {
      if (!this.active.has(c.id)) continue;
      for (const e of c.effects) {
        const kept =
          (e === "no-control" || e === "no-steering") && this.kept.has(c.id);
        if (!kept) out.add(e);
      }
    }
    if (this.locking.size > 0) {
      out.add("no-steering");
      out.add("no-sas");
    }
    return out;
  }

  /** True while a control rule that holds the throttle finds the craft not controlled. */
  get throttleHeld(): boolean {
    return this.controlRules.some(
      (r) => r.throttleHeld && this.locking.has(r.id),
    );
  }

  /** True while a control rule that leaves only full and cut finds the craft not controlled. */
  get throttleFullOrCut(): boolean {
    return this.controlRules.some(
      (r) => r.fullOrCutThrottle && this.locking.has(r.id),
    );
  }

  /** The value in 0 to 1 the next light that can fail is judged against: the run's draw first, then a sequence from it. The main run takes the middle each time. */
  private nextRoll(): number {
    if (this.ullageDraw === undefined) return 0.5;
    if (!this.rolled) {
      this.rolled = true;
      return this.ullageDraw;
    }
    return this.roll.next();
  }

  /**
   * Fires the settling source the plan names ahead of a light of `part`, for
   * the plan step in flight: the source burns for the last seconds of the
   * coast, with the thrust it gives along the engine's axis and for as long as
   * its propellant lasts. Moves the engine's propellant through that burn and
   * says what fell short, if anything did.
   */
  private settleBurn(
    part: CraftPart,
    ullage: NonNullable<PredictionEngineRule["ullage"]>,
    live: LiveCraft,
    step: ModelStep,
  ):
    | { why?: SettleReason; weak?: SettleReason; drag?: SettleReason }
    | undefined {
    const chain = this.settles.filter((x) => x.next === step.inFlight);
    const used = this.settled.get(step.inFlight ?? "") ?? 0;
    const settle = chain[used];
    if (!settle) return undefined;
    this.settled.set(step.inFlight ?? "", used + 1);
    const axis = this.axes.get(part.id) ?? [0, 1, 0];
    const tanks = live.tanks();
    const source = settleSource(
      this.parts,
      (id) => live.has(id),
      settle.source,
      axis,
      {
        count: settle.count,
        fuelled: (p) =>
          (tanks[p.id]?.[p.engine?.propellants[0]?.name ?? ""] ?? 0) > 1e-9,
      },
    );
    if (!source)
      return { why: { text: `Settling source not aboard: ${settle.source}` } };
    /* A propellant no part lists is one the craft carries none of. */
    const densityOf = (name: string) =>
      this.parts.flatMap((p) => p.resources).find((r) => r.name === name)
        ?.density;
    if (source.propellants.some((p) => densityOf(p.name) === undefined))
      return {
        why: { text: `No propellant to settle with: ${settle.source}` },
      };
    if (!(source.massFlow > 0))
      return {
        why: {
          text: `Propellant flow not known: ${settle.source}`,
          unknown: true,
        },
      };
    /* The ratios are volumes, so a unit of the mixture weighs the sum of each propellant's ratio and density. */
    const perUnit = source.propellants.reduce(
      (sum, p) => sum + p.ratio * (densityOf(p.name) ?? 0),
      0,
    );
    const mixtures = perUnit > 0 ? source.massFlow / 1000 / perUnit : 0;
    /* Motors share the burn evenly; RCS draws on whatever the craft holds. */
    const holders = source.own.length > 0 ? source.own : [undefined];
    const have = (holder: string | undefined, name: string) =>
      holder ? (tanks[holder]?.[name] ?? 0) : live.amountOf(name);
    const lasts =
      mixtures > 0
        ? Math.min(
            ...holders.flatMap((holder) =>
              source.propellants.map((p) =>
                p.ratio > 0
                  ? have(holder, p.name) /
                    ((p.ratio * mixtures) / holders.length)
                  : Number.POSITIVE_INFINITY,
              ),
            ),
          )
        : Number.POSITIVE_INFINITY;
    /* A motor that cannot be shut down burns until its propellant is out. */
    const burn =
      source.locked && Number.isFinite(lasts)
        ? lasts
        : Math.min(settle.duration, lasts);
    if (!(burn >= 0.5))
      return {
        why: { text: `No propellant to settle with: ${settle.source}` },
      };
    const acceleration = step.mass > 0 ? source.thrust / step.mass : 0;
    const seen = this.trackHistory.get(part.id) ?? [];
    const from =
      [...seen].reverse().find((h) => h.t <= step.t - burn) ?? seen[0];
    const base = this.motionOf(part.id, step);
    const track = advanceTrack(
      from?.track ?? settledTrack(),
      burn,
      { ...base, along: base.along + acceleration },
      ullage.settings,
      true,
    );
    this.tracks.set(part.id, track);
    if (mixtures > 0)
      for (const p of source.propellants)
        if (source.own.length > 0)
          for (const holder of source.own)
            live.drain(
              holder,
              p.name,
              (p.ratio * mixtures * burn) / source.own.length,
            );
        else live.adjust(p.name, -p.ratio * mixtures * burn);
    this.events.push({
      t: step.t - burn,
      kind: "action",
      text: `Settle propellant: ${settle.source} for`,
      quantity: { magnitude: Math.round(burn), unit: "s" },
      step: settle.id,
      seconds: burn,
      passing: true,
    });
    if (burn < settle.duration)
      return {
        why: {
          text: `Settling cut short: ${settle.source} burns`,
          quantity: { magnitude: Math.round(burn), unit: "s" },
        },
      };
    /* Drag along the engine's axis works against the source, so the figure that decides is what is left of it. */
    const against = Math.max(0, -base.along);
    return {
      weak: {
        text: `Settling too weak: ${settle.source} gives`,
        quantity: { magnitude: acceleration, unit: "m/s²" },
      },
      ...(against > 0
        ? {
            drag: {
              text: "Drag along the engine's axis works against it by",
              quantity: { magnitude: against, unit: "m/s²" },
            },
          }
        : {}),
    };
  }

  /**
   * Takes the `dt` seconds up to `step` into the game's average of the craft's
   * acceleration: the mean of the last twenty frames, so a thrust that stops
   * is still read for the 0.4 s it takes to leave the average. The acceleration
   * the game reports is that mean and the lag of gravity.
   */
  private smooth(step: ModelStep, dt: number): void {
    if (step.onPad) {
      this.felt.length = 0;
      this.feltOwed = 0;
    } else {
      const wanted = this.feltOwed + dt / PHYSICS_STEP_SECONDS;
      const frames = Math.floor(wanted + 1e-9);
      this.feltOwed = Math.max(0, wanted - frames);
      for (let i = 0; i < Math.min(frames, SMOOTHING_FRAMES); i++)
        this.felt.push(step.pushed);
      while (this.felt.length > SMOOTHING_FRAMES) this.felt.shift();
    }
    let x = ZERO[0];
    let y = ZERO[1];
    let z = ZERO[2];
    for (const v of this.felt) {
      x += v[0];
      y += v[1];
      z += v[2];
    }
    this.perturbation = add(scale([x, y, z], 1 / SMOOTHING_FRAMES), step.lag);
  }

  /** How the craft moves in the frame of the engine `partId`, which pushes it along the engine's axis. */
  private motionOf(partId: string, step: ModelStep) {
    return motionAlong(
      this.axes.get(partId) ?? [0, 1, 0],
      rotate(conjugate(step.attitude), this.perturbation),
      step.rate,
    );
  }

  /**
   * Lets the engines that want to light now do so or not, and marks the ones
   * that cannot. Engines held dark are kept from burning through `live`.
   */
  ignite(live: LiveCraft, throttle: number, step: ModelStep): void {
    const wanting = live.wanting(throttle);
    const ids = new Set(wanting.map((p) => p.id));
    for (const id of [...this.burning, ...this.holding])
      if (!ids.has(id)) {
        this.burning.delete(id);
        this.holding.delete(id);
      }
    const noRelight = this.effects().has("no-relight");
    for (const part of wanting) {
      if (this.burning.has(part.id) || this.holding.has(part.id)) continue;
      const rule = this.rules.get(part.id);
      const refuse = (text: string) => {
        this.holding.add(part.id);
        this.events.push({ t: step.t, kind: "ignition", text });
      };
      if (noRelight && !step.onPad) {
        refuse(`${part.title} did not light`);
        continue;
      }
      if (rule?.groundOnly && !step.clamped) {
        refuse(`Ground ignition only: ${part.title}`);
        continue;
      }
      const left = this.ignitionsLeft.get(part.id);
      if (left !== undefined && left <= 0) {
        refuse(`No ignitions left: ${part.title}`);
        continue;
      }
      if (left !== undefined) this.ignitionsLeft.set(part.id, left - 1);
      const ullage = rule?.ullage;
      if (ullage && !step.onPad) {
        const chanceNow = () =>
          relightFailChance(
            (this.tracks.get(part.id) ?? settledTrack()).bounds,
            step.burnAcceleration,
            ullage.settings,
            live.propellantFill(part),
            ullage.throttle,
            { ...this.motionOf(part.id, step), along: 0 },
          );
        /* Each settling step fires ahead of the light it stands for, whether or not that light needed it. */
        const settled = this.settleBurn(part, ullage, live, step);
        const chance = chanceNow();
        if (chance > 0 && this.nextRoll() < chance) {
          for (const why of [settled?.why ?? settled?.weak, settled?.drag])
            if (why)
              this.events.push({
                t: step.t,
                kind: "ignition",
                ...why,
                passing: true,
              });
          refuse(`Propellants floating: ${part.title}`);
          continue;
        }
      }
      this.burning.add(part.id);
    }
    live.held = this.holding;
    live.outOfIgnitions = this.outOfIgnitions();
  }

  /** The engines that are not burning and have no ignitions left, by part id. */
  outOfIgnitions(): ReadonlySet<string> {
    const out = new Set<string>();
    for (const [id, left] of this.ignitionsLeft)
      if (left <= 0 && !this.burning.has(id)) out.add(id);
    return out;
  }

  /**
   * Runs every resource rate over the `dt` seconds up to the step, at the
   * rates the step finds, then checks the conditions and marks the ones that
   * begin or end. `force` records the step in the series however soon after
   * the last entry it comes.
   */
  /** Each device's state at the run seconds it changed, for {@link deviceRuns}. */
  private readonly deviceLog = new Map<
    string,
    { label: string; changes: { t: number; on: boolean | undefined }[] }
  >();

  /** Notes each device's state at run second `t`, where it differs from the last note. */
  private noteDevices(t: number): void {
    if (!this.devices.any) return;
    this.devices.each((id, label, on) => {
      let entry = this.deviceLog.get(id);
      if (!entry) {
        entry = { label, changes: [] };
        this.deviceLog.set(id, entry);
      }
      const last = entry.changes.at(-1);
      if (last === undefined || last.on !== on) entry.changes.push({ t, on });
    });
  }

  /**
   * The devices as the run had them, up to run second `end`: when each was on,
   * and from when its state was not known. A device not known from a moment has
   * no later stretch, since it is not read as off.
   */
  deviceRuns(end: number): RunDevice[] {
    return [...this.deviceLog].map(([id, { label, changes }]) => {
      const on: { from: number; to: number }[] = [];
      let from: number | undefined;
      let unknownFrom: number | undefined;
      for (const c of changes) {
        if (unknownFrom !== undefined) break;
        if (c.on === true) from ??= c.t;
        else {
          if (from !== undefined) on.push({ from, to: c.t });
          from = undefined;
          if (c.on === undefined) unknownFrom = c.t;
        }
      }
      if (from !== undefined) on.push({ from, to: end });
      return {
        id,
        label,
        on,
        ...(unknownFrom === undefined ? {} : { unknownFrom }),
      };
    });
  }

  /*
   * `force` puts the step in the resource series however soon it follows the
   * entry before. `"change"` does so only when a store has filled or emptied
   * since that entry, for a step that ends where the models' rates were due to
   * change.
   */
  advance(
    live: LiveCraft,
    stepIn: ModelStep,
    dt: number,
    force: boolean | "change" = false,
  ): void {
    /* A step is stamped with the run second it ends at, and `dt` is how long it ran. */
    this.noteDevices(stepIn.t - dt);
    this.advanceModels(live, stepIn, dt, force);
    this.noteDevices(stepIn.t);
  }

  private advanceModels(
    live: LiveCraft,
    stepIn: ModelStep,
    dt: number,
    force: boolean | "change" = false,
  ): void {
    for (const s of this.stores)
      live.addStore(s.resource, s.capacity, s.amount);
    const step = this.withTemperature(stepIn, live);
    this.smooth(step, dt);
    for (const [partId, rule] of this.rules) {
      const ullage = rule.ullage;
      if (!ullage) continue;
      const track = this.tracks.get(partId) ?? settledTrack();
      if (step.onPad) {
        this.tracks.set(partId, settledTrack());
        continue;
      }
      const lit = this.burning.has(partId);
      const part = lit ? live.partOf(partId) : undefined;
      const moved = advanceTrack(
        track,
        dt,
        this.motionOf(partId, step),
        ullage.settings,
        !ullage.ventedBy?.some((name) => live.amountOf(name) > 0),
        part ? live.propellantFill(part) : 1,
      );
      this.tracks.set(partId, moved);
      const seen = this.trackHistory.get(partId) ?? [];
      seen.push({ t: step.t, track: moved });
      while (seen.length > 1 && seen[0].t < step.t - HISTORY_SECONDS)
        seen.shift();
      this.trackHistory.set(partId, seen);
    }
    /* Netted per resource, so what one part makes covers what another draws over the same step. */
    const made = this.tickMade;
    const drawn = this.tickDrawn;
    made.clear();
    drawn.clear();
    const noted = this.series[this.series.length - 1];
    const recordNow =
      this.recording &&
      (!noted ||
        step.t - noted.t >= SERIES_EVERY ||
        (force === true && noted.t < step.t));
    const recordIfChanged =
      this.recording && !recordNow && force === "change" && noted !== undefined;
    /* What each part makes and draws is kept for the series alone, so it is gathered only on a tick the series may record. */
    const byPart: Record<string, Record<string, number>> | undefined =
      recordNow || recordIfChanged ? {} : undefined;
    for (const rate of this.rates) {
      if (!live.has(rate.partId)) continue;
      if (
        !this.devices.known(rate.switch) ||
        (this.devices.gate(rate.switch) > 0 &&
          this.gateHolds(rate, step, live) === undefined)
      )
        this.loseTrack(rate.resource, step.t);
      const units = this.units(rate, step, live);
      if (units === 0) continue;
      const into = units > 0 ? made : drawn;
      into.set(rate.resource, (into.get(rate.resource) ?? 0) + Math.abs(units));
      if (!byPart) continue;
      const part = byPart[rate.partId] ?? {};
      part[rate.resource] = (part[rate.resource] ?? 0) + units;
      byPart[rate.partId] = part;
    }
    for (const [resource, units] of Object.entries(step.sourced ?? {})) {
      if (units === null) {
        this.loseTrack(resource, step.t);
        continue;
      }
      if (units > 0) made.set(resource, (made.get(resource) ?? 0) + units);
    }
    for (const s of this.changers) {
      const change = s.whileChanging;
      if (!change) continue;
      const now = this.devices.state(s.id);
      const was = this.lastSeen.get(s.id);
      if (was !== undefined && now !== undefined && was !== now)
        this.changedAt.set(s.id, step.t - dt);
      this.lastSeen.set(s.id, now);
      const from = this.changedAt.get(s.id);
      if (from === undefined || dt <= 0 || !live.has(s.partId)) continue;
      const overlap =
        Math.min(step.t, from + change.seconds) - Math.max(step.t - dt, from);
      if (overlap <= 0) continue;
      const units = (change.perSecond * overlap) / dt;
      const into = units > 0 ? made : drawn;
      into.set(
        change.resource,
        (into.get(change.resource) ?? 0) + Math.abs(units),
      );
      if (!byPart) continue;
      const part = byPart[s.partId] ?? {};
      part[change.resource] = (part[change.resource] ?? 0) + units;
      byPart[s.partId] = part;
    }
    this.executeProcesses(live, step, dt > 0 ? dt : 1, made, drawn, byPart, dt);
    this.carryUnknown(step, live);
    if (dt > 0)
      for (const resource of this.tracked) {
        const units =
          ((made.get(resource) ?? 0) - (drawn.get(resource) ?? 0)) * dt;
        if (units !== 0) live.adjust(resource, units);
      }
    for (const { id, rule } of this.devices.selfStopping())
      this.devices.applyShortage(
        id,
        this.unknownSince.has(rule.resource)
          ? undefined
          : live.amountOf(rule.resource),
        live.capacityOf(rule.resource),
      );
    for (const { id, resource, owed } of this.devices.selfHalting())
      this.devices.applyFullness(
        id,
        this.unknownSince.has(resource) ? undefined : live.amountOf(resource),
        live.capacityOf(resource),
        owed === undefined || this.unknownSince.has(owed)
          ? undefined
          : live.amountOf(owed),
      );
    for (const c of this.conditions) {
      /* A condition on a resource whose amount is not known neither begins nor ends: nothing it would take from the craft is known to be taken. */
      if (this.unknownSince.has(c.resource)) {
        this.active.delete(c.id);
        this.since.delete(c.id);
        if (builds(c)) this.buildUnknown.add(c.id);
        else this.consequent.delete(c.id);
        this.kept.delete(c.id);
        continue;
      }
      const take = drawn.get(c.resource) ?? 0;
      const short =
        c.supplyBelow === undefined ||
        (take > 0 && (made.get(c.resource) ?? 0) < c.supplyBelow * take);
      const level = live.amountOf(c.resource);
      if (level > 1e-9) this.stocked.add(c.resource);
      /* A store empty since the run began has nothing to run out of, so reaching empty is not marked. */
      const neverStocked = c.atOrBelow <= 0 && !this.stocked.has(c.resource);
      const holds =
        short &&
        level <= c.atOrBelow + 1e-9 &&
        (c.atOrAbove === undefined || level >= c.atOrAbove - 1e-9);
      if (c.controlKeptBy?.some((id) => live.has(id))) this.kept.add(c.id);
      else this.kept.delete(c.id);
      const began = this.since.get(c.id);
      const building = builds(c);
      /* Whether the condition held over the time up to a step is what the step before found. The first step has none before it, so what it finds itself stands for that time, and a level the flight begins with is not lost to a condition that was never yet looked at. */
      if (building)
        this.build(
          live,
          c,
          step,
          dt,
          this.met.has(c.id) ? this.active.has(c.id) : holds,
        );
      this.met.add(c.id);
      if (
        !building &&
        c.followedBy &&
        began !== undefined &&
        !this.consequent.has(c.id) &&
        step.t - began >= c.followedBy.afterSeconds
      ) {
        this.consequent.add(c.id);
        this.events.push({
          t: began + c.followedBy.afterSeconds,
          kind: "condition",
          text: c.followedBy.mark,
          condition: c.id,
          consequence: true,
          ...(c.followedBy.tone ? { tone: c.followedBy.tone } : {}),
        });
      }
      if (holds === this.active.has(c.id)) continue;
      if (holds) {
        this.active.add(c.id);
        this.since.set(c.id, step.t);
        if (c.mark && !neverStocked)
          this.events.push({
            t: step.t,
            kind: "condition",
            text: c.mark,
            condition: c.id,
            ...(this.followsAnother(c) ? { passing: true as const } : {}),
          });
      } else {
        this.active.delete(c.id);
        this.since.delete(c.id);
        if (!building) this.consequent.delete(c.id);
        if (c.restoredMark)
          this.events.push({
            t: step.t,
            kind: "condition",
            text: c.restoredMark,
            passing: true,
          });
      }
    }
    this.judgeControl(live, step);
    const last = this.history[this.history.length - 1];
    if (!last || step.t - last.t >= 10 || dt === 0) {
      const amounts = new Map<string, number>();
      for (const c of this.conditions)
        amounts.set(c.resource, live.amountOf(c.resource));
      this.history.push({ t: step.t, amounts });
    }
    const edged =
      recordIfChanged &&
      this.tracked.some((r) => {
        const edge = edgeOf({
          current: live.amountOf(r),
          max: live.capacityOf(r),
        });
        const before = noted?.amounts[r];
        return edge !== undefined && before && edgeOf(before) !== edge;
      });
    if ((recordNow || edged) && byPart)
      (this.recording === "whole" ? this.whole : this.turns).push({
        t: step.t,
        amounts: Object.fromEntries(
          this.tracked.map((r) => [
            r,
            { current: live.amountOf(r), max: live.capacityOf(r) },
          ]),
        ),
        parts: byPart,
        sunlit: step.star ? !step.star.shadowed : undefined,
      });
  }

  /**
   * Fires action group `group` (1 is Custom01): the group flips, and every
   * action bound to it on a part with devices is applied to them. An action no
   * device of its part answers to leaves that part's devices not known, since its
   * effect on them is not established. A group past the ten in the game's mask
   * has no bindings the craft file gives, so it leaves every device not known.
   */
  fireGroup(group: number): UnheardDevice[] {
    const now = !(this.groupsOn.get(group) ?? false);
    this.groupsOn.set(group, now);
    if (!this.devices.any) return [];
    const reached = new Set<string>();
    /* The part actions a model names for this group stand beside the craft's own bindings, and a group a model names actions for is not left unknown for lack of bindings. */
    const named = this.groupActions.filter((a) => a.group === group);
    for (const action of named) {
      /* The action's own state: where it stood before this firing, and so where it stands after. */
      const key = `${group}|${action.partId}|${action.label}`;
      const before = this.activated.has(key)
        ? this.activated.get(key)
        : action.activated;
      const after = before === undefined ? undefined : !before;
      this.activated.set(key, after);
      const set = this.devices.actNamed(action.partId, action.label, after);
      for (const id of set) reached.add(id);
      if (set.length === 0) this.devices.forgetPart(action.partId);
    }
    if (!Number.isInteger(group) || group < 1 || group > 10) {
      if (named.length === 0) this.devices.forgetAll();
      return this.unheard(reached);
    }
    const bit = 128 * 2 ** (group - 1);
    for (const part of this.parts)
      for (const action of part.actions ?? []) {
        if (Math.floor(action.mask / bit) % 2 !== 1) continue;
        const set = this.devices.act(part.id, action.label, now);
        for (const id of set) reached.add(id);
        if (set.length === 0) this.devices.forgetPart(part.id);
      }
    return this.unheard(reached);
  }

  /** The devices among `reached` that have stopped themselves, so did not hear the action that reached them. */
  private unheard(reached: ReadonlySet<string>): UnheardDevice[] {
    const out: UnheardDevice[] = [];
    for (const d of this.devices.snapshot()) {
      if (!reached.has(d.id)) continue;
      const why = this.devices.stopReason(d.id);
      if (why === undefined) continue;
      const because = this.devices.stopWords(d.id, why);
      out.push({
        id: d.id,
        label: d.label,
        ...(because === undefined ? {} : { because }),
      });
    }
    return out;
  }

  /** Sets an action group to a state: one already in that state does not fire, and one that is not fires once, which is the flip the group takes. */
  setGroup(group: number, on: boolean): UnheardDevice[] {
    if ((this.groupsOn.get(group) ?? false) === on) return [];
    return this.fireGroup(group);
  }

  /** The numbers of the action groups that are on, or `undefined` while no group has been fired and no device is declared, when nothing is tracked. */
  groupsNowOn(): number[] | undefined {
    if (this.groupsOn.size === 0 && !this.devices.any) return undefined;
    return [...this.groupsOn].filter(([, on]) => on).map(([group]) => group);
  }

  /**
   * True for a condition that only stops one consumer of a resource, such as a
   * processor, where another condition marks that resource running short by the
   * time this one holds: it costs nothing of its own and nothing follows it.
   */
  private followsAnother(c: PredictionCondition): boolean {
    return (
      c.effects.length === 0 &&
      !c.followedBy &&
      this.conditions.some(
        (o) =>
          o !== c &&
          o.mark !== undefined &&
          o.effects.length > 0 &&
          o.resource === c.resource &&
          o.atOrBelow >= c.atOrBelow &&
          (o.supplyBelow ?? 0) >= (c.supplyBelow ?? 0),
      )
    );
  }

  /**
   * Moves a building consequence over the `dt` up to the step: up at its rate
   * while the condition held through it and its factors allow, else down by
   * its recovery, or back to nothing where it has none. A temperature that is
   * not known while the condition holds leaves the amount not known from then
   * on, since a factor of 0 would read as recovery.
   */
  private build(
    live: LiveCraft,
    c: PredictionCondition,
    step: ModelStep,
    dt: number,
    held: boolean,
  ): void {
    const after = c.followedBy;
    if (
      !after ||
      this.buildUnknown.has(c.id) ||
      (this.consequent.has(c.id) && !this.arrival.has(c.id))
    )
      return;
    const factors = after.scaledBy ?? [];
    const readable =
      (step.temperature !== undefined ||
        !factors.some((f) => f.kind === "temperature-difference")) &&
      !factors.some((f) => contactUnknown(f, step));
    if (held && !readable) {
      this.buildUnknown.add(c.id);
      return;
    }
    const multiple = factors.reduce((k, f) => k * this.factorShare(f, step), 1);
    const rate = multiple / after.afterSeconds;
    if (readable) this.buildRate.set(c.id, rate);
    const start = after.startsAt ?? 0;
    const known = step.gameStepSeconds;
    this.lastGameStep = known;
    /* A step the game's clock takes that the plan does not name is bracketed by the step of a craft at normal speed and the largest step of time warp, where the larger step relaxes less and so arrives earlier. */
    const ranged = after.recoversPerStep !== undefined && known === undefined;
    const early = this.advanceBuilt(
      after,
      this.built.get(c.id) ?? start,
      held && rate > 0,
      rate,
      dt,
      ranged ? WARP_STEP_MAX_SECONDS : known,
    );
    this.built.set(c.id, early.value);
    /* The level is written as a share of the store's capacity, so a store sized to the arrival holds the amount that has built. */
    const into = after.store ?? levelStoreOf(c.id);
    live.setStoreAmount(into, early.value * live.capacityOf(into));
    let late = early;
    if (ranged) {
      late = this.advanceBuilt(
        after,
        this.builtLate.get(c.id) ?? start,
        held && rate > 0,
        rate,
        dt,
        PHYSICS_STEP_SECONDS,
      );
      this.builtLate.set(c.id, late.value);
    }
    this.mark(c, after, this.built.get(c.id) ?? 0, early.rose, step, dt);
    if (early.arrivesAt !== undefined) {
      this.consequent.add(c.id);
      const event: PilotEvent = {
        t: step.t - dt + early.arrivesAt,
        kind: "condition",
        text: after.mark,
        condition: c.id,
        consequence: true,
        ...(after.tone ? { tone: after.tone } : {}),
      };
      this.events.push(event);
      if (!ranged) return;
      this.arrival.set(c.id, event);
    }
    const waiting = this.arrival.get(c.id);
    if (waiting && late.arrivesAt !== undefined) {
      waiting.latestT = step.t - dt + late.arrivesAt;
      this.arrival.delete(c.id);
    }
  }

  /**
   * One step of a building amount: up at `rate` while `rises`, else down by the
   * consequence's recovery, which is a life-support mod's form where `recoversPerStep`
   * is given and the continuous one of `recoversPerSecond` otherwise. Reports
   * the second within `dt` it reaches 1 at, when it does.
   */
  private advanceBuilt(
    after: PredictionConsequence,
    had: number,
    rises: boolean,
    rate: number,
    dt: number,
    stepSeconds: number | undefined,
  ): { value: number; rose: number; arrivesAt?: number } {
    if (rises) {
      const value = had + rate * dt;
      if (had < 1 && value >= 1)
        return { value, rose: value - had, arrivesAt: (1 - had) / rate };
      return { value, rose: value - had };
    }
    if (after.recoversPerStep !== undefined) {
      const s = Math.max(
        stepSeconds ?? PHYSICS_STEP_SECONDS,
        after.recoveryStepAtLeast ?? 0,
        1e-9,
      );
      const kept = (1 + after.recoversPerStep * s) ** (-dt / s);
      return { value: had * kept, rose: 0 };
    }
    return {
      value:
        after.recoversPerSecond === undefined
          ? 0
          : had * Math.exp(-after.recoversPerSecond * dt),
      rose: 0,
    };
  }

  /** Shows each of the consequence's marks that what has built rose through over the step, and lets one be shown again once what has built has fallen below it. */
  private mark(
    c: PredictionCondition,
    after: PredictionConsequence,
    now: number,
    rose: number,
    step: ModelStep,
    dt: number,
  ): void {
    if (!after.marks) return;
    const crossed = this.crossed.get(c.id) ?? new Set<number>();
    this.crossed.set(c.id, crossed);
    const before = now - rose;
    /* The highest level on the way is the one to act on; the levels under it say only that the amount is rising. */
    const highest = Math.max(...after.marks.map((m) => m.at));
    for (const m of after.marks) {
      if (now < m.at) {
        crossed.delete(m.at);
        continue;
      }
      if (crossed.has(m.at)) continue;
      crossed.add(m.at);
      const at = before < m.at && rose > 0 ? (m.at - before) / rose : 0;
      this.events.push({
        t: step.t - dt + at * dt,
        kind: "condition",
        text: m.mark,
        condition: c.id,
        consequence: true,
        tone: m.tone ?? "caution",
        ...(m.at < highest ? { passing: true as const } : {}),
      });
    }
  }

  /** The conditions whose building consequence has no known amount, so neither its arrival nor its absence is claimed. */
  unknownConsequences(): string[] {
    return [...this.buildUnknown];
  }

  /** From `t` the amount of `resource` is not known, which the run says once, and what a condition on it would have taken from the craft is no longer taken. */
  private loseTrack(resource: string, t: number): void {
    if (this.unknownSince.has(resource)) return;
    this.unknownSince.set(resource, t);
    this.events.push({
      t,
      kind: "condition",
      text: `${this.names[resource] ?? resource} not known`,
      condition: `unknown.${resource}`,
    });
  }

  /**
   * A process that depends on a device with no known state, that can run and
   * draws on a resource not known, or that is running where its
   * `notKnownWhile` all hold, leaves what it draws and makes not known either.
   */
  private carryUnknown(step: ModelStep, live: LiveCraft): void {
    const t = step.t;
    let grew = true;
    while (grew) {
      grew = false;
      for (const p of this.processes) {
        const unsure =
          !this.switchesKnown(p) ||
          this.biomeUnknown(p, step, live) ||
          (this.unknownSince.size > 0 &&
            this.couldRun(p, step, live) &&
            this.drawsOnUnknown(p, step)) ||
          (this.switchesGate(p) > 0 &&
            live.has(p.partId) &&
            this.gateHolds(p, step, live) === undefined) ||
          (followsLink(p) &&
            p.whileRateNotKnown === undefined &&
            typeof step.linkRate !== "number" &&
            this.couldRun(p, step, live)) ||
          ((p.factors ?? []).some((f) => contactUnknown(f, step)) &&
            this.couldRun(p, step, live)) ||
          (p.notKnownWhile !== undefined &&
            live.has(p.partId) &&
            this.switchesGate(p) > 0 &&
            this.gateHolds(p, step, live) === true &&
            this.allFactorsRun(p.factors, step) &&
            this.allFactorsRun(p.notKnownWhile, step));
        if (!unsure) continue;
        for (const side of [p.inputs, p.outputs])
          for (const k in side)
            for (const r of this.storesFor(k, step.biome))
              if (!this.unknownSince.has(r)) {
                this.loseTrack(r, t);
                grew = true;
              }
      }
    }
  }

  /** Whether every one of `factors` lets its process run at the step, true when there are none. */
  private allFactorsRun(
    factors: PredictionProcess["factors"],
    step: ModelStep,
  ): boolean {
    if (!factors) return true;
    for (const f of factors) if (!(this.factorShare(f, step) > 0)) return false;
    return true;
  }

  /** Whether an input the process draws at the step is a store whose amount is not known. */
  private drawsOnUnknown(p: PredictionProcess, step: ModelStep): boolean {
    for (const k in p.inputs) {
      if (ignoresInput(p, k, step)) continue;
      for (const r of this.storesFor(k, step.biome))
        if (this.unknownSince.has(r)) return true;
    }
    return false;
  }

  /** Whether the device with this switch id is on: `undefined` where its state is not known or no model declares it. */
  deviceOn(id: string): boolean | undefined {
    return this.devices.state(id);
  }

  /** Whether a process can be running at the step: its part is on the craft, every device it is gated by is on, and its gate is not known to fail. One that cannot makes nothing, whatever is known of what it draws on. */
  private couldRun(
    p: PredictionProcess,
    step: ModelStep,
    live: LiveCraft,
  ): boolean {
    return (
      live.has(p.partId) &&
      this.switchesGate(p) > 0 &&
      this.gateHolds(p, step, live) !== false
    );
  }

  /**
   * The stores a process key stands for at a step: the key itself, or with
   * `{biome}` filled by the step's biome, or every store the key could mean
   * while the biome is not known. A key filled with a biome no store is held
   * for stands for none: the biome under the craft is its own body's, and
   * fills the key of an experiment that records over another body with a
   * name that body does not have.
   */
  private storesFor(key: string, biome: string | undefined): string[] {
    let named = this.storesNamed.get(biome);
    if (!named) {
      named = new Map();
      this.storesNamed.set(biome, named);
    }
    let found = named.get(key);
    if (!found) {
      found = this.storesMeant(key, biome);
      named.set(key, found);
    }
    return found;
  }

  private storesMeant(key: string, biome: string | undefined): string[] {
    if (!key.includes(BIOME_KEY)) return [key];
    if (biome !== undefined) {
      const filled = key.replace(BIOME_KEY, biome);
      return this.storeNames.has(filled) ? [filled] : [];
    }
    const [head, tail] = key.split(BIOME_KEY);
    return this.stores
      .map((s) => s.resource)
      .filter((r) => r.startsWith(head) && r.endsWith(tail));
  }

  /** Each process's rates by resource at a step with this biome, in the order of the processes. */
  private recipesAt(biome: string | undefined): Recipe[] {
    let found = this.recipes.get(biome);
    if (!found) {
      found = this.processes.map((p) => ({
        inputs: resolved(p.inputs, biome).map(([resource, rate], n) => ({
          resource,
          rate,
          perLink: p.perLinkRate?.includes(Object.keys(p.inputs)[n]) ?? false,
        })),
        outputs: resolved(p.outputs, biome).map(([resource, rate]) => ({
          resource,
          rate,
          dumped: p.dumps?.includes(resource) ?? false,
        })),
        named: resolvable(p, biome),
      }));
      this.recipes.set(biome, found);
    }
    return found;
  }

  /** Whether a process that could run now names a biome the step does not know. */
  private biomeUnknown(
    p: PredictionProcess,
    step: ModelStep,
    live: LiveCraft,
  ): boolean {
    return (
      step.biome === undefined &&
      !resolvable(p, undefined) &&
      live.has(p.partId) &&
      this.switchesGate(p) > 0 &&
      (p.gate === undefined || this.gateHolds(p, step, live) !== false)
    );
  }

  /**
   * Whether the flight reads the resource, so a step's result can rest on it.
   * Every resource does, save a model's own store that no condition watches,
   * no device stops for want of and no control rule needs: such a store holds
   * what was recorded and changes nothing the craft does.
   */
  flightReads(resource: string): boolean {
    return (
      !this.stores.some((s) => s.resource === resource) ||
      this.conditions.some((c) => c.resource === resource) ||
      this.controlRules.some((r) => r.needs === resource) ||
      this.devices.selfStopping().some((d) => d.rule.resource === resource) ||
      this.devices
        .selfHalting()
        .some((d) => d.resource === resource || d.owed === resource)
    );
  }

  /** The resources whose amount is not known, each from when. A verdict that rests on one of them is not given. */
  unknown(): { resource: string; name?: string; from: number }[] {
    return [...this.unknownSince].map(([resource, from]) => ({
      resource,
      ...(this.names[resource] === undefined
        ? {}
        : { name: this.names[resource] }),
      from,
    }));
  }

  /**
   * Runs the processes one after another against what the craft holds plus what
   * the rates and the processes before have made over the next `window`
   * seconds, in several passes so a process that waits on another's output gets
   * what is left to run. Adds what they draw and make, a second, to `drawn` and
   * `made`, and to `byPart` when given.
   *
   * With `ticked`, the seconds of a step that ends at `step.t`, a process that
   * runs once every so often makes the runs that fall in the step, spread
   * across it. Without it such a process is taken as running all the time, as
   * a rate worked out away from a step is its average, and what it draws and
   * makes is noted in `ratesInRuns` and `unitsARun` as well.
   */
  private executeProcesses(
    live: LiveCraft,
    step: ModelStep,
    window: number,
    made: Amounts,
    drawn: Amounts,
    byPart?: Record<string, Record<string, number>>,
    ticked?: number,
  ): void {
    const pool = (resource: string) =>
      live.amountOf(resource) +
      ((made.get(resource) ?? 0) - (drawn.get(resource) ?? 0)) * window;
    const recipes = this.recipesAt(step.biome);
    const processes = this.processes;
    if (this.shareLeft.length < processes.length)
      this.shareLeft = new Float64Array(processes.length);
    const left = this.shareLeft;
    let anyLeft = false;
    for (let i = 0; i < processes.length; i++) {
      const p = processes[i];
      let share = 0;
      if (
        !(p.gate !== undefined && this.gateHolds(p, step, live) !== true) &&
        recipes[i].named
      ) {
        share =
          this.switchesGate(p) *
          linkShare(p, step) *
          (p.scaledBy === undefined ? 1 : live.amountOf(p.scaledBy));
        if (p.factors)
          for (const f of p.factors) share *= this.factorShare(f, step);
      }
      const every = intervalOf(p);
      if (every && ticked !== undefined)
        share *=
          (this.runsDue(p, every, step.t, ticked) * every.seconds) / window;
      left[i] = share;
      if (!(share <= SHARE_EPSILON)) anyLeft = true;
    }
    if (!anyLeft) return;
    const linked = Math.max(step.linkRate ?? 0, 0);
    for (let pass = 0; pass < PROCESS_PASSES; pass++) {
      let progressed = false;
      for (let i = 0; i < processes.length; i++) {
        const p = processes[i];
        if (left[i] <= SHARE_EPSILON || !live.has(p.partId)) continue;
        const { inputs, outputs } = recipes[i];
        let share = left[i];
        if (outputs.length > 0)
          for (const input of inputs) {
            const need = input.rate * (input.perLink ? linked : 1) * window;
            if (need > 0) share = Math.min(share, pool(input.resource) / need);
          }
        if (inputs.length > 0)
          for (const output of outputs) {
            const make = output.rate * window;
            if (make > 0 && !output.dumped)
              share = Math.min(
                share,
                (live.capacityOf(output.resource) - pool(output.resource)) /
                  make,
              );
          }
        share = clamp(share, 0, left[i]);
        if (share <= SHARE_EPSILON) continue;
        left[i] -= share;
        progressed = true;
        let part: Record<string, number> | undefined;
        if (byPart) {
          part = byPart[p.partId] ?? {};
          byPart[p.partId] = part;
        }
        const interval = ticked === undefined ? intervalOf(p) : undefined;
        const noteRun = (resource: string, rate: number) => {
          if (!interval) return;
          this.ratesInRuns.set(
            resource,
            (this.ratesInRuns.get(resource) ?? 0) + rate,
          );
          this.unitsARun.set(
            resource,
            (this.unitsARun.get(resource) ?? 0) +
              Math.abs(rate) * interval.seconds,
          );
        };
        for (const input of inputs) {
          const rate = input.rate * (input.perLink ? linked : 1);
          drawn.set(
            input.resource,
            (drawn.get(input.resource) ?? 0) + rate * share,
          );
          noteRun(input.resource, -rate * share);
          if (part)
            part[input.resource] = (part[input.resource] ?? 0) - rate * share;
        }
        for (const output of outputs) {
          made.set(
            output.resource,
            (made.get(output.resource) ?? 0) + output.rate * share,
          );
          noteRun(output.resource, output.rate * share);
          if (part)
            part[output.resource] =
              (part[output.resource] ?? 0) + output.rate * share;
        }
      }
      if (!progressed) break;
    }
  }

  /** How many runs a process that runs once every so often has made by run second `t`, counted from its last run before the flight. */
  private runsBy(every: PredictionInterval, t: number): number {
    const since = t + this.startUt - (every.lastUt ?? this.startUt);
    return Math.max(0, Math.floor(since / every.seconds));
  }

  /** The runs of a process that fall in the step of `dt` seconds ending at run second `t`. Each run is counted in one step only, however the steps' ends round. */
  private runsDue(
    p: PredictionProcess,
    every: PredictionInterval,
    t: number,
    dt: number,
  ): number {
    const by = this.runsBy(every, t);
    const before = this.runsMade.get(p) ?? this.runsBy(every, t - dt);
    this.runsMade.set(p, by);
    return Math.max(0, by - before);
  }

  /** Seconds from the step until a process that runs once every so often next draws or makes `resource`. Infinity when none does. */
  private untilNextRun(
    resource: string,
    step: ModelStep,
    live: LiveCraft,
  ): number {
    let soonest = Number.POSITIVE_INFINITY;
    const recipes = this.recipesAt(step.biome);
    for (let i = 0; i < this.processes.length; i++) {
      const p = this.processes[i];
      const every = intervalOf(p);
      if (!every || !live.has(p.partId)) continue;
      const { inputs, outputs } = recipes[i];
      if (
        !inputs.some((x) => x.resource === resource) &&
        !outputs.some((x) => x.resource === resource)
      )
        continue;
      const since = step.t + this.startUt - (every.lastUt ?? this.startUt);
      soonest = Math.min(
        soonest,
        (this.runsBy(every, step.t) + 1) * every.seconds - since,
      );
    }
    return soonest;
  }

  /**
   * Weighs the craft against each control rule at the step: whether the
   * working units cover its mass, opening or closing the rule's band as that
   * changes, and marking where the craft first leaves the range of a unit
   * that is on it.
   */
  private judgeControl(live: LiveCraft, step: ModelStep): void {
    if (this.controlRules.length === 0) return;
    const mass = live.massLessClamps();
    for (const rule of this.controlRules) {
      const present = rule.units.filter((u) => live.has(u.partId));
      const inRange = (u: PredictionControlRule["units"][number]) =>
        !u.within ||
        (step.body === u.within.body && step.altitude <= u.within.altitude);
      if (
        rule.words.leavesRange &&
        !this.outOfRange.has(rule.id) &&
        present.some((u) => u.within && !inRange(u))
      ) {
        this.outOfRange.add(rule.id);
        this.events.push({
          t: step.t,
          kind: "condition",
          text: rule.words.leavesRange,
          condition: `${rule.id}.range`,
        });
      }
      const powered = rule.needs === undefined || live.amountOf(rule.needs) > 0;
      const working = powered ? present.filter(inRange) : [];
      const limit = Math.max(0, ...working.map((u) => u.massLimit ?? Infinity));
      const unlimited = rule.unlimitedBy?.some((id) => live.has(id)) ?? false;
      const found =
        unlimited || step.onPad || mass <= limit + 1e-9
          ? undefined
          : {
              state:
                powered && present.some((u) => u.allowsAxial)
                  ? ("axial-only" as const)
                  : ("locked" as const),
              cause:
                present.length === 0
                  ? ("no-units" as const)
                  : !powered
                    ? ("unpowered" as const)
                    : working.length === 0
                      ? ("out-of-range" as const)
                      : ("over-limit" as const),
            };
      const was = this.open.get(rule.id);
      if (was && was.state === found?.state && was.cause === found.cause)
        continue;
      if (was) {
        this.controlBands.push({ ...was, to: step.t });
        this.open.delete(rule.id);
      }
      if (found) {
        this.locking.add(rule.id);
        this.open.set(rule.id, {
          from: step.t,
          rule: rule.id,
          ...found,
          mass,
          limit,
        });
      } else this.locking.delete(rule.id);
    }
  }

  /** Ends the bands still open at `t`, where the flight ends. */
  closeBands(t: number): void {
    for (const band of this.open.values())
      this.controlBands.push({ ...band, to: Math.max(t, band.from) });
    this.open.clear();
  }

  /** True once a condition with a mark holds. */
  get marked(): boolean {
    return this.conditions.some((c) => c.mark && this.active.has(c.id));
  }

  /**
   * The step with the temperature of its surroundings filled in from the
   * models' environment, as a game's own planner works it out: landed on the
   * home body the craft's surroundings are at the survival temperature; landed
   * elsewhere on a body with air they are that air; otherwise a black body in
   * the star's light, the light the body reflects and the body's own heat,
   * mixed with the air's temperature by how far up the air the craft is while
   * it is inside it. Where the environment gives the craft's own shape, the
   * craft's temperature off the home body's ground is worked from that shape
   * instead, as the game's life support does in flight. A step with no star or
   * no figures for its body stays without one. The temperature is worked out
   * for each step as it is, with no smoothing.
   */
  private withTemperature(step: ModelStep, live: LiveCraft): ModelStep {
    const env = this.environment;
    if (!env || step.temperature !== undefined) return step;
    if (this.warmed?.from === step) return this.warmed.to;
    const to = this.temperatureFor(step, live, env);
    this.warmed = { from: step, to };
    return to;
  }

  private temperatureFor(
    step: ModelStep,
    live: LiveCraft,
    env: PredictionEnvironment,
  ): ModelStep {
    if (step.landed && step.body === env.homeBody)
      return { ...step, temperature: env.survivalTemperature };
    const body = env.bodies[step.body];
    if (!body) return step;
    if (step.landed && !env.craft && body.surfaceTemperature !== undefined)
      return { ...step, temperature: body.surfaceTemperature };
    const star = step.star;
    /* The heat a body gives off is worked out for planets and moons, so about the star the temperature stays not known. */
    if (
      !star ||
      star.circled ||
      step.up === undefined ||
      step.bodyRadius === undefined
    )
      return step;
    const shaped =
      env.craft &&
      this.shapedTemperature(step, env, this.shapeAt(step, live, env.craft));
    if (shaped !== undefined) return { ...step, temperature: shaped };
    const sun = star.shadowed
      ? 0
      : env.starFlux * (env.starFluxDistance / star.distance) ** 2;
    const reach = Math.min(
      (step.bodyRadius + body.atmosphereDepth) /
        (step.bodyRadius + step.altitude),
      1,
    );
    const lit = Math.max(0, dot(step.up, star.direction));
    const total =
      sun +
      sun * body.albedo * lit * reach * reach +
      body.bodyFlux * reach * reach +
      env.backgroundFlux;
    const blackBody = (total / env.stefanBoltzmann) ** 0.25;
    /* Inside the air the game mixes in the body's own air temperature by the share of the air's depth the craft has climbed. */
    const air = this.airTemperatureAt(step, body);
    const climbed =
      body.atmosphereDepth > 0 && air !== undefined
        ? clamp(step.altitude / body.atmosphereDepth, 0, 1)
        : 1;
    const temperature =
      air !== undefined && step.altitude < body.atmosphereDepth
        ? air * (1 - climbed) + blackBody * climbed
        : blackBody;
    return { ...step, temperature };
  }

  /**
   * The craft's own temperature at the step, as the game's life support works
   * it out in flight (`VesselData.EvaluateEnvironment`):
   * `Sim.TemperatureWithGeometry` over the star's light, thinned inside the air by `Sim.AtmosphereFactor`,
   * and the body's light and heat from the game's `GetAtmoThermalStats`,
   * thinned inside the air by `Sim.CalculateDensityThermalLerp`. `undefined`
   * where the craft's shape has no area, as the life support then falls back to its
   * surroundings' temperature, and where a figure it needs is not known.
   */
  private shapedTemperature(
    step: ModelStep,
    env: PredictionEnvironment,
    craft: CraftGeometry,
  ): number | undefined {
    const star = step.star;
    const body = env.bodies[step.body];
    const heat = this.bodyHeat;
    if (
      !star ||
      !body ||
      !heat ||
      step.up === undefined ||
      step.bodyRadius === undefined ||
      !(craft.surfaceArea > 0) ||
      !(craft.solarCrossSection >= 0) ||
      !(craft.bodyCrossSection >= 0)
    )
      return undefined;
    const stats = heat.at(step);
    if (!stats) return undefined;
    const inAir =
      body.atmosphereDepth > 0 && step.altitude < body.atmosphereDepth;
    let solar = star.shadowed
      ? 0
      : env.starFlux * (env.starFluxDistance / star.distance) ** 2;
    let { albedo, emissive } = stats;
    let background = heat.spaceTemperature;
    if (inAir) {
      const density = this.airDensity(step.body, body, Math.abs(step.altitude));
      const air = this.airTemperatureAt(step, body);
      const home = env.bodies[env.homeBody];
      /* CelestialBody.GetSolarPowerFactor reads the home body's sea-level density, or 1.225 where the home body has no air. */
      const homeDensity =
        home && home.atmosphereDepth > 0
          ? home.airDensity?.[0]
          : HOME_DENSITY_WITHOUT_AIR;
      if (
        density === undefined ||
        air === undefined ||
        homeDensity === undefined
      )
        return undefined;
      if (density > 0)
        solar *= solarAirFactor(
          dot(step.up, star.direction),
          density,
          (step.bodyRadius / body.atmosphereDepth) * -Math.log(1e-6),
          homeDensity,
        );
      const thinned = densityThermalLerp(density);
      albedo *= thinned;
      emissive *= thinned;
      background = air;
    }
    return temperatureWithGeometry(
      craft,
      { solar, albedo, body: emissive },
      background,
      env.stefanBoltzmann,
    );
  }

  private partsShaded(craft: readonly CraftPart[]): typeof this.shadedParts {
    const given = this.environment?.craft?.parts;
    if (!given || given.length === 0) return undefined;
    const placed: (ShadedPart & { partId: string })[] = [];
    for (const part of given) {
      const on = craft.find((p) => p.id === part.partId);
      if (!on) return undefined;
      placed.push({ ...part, at: on.position, turn: on.rotation });
    }
    return placed;
  }

  /** The absorbing area by direction of the parts `live` still has, or `undefined` where the parts were not given. */
  private areaOf(live: LiveCraft): ((direction: Vec3) => number) | undefined {
    const parts = this.shadedParts;
    if (!parts) return undefined;
    const held = this.shownArea;
    if (held?.live === live && held.shape === live.shapeVersion)
      return held.toward;
    const toward = areaByDirection(parts.filter((p) => live.has(p.partId)));
    this.shownArea = { live, shape: live.shapeVersion, toward };
    return toward;
  }

  /** The craft's shape as it is turned at the step: the areas its parts show the star and the body then, or the run-wide ones where the parts were not given. */
  private shapeAt(
    step: ModelStep,
    live: LiveCraft,
    craft: NonNullable<PredictionEnvironment["craft"]>,
  ): CraftGeometry {
    const shown = this.areaOf(live);
    if (!shown || !step.star || !step.up) return craft;
    const toCraft = conjugate(step.attitude);
    return {
      ...craft,
      solarCrossSection: shown(rotate(toCraft, step.star.direction)),
      bodyCrossSection: shown(rotate(toCraft, scale(step.up, -1))),
    };
  }

  /** The air's density at `altitude` about `name` from the environment's curve, `undefined` where the curve was not given. */
  private airDensity(
    name: string,
    body: PredictionBodyThermal,
    altitude: number,
  ): number | undefined {
    let curve = this.densityCurves.get(name);
    if (!curve && body.airAltitude && body.airDensity) {
      const densities = body.airDensity;
      if (densities.length !== body.airAltitude.length) return undefined;
      curve = body.airAltitude.map((x, i) => ({ x, y: densities[i] }));
      this.densityCurves.set(name, curve);
    }
    return curve ? interpolate(curve, altitude) : undefined;
  }

  /** The air's temperature at the step's height, from the environment's curve or else the flight model's. */
  private airTemperatureAt(
    step: ModelStep,
    body: PredictionBodyThermal,
  ): number | undefined {
    let curve = this.airCurves.get(step.body);
    if (!curve && body.airAltitude && body.airTemperature) {
      const temperatures = body.airTemperature;
      curve = body.airAltitude.map((x, i) => ({ x, y: temperatures[i] }));
      this.airCurves.set(step.body, curve);
    }
    return curve ? interpolate(curve, step.altitude) : step.airTemperature;
  }

  /**
   * Gives the run the light and heat of the body below a craft at a step, with
   * the temperature of empty space, which a craft of known shape is warmed by.
   */
  heatFrom(at: BodyHeatAt, spaceTemperature: number): void {
    this.bodyHeat = { at, spaceTemperature };
  }

  /** The multiple of a recipe's rate one factor allows: 0 or 1 for a condition, the kelvin outside the band for a temperature difference. */
  private factorShare(factor: PredictionFactor, step: ModelStep): number {
    if (factor.inContact !== undefined) {
      const contact = contactAt(factor, step);
      if (contact === undefined) return 0;
      if (contact !== factor.inContact) return 1;
    }
    if (factor.kind !== "temperature-difference")
      return this.holds(factor, step)
        ? (factor.valueWhere ?? 1)
        : (factor.valueElsewhere ?? 0);
    if (step.temperature === undefined) return 0;
    return Math.max(
      Math.abs(step.temperature - (factor.survival ?? 295)) -
        (factor.range ?? 5),
      0,
    );
  }

  private holds(factor: PredictionFactor, step: ModelStep): boolean {
    const state =
      factor.kind === "landed"
        ? step.landed
        : factor.kind === "zero-g"
          ? step.zeroG
          : step.breathable;
    return state !== (factor.invert ?? false);
  }

  /**
   * Whether the gate a rate or process names holds at the step: true, false,
   * or `undefined` where a fact it needs is not known. No gate holds.
   */
  private gateHolds(
    x: PredictionResourceRate | PredictionProcess,
    step: ModelStep,
    live: LiveCraft,
  ): boolean | undefined {
    if (x.gate === undefined) return true;
    const gate = this.gateOf.get(x);
    if (!gate) return undefined;
    /* A gate reads the step and which parts are aboard and nothing else, so its answer stands for as long as both do. */
    if (
      this.gatesAt.step !== step ||
      this.gatesAt.live !== live ||
      this.gatesAt.shape !== live.shapeVersion
    ) {
      this.gatesAt.step = step;
      this.gatesAt.live = live;
      this.gatesAt.shape = live.shapeVersion;
      this.gatesStamp += 1;
    }
    const seen = this.gatesHeld.get(gate);
    if (seen !== undefined && Math.floor(seen / 4) === this.gatesStamp) {
      const held = seen % 4;
      return held === 2 ? undefined : held === 1;
    }
    let unknown = false;
    let found: boolean | undefined;
    for (const term of gate.anyOf) {
      const holds = termHolds(term, step, live);
      if (holds === true) {
        found = true;
        break;
      }
      if (holds === undefined) unknown = true;
    }
    found ??= unknown ? undefined : false;
    this.gatesHeld.set(
      gate,
      this.gatesStamp * 4 + (found === undefined ? 2 : found ? 1 : 0),
    );
    return found;
  }

  /** Whether every device a process is gated by has a known state. */
  private switchesKnown(p: PredictionProcess): boolean {
    if (!this.devices.known(p.switch)) return false;
    if (p.alsoSwitches)
      for (const id of p.alsoSwitches)
        if (!this.devices.known(id)) return false;
    return true;
  }

  /** 1 while every device a process is gated by is on, else 0. One that stores what its device owes runs on while the device is stopped for want of room. */
  private switchesGate(p: PredictionProcess): number {
    const owed = this.devices.owedWhileHalted(p.switch);
    const storing = owed !== undefined && p.inputs[owed] !== undefined;
    let gate = storing ? 1 : this.devices.gate(p.switch);
    if (p.alsoSwitches)
      for (const id of p.alsoSwitches) gate = gate * this.devices.gate(id);
    return gate;
  }

  /** Units a second a rate runs at over the step: its rate times when it runs, no larger than its `upTo`, and nothing while its gate does not hold. */
  private units(
    rate: PredictionResourceRate,
    step: ModelStep,
    live: LiveCraft,
  ): number {
    if (rate.gate !== undefined && this.gateHolds(rate, step, live) !== true)
      return 0;
    const units = rate.perSecond * this.factor(rate, step, live);
    if (rate.upTo === undefined || Math.abs(units) <= rate.upTo) return units;
    return Math.sign(units) * rate.upTo;
  }

  private factor(
    rate: PredictionResourceRate,
    step: ModelStep,
    live: LiveCraft,
  ): number {
    const gate = this.devices.gate(rate.switch);
    if (gate === 0) return 0;
    const when = rate.when ?? { kind: "always" };
    switch (when.kind) {
      case "always":
        return 1;
      case "sunlit":
        return this.sunlit(rate, step, live);
      case "steering":
        return step.steering;
      case "engine-lit":
        return this.burning.has(when.partId) ? 1 : 0;
      case "below-altitude":
        return step.body === when.body && step.altitude < when.altitude ? 1 : 0;
      case "on-rails":
        return step.onRails ? 1 : 0;
      case "off-rails":
        return step.onRails ? 0 : 1;
      case "plan-step":
        return step.planKind === when.stepKind ? 1 : 0;
    }
  }

  /*
   * A panel's output against the star: the shape's own rule for how the face
   * meets the light, and how its output falls off with the star's distance, and
   * nothing while a closed fairing or cargo bay covers it or another part of
   * the craft stands between it and the star. With no star known a panel out in
   * the open is taken to face the light.
   *
   * The craft's attitude is the step's: the one the run flies while it is
   * flown, and past its end the one it ended in, held against the stars, since
   * a coast has nobody steering and no torque on the craft. The game turns a
   * coasting craft with its body below the height where it flies in the
   * body's turning frame, which the coast does not follow, so a low orbit's
   * shading drifts from the game's at the body's rate of turn.
   */
  private sunlit(
    rate: PredictionResourceRate,
    step: ModelStep,
    live: LiveCraft,
  ): number {
    const star = step.star;
    if (star?.shadowed || live.isCovered(rate.partId)) return 0;
    const panel: PredictionPanel | undefined = rate.panel;
    if (!panel) return star?.light ?? 1;
    if (!star) return 1;
    if (this.selfShaded(rate.partId, panel, step, star, live)) return 0;
    const distance = this.panelFlux
      ? (this.panelFlux.referenceDistance / star.distance) ** 2
      : panel.ratedDistance !== undefined
        ? (panel.ratedDistance / (star.distance - star.radius)) ** 2 *
          lightThroughAir(step, star)
        : panel.distanceCurve
          ? interpolate(panel.distanceCurve, star.distance)
          : 1;
    if (panel.tracking)
      return this.trackingShare(rate.partId, panel, step, star) * distance;
    if (panel.shape === "spherical") return 0.25 * distance;
    const toCraft = rotate(conjugate(step.attitude), star.direction);
    const face = rotate(
      this.rotations.get(rate.partId) ?? [0, 0, 0, 1],
      flipped(panel.normal as Vec3),
    );
    const cosine = dot(face, toCraft);
    return (
      (panel.shape === "cylindrical"
        ? (1 - Math.abs(cosine)) / Math.PI
        : clamp(cosine, 0, 1)) * distance
    );
  }

  /*
   * The share of its rating a tracking panel makes for the angle of its face
   * to the star. The game turns the panel about the one axis of its pivot
   * until its face is as near the star as that axis allows, and pays the
   * cosine of what is left, which is the sine of the angle between the axis
   * and the star: all of the rating with the axis square to the star, nothing
   * with the axis along it. The pivot is taken as settled; the game turns it
   * at a set speed and pays less while it catches up. A panel that names no
   * pivot gets all of its rating.
   */
  private trackingShare(
    partId: string,
    panel: PredictionPanel,
    step: ModelStep,
    star: StarSight,
  ): number {
    const pivot = panel.ray?.pivot;
    if (!pivot) return 1;
    const axis = rotate(
      this.rotations.get(partId) ?? [0, 0, 0, 1],
      flipped(pivot.axis as Vec3),
    );
    const length = Math.sqrt(dot(axis, axis));
    if (!(length > 1e-9)) return 1;
    const along =
      dot(axis, rotate(conjugate(step.attitude), star.direction)) / length;
    return Math.sqrt(Math.max(0, 1 - along * along));
  }

  /* Whether the craft's own parts hide the star from a panel that says where it looks from. A panel that does not, or a craft whose solids are not known, is not shaded. */
  private selfShaded(
    partId: string,
    panel: PredictionPanel,
    step: ModelStep,
    star: StarSight,
    live: LiveCraft,
  ): boolean {
    const ray = panel.ray;
    if (!ray || !this.solids.known) return false;
    const toStar = rotate(conjugate(step.attitude), star.direction);
    const turn = this.rotations.get(partId) ?? [0, 0, 0, 1];
    const pivot = ray.pivot
      ? { origin: ray.pivot.origin as Vec3, axis: ray.pivot.axis as Vec3 }
      : undefined;
    let turned = 0;
    if (panel.tracking && pivot) {
      /* A tracking panel turns about its pivot until its face is as near the star as the one axis allows, and the point it looks from rides round with it. */
      const axis = normalize(rotate(turn, flipped(pivot.axis)));
      const face = rotate(turn, flipped(panel.normal as Vec3));
      const across = (v: Vec3): Vec3 => sub(v, scale(axis, dot(v, axis)));
      const from = across(face);
      const to = across(toStar);
      if (dot(from, from) > 1e-12 && dot(to, to) > 1e-12)
        /* The game's axes mirror the craft's, so a turn seen in the craft's frame runs the other way about the pivot as the game has it. */
        turned = 0 - Math.atan2(dot(cross(from, to), axis), dot(from, to));
    }
    return this.solids.shaded(
      partId,
      { origin: ray.origin as Vec3, offset: ray.offset, pivot },
      toStar,
      turned,
      /* A fairing's solids are its shell, which leaves with its panels. */
      (id) => live.has(id) && !live.panelsThrown(id),
    );
  }

  /**
   * Seconds until something would change the rates the models run at, at the
   * resources' present rates, for a coast not to step over it: a condition
   * beginning, a store that a net rate empties or fills (a process whose input
   * empties or whose output fills stops there, so every rate after it
   * changes), a device that stops itself, or the delay of a consequence
   * running out. Infinity when nothing would change.
   */
  untilNextCondition(live: LiveCraft, stepIn: ModelStep): number {
    const step = this.withTemperature(stepIn, live);
    let soonest = Number.POSITIVE_INFINITY;
    const made = this.ratesMade;
    const drawn = this.ratesDrawn;
    made.clear();
    drawn.clear();
    const inRuns = this.ratesInRuns;
    inRuns.clear();
    this.unitsARun.clear();
    for (const r of this.rates) {
      if (!live.has(r.partId)) continue;
      const units = this.units(r, step, live);
      const into = units > 0 ? made : drawn;
      into.set(r.resource, (into.get(r.resource) ?? 0) + Math.abs(units));
    }
    this.executeProcesses(live, step, 1, made, drawn);
    const net = (resource: string) =>
      (made.get(resource) ?? 0) - (drawn.get(resource) ?? 0);
    /*
     * A resource moves at its average rate toward a level in `toGo` seconds.
     * The part of that rate that comes in runs moves it only at a run, so
     * before the next run it gets there no sooner than the rest of the rate
     * takes it, and otherwise at that run. A later run can get it there before
     * the average does, by no more than the time the average takes to move
     * what one run moves, so the last stretch is gone through run by run.
     */
    const paced = (resource: string, toGo: number, rate: number): number => {
      const runs = inRuns.get(resource) ?? 0;
      if (toGo <= 0 || runs === 0 || runs > 0 !== rate > 0) return toGo;
      const next = this.untilNextRun(resource, step, live);
      if (toGo >= next)
        return Math.max(
          next,
          toGo - (this.unitsARun.get(resource) ?? 0) / Math.abs(rate),
        );
      const steady = rate - runs;
      return steady > 0 === rate > 0 && Math.abs(steady) > STORE_EDGE
        ? Math.min(next, (toGo * rate) / steady)
        : next;
    };
    for (const c of this.conditions) {
      const began = this.since.get(c.id);
      if (
        !builds(c) &&
        c.followedBy &&
        began !== undefined &&
        !this.consequent.has(c.id)
      ) {
        const left = began + c.followedBy.afterSeconds - step.t;
        if (left > 0) soonest = Math.min(soonest, left);
      }
      if (this.active.has(c.id) || this.unknownSince.has(c.resource)) continue;
      const toGo = untilLevel(c, live.amountOf(c.resource), net(c.resource));
      if (toGo !== undefined)
        soonest = Math.min(soonest, paced(c.resource, toGo, net(c.resource)));
    }
    for (const resource of this.tracked) {
      if (this.unknownSince.has(resource)) continue;
      const rate = net(resource);
      const amount = live.amountOf(resource);
      if (rate < -STORE_EDGE && amount > 0)
        soonest = Math.min(soonest, paced(resource, amount / -rate, rate));
      const room = live.capacityOf(resource) - amount;
      if (rate > STORE_EDGE && Number.isFinite(room) && room > 0)
        soonest = Math.min(soonest, paced(resource, room / rate, rate));
    }
    for (const { id, rule } of this.devices.selfStopping()) {
      const on = this.devices.state(id);
      if (on === undefined || (!on && !this.devices.stoppedItself(id)))
        continue;
      const rate = net(rule.resource);
      const amount = live.amountOf(rule.resource);
      const toGo = on
        ? rate < 0
          ? (amount - rule.stopsAtOrBelow) / -rate
          : undefined
        : rate > 0
          ? (rule.restartsAtShare * live.capacityOf(rule.resource) - amount) /
            rate
          : undefined;
      if (toGo !== undefined) soonest = Math.min(soonest, Math.max(toGo, 0));
    }
    for (const { id, resource, owed } of this.devices.selfHalting()) {
      const on = this.devices.state(id);
      const rate = net(resource);
      const room = live.capacityOf(resource) - live.amountOf(resource);
      if (on === true && rate > 0 && Number.isFinite(room))
        soonest = Math.min(soonest, Math.max(room / rate, 0));
      /* One stopped for room starts again as soon as any is made, unless it owes: then the store of what it owes emptying is what starts it. */
      if (owed === undefined && this.devices.haltedItself(id) && rate < 0)
        soonest = 0;
    }
    return soonest;
  }

  /**
   * True once a consequence the models mark as a failure has arrived, which
   * ends a coast: nothing after it is a flight the plan means. A consequence
   * with no tone is a failure, as the planning marks read it.
   */
  get failed(): boolean {
    return (
      this.arrival.size === 0 &&
      this.events.some((e) => e.consequence && (e.tone ?? "no-go") === "no-go")
    );
  }

  /**
   * True when every condition that has a mark is holding and none that holds
   * is waiting for its consequence: nothing more the models mark can begin.
   */
  get quiet(): boolean {
    return (
      this.conditions.some((c) => c.mark) &&
      this.conditions.every(
        (c) =>
          (!c.mark || this.active.has(c.id)) &&
          (!c.followedBy ||
            !this.active.has(c.id) ||
            this.consequent.has(c.id)),
      )
    );
  }

  /**
   * True when a rate depends on where the craft is in the sun, so it changes
   * as the body turns even for a craft that does not move.
   */
  get varyingOnTheGround(): boolean {
    return this.rates.some((r) => r.when?.kind === "sunlit");
  }

  /**
   * True when a rate follows the light the craft is in, or a process follows
   * its temperature, which the light sets: these change as the craft turns on
   * its orbit or the body turns under it, so a coast through them needs the
   * star at each step.
   */
  get followsLight(): boolean {
    return (
      this.rates.some((r) => r.when?.kind === "sunlit") ||
      this.processes.some((p) =>
        (p.factors ?? []).some((f) => f.kind === "temperature-difference"),
      )
    );
  }

  /**
   * The resources whose rates follow the light or the place the craft is in:
   * what a sunlit rate changes, what a process under a temperature factor
   * draws and makes, and, where the rates differ between places, what a gated
   * rate or process changes. Nothing else follows the place, directly or
   * through the stores those draw from, once those are not known. A key that
   * names the biome stands for every store held under it. A rate or process
   * whose gate cannot hold `where` the craft goes on, on another body or
   * landed while the craft is not, changes nothing and is left out.
   */
  followingPlace(
    differs: boolean,
    where: { body: string; landed: boolean },
  ): string[] {
    const named = new Set<string>();
    const couldHold = (x: object) => {
      const gate = this.gateOf.get(x);
      return (
        !gate ||
        gate.anyOf.some(
          (term) =>
            (term.bodyIn === undefined || term.bodyIn.includes(where.body)) &&
            !(term.bodyNotIn ?? []).includes(where.body) &&
            (term.landed === undefined || term.landed === where.landed),
        )
      );
    };
    for (const r of this.rates)
      if (
        (r.when?.kind === "sunlit" || (differs && r.gate !== undefined)) &&
        couldHold(r)
      )
        named.add(r.resource);
    for (const p of this.processes) {
      const follows =
        (p.factors ?? []).some((f) => f.kind === "temperature-difference") ||
        (differs && p.gate !== undefined);
      if (!follows || !couldHold(p)) continue;
      for (const k of [...Object.keys(p.inputs), ...Object.keys(p.outputs)])
        for (const r of this.storesFor(k, undefined)) named.add(r);
    }
    return [...named];
  }

  /** Says from `t` that the amounts of these resources are not known, as a device with no known state does. */
  forget(resources: readonly string[], t: number): void {
    for (const r of resources) this.loseTrack(r, t);
  }

  /**
   * True when the rates the models run at, with every process at the share its
   * stores allow, are not the same at every one of the given steps: a gate on
   * the craft's situation or altitude that holds at one and not another.
   */
  differsAcross(live: LiveCraft, steps: readonly ModelStep[]): boolean {
    const nets = (stepIn: ModelStep) => {
      const step = this.withTemperature(stepIn, live);
      const made = this.ratesMade;
      const drawn = this.ratesDrawn;
      made.clear();
      drawn.clear();
      for (const r of this.rates) {
        if (!live.has(r.partId)) continue;
        const units = this.units(r, step, live);
        const into = units > 0 ? made : drawn;
        into.set(r.resource, (into.get(r.resource) ?? 0) + Math.abs(units));
      }
      this.executeProcesses(live, step, 1, made, drawn);
      return JSON.stringify([
        [...made].sort(([x], [y]) => x.localeCompare(y)),
        [...drawn].sort(([x], [y]) => x.localeCompare(y)),
      ]);
    };
    const first = steps[0] ? nets(steps[0]) : undefined;
    return steps.some((s) => nets(s) !== first);
  }
}

/** The store the run holds the level of a building consequence in, as a share from 0 to 1 of the arrival, where the consequence of the condition `conditionId` names no store of its own. */
export const levelStoreOf = (conditionId: string): string =>
  `level:${conditionId}`;

/** True for a consequence that builds with its factors or survives a break in its condition, rather than arriving a fixed time after the condition began. */
function builds(c: PredictionCondition): boolean {
  return (
    c.followedBy?.scaledBy !== undefined ||
    c.followedBy?.recoversPerSecond !== undefined ||
    c.followedBy?.recoversPerStep !== undefined ||
    c.followedBy?.startsAt !== undefined ||
    c.followedBy?.marks !== undefined
  );
}

/** Seconds until a resource moving at `rate` a second reaches the level a condition begins at, or `undefined` if it is moving away. */
function untilLevel(
  c: PredictionCondition,
  amount: number,
  rate: number,
): number | undefined {
  if (c.atOrAbove !== undefined)
    return rate > 0 ? (c.atOrAbove - amount) / rate : undefined;
  return rate < 0 ? (amount - c.atOrBelow) / -rate : undefined;
}

/** How often a process runs, for one that runs once every so often. A process with no interval, or one that is not a length of time, runs all the time. */
function intervalOf(p: PredictionProcess): PredictionInterval | undefined {
  return p.every !== undefined && p.every.seconds > 0 ? p.every : undefined;
}

/** What a process draws and makes at a step, with the biome put in the keys that name it. */
interface Recipe {
  inputs: { resource: string; rate: number; perLink: boolean }[];
  outputs: { resource: string; rate: number; dumped: boolean }[];
  /** False where a key names a biome the step does not know. */
  named: boolean;
}

/** Whether one situation of a gate holds at the step: false once any fact fails, else `undefined` while any fact is not known. */
/** What a process key holds in place of the biome of the step. */
const BIOME_KEY = "{biome}";

/** Whether every key of a process can be named at a step with this biome. */
function resolvable(p: PredictionProcess, biome: string | undefined): boolean {
  return biome !== undefined || !namesBiome(p);
}

/* Whether a process names a store by its biome, worked out once for each process: it is asked of every process at every tick. */
const biomeNamed = new WeakMap<PredictionProcess, boolean>();
function namesBiome(p: PredictionProcess): boolean {
  let named = biomeNamed.get(p);
  if (named === undefined) {
    named = [...Object.keys(p.inputs), ...Object.keys(p.outputs)].some((k) =>
      k.includes(BIOME_KEY),
    );
    biomeNamed.set(p, named);
  }
  return named;
}

/** Whether the route home carries data at the step, as a factor that follows it takes it: as it is where the link's rate is known, as the factor says where it is not, and `undefined` where the factor does not say. */
function contactAt(
  factor: PredictionFactor,
  step: ModelStep,
): boolean | undefined {
  if (typeof step.linkRate === "number") return step.linkRate > 0;
  if (factor.whileContactNotKnown === undefined) return undefined;
  return factor.whileContactNotKnown === "in-contact";
}

/** Whether a factor follows the route home and the route is not known at the step. */
function contactUnknown(factor: PredictionFactor, step: ModelStep): boolean {
  return (
    factor.inContact !== undefined && contactAt(factor, step) === undefined
  );
}

/** Whether what a process draws and makes depends on the route home: it runs only in contact, or draws an input at the link's rate. */
function followsLink(p: PredictionProcess): boolean {
  return p.inContact === true || (p.perLinkRate ?? []).length > 0;
}

/** Whether a process draws none of an input at the step whatever the input holds: one it draws at the link's rate, while that rate is not known and the process says what it does then. */
function ignoresInput(
  p: PredictionProcess,
  key: string,
  step: ModelStep,
): boolean {
  return (
    p.whileRateNotKnown !== undefined &&
    typeof step.linkRate !== "number" &&
    (p.perLinkRate ?? []).includes(key)
  );
}

/** The share of its rate the route home lets a process run at: all of it unless it follows the link and there is no contact, or the rate is not known and the process says it is stopped then. */
function linkShare(p: PredictionProcess, step: ModelStep): number {
  if (!followsLink(p)) return 1;
  if (typeof step.linkRate !== "number")
    return p.whileRateNotKnown === "full" ? 1 : 0;
  return p.inContact === true && !(step.linkRate > 0) ? 0 : 1;
}

/** A process's rates by resource, with the biome put in the keys that name it. */
function resolved(
  rates: Readonly<Record<string, number>>,
  biome: string | undefined,
): [string, number][] {
  return Object.entries(rates).map(([key, rate]) => [
    biome === undefined ? key : key.replace(BIOME_KEY, biome),
    rate,
  ]);
}

function termHolds(
  term: PredictionGateTerm,
  step: ModelStep,
  live: LiveCraft,
): boolean | undefined {
  let unknown = false;
  const check = (holds: boolean | undefined) => {
    if (holds === undefined) unknown = true;
    return holds === false;
  };
  const within = (
    value: number | undefined,
    min: number | undefined,
    max: number | undefined,
  ) =>
    min === undefined && max === undefined
      ? true
      : value === undefined
        ? undefined
        : (min === undefined || value >= min) &&
          (max === undefined || value <= max);
  const depth = step.atmosphereDepth;
  const share =
    depth === undefined ? undefined : depth > 0 ? step.altitude / depth : NaN;
  const rate = Math.hypot(step.rate[0], step.rate[1], step.rate[2]);
  if (
    (term.bodyIn !== undefined && !term.bodyIn.includes(step.body)) ||
    term.bodyNotIn?.includes(step.body) ||
    check(within(step.altitude, term.altitudeMin, term.altitudeMax)) ||
    check(
      term.atmosphereShareMin === undefined &&
        term.atmosphereShareMax === undefined
        ? true
        : share === undefined
          ? undefined
          : Number.isFinite(share) &&
            within(share, term.atmosphereShareMin, term.atmosphereShareMax) ===
              true,
    ) ||
    (term.landed !== undefined && term.landed !== step.landed) ||
    check(
      term.inAtmosphere === undefined
        ? true
        : depth === undefined
          ? undefined
          : term.inAtmosphere === (depth > 0 && step.altitude < depth),
    ) ||
    check(
      term.sunlit === undefined
        ? true
        : step.star === undefined
          ? undefined
          : term.sunlit === !step.star.shadowed,
    ) ||
    check(within(step.temperature, term.temperatureMin, term.temperatureMax)) ||
    check(within(rate, undefined, term.angularVelocityMax)) ||
    check(within(step.airSpeed, term.airSpeedMin, term.airSpeedMax)) ||
    check(
      within(step.verticalSpeed, term.verticalSpeedMin, term.verticalSpeedMax),
    ) ||
    check(
      within(
        step.dynamicPressure,
        term.dynamicPressureMin,
        term.dynamicPressureMax,
      ),
    ) ||
    check(
      within(
        step.staticPressure,
        term.staticPressureMin,
        term.staticPressureMax,
      ),
    ) ||
    check(within(step.density, term.densityMin, term.densityMax)) ||
    check(
      within(step.orbit?.inclination, term.inclinationMin, term.inclinationMax),
    ) ||
    check(
      within(
        step.orbit?.eccentricity,
        term.eccentricityMin,
        term.eccentricityMax,
      ),
    ) ||
    check(
      within(
        step.orbit?.argumentOfPeriapsis,
        term.argumentOfPeriapsisMin,
        term.argumentOfPeriapsisMax,
      ),
    ) ||
    check(
      within(step.star?.distance, term.starDistanceMin, term.starDistanceMax),
    ) ||
    (term.partsAboard !== undefined &&
      !term.partsAboard.every((id) => live.has(id))) ||
    check(within(step.latitude, undefined, term.latitudeAtOrBelow)) ||
    check(
      term.latitudeAbove === undefined
        ? true
        : step.latitude === undefined
          ? undefined
          : step.latitude > term.latitudeAbove,
    ) ||
    check(
      term.latitudeMultipleOf === undefined
        ? true
        : step.latitude === undefined
          ? undefined
          : step.latitude % term.latitudeMultipleOf === 0,
    ) ||
    check(
      term.latitudeNotMultipleOf === undefined
        ? true
        : step.latitude === undefined
          ? undefined
          : step.latitude % term.latitudeNotMultipleOf !== 0,
    )
  )
    return false;
  return unknown ? undefined : true;
}
