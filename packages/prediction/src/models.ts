import type {
  PredictionCondition,
  PredictionControlRule,
  PredictionEffect,
  PredictionEngineRule,
  PredictionEnvironment,
  PredictionFactor,
  PredictionGap,
  PredictionModel,
  PredictionPanel,
  PredictionProcess,
  PredictionResourceRate,
} from "@ksp-gonogo/sitrep-sdk";
import type { LiveCraft } from "./liveCraft";
import {
  add,
  clamp,
  conjugate,
  dot,
  normalize,
  type Quat,
  rotate,
  scale,
  type Vec3,
  ZERO,
} from "./math";
import { amount, count as numberOf, text as textOf } from "./pilot/inputs";
import { settleSource } from "./settle";
import type {
  ControlBand,
  CraftPart,
  PilotEvent,
  PlanStep,
  ResourceSample,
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
  /** Metres from the star. */
  distance: number;
  /** True while the body the craft is about stands between it and the star. */
  shadowed: boolean;
  /** The light at the craft against the launch body's distance from the star, which is 1. */
  light: number;
}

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
const SMOOTHING_FRAMES = 20;

/** The longest a settling burn is kept the propellant's state ahead of, in seconds. */
const HISTORY_SECONDS = 600;

/** The passes a step makes over the processes, and the share below which one is taken as not running. */
const PROCESS_PASSES = 5;
const SHARE_EPSILON = 1e-9;

/** Seconds between two entries of the resource series while the craft flies. */
const SERIES_EVERY = 1;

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

/** Every gap the models in force list, each once. */
export function modelGaps(models: readonly PredictionModel[]): PredictionGap[] {
  const seen = new Map<string, PredictionGap>();
  for (const m of modelsInForce(models))
    for (const g of m.gaps ?? []) if (!seen.has(g.id)) seen.set(g.id, g);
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
}

export class ModelRun {
  private readonly rates: PredictionResourceRate[];
  private readonly environment: PredictionEnvironment | undefined;
  private readonly processes: PredictionProcess[];
  private readonly rotations: Map<string, Quat>;
  /* The resources the models change, and the conditions that hold now with whether a part keeps control under each. */
  private readonly tracked: string[];
  private readonly kept = new Set<string>();
  /** The models' resources through the run, when it records them. */
  readonly series: ResourceSample[] = [];
  private readonly rules = new Map<string, PredictionEngineRule>();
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

  constructor(
    models: readonly PredictionModel[],
    parts: readonly CraftPart[],
    /** The run's draw of the ullage error source, or `undefined` for the main run, which takes the middle. */
    private readonly ullageDraw: number | undefined,
    /** True records the resource series, as a run flown for its samples does. */
    private readonly recording = false,
    /** The plan's steps, for the ones that settle the propellant. */
    plan: readonly PlanStep[] = [],
  ) {
    this.parts = parts;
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
    this.rates = inForce.flatMap((m) => m.resources ?? []);
    this.processes = inForce.flatMap((m) => m.processes ?? []);
    this.conditions = inForce.flatMap((m) => m.conditions ?? []);
    this.controlRules = inForce.flatMap((m) => m.controlRules ?? []);
    this.rotations = new Map(parts.map((p) => [p.id, p.rotation]));
    for (const p of parts)
      if (p.engine)
        this.axes.set(
          p.id,
          normalize(rotate(p.rotation, p.engine.thrustDirection)),
        );
    this.tracked = [
      ...new Set([
        ...this.rates.map((r) => r.resource),
        ...this.processes.flatMap((p) => [
          ...Object.keys(p.inputs),
          ...Object.keys(p.outputs),
        ]),
        ...this.conditions.map((c) => c.resource),
      ]),
    ];
    for (const m of inForce)
      for (const rule of m.engines ?? []) {
        this.rules.set(rule.partId, rule);
        if (rule.ignitions !== undefined)
          this.ignitionsLeft.set(rule.partId, rule.ignitions);
      }
    this.roll = new Sequence(ullageDraw ?? 0.5);
  }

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
    /* The ratios are volumes, so a unit of the mixture weighs the sum of each propellant's ratio and density. */
    const densityOf = (name: string) =>
      this.parts.flatMap((p) => p.resources).find((r) => r.name === name)
        ?.density ?? 0;
    const perUnit = source.propellants.reduce(
      (sum, p) => sum + p.ratio * densityOf(p.name),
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
    const sum = this.felt.reduce<Vec3>((total, v) => add(total, v), ZERO);
    this.perturbation = add(scale(sum, 1 / SMOOTHING_FRAMES), step.lag);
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
            if (why) this.events.push({ t: step.t, kind: "ignition", ...why });
          refuse(`Propellants floating: ${part.title}`);
          continue;
        }
      }
      this.burning.add(part.id);
    }
    live.held = this.holding;
  }

  /**
   * Runs every resource rate over the `dt` seconds up to the step, at the
   * rates the step finds, then checks the conditions and marks the ones that
   * begin or end. `force` records the step in the series however soon after
   * the last entry it comes.
   */
  advance(live: LiveCraft, stepIn: ModelStep, dt: number, force = false): void {
    const step = this.withTemperature(stepIn);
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
    const made = new Map<string, number>();
    const drawn = new Map<string, number>();
    const byPart: Record<string, Record<string, number>> = {};
    for (const rate of this.rates) {
      if (!live.has(rate.partId)) continue;
      const units = rate.perSecond * this.factor(rate, step);
      if (units === 0) continue;
      const into = units > 0 ? made : drawn;
      into.set(rate.resource, (into.get(rate.resource) ?? 0) + Math.abs(units));
      const part = byPart[rate.partId] ?? {};
      part[rate.resource] = (part[rate.resource] ?? 0) + units;
      byPart[rate.partId] = part;
    }
    this.executeProcesses(live, step, dt > 0 ? dt : 1, made, drawn, byPart);
    if (dt > 0)
      for (const resource of this.tracked) {
        const units =
          ((made.get(resource) ?? 0) - (drawn.get(resource) ?? 0)) * dt;
        if (units !== 0) live.adjust(resource, units);
      }
    for (const c of this.conditions) {
      const take = drawn.get(c.resource) ?? 0;
      const short =
        c.supplyBelow === undefined ||
        (take > 0 && (made.get(c.resource) ?? 0) < c.supplyBelow * take);
      const holds = short && live.amountOf(c.resource) <= c.atOrBelow + 1e-9;
      if (c.controlKeptBy?.some((id) => live.has(id))) this.kept.add(c.id);
      else this.kept.delete(c.id);
      const began = this.since.get(c.id);
      if (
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
        });
      }
      if (holds === this.active.has(c.id)) continue;
      if (holds) {
        this.active.add(c.id);
        this.since.set(c.id, step.t);
        if (c.mark)
          this.events.push({
            t: step.t,
            kind: "condition",
            text: c.mark,
            condition: c.id,
          });
      } else {
        this.active.delete(c.id);
        this.since.delete(c.id);
        this.consequent.delete(c.id);
        if (c.restoredMark)
          this.events.push({
            t: step.t,
            kind: "condition",
            text: c.restoredMark,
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
    const noted = this.series[this.series.length - 1];
    if (
      this.recording &&
      (!noted ||
        step.t - noted.t >= SERIES_EVERY ||
        (force && noted.t < step.t))
    )
      this.series.push({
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
   * Runs the processes one after another against what the craft holds plus what
   * the rates and the processes before have made over the next `window`
   * seconds, in several passes so a process that waits on another's output gets
   * what is left to run. Adds what they draw and make, a second, to `drawn` and
   * `made`, and to `byPart` when given.
   */
  private executeProcesses(
    live: LiveCraft,
    step: ModelStep,
    window: number,
    made: Map<string, number>,
    drawn: Map<string, number>,
    byPart?: Record<string, Record<string, number>>,
  ): void {
    const pool = (resource: string) =>
      live.amountOf(resource) +
      ((made.get(resource) ?? 0) - (drawn.get(resource) ?? 0)) * window;
    const left = this.processes.map((p) =>
      (p.factors ?? []).reduce(
        (share, f) => share * this.factorShare(f, step),
        1,
      ),
    );
    for (let pass = 0; pass < PROCESS_PASSES; pass++) {
      let progressed = false;
      this.processes.forEach((p, i) => {
        if (!live.has(p.partId) || left[i] <= SHARE_EPSILON) return;
        const inputs = Object.entries(p.inputs);
        const outputs = Object.entries(p.outputs);
        let share = left[i];
        if (outputs.length > 0)
          for (const [resource, rate] of inputs) {
            const need = rate * window;
            if (need > 0) share = Math.min(share, pool(resource) / need);
          }
        if (inputs.length > 0)
          for (const [resource, rate] of outputs) {
            const make = rate * window;
            if (make > 0 && !p.dumps?.includes(resource))
              share = Math.min(
                share,
                (live.capacityOf(resource) - pool(resource)) / make,
              );
          }
        share = clamp(share, 0, left[i]);
        if (share <= SHARE_EPSILON) return;
        left[i] -= share;
        progressed = true;
        let part: Record<string, number> | undefined;
        if (byPart) {
          part = byPart[p.partId] ?? {};
          byPart[p.partId] = part;
        }
        for (const [resource, rate] of inputs) {
          drawn.set(resource, (drawn.get(resource) ?? 0) + rate * share);
          if (part) part[resource] = (part[resource] ?? 0) - rate * share;
        }
        for (const [resource, rate] of outputs) {
          made.set(resource, (made.get(resource) ?? 0) + rate * share);
          if (part) part[resource] = (part[resource] ?? 0) + rate * share;
        }
      });
      if (!progressed) break;
    }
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
   * it is inside it. A step with no star or no figures for its body stays
   * without one. The temperature is worked out for each step as it is, with no
   * smoothing.
   */
  private withTemperature(step: ModelStep): ModelStep {
    const env = this.environment;
    if (!env || step.temperature !== undefined) return step;
    if (step.landed && step.body === env.homeBody)
      return { ...step, temperature: env.survivalTemperature };
    const body = env.bodies[step.body];
    if (!body) return step;
    if (step.landed && body.surfaceTemperature !== undefined)
      return { ...step, temperature: body.surfaceTemperature };
    const star = step.star;
    if (!star || step.up === undefined || step.bodyRadius === undefined)
      return step;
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
    const air =
      body.airAltitude && body.airTemperature
        ? interpolate(
            body.airAltitude.map((x, i) => ({ x, y: body.airTemperature![i] })),
            step.altitude,
          )
        : step.airTemperature;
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

  /** The multiple of a recipe's rate one factor allows: 0 or 1 for a condition, the kelvin outside the band for a temperature difference. */
  private factorShare(factor: PredictionFactor, step: ModelStep): number {
    if (factor.kind !== "temperature-difference")
      return this.holds(factor, step) ? 1 : 0;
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

  private factor(rate: PredictionResourceRate, step: ModelStep): number {
    const when = rate.when ?? { kind: "always" };
    switch (when.kind) {
      case "always":
        return 1;
      case "sunlit":
        return this.sunlit(rate, step);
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
   * meets the light, and the panel's curve at the star's distance. With no
   * star known a panel is taken to face the light.
   */
  private sunlit(rate: PredictionResourceRate, step: ModelStep): number {
    const star = step.star;
    if (star?.shadowed) return 0;
    const panel: PredictionPanel | undefined = rate.panel;
    if (!panel) return star?.light ?? 1;
    if (!star) return 1;
    const distance = panel.distanceCurve
      ? interpolate(panel.distanceCurve, star.distance)
      : 1;
    if (panel.tracking) return distance;
    if (panel.shape === "spherical") return 0.25 * distance;
    const toCraft = rotate(conjugate(step.attitude), star.direction);
    const face = rotate(
      this.rotations.get(rate.partId) ?? [0, 0, 0, 1],
      panel.normal as Vec3,
    );
    const cosine = dot(face, toCraft);
    return (
      (panel.shape === "cylindrical"
        ? (1 - Math.abs(cosine)) / Math.PI
        : clamp(cosine, 0, 1)) * distance
    );
  }

  /** Seconds until a condition would begin at the resources' present rates, for a coast not to step over it. */
  untilNextCondition(live: LiveCraft, stepIn: ModelStep): number {
    const step = this.withTemperature(stepIn);
    let soonest = Number.POSITIVE_INFINITY;
    for (const c of this.conditions) {
      if (this.active.has(c.id)) continue;
      const made = new Map<string, number>();
      const drawn = new Map<string, number>();
      for (const r of this.rates) {
        if (!live.has(r.partId)) continue;
        const units = r.perSecond * this.factor(r, step);
        const into = units > 0 ? made : drawn;
        into.set(r.resource, (into.get(r.resource) ?? 0) + Math.abs(units));
      }
      this.executeProcesses(live, step, 1, made, drawn);
      const rate = (made.get(c.resource) ?? 0) - (drawn.get(c.resource) ?? 0);
      if (rate >= 0) continue;
      soonest = Math.min(
        soonest,
        (live.amountOf(c.resource) - c.atOrBelow) / -rate,
      );
    }
    return soonest;
  }

  /**
   * Marks where each condition that has not begun would, past the end of the
   * flight, at the rate its resource fell over the last `window` seconds
   * flown: an orbit's period, which takes the sunlight and shadow of a whole
   * orbit into the rate.
   */
  project(end: number, window: number): void {
    const last = this.history[this.history.length - 1];
    if (!last) return;
    const from = end - window;
    const first = this.history.find((h) => h.t >= from) ?? this.history[0];
    const span = last.t - first.t;
    if (span <= 0) return;
    for (const c of this.conditions) {
      const began = this.since.get(c.id);
      if (c.followedBy && began !== undefined && !this.consequent.has(c.id))
        this.events.push({
          t: began + c.followedBy.afterSeconds,
          kind: "condition",
          text: `${c.followedBy.mark}, projected`,
          condition: c.id,
          consequence: true,
          projected: true,
        });
      if (this.active.has(c.id) || !c.mark) continue;
      const now = last.amounts.get(c.resource) ?? 0;
      const rate = (now - (first.amounts.get(c.resource) ?? now)) / span;
      if (rate >= 0) continue;
      const out = end + (now - c.atOrBelow) / -rate;
      this.events.push({
        t: out,
        kind: "condition",
        text: `${c.mark}, projected`,
        condition: c.id,
        projected: true,
      });
      if (c.followedBy)
        this.events.push({
          t: out + c.followedBy.afterSeconds,
          kind: "condition",
          text: `${c.followedBy.mark}, projected`,
          condition: c.id,
          consequence: true,
          projected: true,
        });
    }
  }
}
