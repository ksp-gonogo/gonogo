import type { State } from "./conic";
import { add, dot, length, scale, sub, type Vec3, ZERO } from "./math";

/** A body as the n-body flight pulls with it: its name, gravitational parameter, and where it is from the star at the start of the run. */
export interface PointMass {
  name: string;
  mu: number;
  pos: Vec3;
  vel: Vec3;
}

/** Seconds between two samples of the bodies' paths. */
const EPHEMERIS_STEP = 60;

/** The quintic through two ends that matches place, speed and acceleration at both, at the fraction `s` of the interval `h` from the first. */
function hermite5(
  p0: number,
  v0: number,
  a0: number,
  p1: number,
  v1: number,
  a1: number,
  h: number,
  s: number,
): { p: number; v: number } {
  const s2 = s * s;
  const s3 = s2 * s;
  const s4 = s3 * s;
  const s5 = s4 * s;
  const h00 = 1 - 10 * s3 + 15 * s4 - 6 * s5;
  const h10 = s - 6 * s3 + 8 * s4 - 3 * s5;
  const h20 = 0.5 * (s2 - 3 * s3 + 3 * s4 - s5);
  const h01 = 10 * s3 - 15 * s4 + 6 * s5;
  const h11 = -4 * s3 + 7 * s4 - 3 * s5;
  const h21 = 0.5 * (s3 - 2 * s4 + s5);
  const d00 = -30 * s2 + 60 * s3 - 30 * s4;
  const d10 = 1 - 18 * s2 + 32 * s3 - 15 * s4;
  const d20 = 0.5 * (2 * s - 9 * s2 + 12 * s3 - 5 * s4);
  const d01 = 30 * s2 - 60 * s3 + 30 * s4;
  const d11 = -12 * s2 + 28 * s3 - 15 * s4;
  const d21 = 0.5 * (3 * s2 - 8 * s3 + 5 * s4);
  return {
    p:
      h00 * p0 +
      h10 * h * v0 +
      h20 * h * h * a0 +
      h01 * p1 +
      h11 * h * v1 +
      h21 * h * h * a1,
    v:
      (d00 * p0 +
        d10 * h * v0 +
        d20 * h * h * a0 +
        d01 * p1 +
        d11 * h * v1 +
        d21 * h * h * a1) /
      h,
  };
}

interface Knot {
  t: number;
  pos: Vec3;
  vel: Vec3;
  acc: Vec3;
}

/** The state between two knots, at time `t`, from the quintic through them. */
function between(a: Knot, b: Knot, t: number): State {
  const h = b.t - a.t;
  const s = h === 0 ? 0 : (t - a.t) / h;
  const axis = (i: 0 | 1 | 2) =>
    hermite5(a.pos[i], a.vel[i], a.acc[i], b.pos[i], b.vel[i], b.acc[i], h, s);
  const x = axis(0);
  const y = axis(1);
  const z = axis(2);
  return { pos: [x.p, y.p, z.p], vel: [x.v, y.v, z.v] };
}

/** The knot at or just before `t` in a list in rising time, by halving. */
function knotBefore(knots: readonly Knot[], t: number): number {
  let lo = 0;
  let hi = knots.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (knots[mid].t <= t) lo = mid;
    else hi = mid;
  }
  return lo;
}

/**
 * The paths of a system's bodies from the start of a run, each pulled by all
 * the others as point masses: integrated once, on a fixed step, as far as a
 * run asks, and read between samples from the quintic through them. Times
 * are run time; places are from the star, on the run's axes.
 */
export class Ephemeris {
  private readonly index: Map<string, number>;
  private readonly mus: number[];
  private readonly samples: {
    t: number;
    pos: Vec3[];
    vel: Vec3[];
    acc: Vec3[];
  }[] = [];

  constructor(
    bodies: readonly PointMass[],
    /** The run time the bodies' places are given at, at or before the start of the run. */
    private readonly start = 0,
  ) {
    this.index = new Map(bodies.map((b, i) => [b.name, i]));
    this.mus = bodies.map((b) => b.mu);
    const pos = bodies.map((b) => b.pos);
    const vel = bodies.map((b) => b.vel);
    this.samples.push({ t: start, pos, vel, acc: this.pulls(pos) });
  }

  /** The bodies the flight is pulled by, by name. */
  get names(): string[] {
    return [...this.index.keys()];
  }

  has(name: string): boolean {
    return this.index.has(name);
  }

  mu(name: string): number {
    return this.mus[this.index.get(name) ?? -1] ?? 0;
  }

  private pulls(pos: readonly Vec3[]): Vec3[] {
    return pos.map((p, i) => {
      let a: Vec3 = ZERO;
      for (let j = 0; j < pos.length; j++) {
        if (j === i || this.mus[j] === 0) continue;
        const d = sub(pos[j], p);
        const r = length(d);
        a = add(a, scale(d, this.mus[j] / (r * r * r)));
      }
      return a;
    });
  }

  /* Fourth-order Runge-Kutta, a fixed step at a time, until the samples reach `t`. */
  private reach(t: number): void {
    for (
      let last = this.samples[this.samples.length - 1];
      last.t < t;
      last = this.samples[this.samples.length - 1]
    ) {
      const h = EPHEMERIS_STEP;
      const { pos, vel, acc } = last;
      const k1v = acc;
      const k1p = vel;
      const p2 = pos.map((p, i) => add(p, scale(k1p[i], h / 2)));
      const v2 = vel.map((v, i) => add(v, scale(k1v[i], h / 2)));
      const k2v = this.pulls(p2);
      const p3 = pos.map((p, i) => add(p, scale(v2[i], h / 2)));
      const v3 = vel.map((v, i) => add(v, scale(k2v[i], h / 2)));
      const k3v = this.pulls(p3);
      const p4 = pos.map((p, i) => add(p, scale(v3[i], h)));
      const v4 = vel.map((v, i) => add(v, scale(k3v[i], h)));
      const k4v = this.pulls(p4);
      const nextPos = pos.map((p, i) =>
        add(
          p,
          scale(
            add(add(k1p[i], scale(v2[i], 2)), add(scale(v3[i], 2), v4[i])),
            h / 6,
          ),
        ),
      );
      const nextVel = vel.map((v, i) =>
        add(
          v,
          scale(
            add(add(k1v[i], scale(k2v[i], 2)), add(scale(k3v[i], 2), k4v[i])),
            h / 6,
          ),
        ),
      );
      this.samples.push({
        t: last.t + h,
        pos: nextPos,
        vel: nextVel,
        acc: this.pulls(nextPos),
      });
    }
  }

  /** Where the named body is at run time `t`, from the star. */
  state(name: string, t: number): State | undefined {
    const i = this.index.get(name);
    if (i === undefined) return undefined;
    this.reach(t + EPHEMERIS_STEP);
    const k = Math.min(
      Math.max(0, Math.floor((t - this.start) / EPHEMERIS_STEP)),
      this.samples.length - 2,
    );
    const a = this.samples[k];
    const b = this.samples[k + 1];
    return between(
      { t: a.t, pos: a.pos[i], vel: a.vel[i], acc: a.acc[i] },
      { t: b.t, pos: b.pos[i], vel: b.vel[i], acc: b.acc[i] },
      t,
    );
  }

  /**
   * The pull on a craft at `r` from the body `about`'s centre at run time
   * `t`, as felt in that body's frame, which falls with the body: the body's
   * own pull, and each other body's pull on the craft less its pull on the
   * body.
   */
  acceleration(about: string, r: Vec3, t: number): Vec3 {
    const centre = this.state(about, t);
    let a = scale(r, -this.mu(about) / length(r) ** 3);
    if (!centre) return a;
    for (const [name, i] of this.index) {
      if (name === about || this.mus[i] === 0) continue;
      const other = this.state(name, t);
      if (!other) continue;
      const d = sub(other.pos, centre.pos);
      const toCraft = sub(d, r);
      const far = length(toCraft);
      const dd = length(d);
      a = add(
        a,
        scale(
          sub(
            scale(toCraft, 1 / (far * far * far)),
            scale(d, 1 / (dd * dd * dd)),
          ),
          this.mus[i],
        ),
      );
    }
    return a;
  }
}

/* Dormand-Prince 5(4) coefficients. */
const C = [0, 1 / 5, 3 / 10, 4 / 5, 8 / 9, 1, 1] as const;
const A: readonly (readonly number[])[] = [
  [],
  [1 / 5],
  [3 / 40, 9 / 40],
  [44 / 45, -56 / 15, 32 / 9],
  [19372 / 6561, -25360 / 2187, 64448 / 6561, -212 / 729],
  [9017 / 3168, -355 / 33, 46732 / 5247, 49 / 176, -5103 / 18656],
  [35 / 384, 0, 500 / 1113, 125 / 192, -2187 / 6784, 11 / 84],
];
const B5 = [35 / 384, 0, 500 / 1113, 125 / 192, -2187 / 6784, 11 / 84, 0];
const B4 = [
  5179 / 57600,
  0,
  7571 / 16695,
  393 / 640,
  -92097 / 339200,
  187 / 2100,
  1 / 40,
];

/** Metres and m/s a step of a craft's coast may be off by. */
const POSITION_TOLERANCE = 0.1;
const SPEED_TOLERANCE = 1e-4;

/**
 * A craft's coast about the body `about` under every body's pull, from `s` at
 * run time `t0` to `t0 + span`, as a path that can be read at any time in
 * between. Integrated by Dormand-Prince 5(4) to a metre a step, with each
 * step's ends kept, and read between them from the quintic through them.
 */
export function nbodyPath(
  ephemeris: Ephemeris,
  about: string,
  s: State,
  t0: number,
  span: number,
): (t: number) => State {
  const accel = (r: Vec3, t: number) => ephemeris.acceleration(about, r, t);
  const knots: Knot[] = [
    { t: t0, pos: s.pos, vel: s.vel, acc: accel(s.pos, t0) },
  ];
  let pos = s.pos;
  let vel = s.vel;
  let t = t0;
  const end = t0 + span;
  const r0 = length(pos);
  let h = Math.min(span, Math.max(1, (0.01 * r0) / Math.max(length(vel), 1)));
  for (let steps = 0; t < end && steps < 100_000; steps++) {
    h = Math.min(h, end - t);
    const kp: Vec3[] = [];
    const kv: Vec3[] = [];
    for (let stage = 0; stage < 7; stage++) {
      let p = pos;
      let v = vel;
      for (let j = 0; j < stage; j++) {
        const w = A[stage][j];
        if (w === 0) continue;
        p = add(p, scale(kp[j], h * w));
        v = add(v, scale(kv[j], h * w));
      }
      kp.push(v);
      kv.push(accel(p, t + C[stage] * h));
    }
    let p5 = pos;
    let v5 = vel;
    let p4 = pos;
    let v4 = vel;
    for (let j = 0; j < 7; j++) {
      p5 = add(p5, scale(kp[j], h * B5[j]));
      v5 = add(v5, scale(kv[j], h * B5[j]));
      p4 = add(p4, scale(kp[j], h * B4[j]));
      v4 = add(v4, scale(kv[j], h * B4[j]));
    }
    const err = Math.max(
      length(sub(p5, p4)) / POSITION_TOLERANCE,
      length(sub(v5, v4)) / SPEED_TOLERANCE,
    );
    if (err > 1 && h > 1e-3) {
      h *= Math.max(0.2, 0.9 * err ** -0.2);
      continue;
    }
    t += h;
    pos = p5;
    vel = v5;
    knots.push({ t, pos, vel, acc: kv[6] });
    h *= Math.min(5, 0.9 * Math.max(err, 1e-10) ** -0.2);
  }
  return (at: number) => {
    if (at <= knots[0].t) return { pos: knots[0].pos, vel: knots[0].vel };
    const last = knots[knots.length - 1];
    if (at >= last.t) return { pos: last.pos, vel: last.vel };
    const k = knotBefore(knots, at);
    return between(knots[k], knots[k + 1], at);
  };
}

/** The radial speed of a state: positive moving away from the body's centre. */
export const radialSpeed = (s: State): number =>
  dot(s.pos, s.vel) / length(s.pos);
