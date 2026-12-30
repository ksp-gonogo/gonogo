import type { PilotPart } from "@ksp-gonogo/sitrep-sdk";
import { STANDARD_GRAVITY } from "@ksp-gonogo/sitrep-sdk/maths";
import { canopyOwnShare } from "./aero/stock";
import { AreaCanopy } from "./areaCanopy";
import { type Curve, evaluate, makeCurve } from "./curve";
import { HEATING } from "./heating";
import { add, type Mat3, rotate, scale, type Vec3 } from "./math";
import { type AeroPartState, isShielded } from "./providers";
import type {
  CraftPart,
  ParachuteMark,
  PartEngine,
  PartParachute,
  PredictedModules,
  PredictedStageDv,
  PredictionCraft,
  StageMark,
  StatedChute,
} from "./types";
import { PHYSICS_STEP_SECONDS } from "./ullage";

/** The air at a jet engine's intake: density in kg/m³ and Mach number. */
export interface IntakeAir {
  density: number;
  mach: number;
}

/** Density of sea-level air at Kerbin, in kg/m³, against which a jet's flow curve is read. */
const SEA_LEVEL_DENSITY = 1.225;
/** The speed in m/s an armed canopy is held shut above where the game's own figures for it are not known. */
const SAFE_SPEED = 250;

/** How far past a tank emptying a slice of a counted burn runs, in seconds, so rounding leaves no trace of a propellant to burn alone. */
const PAST_EMPTY = 1e-4;

/** How near the throttle, as a share of full, the game takes a spooling engine to have reached it. */
const SPOOLED = 1e-4;

/** How near the part-open cube, as a share of the way to fully open, a canopy's own is taken to be at it. */
const CUBE_ROUNDING = 1e-3;

/** How many slices of a counted burn are held to two seconds, after which each burns its share of the mass, so a burn of many hours still ends within its own stage. */
const SHORT_SLICES = 5_000;

/** The air a canopy would open into. */
export interface CanopyAir {
  /** The craft's speed through the air, in m/s. */
  speed: number;
  mach: number;
  /** In kg/m³. */
  density: number;
  /** The larger of the air's temperature and the temperature the craft's speed heats it to, in kelvin, as the game works it out. Absent where the body's heating figures are not known. */
  externalTemperature?: number;
  /** False while the craft climbs, which holds shut a canopy that drags by its own area. Absent reads as falling. */
  descending?: boolean;
}

const STILL_AIR: CanopyAir = { speed: 0, mach: 0, density: 0 };

/**
 * Whether the game lets an armed canopy open in this air: its safe-deploy
 * check, which holds the canopy shut until the air ahead of the craft is cool
 * enough for it. A canopy the player lets open when the game calls it risky
 * is held to the safe rule too, since the canopy's own temperature, which
 * that state is worked from, is not flown.
 */
function safeToOpen(
  rule: PartParachute["safeDeploy"],
  air: CanopyAir,
): boolean {
  if (!rule || air.externalTemperature === undefined)
    return air.speed <= SAFE_SPEED;
  if (rule.automatic >= 2) return true;
  const blend = (to: number, share: number) =>
    1 + (to - 1) * Math.min(1, Math.max(0, share));
  const { fullToCrossSectionLerpStart: start, fullToCrossSectionLerpEnd: end } =
    HEATING;
  const byMach = blend(
    (rule.machBase + air.mach) ** rule.machPower,
    (air.mach * rule.machScalar - start) / (end - start),
  );
  const heated = air.externalTemperature * blend(byMach, air.density);
  return heated <= rule.maxTemperature * rule.safeShare;
}

/** The propellant a jet draws from its intakes, which the craft never runs out of. */
const INTAKE_AIR = "IntakeAir";

export type ChuteState = "stowed" | "armed" | "semi-deployed" | "deployed";

/** An engine part in one of its modes: the part as that mode has it, and the mode's own curves. */
interface EngineMode {
  /** The part, with `engine` the mode it is in. */
  part: CraftPart;
  isp: Curve | undefined;
  /** The engine's specific impulse in vacuum, or 0 for a part with no engine. */
  ispVac: number;
  /** A jet's fuel flow against air density, and against Mach number. */
  atm: Curve | undefined;
  vel: Curve | undefined;
}

function modeOf(part: CraftPart): EngineMode {
  const { engine } = part;
  const isp = engine ? makeCurve(engine.isp) : undefined;
  return {
    part,
    isp,
    ispVac: isp ? evaluate(isp, 0) : 0,
    atm: engine?.atmCurve ? makeCurve(engine.atmCurve) : undefined,
    vel: engine?.velCurve ? makeCurve(engine.velCurve) : undefined,
  };
}

/** What the air's density and the craft's speed make of the engine's full fuel flow, as a multiple of it. */
const flowIn = ({ atm, vel }: EngineMode, air: IntakeAir | undefined) =>
  air
    ? (atm ? evaluate(atm, air.density / SEA_LEVEL_DENSITY) : 1) *
      (vel ? evaluate(vel, air.mach) : 1)
    : 1;

/** True for an engine that burns the air it takes in. */
export const breathesAir = (engine: PartEngine | undefined): boolean =>
  !!engine?.propellants.some((p) => p.name === INTAKE_AIR);

const breathes = ({ part }: EngineMode) => breathesAir(part.engine);

/** What a count of the Δv found still to burn. */
interface BurnsAhead {
  stages: StageBurn[];
  /** The engines it counted as breathing air, by part id. */
  breathing: ReadonlySet<string>;
}

interface LivePart extends EngineMode {
  /** The mode the engine is not in, for one that changes mode by itself. */
  other: EngineMode | undefined;
  attached: boolean;
  lit: boolean;
  /** True once the part's stage has thrown its fairing panels off. */
  jettisoned: boolean;
  /** True once the part's engine shroud has come off. */
  bare: boolean;
  /** The part's mass with no resources in it, less any fairing panels thrown off, in tonnes. */
  dryMass: number;
  amounts: number[];
  chute: ChuteState;
  /** True for a parachute a craft taken up in flight had armed already, until it is first asked whether it is open. */
  armedBefore: boolean;
  /** When the canopy began to open to the state it is in, in seconds into the run. */
  chuteSince: number;
  /** How far the canopy's drag has got from the state before to the one it is in, 0 to 1. */
  canopyOpen: number;
  /** When the part's parachute opens: the part's own, or the one the aero model names for it. Absent for a part with no parachute. */
  spec?: { minPressure: number; deployAltitude: number };
  /** The part's canopies that drag by their own area. */
  canopies: readonly AreaCanopy[];
  /** The stage this part leaves the craft at, or -1. */
  dropStage: number;
  /** Where the part's mass sits and how it is turned, which never change. */
  body: Readonly<PartBody>;
  /** The fraction of full throttle a spooling engine is at, from 0 to 1. */
  response: number;
  /** The parts this one can draw propellant from, itself included: what the game's request graph reaches from it. */
  pool: LivePart[];
}

/** The nine entries of a 3 by 3 matrix, row by row, while it is summed. */
type Tensor = [
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
];

/** What a part's share of the craft's inertia is worked out from, in the craft's frame. */
interface PartBody {
  centre: Vec3;
  /** The part's own inertia about its centre of mass for each tonne it weighs, as the game gives it or as a uniform box of its bounding size. */
  own: Readonly<Tensor>;
  /** The tonnes a lighter part turns as though it weighed: 1 for a part whose inertia the game gives, as the game has it, and 0 for a box. */
  leastMass: number;
}

function bodyOf(part: CraftPart): Readonly<PartBody> {
  const [sx, sy, sz] = part.size;
  const [xx, yy, zz, xy, xz, yz] = part.inertia ?? [
    (sy * sy + sz * sz) / 12,
    (sx * sx + sz * sz) / 12,
    (sx * sx + sy * sy) / 12,
    0,
    0,
    0,
  ];
  const about = [
    [xx, xy, xz],
    [xy, yy, yz],
    [xz, yz, zz],
  ];
  const axes: Vec3[] = [
    rotate(part.rotation, [1, 0, 0]),
    rotate(part.rotation, [0, 1, 0]),
    rotate(part.rotation, [0, 0, 1]),
  ];
  const own: Tensor = [0, 0, 0, 0, 0, 0, 0, 0, 0];
  for (let r = 0; r < 3; r++)
    for (let c = 0; c < 3; c++)
      for (let i = 0; i < 3; i++)
        for (let j = 0; j < 3; j++)
          own[r * 3 + c] += about[i][j] * axes[i][r] * axes[j][c];
  return Object.freeze<PartBody>({
    centre: part.centreOfMassOffset
      ? add(part.position, rotate(part.rotation, part.centreOfMassOffset))
      : part.position,
    own,
    leastMass: part.inertia ? 1 : 0,
  });
}

/** One lit engine's burn over a step. Thrust in kN, mass flow in t/s. */
export interface EngineBurn {
  part: CraftPart;
  thrust: number;
  massFlow: number;
}

/** The craft's mass, centre of mass and inertia about it, in the craft's frame. */
export interface MassProperties {
  mass: number;
  dryMass: number;
  centreOfMass: Vec3;
  inertia: Mat3;
  /** The share of `inertia` that is each part's own, about its own centre of mass, without where the parts sit. */
  partInertia: Mat3;
  partMass: number[];
}

const partMass = (l: LivePart) => {
  const { resources } = l.part;
  let held = 0;
  for (let i = 0; i < resources.length; i++)
    held += l.amounts[i] * resources[i].density;
  return l.dryMass + held;
};

const wetMassOf = (l: LivePart) => {
  let held = 0;
  for (const r of l.part.resources) held += r.maxAmount * r.density;
  return l.dryMass + held;
};

/** One tank: the part it is in, and where it is in the part's list. */
interface Tank {
  l: LivePart;
  i: number;
}

/** A stretch of a stage's burn at full throttle with the same engines alight, in slices each as the logarithm of the mass before it over the mass after. */
interface BurnStretch {
  burns: { massFlow: number; isp: Curve }[];
  flow: number;
  ratios: number[];
}

/** One stage's burn, with everything in it that the air does not change. */
interface StageBurn {
  row: Omit<PredictedStageDv, "dvActual" | "thrustActual" | "resources">;
  stretches: BurnStretch[];
  /** What each part held as the burn started, or nothing for a part gone by then. */
  held: number[][];
}

const thrustOf = (burns: BurnStretch["burns"], pressureAtm: number): number =>
  burns.reduce(
    (sum, { massFlow, isp }) =>
      sum + massFlow * evaluate(isp, pressureAtm) * STANDARD_GRAVITY,
    0,
  );

const NO_TANKS: Tank[] = [];
const NONE: ReadonlySet<string> = new Set();

/*
 * The tanks of each resource in a pool, in the pool's own order, and the tanks
 * a craft's lit engines draw on. Both are read many times a step and change
 * only when a part leaves or lights. They are kept outside the craft so that a
 * copy of it works out its own, and never reads its original's.
 */
const pooledTanks = new WeakMap<LivePart[], Map<string, Tank[]>>();
const litTanks = new WeakMap<LiveCraft, Tank[]>();

function tanksOf(pool: LivePart[], resource: string): Tank[] {
  let byName = pooledTanks.get(pool);
  if (!byName) {
    byName = new Map();
    pooledTanks.set(pool, byName);
  }
  let tanks = byName.get(resource);
  if (!tanks) {
    tanks = [];
    for (const l of pool) {
      const i = l.part.resources.findIndex((r) => r.name === resource);
      if (i >= 0) tanks.push({ l, i });
    }
    byName.set(resource, tanks);
  }
  return tanks;
}

/** The highest stage below `above` with any of a propellant in its tanks, and how much they hold between them. No stage once every tank is empty. */
function highestHolding(
  tanks: readonly Tank[],
  above = Number.POSITIVE_INFINITY,
): { stage: number | undefined; have: number } {
  let stage: number | undefined;
  let have = 0;
  for (const { l, i } of tanks) {
    const at = l.part.stage;
    if (at >= above || !(l.amounts[i] > 0)) continue;
    if (stage !== undefined && at < stage) continue;
    if (at !== stage) {
      stage = at;
      have = 0;
    }
    have += l.amounts[i];
  }
  return { stage, have };
}

const carriesChute = (l: LivePart): boolean =>
  !!l.spec || l.canopies.length > 0;

/**
 * Takes up a parachute the game reports open. The part's own drag cube is the
 * one it has now, so where that reaches past the part-open cube the canopy is
 * that far into opening fully and carries on from there. One no further than
 * part open starts to open fully when it reaches the height for it. With no
 * cube to tell by, a canopy the air and the height allow is taken as open.
 */
function takeOpen(l: LivePart): void {
  const own = canopyOwnShare(l.part);
  l.chute = "semi-deployed";
  l.armedBefore = own === undefined;
  if (own === undefined) return;
  const opening = l.part.parachute?.opening;
  if (own <= CUBE_ROUNDING) {
    l.chuteSince = -(opening?.semiSeconds ?? 0);
    return;
  }
  l.chute = "deployed";
  if (!opening) return;
  l.canopyOpen = own;
  l.chuteSince = -opening.fullSeconds * own ** (1 / opening.curve);
}

/** How far a part's armed canopies are open between them: stowed once every one has been cut away. */
function furthestOpen(canopies: readonly AreaCanopy[]): ChuteState {
  const states = canopies.map((c) => c.state);
  if (states.includes("deployed")) return "deployed";
  if (states.includes("semi-deployed")) return "semi-deployed";
  return canopies.some((c) => c.packed) ? "armed" : "stowed";
}

/** True for a stowed parachute that arming would do something to: one whose canopies were all cut away has nothing left to open. */
const canArm = (l: LivePart): boolean =>
  l.chute === "stowed" && (!!l.spec || l.canopies.some((c) => c.packed));

/** The mode in which the engine breathes air, or undefined for one that never does. */
const jetOf = (l: LivePart): EngineMode | undefined =>
  breathes(l) ? l : l.other && breathes(l.other) ? l.other : undefined;

/** The craft as it changes through a run: what is still attached, lit and stocked. */
export class LiveCraft {
  private readonly parts: LivePart[];
  private readonly density: Map<string, number>;
  /** True for a craft that starts with a part inside a fairing or cargo bay. */
  private readonly anyShielded: boolean;
  /** The next stage to fire is this minus one, as in the game's staging list. */
  stage: number;
  /** Counts every change to what the air meets: a part leaving, a fairing or a parachute opening. */
  shapeVersion = 0;
  /** Counts every change of an engine from one of its modes to the other. */
  modeVersion = 0;
  /** Counts every change to the amount of a resource a part holds, one without mass included. */
  amountsVersion = 0;
  /** Engines kept from burning, by part id, whatever the throttle: ones that did not light. */
  held: ReadonlySet<string> = new Set();
  /** Engines that are not burning and have no ignitions left, by part id, which the Δv still to burn leaves out. */
  outOfIgnitions: ReadonlySet<string> = NONE;
  /** The engines that breathe air and would stay lit in the air the craft is in, by part id, as one key. */
  fed = "";
  /** The air the craft is in, or undefined until it is told. */
  private air: IntakeAir | undefined;
  /** Whether the craft has an engine that breathes air in either of its modes. */
  readonly hasJets: boolean;
  /* The engines a count of the Δv has standing idle, which give no thrust and burn nothing. Empty on a craft in flight. */
  private idle: ReadonlySet<string> = NONE;
  /* The engines a count of the Δv leaves out. Empty on a craft in flight, where the ignition rule itself keeps an engine dark. */
  private leftOut: ReadonlySet<string> = NONE;

  /* The mass properties as last worked out, until a part leaves or the amount of a resource with mass changes. */
  private massKept: MassProperties | undefined;

  /* The burns of the stages still to come as last worked out, with what they were worked out from. */
  private burnsKept: ({ key: string } & BurnsAhead) | undefined;

  /* The engines' and parachutes' states as last answered, with what they came to. */
  private modulesKept: { key: string; modules: PredictedModules } | undefined;

  /* Stores the models declare that no part carries, by resource. */
  private readonly stores = new Map<
    string,
    { capacity: number; amount: number }
  >();

  /* Every part that has a tank of each resource, attached or not, in the craft's own order, with where the tank is in the part's list. Worked out on first use, since a part's tanks never change. */
  private holders: Map<string, Tank[]> | undefined;
  /* The parts by id, in the craft's own order. */
  private byId: Map<string, LivePart[]> | undefined;

  private holdersOf(resource: string): Tank[] {
    if (!this.holders) {
      this.holders = new Map();
      for (const l of this.parts) {
        const seen = new Set<string>();
        l.part.resources.forEach((r, i) => {
          /* Only the first tank of a name in a part is read, as a search of the part's list finds it. */
          if (seen.has(r.name)) return;
          seen.add(r.name);
          const list = this.holders?.get(r.name) ?? [];
          list.push({ l, i });
          this.holders?.set(r.name, list);
        });
      }
    }
    return this.holders.get(resource) ?? NO_TANKS;
  }

  constructor(
    source: PredictionCraft | LiveCraft,
    chutes?: ReadonlyMap<
      string,
      { minPressure: number; deployAltitude: number }
    >,
  ) {
    if (source instanceof LiveCraft) {
      for (const [name, store] of source.stores)
        this.stores.set(name, { ...store });
      const copies = new Map<LivePart, LivePart>();
      this.parts = source.parts.map((l) => {
        const copy = {
          ...l,
          amounts: [...l.amounts],
          canopies: l.canopies.map((c) => c.copy()),
          pool: [],
        };
        copies.set(l, copy);
        return copy;
      });
      for (const [from, to] of copies)
        to.pool = from.pool.flatMap((p) => copies.get(p) ?? []);
      this.density = source.density;
      this.anyShielded = source.anyShielded;
      this.hasJets = source.hasJets;
      this.air = source.air;
      this.fed = source.fed;
      this.stage = source.stage;
      this.shapeVersion = source.shapeVersion;
      this.modeVersion = source.modeVersion;
      this.amountsVersion = source.amountsVersion;
      return;
    }
    const craft = source;
    this.parts = craft.parts.map((part) => {
      return {
        ...modeOf(part),
        other: part.otherMode
          ? modeOf({ ...part, engine: part.otherMode, otherMode: part.engine })
          : undefined,
        attached: true,
        lit: false,
        jettisoned: false,
        bare: false,
        dryMass: part.dryMass,
        amounts: part.resources.map((r) => r.amount),
        chute: "stowed" as ChuteState,
        armedBefore: false,
        chuteSince: 0,
        canopyOpen: 1,
        spec: part.parachute ?? chutes?.get(part.id),
        canopies: (part.canopies ?? []).map((c) => new AreaCanopy(c)),
        dropStage: -1,
        body: bodyOf(part),
        response: 0,
        pool: [],
      };
    });
    this.anyShielded = craft.parts.some((p) => p.shieldedBy !== undefined);
    this.hasJets = this.parts.some((l) => jetOf(l) !== undefined);
    this.density = new Map();
    for (const p of craft.parts)
      for (const r of p.resources)
        if (!this.density.has(r.name)) this.density.set(r.name, r.density);
    const byId = new Map(this.parts.map((l) => [l.part.id, l]));
    /*
     * A separator takes itself and everything on the far side of it from the
     * root, so a part leaves at the first separator between it and the root
     * to fire, which is the one with the highest stage.
     */
    for (const l of this.parts) {
      let drop = -1;
      for (
        let q: LivePart | undefined = l;
        q;
        q = q.part.parentId ? byId.get(q.part.parentId) : undefined
      ) {
        if (q.part.decoupler || q.part.launchClamp)
          drop = Math.max(drop, q.part.stage);
        if (q.part.id === craft.rootPartId) break;
      }
      l.dropStage = drop;
    }
    this.stage = Math.max(-1, ...craft.parts.map((p) => p.stage)) + 1;
    this.poolParts(byId);
  }

  /**
   * Finds, for each attached part, the parts it can draw propellant from, as
   * the game's request graph does: a part asks across each
   * stack node it has, when it lets fuel cross (`crossfeed`), and a part
   * attached to another by its surface and a part with a fuel line asks of
   * the part the line is attached to. A part that does not let fuel cross
   * (a decoupler) is asked of but passes nothing on. The reach is transitive
   * and one way, so a fuel line's target draws from the line's host and from
   * whatever the host draws from, and not the other way round.
   */
  private poolParts(byId?: Map<string, LivePart>): void {
    const ids = byId ?? new Map(this.parts.map((l) => [l.part.id, l]));
    const asks = new Map<LivePart, Set<LivePart>>();
    const link = (from: LivePart, to: LivePart) => {
      if (from === to || !from.attached || !to.attached) return;
      const set = asks.get(from) ?? new Set<LivePart>();
      set.add(to);
      asks.set(from, set);
    };
    for (const l of this.parts) {
      if (!l.attached) continue;
      const parent = l.part.parentId ? ids.get(l.part.parentId) : undefined;
      const target = l.part.fuelLineTargetId
        ? ids.get(l.part.fuelLineTargetId)
        : undefined;
      if (parent && target) link(target, parent);
      if (!parent?.attached) continue;
      const stacked =
        parent.part.stackAttachments.some((a) => a.partId === l.part.id) ||
        l.part.stackAttachments.some((a) => a.partId === parent.part.id);
      const parentLets = parent.part.crossfeed !== false;
      if (!stacked) {
        if (!parentLets) continue;
        link(l, parent);
        link(parent, l);
        continue;
      }
      if (parentLets) link(parent, l);
      if (l.part.crossfeed !== false) link(l, parent);
    }
    for (const l of this.parts) {
      if (!l.attached) continue;
      const reach = new Set<LivePart>([l]);
      const queue = [l];
      for (let next = queue.pop(); next; next = queue.pop())
        for (const to of asks.get(next) ?? [])
          if (!reach.has(to)) {
            reach.add(to);
            queue.push(to);
          }
      l.pool = [...reach];
    }
  }

  get partCount(): number {
    return this.parts.reduce((n, l) => n + (l.attached ? 1 : 0), 0);
  }

  /** True while a launch clamp still holds the craft. */
  get clamped(): boolean {
    return this.parts.some((l) => l.attached && l.part.launchClamp);
  }

  get anyLit(): boolean {
    return this.parts.some((l) => l.attached && l.lit);
  }

  /** True while a stage still to fire lights an engine that is still on the craft. */
  get enginesAhead(): boolean {
    return this.parts.some(
      (l) =>
        l.attached &&
        !l.lit &&
        !!l.part.engine &&
        l.part.stage >= 0 &&
        l.part.stage < this.stage &&
        (l.dropStage < 0 || l.dropStage < l.part.stage),
    );
  }

  /**
   * True while the next stage to fire separates only what is spent and an
   * engine that stays on the craft still burns, whatever else that stage
   * lights or opens. What is spent is engines that have all flamed out, or, where
   * it separates no engine, tanks the burning engines draw on that are all
   * dry. An engine whose propellant is not a finite amount, one that was kept
   * from lighting, and one with no propellant named are never read as flamed
   * out.
   */
  get spentAhead(): boolean {
    const next = this.stage - 1;
    if (next < 0) return false;
    let engines = 0;
    for (const l of this.parts) {
      if (!l.attached || l.dropStage !== next || !l.part.engine) continue;
      if (!this.flamedOut(l)) return false;
      engines++;
    }
    if (engines === 0 && !this.dropsDryTanks(next)) return false;
    return this.parts.some((l) => l.dropStage !== next && this.canBurn(l));
  }

  /* True when the stage separates tanks that hold what a burning engine draws from them, and every one of those is dry. */
  private dropsDryTanks(stage: number): boolean {
    let found = false;
    for (const l of this.parts) {
      if (l.dropStage === stage || !l.part.engine || !this.canBurn(l)) continue;
      for (const p of l.part.engine.propellants) {
        if (p.name === INTAKE_AIR) continue;
        for (const { l: holder, i } of tanksOf(l.pool, p.name)) {
          if (holder.dropStage !== stage) continue;
          if (!(holder.part.resources[i].maxAmount > 0)) continue;
          if (!(holder.amounts[i] <= 1e-9)) return false;
          found = true;
        }
      }
    }
    return found;
  }

  private flamedOut(l: LivePart): boolean {
    const e = l.part.engine;
    if (!e || !l.lit || this.held.has(l.part.id)) return false;
    if (this.leftOut.has(l.part.id)) return true;
    return e.propellants.some((p) => {
      if (p.name === INTAKE_AIR) return false;
      const reach = this.reach(l, p.name);
      return Number.isFinite(reach) && reach <= 1e-9;
    });
  }

  /** True while a stage still to fire holds a launch clamp that is still on the craft. */
  get clampsAhead(): boolean {
    return this.parts.some(
      (l) =>
        l.attached &&
        l.part.launchClamp &&
        l.part.stage >= 0 &&
        l.part.stage < this.stage,
    );
  }

  /** True while a stage still to fire holds a parachute that is stowed and still on the craft. */
  get parachutesAhead(): boolean {
    return this.parts.some(
      (l) =>
        l.attached &&
        canArm(l) &&
        l.part.stage >= 0 &&
        l.part.stage < this.stage &&
        (l.dropStage < 0 || l.dropStage < l.part.stage),
    );
  }

  /** True while the next stage to fire holds a parachute that is stowed and still on the craft. */
  get parachutesNext(): boolean {
    const next = this.stage - 1;
    return this.parts.some(
      (l) => l.attached && canArm(l) && l.part.stage === next,
    );
  }

  /** The parts whose fairing or cargo bay is still on the craft and closed. */
  private shields(): ReadonlySet<string> {
    const shut = new Set<string>();
    for (const l of this.parts)
      if (l.attached && !l.jettisoned) shut.add(l.part.id);
    return shut;
  }

  /* The parts under cover and the fairings whose panels are thrown, as of one shape of the craft. */
  private coverKept:
    | { version: number; covered: Set<string>; thrown: Set<string> }
    | undefined;

  private cover(): { covered: Set<string>; thrown: Set<string> } {
    if (this.coverKept?.version === this.shapeVersion) return this.coverKept;
    const shut = this.shields();
    const covered = new Set<string>();
    const thrown = new Set<string>();
    for (const l of this.parts) {
      if (l.jettisoned) thrown.add(l.part.id);
      const under = l.part.shieldedBy?.some((id) => shut.has(id));
      if (isShielded({ part: l.part, shielded: under })) covered.add(l.part.id);
    }
    this.coverKept = { version: this.shapeVersion, covered, thrown };
    return this.coverKept;
  }

  /** True while a closed fairing or cargo bay covers the part, which keeps the light off it as it does the air. */
  isCovered(partId: string): boolean {
    return this.cover().covered.has(partId);
  }

  /** True once the run has thrown the panels off this fairing. */
  panelsThrown(partId: string): boolean {
    return this.cover().thrown.has(partId);
  }

  /** The attached parts in a fixed order, with each parachute's state and whether the air reaches the part, for the aero model. */
  aeroParts(): AeroPartState[] {
    const shut = this.anyShielded ? this.shields() : undefined;
    return this.parts
      .filter((l) => l.attached)
      .map((l) => ({
        part: l.part,
        ...(shut && l.part.shieldedBy
          ? { shielded: l.part.shieldedBy.some((id) => shut.has(id)) }
          : {}),
        parachute: l.spec
          ? l.chute === "armed"
            ? "stowed"
            : l.chute
          : undefined,
        ...(l.bare ? { bare: true } : {}),
        ...(l.canopyOpen < 1 || l.part.parachute?.opening
          ? { canopyOpen: l.canopyOpen }
          : {}),
      }));
  }

  /** The ids of the parts still on the craft once every stage still to fire has fired. */
  survivors(): Set<string> {
    return new Set(
      this.parts
        .filter(
          (l) => l.attached && (l.dropStage < 0 || l.dropStage >= this.stage),
        )
        .map((l) => l.part.id),
    );
  }

  /** The mass in tonnes of what is still attached, less launch clamps and what they hold. */
  massLessClamps(): number {
    return this.parts.reduce(
      (sum, l) => (l.attached && !l.part.launchClamp ? sum + partMass(l) : sum),
      0,
    );
  }

  massProperties(): MassProperties {
    this.massKept ??= this.workOutMass();
    return this.massKept;
  }

  /* An amount times a density of zero adds nothing to the mass, unless the amount is not finite. */
  private amountMoved(l: LivePart, i: number, before: number): void {
    if (l.amounts[i] !== before) this.amountsVersion += 1;
    if (
      l.part.resources[i].density !== 0 ||
      !Number.isFinite(before) ||
      !Number.isFinite(l.amounts[i])
    )
      this.massKept = undefined;
  }

  /* The mass alone, for a count that has no use for where it sits. */
  private massNow(): number {
    if (this.massKept) return this.massKept.mass;
    let mass = 0;
    for (const l of this.parts) if (l.attached) mass += partMass(l);
    return mass;
  }

  private workOutMass(): MassProperties {
    let mass = 0;
    let dryMass = 0;
    let mx = 0;
    let my = 0;
    let mz = 0;
    const masses: number[] = [];
    for (const l of this.parts) {
      if (!l.attached) continue;
      const m = partMass(l);
      const c = l.body.centre;
      masses.push(m);
      mass += m;
      dryMass += l.dryMass;
      mx += c[0] * m;
      my += c[1] * m;
      mz += c[2] * m;
    }
    const centreOfMass: Vec3 =
      mass > 0 ? scale([mx, my, mz], 1 / mass) : [0, 0, 0];
    const [cx, cy, cz] = centreOfMass;
    const inertia: Tensor = [0, 0, 0, 0, 0, 0, 0, 0, 0];
    const partInertia: Tensor = [0, 0, 0, 0, 0, 0, 0, 0, 0];
    let index = 0;
    for (const l of this.parts) {
      if (!l.attached) continue;
      const m = masses[index++];
      const { centre, own, leastMass } = l.body;
      const dx = centre[0] - cx;
      const dy = centre[1] - cy;
      const dz = centre[2] - cz;
      const d2 = dx * dx + dy * dy + dz * dz;
      const xy = m * (0 - dx * dy);
      const xz = m * (0 - dx * dz);
      const yz = m * (0 - dy * dz);
      inertia[0] += m * (d2 - dx * dx);
      inertia[1] += xy;
      inertia[2] += xz;
      inertia[3] += xy;
      inertia[4] += m * (d2 - dy * dy);
      inertia[5] += yz;
      inertia[6] += xz;
      inertia[7] += yz;
      inertia[8] += m * (d2 - dz * dz);
      const turned = Math.max(leastMass, m);
      for (let k = 0; k < 9; k++) {
        const share = turned * own[k];
        inertia[k] += share;
        partInertia[k] += share;
      }
    }
    return Object.freeze({
      mass,
      dryMass,
      centreOfMass: Object.freeze(centreOfMass) as Vec3,
      inertia: Object.freeze(inertia) as Tensor,
      partInertia: Object.freeze(partInertia) as Tensor,
      partMass: Object.freeze(masses) as number[],
    });
  }

  private reach(l: LivePart, name: string): number {
    let sum = 0;
    for (const tank of tanksOf(l.pool, name)) sum += tank.l.amounts[tank.i];
    return sum;
  }

  private canBurn(l: LivePart): boolean {
    return (
      this.couldBurn(l) &&
      !this.held.has(l.part.id) &&
      !this.leftOut.has(l.part.id)
    );
  }

  private couldBurn(l: LivePart): boolean {
    return l.attached && l.lit && this.fuelled(l, l.part.engine);
  }

  private fuelled(l: LivePart, engine: CraftPart["engine"]): boolean {
    return (
      !!engine &&
      engine.propellants.every(
        (p) => p.name === INTAKE_AIR || this.reach(l, p.name) > 1e-9,
      )
    );
  }

  /** Tells the craft the air it is in, which changes the mode of any engine that goes out in it and settles how its jets count. */
  breathe(air: IntakeAir): void {
    this.air = air;
    this.switchModes(air);
    if (!this.hasJets) return;
    this.fed = this.parts
      .filter((l) => l.attached && breathes(l) && this.keepsLit(l))
      .map((l) => l.part.id)
      .join();
  }

  /** Whether the air the craft is in would keep this jet alight. False while that air is not known. */
  private keepsLit(l: LivePart): boolean {
    if (!this.air) return false;
    const flow = flowIn(l, this.air);
    return flow > 0 && flow >= (l.part.engine?.flameoutFlow ?? 0);
  }

  /**
   * Changes the mode of each lit engine that does so by itself, as the game
   * does: once the mode it is in goes out, for want of air or propellant, and
   * the other can start in this air. An engine whose first mode breathes air
   * goes back to it only when the other runs dry, however thick the air.
   */
  private switchModes(air: IntakeAir): void {
    const runs = (l: LivePart, mode: EngineMode) =>
      this.fuelled(l, mode.part.engine) &&
      flowIn(mode, air) >= (mode.part.engine?.flameoutFlow ?? 0);
    for (const l of this.parts) {
      if (!l.other || !l.attached || !l.lit || this.held.has(l.part.id))
        continue;
      if (!runs(l, l) && runs(l, l.other)) this.switchMode(l, l.other);
    }
  }

  /** Puts the engine in its other mode, which starts from no thrust. */
  private switchMode(l: LivePart, to: EngineMode): void {
    const { part, isp, ispVac, atm, vel } = l;
    Object.assign(l, to, { response: 0 });
    l.other = { part, isp, ispVac, atm, vel };
    litTanks.delete(this);
    this.modeVersion += 1;
  }

  /*
   * In a count of what is left, an engine that would change from breathing air
   * to burning its own oxidizer does so when its fuel for the first runs out.
   * It is never changed the other way, as the count follows no path through the air.
   */
  private countSwitches(): void {
    for (const l of this.parts) {
      if (!l.other || !l.attached || !l.lit || breathes(l.other)) continue;
      if (this.fuelled(l, l.part.engine)) continue;
      if (this.fuelled(l, l.other.part.engine)) this.countAs(l, l.other);
    }
  }

  private countAs(l: LivePart, mode: EngineMode): void {
    this.switchMode(l, mode);
    l.response = 1;
  }

  /*
   * Settles, for each jet alight in a count and not settled before, whether it
   * counts as breathing air. One among the `first` engines to burn does where
   * the air the craft is in would keep it lit. One lit after them burns in air
   * the count cannot know, so it counts in its other mode, and one with no
   * other mode counts only if it answers the throttle at once. `asBreathing`
   * answers for every jet instead when given.
   */
  private countJets(
    first: boolean,
    settled: Set<string>,
    breathing: Set<string>,
    idle: Set<string>,
    asBreathing: ReadonlySet<string> | undefined,
  ): void {
    for (const l of this.parts) {
      const { id } = l.part;
      if (!l.attached || !l.lit || settled.has(id)) continue;
      const jet = jetOf(l);
      if (!jet) continue;
      settled.add(id);
      const running = jet === l;
      const alight = first
        ? this.keepsLit(l)
        : !l.other && l.part.engine?.accelerationSpeed === undefined;
      if (asBreathing?.has(id) ?? (running && alight)) {
        breathing.add(id);
        if (!running) this.countAs(l, jet);
        l.response = 1;
        continue;
      }
      if (!running) continue;
      if (l.other && this.fuelled(l, l.other.part.engine))
        this.countAs(l, l.other);
      else idle.add(id);
    }
  }

  /** The lit engines with propellant that this throttle would burn, held or not. */
  wanting(throttle: number): CraftPart[] {
    return this.parts
      .filter(
        (l) =>
          this.couldBurn(l) &&
          ((l.part.engine?.throttleLocked ?? false) || throttle > 0),
      )
      .map((l) => l.part);
  }

  /** The part by its id, or `undefined` when it is not on the craft. */
  partOf(partId: string): CraftPart | undefined {
    return this.parts.find((l) => l.part.id === partId)?.part;
  }

  /** True while the part is on the craft. */
  has(partId: string): boolean {
    if (!this.byId) {
      this.byId = new Map();
      for (const l of this.parts) {
        const list = this.byId.get(l.part.id) ?? [];
        list.push(l);
        this.byId.set(l.part.id, list);
      }
    }
    const found = this.byId.get(partId);
    if (!found) return false;
    for (const l of found) if (l.attached) return true;
    return false;
  }

  /**
   * Adds a store a model declares that no part carries, such as an
   * experiment's data, which counts toward the craft's amount and room of the
   * resource like a tank. A store already added is left as it is.
   */
  addStore(resource: string, capacity: number, amount = 0): void {
    if (this.stores.has(resource)) return;
    this.stores.set(resource, {
      capacity,
      amount: Math.min(Math.max(amount, 0), capacity),
    });
  }

  /** Sets a store a model declared to hold `amount` units, within its capacity. A resource with no such store is left as it is. */
  setStoreAmount(resource: string, amount: number): void {
    const store = this.stores.get(resource);
    if (store) store.amount = Math.min(Math.max(amount, 0), store.capacity);
  }

  /** Units of the resource the craft can hold. */
  capacityOf(resource: string): number {
    let sum = this.stores.get(resource)?.capacity ?? 0;
    for (const { l, i } of this.holdersOf(resource))
      if (l.attached) sum += l.part.resources[i].maxAmount;
    return sum;
  }

  /**
   * The fraction of its propellant the tanks that feed `part` hold: the
   * smallest, over the propellants it draws, of what the tanks reaching it hold
   * against what they can.
   */
  propellantFill(part: CraftPart): number {
    const l = this.parts.find((x) => x.part.id === part.id);
    if (!l?.part.engine) return 1;
    let fill = 1;
    for (const p of l.part.engine.propellants) {
      let have = 0;
      let room = 0;
      for (const tank of tanksOf(l.pool, p.name)) {
        have += tank.l.amounts[tank.i];
        room += tank.l.part.resources[tank.i].maxAmount;
      }
      if (room > 0) fill = Math.min(fill, have / room);
    }
    return fill;
  }

  /** Takes up to `units` of the resource out of the part's own tank, and no more than it holds. */
  drain(partId: string, resource: string, units: number): void {
    const l = this.parts.find((x) => x.part.id === partId);
    const i = l?.part.resources.findIndex((r) => r.name === resource) ?? -1;
    if (!l || i < 0) return;
    const before = l.amounts[i];
    l.amounts[i] = Math.max(0, before - units);
    this.amountMoved(l, i, before);
  }

  /** Units of the resource on the craft. */
  amountOf(resource: string): number {
    let sum = this.stores.get(resource)?.amount ?? 0;
    for (const { l, i } of this.holdersOf(resource))
      if (l.attached) sum += l.amounts[i];
    return sum;
  }

  /**
   * Adds `units` of the resource to the craft, or takes them away when
   * negative, shared over every part that holds it as the whole craft shares
   * electric charge: each takes in proportion to its room, and gives in
   * proportion to what it holds. No part goes below empty or above full.
   */
  adjust(resource: string, units: number): void {
    const holders = this.holdersOf(resource);
    const share = (h: (typeof holders)[number]) =>
      units > 0
        ? h.l.part.resources[h.i].maxAmount - h.l.amounts[h.i]
        : h.l.amounts[h.i];
    const store = this.stores.get(resource);
    const storeShare = store
      ? units > 0
        ? store.capacity - store.amount
        : store.amount
      : 0;
    let total = storeShare;
    for (const h of holders) if (h.l.attached) total += share(h);
    if (total <= 0) return;
    const fraction = Math.min(1, Math.abs(units) / total);
    for (const h of holders) {
      if (!h.l.attached) continue;
      const before = h.l.amounts[h.i];
      h.l.amounts[h.i] += Math.sign(units) * share(h) * fraction;
      this.amountMoved(h.l, h.i, before);
    }
    if (store) store.amount += Math.sign(units) * storeShare * fraction;
  }

  /** Units of each propellant the lit engines can still draw, by resource name. */
  stageResources(): Record<string, number> {
    const out: Record<string, number> = {};
    for (const l of this.parts) {
      if (!l.attached || !l.lit || !l.part.engine) continue;
      for (const p of l.part.engine.propellants)
        out[p.name] = Math.max(out[p.name] ?? 0, this.reach(l, p.name));
    }
    return out;
  }

  /** Tonnes of propellant the lit engines can still draw, each tank counted once however many engines share it. */
  litPropellantMass(): number {
    let tanks = litTanks.get(this);
    if (!tanks) {
      tanks = this.findLitTanks();
      litTanks.set(this, tanks);
    }
    let tonnes = 0;
    for (const { l, i } of tanks)
      tonnes += l.amounts[i] * l.part.resources[i].density;
    return tonnes;
  }

  private findLitTanks(): Tank[] {
    const counted = new Set<string>();
    const tanks: Tank[] = [];
    for (const l of this.parts) {
      if (!l.attached || !l.lit || !l.part.engine) continue;
      for (const p of l.part.engine.propellants) {
        if (p.name === INTAKE_AIR) continue;
        for (const tank of tanksOf(l.pool, p.name)) {
          const key = `${tank.l.part.id}:${p.name}`;
          if (counted.has(key)) continue;
          counted.add(key);
          tanks.push(tank);
        }
      }
    }
    return tanks;
  }

  /** Units of each resource on the craft now, and how many it could hold, by resource name. */
  resourceTotals(): Record<string, { current: number; max: number }> {
    const out: Record<string, { current: number; max: number }> = {};
    for (const l of this.parts) {
      if (!l.attached) continue;
      l.part.resources.forEach((r, i) => {
        const total = out[r.name] ?? { current: 0, max: 0 };
        total.current += l.amounts[i];
        total.max += r.maxAmount;
        out[r.name] = total;
      });
    }
    return out;
  }

  /** The craft's mass with every tank on it full, in tonnes. */
  wetMass(): number {
    let mass = 0;
    for (const l of this.parts) if (l.attached) mass += wetMassOf(l);
    return mass;
  }

  /**
   * Every part still on the craft, as a pilot reads it, with each engine's
   * figures at `throttle` and this air pressure in atmospheres. With no
   * throttle known, an engine's thrust and mass flow are 0.
   */
  pilotParts(
    throttle: number | undefined,
    pressureAtm: number,
    air?: IntakeAir,
  ): PilotPart[] {
    const flown = new Map(
      throttle === undefined
        ? []
        : this.burns(throttle, pressureAtm, air).map((b) => [b.part.id, b]),
    );
    const full = new Map(
      this.burns(1, pressureAtm, air, true).map((b) => [b.part.id, b]),
    );
    const { engines } = this.modules();
    const out: PilotPart[] = [];
    for (const l of this.parts) {
      if (!l.attached) continue;
      const { part } = l;
      const resources: Record<string, { amount: number; capacity: number }> =
        {};
      part.resources.forEach((r, i) => {
        const held = resources[r.name] ?? { amount: 0, capacity: 0 };
        held.amount += l.amounts[i];
        held.capacity += r.maxAmount;
        resources[r.name] = held;
      });
      const pilot: PilotPart = {
        id: part.id,
        name: part.name,
        title: part.title,
        ...(part.parentId === null ? {} : { parentId: part.parentId }),
        stage: part.stage,
        decoupledIn: l.dropStage,
        mass: partMass(l),
        dryMass: l.dryMass,
        wetMass: wetMassOf(l),
        resources,
      };
      const e = part.engine;
      if (e && l.isp) {
        const at = full.get(part.id);
        pilot.engine = {
          state: engines[part.id] ?? "inactive",
          thrust: flown.get(part.id)?.thrust ?? 0,
          availableThrust: at?.thrust ?? 0,
          maxThrust:
            at && e.thrustLimiter > 0 ? at.thrust / e.thrustLimiter : 0,
          massFlow: flown.get(part.id)?.massFlow ?? 0,
          isp: evaluate(l.isp, pressureAtm),
          ispVacuum: l.ispVac,
          ispSeaLevel: evaluate(l.isp, 1),
        };
      }
      out.push(pilot);
    }
    return out;
  }

  /** The state of each engine and parachute still on the craft: the same object as the last time while nothing about them changed. */
  modules(): PredictedModules {
    const engines: Record<string, PredictedModules["engines"][string]> = {};
    const parachutes: Record<string, ChuteState> = {};
    let key = "";
    for (const l of this.parts) {
      if (!l.attached) continue;
      const { id } = l.part;
      if (l.part.engine) {
        engines[id] =
          !l.lit || this.held.has(id)
            ? "inactive"
            : this.flamedOut(l)
              ? "flamed-out"
              : "active";
        key += `${id}:${engines[id]};`;
      }
      if (carriesChute(l)) {
        parachutes[id] = l.chute;
        key += `${id}:${l.chute};`;
      }
    }
    if (this.modulesKept?.key !== key)
      this.modulesKept = { key, modules: { engines, parachutes } };
    return this.modulesKept.modules;
  }

  /** Units of each resource in each part still on the craft that holds any, by part id and resource name. */
  tanks(): Record<string, Record<string, number>> {
    const out: Record<string, Record<string, number>> = {};
    for (const l of this.parts) {
      if (!l.attached || l.part.resources.length === 0) continue;
      out[l.part.id] = Object.fromEntries(
        l.part.resources.map((r, i) => [r.name, l.amounts[i]]),
      );
    }
    return out;
  }

  /**
   * Moves each spooling engine's thrust toward the throttle over `dt`
   * seconds. As in the game, each physics step closes a fixed share of the gap
   * still left, so the thrust builds fast and then ever slower, and the last
   * trace of the gap closes at once. An engine with no response rate follows
   * the throttle at once.
   */
  spool(throttle: number, dt: number): void {
    for (const l of this.parts) {
      const e = l.part.engine;
      if (!e || e.accelerationSpeed === undefined) continue;
      const target = l.lit ? (e.throttleLocked ? 1 : throttle) : 0;
      const gap = target - l.response;
      if (gap === 0) continue;
      const rate =
        gap > 0
          ? e.accelerationSpeed
          : (e.decelerationSpeed ?? e.accelerationSpeed);
      const left =
        gap *
        Math.max(0, 1 - rate * PHYSICS_STEP_SECONDS) **
          (dt / PHYSICS_STEP_SECONDS);
      l.response = Math.abs(left) <= SPOOLED ? target : target - left;
    }
  }

  /**
   * Each lit engine's thrust and mass flow at this throttle and air pressure
   * in atmospheres, without burning anything. With `air`, a jet's fuel flow
   * follows the air's density and the craft's Mach number as the game's does.
   */
  burns(
    throttle: number,
    pressureAtm: number,
    air?: IntakeAir,
    /** True to read every engine at full throttle at once, as if spooled up. */
    spooled = false,
  ): EngineBurn[] {
    const out: EngineBurn[] = [];
    for (const l of this.parts) {
      const e = l.part.engine;
      if (!e || !l.isp || !this.canBurn(l)) continue;
      const level = spooled
        ? throttle
        : e.accelerationSpeed !== undefined
          ? l.response
          : e.throttleLocked
            ? 1
            : throttle;
      if (level <= 0 || this.idle.has(l.part.id)) continue;
      const { ispVac } = l;
      if (ispVac <= 0) continue;
      const massFlow =
        (e.maxThrust * e.thrustLimiter * level * flowIn(l, air)) /
        (ispVac * STANDARD_GRAVITY);
      out.push({
        part: l.part,
        massFlow,
        thrust: massFlow * evaluate(l.isp, pressureAtm) * STANDARD_GRAVITY,
      });
    }
    return out;
  }

  /**
   * Takes the propellant the burns use over `dt` seconds from the parts each
   * engine can draw from, as the game's request does: the parts whose stage
   * number is highest first, each stage's parts in proportion to what they
   * hold, and the next stage only once the one before is empty.
   */
  consume(burns: readonly EngineBurn[], dt: number): void {
    this.draws(burns, (tanks, rate) => {
      let need = rate * dt;
      /* Each pass takes from the highest stage below the last one that still holds any. */
      let above = Number.POSITIVE_INFINITY;
      while (need > 0) {
        const { stage, have } = highestHolding(tanks, above);
        if (stage === undefined) break;
        const share = Math.min(1, need / have);
        for (const { l: holder, i } of tanks) {
          if (holder.part.stage !== stage || !(holder.amounts[i] > 0)) continue;
          const before = holder.amounts[i];
          holder.amounts[i] *= 1 - share;
          this.amountMoved(holder, i, before);
        }
        need -= have * share;
        above = stage;
      }
    });
  }

  /** Each propellant the burns draw, with the tanks it comes from and the units a second it is drawn at. */
  private draws(
    burns: readonly EngineBurn[],
    draw: (tanks: readonly Tank[], rate: number) => void,
  ): void {
    for (const burn of burns) {
      const l = this.parts.find((p) => p.part === burn.part);
      const e = burn.part.engine;
      if (!l || !e) continue;
      const mixture = e.propellants.reduce(
        (s, p) => s + p.ratio * (this.density.get(p.name) ?? 0),
        0,
      );
      if (mixture <= 0) continue;
      for (const p of e.propellants)
        if (p.name !== INTAKE_AIR)
          draw(tanksOf(l.pool, p.name), (burn.massFlow * p.ratio) / mixture);
    }
  }

  /** How many seconds the burns can run before the first of the tanks they draw on now is empty. */
  private untilTankEmpties(burns: readonly EngineBurn[]): number {
    /* By part, since each engine lists the tanks it reaches for itself. */
    const drawn = new Map<LivePart, number[]>();
    this.draws(burns, (tanks, rate) => {
      const { stage, have } = highestHolding(tanks);
      for (const { l, i } of tanks) {
        if (l.part.stage !== stage || !(l.amounts[i] > 0)) continue;
        const rates = drawn.get(l) ?? l.amounts.map(() => 0);
        rates[i] += (rate * l.amounts[i]) / have;
        drawn.set(l, rates);
      }
    });
    let least = Number.POSITIVE_INFINITY;
    for (const [l, rates] of drawn)
      rates.forEach((rate, i) => {
        if (rate > 0) least = Math.min(least, l.amounts[i] / rate);
      });
    return least;
  }

  /** Fires the next stage: drops what it separates, throws off its fairing panels and engine shrouds, lights its engines and arms its parachutes. */
  fireStage(): { activated: string[]; dropped: string[] } | undefined {
    if (this.stage <= 0) return undefined;
    this.stage -= 1;
    litTanks.delete(this);
    const dropped: string[] = [];
    const activated: string[] = [];
    for (const l of this.parts) {
      if (l.attached && l.dropStage === this.stage) {
        l.attached = false;
        dropped.push(l.part.id);
      }
    }
    let opened = false;
    for (const l of this.parts) {
      const { shroud } = l.part;
      if (!l.attached || l.bare || !shroud) continue;
      const parted =
        shroud.belowPartId !== undefined &&
        dropped.includes(shroud.belowPartId);
      const fired = shroud.jettisonedByStage && l.part.stage === this.stage;
      if (!parted && !fired) continue;
      l.bare = true;
      opened = true;
    }
    for (const l of this.parts) {
      if (!l.attached || l.part.stage !== this.stage) continue;
      if (l.part.fairingPanels?.jettisonedByStage && !l.jettisoned) {
        l.jettisoned = true;
        l.dryMass = Math.max(0, l.dryMass - l.part.fairingPanels.mass);
        this.massKept = undefined;
        opened = true;
      }
      if (l.part.engine) {
        l.lit = true;
        activated.push(l.part.id);
      }
      if (canArm(l)) {
        l.chute = "armed";
        activated.push(l.part.id);
      }
    }
    if (dropped.length > 0) {
      this.massKept = undefined;
      this.poolParts();
    }
    if (dropped.length > 0 || opened) this.shapeVersion += 1;
    return { activated, dropped };
  }

  /**
   * Takes the craft on to `stage` as a craft already flying is: every stage
   * at or above it has fired, so its engines are lit and its parachutes
   * armed. Nothing is dropped, since a part a fired stage dropped is no longer
   * on a flying craft. A parachute `stated` names is as it says there,
   * whatever its stage, and a cut one is gone.
   */
  resumeAt(
    stage: number,
    stated?: Readonly<Record<string, StatedChute>>,
  ): void {
    this.stage = Math.max(0, stage);
    litTanks.delete(this);
    for (const l of this.parts) {
      if (!l.attached || l.part.stage < this.stage) continue;
      if (l.part.engine) l.lit = true;
      if (canArm(l)) {
        l.chute = "armed";
        l.armedBefore = true;
      }
    }
    if (!stated) return;
    for (const l of this.parts) {
      const state = stated[l.part.id];
      if (!state || !l.attached || !l.part.parachute) continue;
      if (state === "open") {
        takeOpen(l);
        continue;
      }
      l.armedBefore = state === "armed";
      l.chute = state === "cut" ? "stowed" : state;
      if (state === "cut") l.spec = undefined;
    }
  }

  /** True while a canopy is part way through opening. */
  get canopyOpening(): boolean {
    return this.parts.some((l) => l.attached && l.canopyOpen < 1);
  }

  armParachutes(): void {
    for (const l of this.parts) if (l.attached && canArm(l)) l.chute = "armed";
  }

  /**
   * Opens each armed parachute as the air and the height allow, and answers
   * with each opening this made, in the order it happened. One opens part way
   * in air as thick as its own setting, or in any air below the height it
   * opens fully at. An armed parachute stays shut while the game's safe-deploy
   * check holds it, in the `air` the craft flies through. `t` is
   * seconds into the run, by which a canopy that takes its time to open is
   * part way there. On a craft taken up in flight, a canopy the air and the
   * height already allow is taken as open, since when it began is not known.
   */
  updateParachutes(
    pressureAtm: number,
    altitude: number,
    air: CanopyAir = STILL_AIR,
    t = 0,
  ): { partId: string; state: ParachuteMark["state"] }[] {
    const opened: { partId: string; state: ParachuteMark["state"] }[] = [];
    for (const l of this.parts) {
      if (l.attached && l.canopies.length > 0) {
        const state = this.updateCanopies(
          l,
          pressureAtm,
          altitude,
          air.descending !== false,
          t,
        );
        if (state) opened.push({ partId: l.part.id, state });
        continue;
      }
      const chute = l.spec;
      if (!chute || !l.attached || l.chute === "stowed") continue;
      const before = l.chute;
      const share = l.canopyOpen;
      const opening = l.armedBefore ? undefined : l.part.parachute?.opening;
      l.armedBefore = false;
      const open = (state: ParachuteMark["state"]) => {
        l.chute = state;
        l.chuteSince = t;
        l.canopyOpen = opening ? 0 : 1;
        opened.push({ partId: l.part.id, state });
      };
      const progress = (seconds: number) =>
        seconds > 0 ? Math.min(1, (t - l.chuteSince) / seconds) : 1;
      if (
        l.chute === "armed" &&
        pressureAtm > 0 &&
        safeToOpen(l.part.parachute?.safeDeploy, air) &&
        (pressureAtm >= chute.minPressure || altitude <= chute.deployAltitude)
      ) {
        open("semi-deployed");
      }
      const partOpen = opening ? progress(opening.semiSeconds) >= 1 : true;
      if (
        l.chute === "semi-deployed" &&
        partOpen &&
        altitude <= chute.deployAltitude
      )
        open("deployed");
      if (opening && l.chute !== "armed" && l.canopyOpen < 1)
        l.canopyOpen =
          progress(
            l.chute === "deployed" ? opening.fullSeconds : opening.semiSeconds,
          ) ** opening.curve;
      if (l.chute !== before || l.canopyOpen !== share) this.shapeVersion += 1;
    }
    return opened;
  }

  /** Takes a part's canopies on to `t`, and answers with how far the part's parachutes are open when that is further than before. */
  private updateCanopies(
    l: LivePart,
    pressureAtm: number,
    altitude: number,
    descending: boolean,
    t: number,
  ): ParachuteMark["state"] | undefined {
    /* A part whose canopies were all cut away is stowed again, and is updated no more. */
    if (l.chute === "stowed") return undefined;
    const before = l.chute;
    for (const c of l.canopies)
      c.update(t, pressureAtm, altitude, descending, l.armedBefore);
    l.armedBefore = false;
    l.chute = furthestOpen(l.canopies);
    if (l.chute === before) return undefined;
    this.shapeVersion += 1;
    if (l.chute === "deployed") return "deployed";
    return l.chute === "semi-deployed" && before === "armed"
      ? "semi-deployed"
      : undefined;
  }

  /** The canopies open on the craft that drag by their own area, each with its drag coefficient times its area at `t`, in m². One inside a closed fairing or cargo bay meets no air. */
  canopyDrag(t: number): { part: CraftPart; area: number }[] {
    const shut = this.anyShielded ? this.shields() : NONE;
    return this.parts.flatMap((l) => {
      if (!l.attached || l.canopies.length === 0) return [];
      if (l.part.shieldedBy?.some((id) => shut.has(id))) return [];
      const area = l.canopies.reduce((sum, c) => sum + c.dragArea(t), 0);
      return area > 0 ? [{ part: l.part, area }] : [];
    });
  }

  /**
   * The Δv each stage still to burn would give, flown one after another from
   * the craft as it is now, in vacuum and at the given air pressure. A stage is
   * fired once nothing burns, or as soon as the engines or the tanks it
   * separates are spent. Each row's resources are everything aboard as its burn
   * starts. An engine counts at full thrust, lit or not, however far it has
   * built up. One that breathes air does so where the air the craft is in would
   * keep it lit, and elsewhere counts in its other mode, or for nothing with no
   * other. An engine with no ignitions left counts for nothing, unless `relit`
   * asks for what the propellant would give if every engine could light.
   * `asBreathing` names the engines to count as breathing air, in place of the
   * ones this air would keep lit.
   */
  remainingDv(
    pressureAtm: number,
    relit = false,
    asBreathing?: ReadonlySet<string>,
  ): PredictedStageDv[] {
    const { stages } = asBreathing
      ? this.burnDown(relit ? NONE : this.outOfIgnitions, asBreathing)
      : this.burnsAhead(relit);
    return stages.map(({ row, stretches, held }) => {
      let dvActual = 0;
      for (const { burns, flow, ratios } of stretches) {
        const thrust = thrustOf(burns, pressureAtm);
        for (const ratio of ratios) dvActual += (thrust / flow) * ratio;
      }
      const [first] = stretches;
      return {
        ...row,
        dvActual,
        thrustActual: first ? thrustOf(first.burns, pressureAtm) : 0,
        resources: this.aboard(held),
      };
    });
  }

  /** The engines a count of the Δv has breathing air, by part id. */
  breathing(relit = false): ReadonlySet<string> {
    return this.hasJets ? this.burnsAhead(relit).breathing : NONE;
  }

  /* What the parts `held`, by resource. A resource without mass that no engine draws is the same through every burn, so it is read as it stands. */
  private aboard(held: number[][]): PredictedStageDv["resources"] {
    const aboard: Record<string, { current: number; max: number }> = {};
    this.parts.forEach((l, at) => {
      l.part.resources.forEach((r, i) => {
        if (held[at][i] === undefined) return;
        const total = aboard[r.name] ?? { current: 0, max: 0 };
        total.current += r.density === 0 ? l.amounts[i] : held[at][i];
        total.max += r.maxAmount;
        aboard[r.name] = total;
      });
    });
    return aboard;
  }

  /*
   * What the burns still to come follow from: the stage, the mass to the gram,
   * the engines alight, the modes they are in, the jets this air keeps lit, and
   * those left out. A craft whose engines draw a propellant without mass is
   * told apart by every amount as well, since its mass does not say what is left.
   */
  private burnsKey(leftOut: ReadonlySet<string>): string {
    let key = `${this.stage}:${this.modeVersion}:${this.fed}:${this.massNow().toFixed(6)}:${[...leftOut].join()}`;
    let weightless = false;
    for (const l of this.parts) {
      const e = l.part.engine;
      if (!e || !l.attached) continue;
      if (l.lit) key += `:${l.part.id}`;
      weightless ||= e.propellants.some((p) => this.density.get(p.name) === 0);
    }
    return weightless ? `${key}:${this.amountsVersion}` : key;
  }

  /*
   * The stages still to burn, flown one after another. A pilot may ask for the
   * Δv at every step of a coast in moving air, where only the pressure is
   * different, so the burns are kept and the pressure put to them after.
   */
  private burnsAhead(relit: boolean): BurnsAhead {
    const leftOut = relit ? NONE : this.outOfIgnitions;
    const key = this.burnsKey(leftOut);
    if (this.burnsKept?.key !== key)
      this.burnsKept = { key, ...this.burnDown(leftOut) };
    return this.burnsKept;
  }

  private burnDown(
    leftOut: ReadonlySet<string>,
    asBreathing?: ReadonlySet<string>,
  ): BurnsAhead {
    const sim = new LiveCraft(this);
    sim.leftOut = leftOut;
    const settled = new Set<string>();
    const breathing = new Set<string>();
    const idle = new Set<string>();
    sim.idle = idle;
    const curves = new Map(
      sim.parts.flatMap((l) =>
        [l, ...(l.other ? [l.other] : [])].map(
          (mode) => [mode.part, mode.isp] as const,
        ),
      ),
    );
    /* What is left is counted at full thrust, so an engine not yet lit or still building thrust counts for all it will give. */
    for (const l of sim.parts) l.response = 1;
    const out: StageBurn[] = [];
    for (let stages = 0; stages < 200; stages++) {
      sim.countJets(out.length === 0, settled, breathing, idle, asBreathing);
      sim.countSwitches();
      if (sim.spentAhead || sim.burns(1, 0).length === 0) {
        if (!sim.fireStage()) break;
        continue;
      }
      const row = {
        stage: sim.stage,
        dvVac: 0,
        burnTime: 0,
        thrustVac: 0,
        startMass: sim.massNow(),
        endMass: 0,
      };
      const held = sim.parts.map((l) => (l.attached ? [...l.amounts] : []));
      const stretches: BurnStretch[] = [];
      let stretch: BurnStretch | undefined;
      let alight: EngineBurn[] = [];
      /*
       * A burn that leaves the craft no lighter, as one whose mass is not a
       * number does, would be the same stage burning again for every row.
       */
      let stalled = false;
      /* Burn in slices that end where a tank empties, so its engine goes out and its stage drops on time. */
      for (let slices = 0; slices < 10_000; slices++) {
        sim.countSwitches();
        const vac = sim.burns(1, 0);
        if (vac.length === 0 || sim.spentAhead) break;
        const flow = vac.reduce((s, b) => s + b.massFlow, 0);
        const thrustVac = vac.reduce((s, b) => s + b.thrust, 0);
        if (slices === 0) row.thrustVac = thrustVac;
        const same =
          vac.length === alight.length &&
          vac.every(
            (b, i) =>
              b.part === alight[i].part && b.massFlow === alight[i].massFlow,
          );
        if (!stretch || !same) {
          stretch = {
            burns: vac.flatMap(({ part, massFlow }) => {
              const isp = curves.get(part);
              return isp ? [{ massFlow, isp }] : [];
            }),
            flow,
            ratios: [],
          };
          stretches.push(stretch);
          alight = vac;
        }
        const mass = sim.massNow();
        const slice = Math.min(
          Math.max(
            0.05,
            Math.min(
              slices < SHORT_SLICES ? 2 : Infinity,
              (mass * 0.01) / flow,
            ),
          ),
          sim.untilTankEmpties(vac) + PAST_EMPTY,
        );
        sim.consume(vac, slice);
        const after = sim.massNow();
        if (!(after < mass)) {
          stalled = true;
          break;
        }
        const ratio = Math.log(mass / after);
        stretch.ratios.push(ratio);
        row.dvVac += (thrustVac / flow) * ratio;
        row.burnTime += (mass - after) / flow;
      }
      row.endMass = sim.massNow();
      out.push({ row, stretches, held });
      if (stalled) break;
    }
    return { stages: out, breathing };
  }

  mark(
    t: number,
    where: { latitude: number; longitude: number; altitude: number },
    fired: { activated: string[]; dropped: string[] },
  ): StageMark {
    return { t, stage: this.stage, ...where, ...fired };
  }
}
