import type {
  PredictionCondition,
  PredictionEffect,
  PredictionEngineRule,
  PredictionGap,
  PredictionModel,
  PredictionPanel,
  PredictionResourceRate,
} from "@ksp-gonogo/sitrep-sdk";
import type { LiveCraft } from "./liveCraft";
import { clamp, conjugate, dot, type Quat, rotate, type Vec3 } from "./math";
import type { CraftPart, PilotEvent, ResourceSample } from "./types";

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
  /** True while the craft stands on the pad. */
  onPad: boolean;
  /** The size of the acceleration the craft feels, gravity aside, in m/s². */
  felt: number;
}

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
function sequence(start: number): () => number {
  let state = Math.floor(start * 4294967296) >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let x = state;
    x = Math.imul(x ^ (x >>> 15), x | 1);
    x ^= x + Math.imul(x ^ (x >>> 7), x | 61);
    return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
  };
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
export class ModelRun {
  private readonly rates: PredictionResourceRate[];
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
  private readonly settledAt = new Map<string, number>();
  private readonly active = new Set<string>();
  private readonly history: { t: number; amounts: Map<string, number> }[] = [];
  private readonly roll: () => number;
  private rolled = false;
  readonly events: PilotEvent[] = [];

  constructor(
    models: readonly PredictionModel[],
    parts: readonly CraftPart[],
    /** The run's draw of the ullage error source, or `undefined` for the main run, which takes the middle. */
    private readonly ullageDraw: number | undefined,
    /** True records the resource series, as a run flown for its samples does. */
    private readonly recording = false,
  ) {
    const inForce = modelsInForce(models);
    this.rates = inForce.flatMap((m) => m.resources ?? []);
    this.conditions = inForce.flatMap((m) => m.conditions ?? []);
    this.rotations = new Map(parts.map((p) => [p.id, p.rotation]));
    this.tracked = [
      ...new Set([
        ...this.rates.map((r) => r.resource),
        ...this.conditions.map((c) => c.resource),
      ]),
    ];
    for (const m of inForce)
      for (const rule of m.engines ?? []) {
        this.rules.set(rule.partId, rule);
        if (rule.ignitions !== undefined)
          this.ignitionsLeft.set(rule.partId, rule.ignitions);
      }
    this.roll = sequence(ullageDraw ?? 0.5);
  }

  /** True when the models do anything to a run. */
  get any(): boolean {
    return (
      this.rates.length > 0 || this.rules.size > 0 || this.conditions.length > 0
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
    return out;
  }

  /** The value in 0 to 1 the next light that can fail is judged against: the run's draw first, then a sequence from it. The main run takes the middle each time. */
  private nextRoll(): number {
    if (this.ullageDraw === undefined) return 0.5;
    if (!this.rolled) {
      this.rolled = true;
      return this.ullageDraw;
    }
    return this.roll();
  }

  /**
   * Lets the engines that want to light now do so or not, and marks the ones
   * that cannot. Engines held dark are kept from burning through `live`.
   */
  ignite(live: LiveCraft, throttle: number, step: ModelStep): void {
    for (const [partId, rule] of this.rules)
      if (rule.ullage && (step.onPad || step.felt >= rule.ullage.settledAbove))
        this.settledAt.set(partId, step.t);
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
      if (rule?.groundOnly && !step.onPad) {
        refuse(`Ground ignition only: ${part.title}`);
        continue;
      }
      const left = this.ignitionsLeft.get(part.id);
      if (left !== undefined && left <= 0) {
        refuse(`No ignitions left: ${part.title}`);
        continue;
      }
      if (left !== undefined) this.ignitionsLeft.set(part.id, left - 1);
      if (rule?.ullage && !step.onPad) {
        const coast = step.t - (this.settledAt.get(part.id) ?? step.t);
        const stability = Math.exp(
          -coast / Math.max(rule.ullage.unsettleSeconds, 1e-9),
        );
        const chance = interpolate(rule.ullage.failChance, stability);
        if (chance > 0 && this.nextRoll() < chance) {
          refuse(`Ignition failed: ${part.title}`);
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
  advance(live: LiveCraft, step: ModelStep, dt: number, force = false): void {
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
      if (holds === this.active.has(c.id)) continue;
      if (holds) {
        this.active.add(c.id);
        if (c.mark)
          this.events.push({ t: step.t, kind: "condition", text: c.mark });
      } else {
        this.active.delete(c.id);
        if (c.restoredMark)
          this.events.push({
            t: step.t,
            kind: "condition",
            text: c.restoredMark,
          });
      }
    }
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

  /** True once a condition with a mark holds. */
  get marked(): boolean {
    return this.conditions.some((c) => c.mark && this.active.has(c.id));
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
  untilNextCondition(live: LiveCraft, step: ModelStep): number {
    let soonest = Number.POSITIVE_INFINITY;
    for (const c of this.conditions) {
      if (this.active.has(c.id)) continue;
      const rate = this.rates
        .filter((r) => r.resource === c.resource && live.has(r.partId))
        .reduce((sum, r) => sum + r.perSecond * this.factor(r, step), 0);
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
      if (this.active.has(c.id) || !c.mark) continue;
      const now = last.amounts.get(c.resource) ?? 0;
      const rate = (now - (first.amounts.get(c.resource) ?? now)) / span;
      if (rate >= 0) continue;
      this.events.push({
        t: end + (now - c.atOrBelow) / -rate,
        kind: "condition",
        text: `${c.mark}, projected`,
      });
    }
  }
}
