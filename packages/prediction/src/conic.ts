import { orbitsBySentence } from "@ksp-gonogo/sitrep-sdk";
import {
  elementsFromState,
  type OrbitElements,
  solveAnomalies,
} from "@ksp-gonogo/sitrep-sdk/maths";
import { PathRefused } from "./flightPaths";
import { add, DEG, dot, length, scale, sub, type Vec3, ZERO } from "./math";
import { stateOnCoast } from "./suppliedCoast";
import type {
  PredictionEphemeris,
  PredictionInput,
  SuppliedCoast,
  SystemBody,
} from "./types";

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
 * Seconds a craft at `s` on a closed orbit about a body of `mu` and `radius`
 * takes to turn `most` radians further along it, or less where the body's
 * shadow seen from the orbit's highest point is narrower than twice that, so
 * the steps are short near periapsis and long near apoapsis and no pass
 * through the shadow falls between two of them. `undefined` on an orbit that
 * does not close.
 */
export function secondsToTurn(
  s: State,
  mu: number,
  radius: number,
  most: number,
): number | undefined {
  const orbit = elementsFromState({ position: s.pos, velocity: s.vel }, mu, 0);
  const e = orbit.ecc;
  if (!(e < 1) || !(orbit.sma > 0)) return undefined;
  const highest = orbit.sma * (1 + e);
  const angle = Math.min(most, Math.asin(Math.min(1, radius / highest)));
  const { trueAnomaly, meanMotion } = solveAnomalies(orbit, 0);
  const meanAt = (nu: number) => {
    const E =
      2 *
      Math.atan2(
        Math.sqrt(1 - e) * Math.sin(nu / 2),
        Math.sqrt(1 + e) * Math.cos(nu / 2),
      );
    return E - e * Math.sin(E);
  };
  const turn = 2 * Math.PI;
  const along =
    (((meanAt(trueAnomaly + angle) - meanAt(trueAnomaly)) % turn) + turn) %
    turn;
  return along / meanMotion;
}

/**
 * Whether a craft at `s` about the body named `body` stays on its conic: a
 * closed orbit that keeps above the body's air and ground, inside its sphere
 * of influence, and clear of every sphere of influence of the bodies orbiting
 * it. Its path is then the same conic however far ahead it is read.
 */
export function keepsToItsConic(
  system: SolarSystem,
  body: string,
  s: State,
): boolean {
  const about = system.body(body);
  if (!about) return false;
  const orbit = elementsFromState(
    { position: s.pos, velocity: s.vel },
    about.mu,
    0,
  );
  if (!(orbit.ecc < 1) || !(orbit.sma > 0)) return false;
  const lowest = orbit.sma * (1 - orbit.ecc);
  const highest = orbit.sma * (1 + orbit.ecc);
  if (lowest <= about.radius + (about.atmosphere?.depth ?? 0)) return false;
  if (about.soi !== undefined && highest >= about.soi) return false;
  return system.children(body).every((child) => {
    if (!child.orbit) return false;
    const reach = child.soi ?? 0;
    const near = child.orbit.sma * (1 - child.orbit.ecc) - reach;
    const far = child.orbit.sma * (1 + child.orbit.ecc) + reach;
    return highest < near || lowest > far;
  });
}

/** A state turned by `angle` radians about +Z. */
function turned(s: State, angle: number): State {
  const c = Math.cos(angle);
  const sn = Math.sin(angle);
  const spin = (v: Vec3): Vec3 => [
    v[0] * c - v[1] * sn,
    v[0] * sn + v[1] * c,
    v[2],
  ];
  return { pos: spin(s.pos), vel: spin(s.vel) };
}

/** An orbit as the game lists it, angles in degrees, as the elements a conic is worked from about a body of `mu`. */
export function elementsOf(
  orbit: NonNullable<SystemBody["orbit"]>,
  mu: number,
): OrbitElements {
  return {
    sma: orbit.sma,
    ecc: orbit.ecc,
    inc: orbit.inc * DEG,
    lan: orbit.lan * DEG,
    argPe: orbit.argPe * DEG,
    meanAnomalyAtEpoch: orbit.meanAnomalyAtEpoch,
    epoch: orbit.epoch,
    mu,
  };
}

/**
 * The bodies a run can fly among, on the run's own axes: centred on the launch
 * body, +Z along its pole, and +X through its prime meridian at the moment the
 * run starts. Every body's elements are measured about a pole shared by the
 * whole system, so the axes differ from the game's only by a turn about +Z.
 */
export class SolarSystem {
  private readonly byName: Map<string, SystemBody>;
  /** Radians the run's +X lies east of the game's reference direction. */
  private readonly frameAngle: number;
  private readonly orbits = new Map<string, OrbitElements>();
  private readonly tables = new Map<object, SuppliedCoast>();
  private searching?: SolarSystem;
  private sampled?: Map<string, Set<number>>;

  constructor(
    readonly launchBody: string,
    bodies: readonly SystemBody[],
    /** The game time the run starts at, in UT seconds. */
    readonly ut: number,
    /** The provider's places of the bodies and other craft. With it, nothing is read off their conics. */
    private readonly ephemeris?: PredictionEphemeris,
  ) {
    this.byName = new Map(bodies.map((b) => [b.name, b]));
    const home = this.byName.get(launchBody);
    this.frameAngle = home ? this.rotationAngle(home, 0) : 0;
    for (const b of bodies) {
      if (!b.orbit || !b.parent) continue;
      const parent = this.byName.get(b.parent);
      if (!parent) continue;
      this.orbits.set(b.name, elementsOf(b.orbit, b.orbit.mu ?? parent.mu));
    }
  }

  /** The system's figures for the build of a run, from the prediction's input, or `undefined` when it carries none. */
  static of(
    input: Pick<PredictionInput, "body" | "system">,
  ): SolarSystem | undefined {
    const bodies = input.system?.bodies;
    if (!bodies?.some((b) => b.name === input.body.name)) return undefined;
    return new SolarSystem(
      input.body.name,
      bodies,
      input.system?.ut ?? 0,
      input.system?.ephemeris,
    );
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

  /** Whether the provider's orientation of the body is held for exactly the game time `ut`. */
  hasOrientationAt(name: string, ut: number): boolean {
    this.sampled ??= new Map(
      Object.entries(this.ephemeris?.orientations ?? {}).map(([n, list]) => [
        n,
        new Set(list.map((s) => s.ut)),
      ]),
    );
    return this.sampled.get(name)?.has(ut) ?? false;
  }

  /**
   * The same system with the provider's orientations of the bodies added to
   * those it has, each body's samples kept in time order with one for each
   * game time.
   */
  withOrientations(
    added: NonNullable<PredictionEphemeris["orientations"]>,
  ): SolarSystem {
    const merged: Record<
      string,
      {
        ut: number;
        q: readonly [number, number, number, number] | null;
      }[]
    > = {};
    const have = this.ephemeris?.orientations ?? {};
    for (const name of new Set([...Object.keys(have), ...Object.keys(added)])) {
      const byUt = new Map<
        number,
        {
          ut: number;
          q: readonly [number, number, number, number] | null;
        }
      >();
      for (const s of [...(have[name] ?? []), ...(added[name] ?? [])])
        byUt.set(s.ut, s);
      merged[name] = [...byUt.values()].sort((a, b) => a.ut - b.ut);
    }
    return new SolarSystem(
      this.launchBody,
      [...this.byName.values()],
      this.ut,
      {
        bodies: {},
        analyticBodies: {},
        vessels: {},
        ...this.ephemeris,
        orientations: merged,
      },
    );
  }

  /**
   * How the provider turns the body at run time `t`: the unit quaternion
   * `[x, y, z, w]` carrying a direction fixed to the body into the game's
   * axes, blended between the two samples either side of `t`. `undefined`
   * where the provider gave none for the body or `t` lies outside its samples.
   */
  orientationAt(
    name: string,
    t: number,
  ): readonly [number, number, number, number] | undefined {
    const samples = this.ephemeris?.orientations?.[name];
    if (!samples || samples.length === 0) return undefined;
    const ut = this.ut + t;
    if (ut < samples[0].ut || ut > samples[samples.length - 1].ut)
      return undefined;
    let lo = 0;
    let hi = samples.length - 1;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (samples[mid].ut <= ut) lo = mid;
      else hi = mid;
    }
    const a = samples[lo];
    const b = samples[hi];
    const qa = a.q;
    const qb = b.q;
    if (!qa || !qb) return undefined;
    const span = b.ut - a.ut;
    const f = span > 0 ? (ut - a.ut) / span : 0;
    /* The shorter way round: q and -q are the same turn. */
    const dot = qa[0] * qb[0] + qa[1] * qb[1] + qa[2] * qb[2] + qa[3] * qb[3];
    const sign = dot < 0 ? -1 : 1;
    const cos = Math.min(1, Math.abs(dot));
    const theta = Math.acos(cos);
    /* Spherical interpolation, which turns at a constant rate between the two. Close samples blend straight. */
    const sinTheta = Math.sin(theta);
    const wa = sinTheta < 1e-9 ? 1 - f : Math.sin((1 - f) * theta) / sinTheta;
    const wb = sinTheta < 1e-9 ? f : Math.sin(f * theta) / sinTheta;
    const q = [0, 1, 2, 3].map((i) => wa * qa[i] + wb * sign * qb[i]);
    const length = Math.hypot(q[0], q[1], q[2], q[3]);
    return [q[0] / length, q[1] / length, q[2] / length, q[3] / length];
  }

  /** Radians the body's prime meridian lies east of the run's +X at run time `t`. */
  meridian(name: string, t: number): number {
    const body = this.byName.get(name);
    return body ? this.rotationAngle(body, t) - this.frameAngle : 0;
  }

  /**
   * Where the star is straight overhead on the body at run time `t`, in
   * degrees: latitude north of its equator and longitude east of its prime
   * meridian. `undefined` about the star itself, or with no star listed.
   */
  subsolar(
    name: string,
    t: number,
  ): { latitude: number; longitude: number } | undefined {
    const star = this.star(name, ZERO, t);
    if (!star) return undefined;
    const direction = star.direction;
    const x = direction[0];
    const y = direction[1];
    const z = direction[2];
    const east = (Math.atan2(y, x) - this.meridian(name, t)) / DEG;
    return {
      latitude: Math.asin(Math.max(-1, Math.min(1, z))) / DEG,
      longitude: ((((east + 180) % 360) + 360) % 360) - 180,
    };
  }

  /** The same system for a run to fly with the provider's places of the bodies and other craft. */
  get places(): PredictionEphemeris | undefined {
    return this.ephemeris;
  }

  /** The same system with the bodies where the provider's analytic answer puts them. */
  forSearch(): SolarSystem {
    if (!this.ephemeris) return this;
    this.searching ??= new SolarSystem(
      this.launchBody,
      [...this.byName.values()],
      this.ut,
      { ...this.ephemeris, bodies: this.ephemeris.analyticBodies },
    );
    return this.searching;
  }

  /**
   * Whether the provider puts any body off its analytic answer by the end of
   * the tables, which it does where it integrates the bodies' paths. False
   * where the system carries no tables.
   */
  integrated(): boolean {
    const { bodies = {}, analyticBodies = {} } = this.ephemeris ?? {};
    return Object.entries(bodies).some(([name, places]) => {
      const placed = places.at(-1)?.pos;
      const analytic = analyticBodies[name]?.at(-1)?.pos;
      return (
        placed !== undefined &&
        analytic !== undefined &&
        placed.some((x, axis) => x !== analytic[axis])
      );
    });
  }

  /**
   * The run second the provider's tables of where the bodies are reach to, which
   * is as far ahead as anything placed by them can be read. Infinity where the
   * system carries no tables, which place nothing.
   */
  reach(): number {
    const lists = Object.values(this.ephemeris?.bodies ?? {});
    if (lists.length === 0) return Number.POSITIVE_INFINITY;
    return Math.min(...lists.map((l) => (l.at(-1)?.ut ?? this.ut) - this.ut));
  }

  /** The body's position and velocity about its parent at run time `t`, on the run's axes. */
  stateAbout(name: string, t: number): State | undefined {
    const orbit = this.orbits.get(name);
    if (!orbit) return undefined;
    return this.fromTable(this.ephemeris?.bodies[name], name, t);
  }

  /* A place the table was not asked for is a refusal, so a flight never reads a conic in its stead. */
  private fromTable(
    states: PredictionEphemeris["bodies"][string] | undefined,
    name: string,
    t: number,
  ): State {
    const ut = this.ut + t;
    let table = states && this.tables.get(states);
    if (states && !table) {
      table = {
        t: this.ut,
        body: name,
        states: states.map((s) => ({ t: s.ut, pos: s.pos, vel: s.vel })),
      };
      this.tables.set(states, table);
    }
    const at = table && stateOnCoast(table, ut);
    if (!at)
      throw new PathRefused(
        `${orbitsBySentence()} was not asked where ${name} is this far ahead.`,
      );
    return this.fromGame(at);
  }

  /** Another craft's position and velocity about the body `about` at run time `t`, on the run's axes, from the provider's table of where it is. */
  craftAbout(
    about: string,
    t: number,
    /** The craft's name, which the provider's table lists it by. */
    vessel: string,
  ): State | undefined {
    const body = this.byName.get(about);
    if (!body) return undefined;
    return this.fromTable(this.ephemeris?.vessels[vessel], vessel, t);
  }

  /** A state on the run's axes as it reads on the game's own non-rotating axes, which differ by a turn about +Z. */
  toGame(s: State): State {
    return turned(s, this.frameAngle);
  }

  /** A state on the game's own non-rotating axes as it reads on the run's. */
  fromGame(s: State): State {
    return turned(s, -this.frameAngle);
  }

  /**
   * The body's position and velocity relative to the launch body at run time
   * `t`, through the chain of parents between them. A body that is not below
   * the launch body, such as the planet a launch moon orbits, is reached by
   * climbing from the launch body to their nearest common parent and back
   * down, so the result is never taken about the star.
   */
  relativeToLaunch(name: string, t: number): State {
    const above = new Set<string>();
    for (
      let at: string | undefined = this.launchBody;
      at;
      at = this.byName.get(at)?.parent
    )
      above.add(at);
    const climb = (
      from: string,
      stop: (at: string) => boolean,
    ): State & { at: string } => {
      let pos = ZERO;
      let vel = ZERO;
      let at = from;
      while (!stop(at)) {
        const s = this.stateAbout(at, t);
        const parent = this.byName.get(at)?.parent;
        if (!s || !parent) break;
        pos = add(pos, s.pos);
        vel = add(vel, s.vel);
        at = parent;
      }
      return { pos, vel, at };
    };
    const down = climb(name, (at) => above.has(at));
    const up = climb(this.launchBody, (at) => at === down.at);
    return {
      pos: sub(down.pos, up.pos),
      vel: sub(down.vel, up.vel),
    };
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
   * About the star itself nothing hides it. `undefined` with no star listed,
   * and at the star's own centre.
   */
  star(
    current: string,
    pos: Vec3,
    t: number,
  ):
    | {
        direction: Vec3;
        distance: number;
        radius: number;
        shadowed: boolean;
        light: number;
        circled: boolean;
      }
    | undefined {
    /* A body with an orbit is not the star, though the list may leave out what it orbits. */
    const star = [...this.byName.values()].find((b) => !b.parent && !b.orbit);
    const body = this.byName.get(current);
    if (!star || !body) return undefined;
    const toStar = sub(
      this.fromRoot(star.name, t),
      add(this.fromRoot(current, t), pos),
    );
    const distance = length(toStar);
    if (!(distance > 0)) return undefined;
    const direction = scale(toStar, 1 / distance);
    const along = dot(pos, direction);
    const circled = star.name === current;
    const shadowed =
      !circled &&
      along < 0 &&
      length(sub(pos, scale(direction, along))) < body.radius;
    const lightAt = () =>
      (length(
        sub(this.fromRoot(star.name, t), this.fromRoot(this.launchBody, t)),
      ) /
        distance) **
      2;
    return {
      direction,
      distance,
      radius: star.radius,
      shadowed,
      /* Worked out when read: about the star it is the one figure that asks where the launch body is. */
      get light() {
        return lightAt();
      },
      circled,
    };
  }

  /** The star's radius in metres, or `undefined` when the system has no star. */
  get starRadius(): number | undefined {
    return [...this.byName.values()].find((b) => !b.parent)?.radius;
  }

  /**
   * Where the body `name`, or the planet it circles, is on its orbit about
   * the star at run time `t`: its true anomaly in degrees, its eccentricity,
   * and its distance between periapsis (0) and apoapsis (1). `undefined` for
   * the star, or a body whose place is not known.
   */
  starOrbit(
    name: string,
    t: number,
  ):
    | { trueAnomalyDeg: number; eccentricity: number; share: number }
    | undefined {
    let at = this.byName.get(name);
    while (at?.parent && this.byName.get(at.parent)?.parent)
      at = this.byName.get(at.parent);
    if (!at?.parent) return undefined;
    const orbit = this.orbits.get(at.name);
    const s = orbit && this.stateAbout(at.name, t);
    if (!orbit || !s) return undefined;
    const r = length(s.pos);
    const ecc = orbit.ecc;
    const periapsis = orbit.sma * (1 - ecc);
    const apoapsis = orbit.sma * (1 + ecc);
    let trueAnomaly = 0;
    if (ecc > 0) {
      const cos = Math.max(
        -1,
        Math.min(1, ((orbit.sma * (1 - ecc * ecc)) / r - 1) / ecc),
      );
      trueAnomaly = Math.acos(cos);
      if (dot(s.pos, s.vel) < 0) trueAnomaly = 2 * Math.PI - trueAnomaly;
    }
    return {
      trueAnomalyDeg: trueAnomaly / DEG,
      eccentricity: ecc,
      share:
        apoapsis > periapsis ? (r - periapsis) / (apoapsis - periapsis) : 0,
    };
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
