import { STANDARD_GRAVITY } from "@ksp-gonogo/sitrep-sdk/maths";
import { type Curve, evaluate, makeCurve } from "./curve";
import { add, type Mat3, rotate, scale, sub, type Vec3, ZERO } from "./math";
import type { AeroPartState } from "./providers";
import type {
  CraftPart,
  ParachuteMark,
  PredictedStageDv,
  PredictionCraft,
  StageMark,
} from "./types";

/** The air at a jet engine's intake: density in kg/m³ and Mach number. */
export interface IntakeAir {
  density: number;
  mach: number;
}

/** Density of sea-level air at Kerbin, in kg/m³, against which a jet's flow curve is read. */
const SEA_LEVEL_DENSITY = 1.225;

/** The propellant a jet draws from its intakes, which the craft never runs out of. */
const INTAKE_AIR = "IntakeAir";

export type ChuteState = "stowed" | "armed" | "semi-deployed" | "deployed";

interface LivePart {
  part: CraftPart;
  attached: boolean;
  lit: boolean;
  amounts: number[];
  chute: ChuteState;
  /** The stage this part leaves the craft at, or -1. */
  dropStage: number;
  isp: Curve | undefined;
  /** A jet's fuel flow against air density, and against Mach number. */
  atm: Curve | undefined;
  vel: Curve | undefined;
  /** The fraction of full throttle a spooling engine is at, from 0 to 1. */
  response: number;
  /** The parts this one shares propellant with, itself included. */
  pool: LivePart[];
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
  partMass: number[];
}

const partMass = (l: LivePart) =>
  l.part.dryMass +
  l.part.resources.reduce((s, r, i) => s + l.amounts[i] * r.density, 0);

/** The craft as it changes through a run: what is still attached, lit and stocked. */
export class LiveCraft {
  private readonly parts: LivePart[];
  private readonly density: Map<string, number>;
  /** The next stage to fire is this minus one, as in the game's staging list. */
  stage: number;
  /** Counts every change to what the air meets: a part leaving, a parachute opening. */
  shapeVersion = 0;
  /** Engines kept from burning, by part id, whatever the throttle: ones that did not light. */
  held: ReadonlySet<string> = new Set();

  constructor(source: PredictionCraft | LiveCraft) {
    if (source instanceof LiveCraft) {
      const copies = new Map<LivePart, LivePart>();
      this.parts = source.parts.map((l) => {
        const copy = { ...l, amounts: [...l.amounts], pool: [] };
        copies.set(l, copy);
        return copy;
      });
      for (const [from, to] of copies)
        to.pool = from.pool.flatMap((p) => copies.get(p) ?? []);
      this.density = source.density;
      this.stage = source.stage;
      this.shapeVersion = source.shapeVersion;
      return;
    }
    const craft = source;
    this.parts = craft.parts.map((part) => ({
      part,
      attached: true,
      lit: false,
      amounts: part.resources.map((r) => r.amount),
      chute: "stowed" as ChuteState,
      dropStage: -1,
      isp: part.engine ? makeCurve(part.engine.isp) : undefined,
      atm: part.engine?.atmCurve ? makeCurve(part.engine.atmCurve) : undefined,
      vel: part.engine?.velCurve ? makeCurve(part.engine.velCurve) : undefined,
      response: 0,
      pool: [],
    }));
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

  /** Groups the attached parts that propellant flows between: joined parts with nothing between them that stops it. */
  private poolParts(byId?: Map<string, LivePart>): void {
    const ids = byId ?? new Map(this.parts.map((l) => [l.part.id, l]));
    const group = new Map<LivePart, LivePart>();
    const find = (l: LivePart): LivePart => {
      let root = l;
      while (group.get(root) !== undefined) root = group.get(root) as LivePart;
      return root;
    };
    for (const l of this.parts) {
      if (!l.attached || l.part.crossfeed === false || !l.part.parentId)
        continue;
      const parent = ids.get(l.part.parentId);
      if (!parent?.attached || parent.part.crossfeed === false) continue;
      const a = find(l);
      const b = find(parent);
      if (a !== b) group.set(a, b);
    }
    const pools = new Map<LivePart, LivePart[]>();
    for (const l of this.parts) {
      if (!l.attached) continue;
      const root = find(l);
      const members = pools.get(root) ?? [];
      members.push(l);
      pools.set(root, members);
    }
    for (const members of pools.values())
      for (const l of members) l.pool = members;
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

  /** True while a stage still to fire holds a parachute that is stowed and still on the craft. */
  get parachutesAhead(): boolean {
    return this.parts.some(
      (l) =>
        l.attached &&
        !!l.part.parachute &&
        l.chute === "stowed" &&
        l.part.stage >= 0 &&
        l.part.stage < this.stage &&
        (l.dropStage < 0 || l.dropStage < l.part.stage),
    );
  }

  /** The attached parts in a fixed order, with each parachute's state, for the aero model. */
  aeroParts(): AeroPartState[] {
    return this.parts
      .filter((l) => l.attached)
      .map((l) => ({
        part: l.part,
        parachute: l.part.parachute
          ? l.chute === "armed"
            ? "stowed"
            : l.chute
          : undefined,
      }));
  }

  massProperties(): MassProperties {
    let mass = 0;
    let dryMass = 0;
    let moment: Vec3 = ZERO;
    const masses: number[] = [];
    const centres: Vec3[] = [];
    const attached = this.parts.filter((l) => l.attached);
    for (const l of attached) {
      const m = partMass(l);
      const c = l.part.centreOfMassOffset
        ? add(
            l.part.position,
            rotate(l.part.rotation, l.part.centreOfMassOffset),
          )
        : l.part.position;
      masses.push(m);
      centres.push(c);
      mass += m;
      dryMass += l.part.dryMass;
      moment = add(moment, scale(c, m));
    }
    const centreOfMass = mass > 0 ? scale(moment, 1 / mass) : ZERO;
    const inertia: [
      number,
      number,
      number,
      number,
      number,
      number,
      number,
      number,
      number,
    ] = [0, 0, 0, 0, 0, 0, 0, 0, 0];
    attached.forEach((l, i) => {
      const m = masses[i];
      const d = sub(centres[i], centreOfMass);
      const d2 = d[0] * d[0] + d[1] * d[1] + d[2] * d[2];
      for (let r = 0; r < 3; r++)
        for (let c = 0; c < 3; c++)
          inertia[r * 3 + c] += m * ((r === c ? d2 : 0) - d[r] * d[c]);
      /*
       * The part's own inertia, as a uniform box of its bounding size. Its
       * axes are turned into the craft's frame one at a time.
       */
      const [sx, sy, sz] = l.part.size;
      const own = [
        (m / 12) * (sy * sy + sz * sz),
        (m / 12) * (sx * sx + sz * sz),
        (m / 12) * (sx * sx + sy * sy),
      ];
      const axes: Vec3[] = [
        rotate(l.part.rotation, [1, 0, 0]),
        rotate(l.part.rotation, [0, 1, 0]),
        rotate(l.part.rotation, [0, 0, 1]),
      ];
      for (let k = 0; k < 3; k++)
        for (let r = 0; r < 3; r++)
          for (let c = 0; c < 3; c++)
            inertia[r * 3 + c] += own[k] * axes[k][r] * axes[k][c];
    });
    return {
      mass,
      dryMass,
      centreOfMass,
      inertia,
      partMass: masses,
    };
  }

  private reach(l: LivePart, name: string): number {
    let sum = 0;
    for (const p of l.pool) {
      const i = p.part.resources.findIndex((r) => r.name === name);
      if (i >= 0) sum += p.amounts[i];
    }
    return sum;
  }

  private canBurn(l: LivePart): boolean {
    return this.couldBurn(l) && !this.held.has(l.part.id);
  }

  private couldBurn(l: LivePart): boolean {
    const e = l.part.engine;
    return (
      !!e &&
      l.attached &&
      l.lit &&
      e.propellants.every(
        (p) => p.name === INTAKE_AIR || this.reach(l, p.name) > 1e-9,
      )
    );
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

  /** True while the part is on the craft. */
  has(partId: string): boolean {
    return this.parts.some((l) => l.attached && l.part.id === partId);
  }

  /** Units of the resource the craft can hold. */
  capacityOf(resource: string): number {
    let sum = 0;
    for (const l of this.parts) {
      if (!l.attached) continue;
      const r = l.part.resources.find((x) => x.name === resource);
      if (r) sum += r.maxAmount;
    }
    return sum;
  }

  /** Units of the resource on the craft. */
  amountOf(resource: string): number {
    let sum = 0;
    for (const l of this.parts) {
      if (!l.attached) continue;
      const i = l.part.resources.findIndex((r) => r.name === resource);
      if (i >= 0) sum += l.amounts[i];
    }
    return sum;
  }

  /**
   * Adds `units` of the resource to the craft, or takes them away when
   * negative, shared over every part that holds it as the whole craft shares
   * electric charge: each takes in proportion to its room, and gives in
   * proportion to what it holds. No part goes below empty or above full.
   */
  adjust(resource: string, units: number): void {
    const holders = this.parts.flatMap((l) => {
      if (!l.attached) return [];
      const i = l.part.resources.findIndex((r) => r.name === resource);
      return i >= 0 ? [{ l, i, max: l.part.resources[i].maxAmount }] : [];
    });
    const share = (h: (typeof holders)[number]) =>
      units > 0 ? h.max - h.l.amounts[h.i] : h.l.amounts[h.i];
    const total = holders.reduce((sum, h) => sum + share(h), 0);
    if (total <= 0) return;
    const fraction = Math.min(1, Math.abs(units) / total);
    for (const h of holders)
      h.l.amounts[h.i] += Math.sign(units) * share(h) * fraction;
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
    const counted = new Set<string>();
    let tonnes = 0;
    for (const l of this.parts) {
      if (!l.attached || !l.lit || !l.part.engine) continue;
      for (const p of l.part.engine.propellants) {
        if (p.name === INTAKE_AIR) continue;
        for (const tank of l.pool) {
          const key = `${tank.part.id}:${p.name}`;
          if (counted.has(key)) continue;
          counted.add(key);
          const i = tank.part.resources.findIndex((r) => r.name === p.name);
          if (i >= 0)
            tonnes += tank.amounts[i] * tank.part.resources[i].density;
        }
      }
    }
    return tonnes;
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
   * seconds, at the rate the engine gains or loses it. An engine with no
   * response rate follows the throttle at once.
   */
  spool(throttle: number, dt: number): void {
    for (const l of this.parts) {
      const e = l.part.engine;
      if (!e || e.accelerationSpeed === undefined) continue;
      const target = l.lit ? (e.throttleLocked ? 1 : throttle) : 0;
      const rate =
        target > l.response
          ? e.accelerationSpeed
          : (e.decelerationSpeed ?? e.accelerationSpeed);
      const move = rate * dt;
      l.response =
        target > l.response
          ? Math.min(target, l.response + move)
          : Math.max(target, l.response - move);
    }
  }

  /**
   * Each lit engine's thrust and mass flow at this throttle and air pressure
   * in atmospheres, without burning anything. With `air`, a jet's fuel flow
   * follows the air's density and the craft's Mach number as the game's does.
   */
  burns(throttle: number, pressureAtm: number, air?: IntakeAir): EngineBurn[] {
    const out: EngineBurn[] = [];
    for (const l of this.parts) {
      const e = l.part.engine;
      if (!e || !l.isp || !this.canBurn(l)) continue;
      const level =
        e.accelerationSpeed !== undefined
          ? l.response
          : e.throttleLocked
            ? 1
            : throttle;
      if (level <= 0) continue;
      const ispVac = evaluate(l.isp, 0);
      if (ispVac <= 0) continue;
      const flowMultiplier = air
        ? (l.atm ? evaluate(l.atm, air.density / SEA_LEVEL_DENSITY) : 1) *
          (l.vel ? evaluate(l.vel, air.mach) : 1)
        : 1;
      const massFlow =
        (e.maxThrust * e.thrustLimiter * level * flowMultiplier) /
        (ispVac * STANDARD_GRAVITY);
      out.push({
        part: l.part,
        massFlow,
        thrust: massFlow * evaluate(l.isp, pressureAtm) * STANDARD_GRAVITY,
      });
    }
    return out;
  }

  /** Takes the propellant the burns use over `dt` seconds from each engine's pool, each tank in proportion to what it holds. */
  consume(burns: readonly EngineBurn[], dt: number): void {
    for (const burn of burns) {
      const l = this.parts.find((p) => p.part === burn.part);
      const e = burn.part.engine;
      if (!l || !e) continue;
      const mixture = e.propellants.reduce(
        (s, p) => s + p.ratio * (this.density.get(p.name) ?? 0),
        0,
      );
      if (mixture <= 0) continue;
      for (const p of e.propellants) {
        if (p.name === INTAKE_AIR) continue;
        const need = ((burn.massFlow * p.ratio) / mixture) * dt;
        const have = this.reach(l, p.name);
        if (have <= 0) continue;
        const share = Math.min(1, need / have);
        for (const tank of l.pool) {
          const i = tank.part.resources.findIndex((r) => r.name === p.name);
          if (i >= 0) tank.amounts[i] -= tank.amounts[i] * share;
        }
      }
    }
  }

  /** Fires the next stage: drops what it separates, lights its engines and arms its parachutes. */
  fireStage(): { activated: string[]; dropped: string[] } | undefined {
    if (this.stage <= 0) return undefined;
    this.stage -= 1;
    const dropped: string[] = [];
    const activated: string[] = [];
    for (const l of this.parts) {
      if (l.attached && l.dropStage === this.stage) {
        l.attached = false;
        dropped.push(l.part.id);
      }
    }
    for (const l of this.parts) {
      if (!l.attached || l.part.stage !== this.stage) continue;
      if (l.part.engine) {
        l.lit = true;
        activated.push(l.part.id);
      }
      if (l.part.parachute && l.chute === "stowed") {
        l.chute = "armed";
        activated.push(l.part.id);
      }
    }
    if (dropped.length > 0) {
      this.poolParts();
      this.shapeVersion += 1;
    }
    return { activated, dropped };
  }

  /**
   * Takes the craft on to `stage` as a craft already flying is: every stage
   * at or above it has fired, so its engines are lit and its parachutes
   * armed. Nothing is dropped, since a part a fired stage dropped is no longer
   * on a flying craft.
   */
  resumeAt(stage: number): void {
    this.stage = Math.max(0, stage);
    for (const l of this.parts) {
      if (!l.attached || l.part.stage < this.stage) continue;
      if (l.part.engine) l.lit = true;
      if (l.part.parachute && l.chute === "stowed") l.chute = "armed";
    }
  }

  armParachutes(): void {
    for (const l of this.parts)
      if (l.attached && l.part.parachute && l.chute === "stowed")
        l.chute = "armed";
  }

  /** Opens each armed parachute as the air and the height allow, and answers with each opening this made, in the order it happened. */
  updateParachutes(
    pressureAtm: number,
    altitude: number,
  ): { partId: string; state: ParachuteMark["state"] }[] {
    const opened: { partId: string; state: ParachuteMark["state"] }[] = [];
    for (const l of this.parts) {
      const chute = l.part.parachute;
      if (!chute || !l.attached || l.chute === "stowed") continue;
      const before = l.chute;
      if (l.chute === "armed" && pressureAtm >= chute.minPressure) {
        l.chute = "semi-deployed";
        opened.push({ partId: l.part.id, state: "semi-deployed" });
      }
      if (l.chute === "semi-deployed" && altitude <= chute.deployAltitude) {
        l.chute = "deployed";
        opened.push({ partId: l.part.id, state: "deployed" });
      }
      if (l.chute !== before) this.shapeVersion += 1;
    }
    return opened;
  }

  /**
   * The Δv each stage still to burn would give, flown one after another from
   * the craft as it is now, in vacuum and at the given air pressure.
   */
  remainingDv(pressureAtm: number): PredictedStageDv[] {
    const sim = new LiveCraft(this);
    const out: PredictedStageDv[] = [];
    for (let stages = 0; stages < 200; stages++) {
      if (sim.burns(1, 0).length === 0) {
        if (!sim.fireStage()) break;
        continue;
      }
      const row: PredictedStageDv = {
        stage: sim.stage,
        dvVac: 0,
        dvActual: 0,
        burnTime: 0,
        thrustVac: 0,
        thrustActual: 0,
        startMass: sim.massProperties().mass,
        endMass: 0,
      };
      /* Burn in slices short enough that the first tank to empty ends its engine close to on time. */
      for (let slices = 0; slices < 10_000; slices++) {
        const vac = sim.burns(1, 0);
        if (vac.length === 0) break;
        const actual = sim.burns(1, pressureAtm);
        const flow = vac.reduce((s, b) => s + b.massFlow, 0);
        const thrustVac = vac.reduce((s, b) => s + b.thrust, 0);
        const thrustActual = actual.reduce((s, b) => s + b.thrust, 0);
        if (slices === 0) {
          row.thrustVac = thrustVac;
          row.thrustActual = thrustActual;
        }
        const mass = sim.massProperties().mass;
        const slice = Math.max(0.05, Math.min(2, (mass * 0.01) / flow));
        sim.consume(vac, slice);
        const after = sim.massProperties().mass;
        if (after >= mass) break;
        const ratio = Math.log(mass / after);
        row.dvVac += (thrustVac / flow) * ratio;
        row.dvActual += (thrustActual / flow) * ratio;
        row.burnTime += (mass - after) / flow;
      }
      row.endMass = sim.massProperties().mass;
      out.push(row);
    }
    return out;
  }

  mark(
    t: number,
    where: { latitude: number; longitude: number; altitude: number },
    fired: { activated: string[]; dropped: string[] },
  ): StageMark {
    return { t, stage: this.stage, ...where, ...fired };
  }
}
