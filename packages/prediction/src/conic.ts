import type { PredictionGravity } from "@ksp-gonogo/sitrep-sdk";
import {
  elementsFromState,
  type OrbitElements,
  solveAnomalies,
} from "@ksp-gonogo/sitrep-sdk/maths";
import { add, DEG, dot, length, scale, sub, type Vec3, ZERO } from "./math";
import { modelsInForce } from "./models";
import { Ephemeris, nbodyPath, type PointMass } from "./nbody";
import type { PredictionInput, SystemBody } from "./types";

/* One ephemeris per system and gravity model, so every run of a prediction shares the bodies' paths. */
const EPHEMERIDES = new WeakMap<
  readonly SystemBody[],
  Map<string, Ephemeris | undefined>
>();

/** A position and velocity relative to a body's centre, in metres and m/s, on the run's axes. */
export interface State {
  pos: Vec3;
  vel: Vec3;
}

/** The position and velocity on a conic at time `t`, on the axes the elements are measured on. */
export function stateOn(orbit: OrbitElements, t: number): State {
  const { eccentricAnomaly: E, trueAnomaly: nu } = solveAnomalies(orbit, t);
  const open = orbit.ecc > 1;
  const r = open
    ? Math.abs(orbit.sma) * (orbit.ecc * Math.cosh(E) - 1)
    : orbit.sma * (1 - orbit.ecc * Math.cos(E));
  const h = Math.sqrt(
    orbit.mu * Math.abs(orbit.sma) * Math.abs(1 - orbit.ecc * orbit.ecc),
  );
  const px = r * Math.cos(nu);
  const py = r * Math.sin(nu);
  const vx = (-orbit.mu / h) * Math.sin(nu);
  const vy = (orbit.mu / h) * (orbit.ecc + Math.cos(nu));
  const cO = Math.cos(orbit.lan);
  const sO = Math.sin(orbit.lan);
  const cw = Math.cos(orbit.argPe);
  const sw = Math.sin(orbit.argPe);
  const ci = Math.cos(orbit.inc);
  const si = Math.sin(orbit.inc);
  const turn = (x: number, y: number): Vec3 => [
    (cO * cw - sO * sw * ci) * x + (-cO * sw - sO * cw * ci) * y,
    (sO * cw + cO * sw * ci) * x + (-sO * sw + cO * cw * ci) * y,
    sw * si * x + cw * si * y,
  ];
  return { pos: turn(px, py), vel: turn(vx, vy) };
}

/** Where a craft coasting from `s` under a body of `mu` alone is `dt` seconds later. */
export function coast(s: State, mu: number, dt: number): State {
  if (dt === 0) return s;
  return stateOn(
    elementsFromState({ position: s.pos, velocity: s.vel }, mu, 0),
    dt,
  );
}

/** Seconds from now to the next periapsis of a craft at `s`, or `undefined` when it has passed the periapsis of an orbit that does not close. */
export function timeToPeriapsis(s: State, mu: number): number | undefined {
  const orbit = elementsFromState({ position: s.pos, velocity: s.vel }, mu, 0);
  const { meanAnomaly, meanMotion } = solveAnomalies(orbit, 0);
  if (orbit.ecc > 1)
    return meanAnomaly < 0 ? -meanAnomaly / meanMotion : undefined;
  const turn = 2 * Math.PI;
  return ((((turn - meanAnomaly) % turn) + turn) % turn) / meanMotion;
}

/** The radius of the periapsis of the conic a craft at `s` is on. */
export function periapsisRadius(s: State, mu: number): number {
  const orbit = elementsFromState({ position: s.pos, velocity: s.vel }, mu, 0);
  return Math.abs(orbit.sma) * Math.abs(1 - orbit.ecc);
}

/**
 * The bodies a run can fly among, on the run's own axes: centred on the launch
 * body, +Z along its pole, and +X through its prime meridian at the moment the
 * run starts. Every body's elements are measured about a pole shared by the
 * whole system, so the axes differ from the game's only by a turn about +Z.
 */
export class SolarSystem {
  private readonly byName: Map<string, SystemBody>;
  /* The bodies' paths under each other's pull, when a model gives the flight n-body gravity, and this system on patched conics. */
  private ephemeris?: Ephemeris;
  private conics?: SolarSystem;
  /** Radians the run's +X lies east of the game's reference direction. */
  private readonly frameAngle: number;
  private readonly orbits = new Map<string, OrbitElements>();

  constructor(
    readonly launchBody: string,
    private readonly bodies: readonly SystemBody[],
    /** The game time the run starts at, in UT seconds. */
    readonly ut: number,
  ) {
    this.byName = new Map(bodies.map((b) => [b.name, b]));
    const home = this.byName.get(launchBody);
    this.frameAngle = home ? this.rotationAngle(home, 0) : 0;
    for (const b of bodies) {
      if (!b.orbit || !b.parent) continue;
      const parent = this.byName.get(b.parent);
      if (!parent) continue;
      this.orbits.set(b.name, {
        sma: b.orbit.sma,
        ecc: b.orbit.ecc,
        inc: b.orbit.inc * DEG,
        lan: b.orbit.lan * DEG,
        argPe: b.orbit.argPe * DEG,
        meanAnomalyAtEpoch: b.orbit.meanAnomalyAtEpoch,
        epoch: b.orbit.epoch,
        mu: parent.mu,
      });
    }
  }

  /**
   * The system's figures for the build of a run, from the prediction's input,
   * under the gravity a model of the input gives, or `undefined` when it
   * carries no bodies.
   */
  static of(input: PredictionInput): SolarSystem | undefined {
    const bodies = input.system?.bodies;
    if (!bodies?.some((b) => b.name === input.body.name)) return undefined;
    const system = new SolarSystem(
      input.body.name,
      bodies,
      input.system?.ut ?? 0,
    );
    return system.under(gravityOf(input));
  }

  /**
   * This system with its coasts flown under `gravity`, or this system as it is
   * without one. The bodies' paths are worked out once for a system and a
   * gravity, and shared.
   */
  under(gravity: PredictionGravity | undefined): SolarSystem {
    if (!gravity) return this;
    const key = JSON.stringify([this.ut, gravity]);
    const cached = EPHEMERIDES.get(this.bodies) ?? new Map();
    EPHEMERIDES.set(this.bodies, cached);
    if (!cached.has(key)) cached.set(key, this.ephemerisFor(gravity));
    const ephemeris = cached.get(key);
    if (!ephemeris) return this;
    const pulled = new SolarSystem(this.launchBody, this.bodies, this.ut);
    pulled.ephemeris = ephemeris;
    pulled.conics = this;
    return pulled;
  }

  /** True while coasts are flown under every body's pull. */
  get nbody(): boolean {
    return this.ephemeris !== undefined;
  }

  /** This system on patched conics, as a first reckoning is made on. */
  get patched(): SolarSystem {
    return this.conics ?? this;
  }

  /*
   * Each listed body that the system knows, from the star, at the start of the
   * run: from the states the gravity gives when every body has one at one
   * game time no later than the start, and from the bodies' orbits otherwise.
   */
  private ephemerisFor(gravity: PredictionGravity): Ephemeris | undefined {
    const listed = gravity.bodies.filter((b) => this.byName.has(b.name));
    if (listed.length === 0) return undefined;
    const at = listed[0].state?.ut;
    const stated =
      at !== undefined &&
      at <= this.ut &&
      listed.every((b) => b.state && b.state.ut === at);
    const jacobi = stated ? undefined : this.jacobiPlaces(listed);
    const masses: PointMass[] = listed.map((b) =>
      stated && b.state
        ? {
            name: b.name,
            mu: b.mu,
            pos: this.toRunAxes(b.state.position as Vec3),
            vel: this.toRunAxes(b.state.velocity as Vec3),
          }
        : {
            name: b.name,
            mu: b.mu,
            ...(jacobi?.get(b.name) ?? { pos: ZERO, vel: ZERO }),
          },
    );
    return new Ephemeris(masses, stated && at !== undefined ? at - this.ut : 0);
  }

  private toRunAxes(v: Vec3): Vec3 {
    const c = Math.cos(-this.frameAngle);
    const sn = Math.sin(-this.frameAngle);
    return [v[0] * c - v[1] * sn, v[0] * sn + v[1] * c, v[2]];
  }

  /*
   * The listed bodies' places and velocities from the star at the start of the
   * run: each body where the game shows it, moving about its parent as fast
   * as both their masses together hold it on the same orbit, with the parent
   * placed so that the two, and every body about them, keep their shared
   * centre of mass on the parent's own orbit. Moving at the game's own speed,
   * set by the parent's mass alone, a moon would fall into a slightly smaller
   * orbit and drift off its own within hours.
   */
  private jacobiPlaces(
    listed: readonly { name: string; mu: number }[],
  ): Map<string, { pos: Vec3; vel: Vec3 }> {
    const mu = new Map(listed.map((b) => [b.name, b.mu]));
    const kids = (name: string) =>
      [...this.byName.values()].filter(
        (b) => b.parent === name && mu.has(b.name) && this.orbits.has(b.name),
      );
    const groupMu = (name: string): number =>
      (mu.get(name) ?? 0) +
      kids(name).reduce((sum, k) => sum + groupMu(k.name), 0);
    const places = new Map<string, { pos: Vec3; vel: Vec3 }>();
    const place = (name: string, centre: { pos: Vec3; vel: Vec3 }) => {
      const around = kids(name).map((k) => {
        const orbit = this.orbits.get(k.name);
        /* Where the game shows the body now, moving as fast as the two masses together hold it on that orbit. */
        const rails = orbit ? this.spun(stateOn(orbit, this.ut)) : undefined;
        const rel = rails
          ? {
              pos: rails.pos,
              vel: scale(
                rails.vel,
                Math.sqrt(
                  ((mu.get(name) ?? 0) + groupMu(k.name)) /
                    Math.max(orbit?.mu ?? 1, 1),
                ),
              ),
            }
          : { pos: ZERO, vel: ZERO };
        return { name: k.name, rel, share: groupMu(k.name) / groupMu(name) };
      });
      const own = around.reduce(
        (at, k) => ({
          pos: sub(at.pos, scale(k.rel.pos, k.share)),
          vel: sub(at.vel, scale(k.rel.vel, k.share)),
        }),
        centre,
      );
      places.set(name, own);
      for (const k of around)
        place(k.name, {
          pos: add(own.pos, k.rel.pos),
          vel: add(own.vel, k.rel.vel),
        });
    };
    const roots = [...this.byName.values()].filter(
      (b) => mu.has(b.name) && !(b.parent && mu.has(b.parent)),
    );
    for (const root of roots) {
      /* A listed body whose parent is not listed starts from its place along the rails. */
      let pos = ZERO;
      let vel = ZERO;
      for (
        let at: string | undefined = root.name;
        at;
        at = this.byName.get(at)?.parent
      ) {
        const s = this.conicAbout(at, 0);
        if (!s) break;
        pos = add(pos, s.pos);
        vel = add(vel, s.vel);
      }
      place(root.name, { pos, vel });
    }
    return places;
  }

  private spun(s: State): State {
    return { pos: this.toRunAxes(s.pos), vel: this.toRunAxes(s.vel) };
  }

  /** A craft's state `dt` seconds on from `s` at run time `t`, coasting about the body `about`. */
  coast(s: State, about: string, t: number, dt: number): State {
    if (this.ephemeris?.has(about))
      return nbodyPath(this.ephemeris, about, s, t, dt)(t + dt);
    return coast(s, this.byName.get(about)?.mu ?? 0, dt);
  }

  /** A craft's coast about the body `about` from `s` at run time `t`, readable at any time up to `span` seconds on. */
  path(
    s: State,
    about: string,
    t: number,
    span: number,
  ): (at: number) => State {
    if (this.ephemeris?.has(about))
      return nbodyPath(this.ephemeris, about, s, t, span);
    const orbit = elementsFromState(
      { position: s.pos, velocity: s.vel },
      this.byName.get(about)?.mu ?? 0,
      t,
    );
    return (at) => stateOn(orbit, at);
  }

  body(name: string): SystemBody | undefined {
    return this.byName.get(name);
  }

  /** The bodies that orbit the named one. */
  children(name: string): SystemBody[] {
    return [...this.byName.values()].filter(
      (b) => b.parent === name && this.orbits.has(b.name),
    );
  }

  /** The body's turn about its pole at run time `t`, in radians east of the game's reference direction. */
  private rotationAngle(body: SystemBody, t: number): number {
    if (!body.rotationPeriod) return 0;
    return (
      ((body.initialRotation ?? 0) +
        (360 * (this.ut + t)) / body.rotationPeriod) *
      DEG
    );
  }

  /** Radians the body's prime meridian lies east of the run's +X at run time `t`. */
  meridian(name: string, t: number): number {
    const body = this.byName.get(name);
    return body ? this.rotationAngle(body, t) - this.frameAngle : 0;
  }

  /** The body's position and velocity about its parent at run time `t`, on the run's axes. */
  stateAbout(name: string, t: number): State | undefined {
    const parent = this.byName.get(name)?.parent;
    if (parent && this.ephemeris?.has(name) && this.ephemeris.has(parent)) {
      const body = this.ephemeris.state(name, t);
      const centre = this.ephemeris.state(parent, t);
      if (body && centre)
        return {
          pos: sub(body.pos, centre.pos),
          vel: sub(body.vel, centre.vel),
        };
    }
    return this.conicAbout(name, t);
  }

  private conicAbout(name: string, t: number): State | undefined {
    const orbit = this.orbits.get(name);
    if (!orbit) return undefined;
    const s = stateOn(orbit, this.ut + t);
    const c = Math.cos(-this.frameAngle);
    const sn = Math.sin(-this.frameAngle);
    const spin = (v: Vec3): Vec3 => [
      v[0] * c - v[1] * sn,
      v[0] * sn + v[1] * c,
      v[2],
    ];
    return { pos: spin(s.pos), vel: spin(s.vel) };
  }

  /** The body's position and velocity relative to the launch body at run time `t`, through the chain of parents between them. */
  relativeToLaunch(name: string, t: number): State {
    let pos = ZERO;
    let vel = ZERO;
    for (let at = name; at !== this.launchBody; ) {
      const s = this.stateAbout(at, t);
      const parent = this.byName.get(at)?.parent;
      if (!s || !parent) break;
      pos = add(pos, s.pos);
      vel = add(vel, s.vel);
      at = parent;
    }
    return { pos, vel };
  }

  /** The body's position relative to the root of the system, the star, at run time `t`. */
  private fromRoot(name: string, t: number): Vec3 {
    let pos = ZERO;
    for (
      let at: string | undefined = name;
      at;
      at = this.byName.get(at)?.parent
    ) {
      const s = this.stateAbout(at, t);
      if (!s) break;
      pos = add(pos, s.pos);
    }
    return pos;
  }

  /**
   * Where the star is from a craft at `pos` about the body `current` at run
   * time `t`: the way to it, how far, whether that body's shadow hides it,
   * and its light against the launch body's distance, falling with the square
   * of the distance. Only the body the craft is about casts a shadow.
   * `undefined` about the star itself, or with no star listed.
   */
  star(
    current: string,
    pos: Vec3,
    t: number,
  ):
    | { direction: Vec3; distance: number; shadowed: boolean; light: number }
    | undefined {
    const star = [...this.byName.values()].find((b) => !b.parent);
    const body = this.byName.get(current);
    if (!star || !body || star.name === current) return undefined;
    const toStar = sub(
      this.fromRoot(star.name, t),
      add(this.fromRoot(current, t), pos),
    );
    const distance = length(toStar);
    const direction = scale(toStar, 1 / distance);
    const along = dot(pos, direction);
    const shadowed =
      along < 0 && length(sub(pos, scale(direction, along))) < body.radius;
    const home = length(
      sub(this.fromRoot(star.name, t), this.fromRoot(this.launchBody, t)),
    );
    return { direction, distance, shadowed, light: (home / distance) ** 2 };
  }

  /** A craft's state about one body as a state about another, at run time `t`. */
  transform(s: State, from: string, to: string, t: number): State {
    const a = this.relativeToLaunch(from, t);
    const b = this.relativeToLaunch(to, t);
    return {
      pos: sub(add(s.pos, a.pos), b.pos),
      vel: sub(add(s.vel, a.vel), b.vel),
    };
  }
}

/** The sphere of influence a craft about `current` at `s` is in at run time `t`: a child's it has entered, its parent's once it has left, or `current`. */
export function sphereAt(
  system: SolarSystem,
  current: string,
  s: State,
  t: number,
): string {
  for (const child of system.children(current)) {
    const about = system.stateAbout(child.name, t);
    if (about && child.soi && length(sub(s.pos, about.pos)) < child.soi)
      return child.name;
  }
  const here = system.body(current);
  if (here?.soi && here.parent && length(s.pos) > here.soi) return here.parent;
  return current;
}

/** The gravity the models in force give a flight, if any does. */
export function gravityOf(
  input: PredictionInput,
): PredictionGravity | undefined {
  return modelsInForce(input.models ?? []).find((m) => m.gravity)?.gravity;
}
