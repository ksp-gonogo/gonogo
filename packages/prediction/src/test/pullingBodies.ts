import type { CoastAnswer, CoastAsk, PathSource } from "@ksp-gonogo/sitrep-sdk";
import type { State } from "../conic";
import { add, dot, length, scale, sub, type Vec3, ZERO } from "../math";
import { keplerSource } from "../testing/keplerPaths";
import type { SystemBody } from "../types";
import { stockSystem } from "./system";

/** Seconds between the bodies' tabled places. */
const STEP = 60;
/** The longest step a craft takes, and the share of its fall time about the nearest body a step may be. */
const LONGEST = 60;
const SHARE = 0.012;
/** The longest path one answer covers, in seconds: a provider that integrates answers for a month at most. */
const MOST_AT_ONCE = 2_592_000;
/** The longest step under thrust, in seconds. */
const BURNING = 1;

const less = (s: State, from: State): State => ({
  pos: sub(s.pos, from.pos),
  vel: sub(s.vel, from.vel),
});
const plus = (s: State, onto: State): State => ({
  pos: add(s.pos, onto.pos),
  vel: add(s.vel, onto.vel),
});

/** One fourth-order Runge-Kutta step of `h` seconds. */
function rk4(
  s: State,
  t: number,
  h: number,
  pull: (pos: Vec3, t: number) => Vec3,
): State {
  const k1 = pull(s.pos, t);
  const v2 = add(s.vel, scale(k1, h / 2));
  const k2 = pull(add(s.pos, scale(s.vel, h / 2)), t + h / 2);
  const v3 = add(s.vel, scale(k2, h / 2));
  const k3 = pull(add(s.pos, scale(v2, h / 2)), t + h / 2);
  const v4 = add(s.vel, scale(k3, h));
  const k4 = pull(add(s.pos, scale(v3, h)), t + h);
  const mean = (a: Vec3, b: Vec3, c: Vec3, d: Vec3) =>
    scale(add(add(a, d), scale(add(b, c), 2)), h / 6);
  return {
    pos: add(s.pos, mean(s.vel, v2, v3, v4)),
    vel: add(s.vel, mean(k1, k2, k3, k4)),
  };
}

/** The cubic through two states `h` seconds apart, `x` of the way from the first. */
function between(a: State, b: State, h: number, x: number): State {
  const x2 = x * x;
  const x3 = x2 * x;
  const mix = (p0: number, v0: number, p1: number, v1: number): Vec3 =>
    add(
      add(scale(a.pos, p0), scale(a.vel, v0)),
      add(scale(b.pos, p1), scale(b.vel, v1)),
    );
  return {
    pos: mix(
      2 * x3 - 3 * x2 + 1,
      (x3 - 2 * x2 + x) * h,
      3 * x2 - 2 * x3,
      (x3 - x2) * h,
    ),
    vel: mix(
      (6 * x2 - 6 * x) / h,
      3 * x2 - 4 * x + 1,
      (6 * x - 6 * x2) / h,
      3 * x2 - 2 * x,
    ),
  };
}

/**
 * The stock Sun, Kerbin and Mun as point masses that all pull on each other
 * and on the craft, starting where the stock orbits put them at `ut`. A body is
 * named by its index in the stock table, and every state is on the game's axes.
 */
export class PullingBodies implements PathSource {
  private constructor(
    private readonly ut: number,
    private readonly mus: readonly number[],
    /** Each body's state about Kerbin, a row every {@link STEP} seconds. */
    private readonly rows: State[][],
    /** The longest step a craft takes, in seconds. */
    private readonly longest: number,
  ) {}

  /** `more` adds bodies after the stock ones, and `longest` lets a craft far from every body take longer steps. */
  static async from(
    ut: number,
    more: readonly SystemBody[] = [],
    longest = LONGEST,
  ): Promise<PullingBodies> {
    const bodies = [...stockSystem(ut).bodies, ...more];
    const origin: State = { pos: ZERO, vel: ZERO };
    const placed: State[] = [origin];
    for (const [index, body] of bodies.entries()) {
      if (index === 0) continue;
      const parent = bodies.findIndex((b) => b.name === body.parent);
      const answer = await keplerSource.bodies(
        {
          bodyIndex: index,
          centreBodyIndex: parent,
          uts: [ut],
          answer: "accurate",
        },
        { orbit: body.orbit, parentMu: bodies[parent].mu },
      );
      if (answer.kind !== "states") throw new Error(answer.refusal);
      placed.push(plus(answer.states[0], placed[parent]));
    }
    const home = placed[1];
    return new PullingBodies(
      ut,
      bodies.map((b) => b.mu),
      [placed.map((s) => less(s, home))],
      longest,
    );
  }

  /** The state of the body at `index` about Kerbin at game time `ut`. */
  place(index: number, ut: number): State {
    const x = (ut - this.ut) / STEP;
    const row = Math.max(0, Math.floor(x));
    while (this.rows.length <= row + 1) this.tableNext();
    return between(
      this.rows[row][index],
      this.rows[row + 1][index],
      STEP,
      x - row,
    );
  }

  /* All the bodies a step on, each pulled by the others where they are at that part of the step. */
  private tableNext(): void {
    const now = this.rows[this.rows.length - 1];
    const pulls = (at: readonly Vec3[]) =>
      at.map((p, i) =>
        at.reduce<Vec3>(
          (sum, q, j) =>
            i === j
              ? sum
              : add(
                  sum,
                  scale(sub(q, p), this.mus[j] / length(sub(q, p)) ** 3),
                ),
          ZERO,
        ),
      );
    const moved = (by: readonly Vec3[], h: number, from: readonly Vec3[]) =>
      from.map((p, i) => add(p, scale(by[i], h)));
    const p0 = now.map((s) => s.pos);
    const v0 = now.map((s) => s.vel);
    const k1 = pulls(p0);
    const v2 = moved(k1, STEP / 2, v0);
    const k2 = pulls(moved(v0, STEP / 2, p0));
    const v3 = moved(k2, STEP / 2, v0);
    const k3 = pulls(moved(v2, STEP / 2, p0));
    const v4 = moved(k3, STEP, v0);
    const k4 = pulls(moved(v3, STEP, p0));
    const mean = (
      from: readonly Vec3[],
      ks: readonly (readonly Vec3[])[],
      i: number,
    ) =>
      add(
        from[i],
        scale(
          add(add(ks[0][i], ks[3][i]), scale(add(ks[1][i], ks[2][i]), 2)),
          STEP / 6,
        ),
      );
    const next = now.map((_, i) => ({
      pos: mean(p0, [v0, v2, v3, v4], i),
      vel: mean(v0, [k1, k2, k3, k4], i),
    }));
    this.rows.push(next.map((s) => less(s, next[1])));
  }

  /* The pull on a craft at `pos` about Kerbin, less the pull on Kerbin itself. */
  private pull(pos: Vec3, ut: number): Vec3 {
    return this.mus.reduce<Vec3>((sum, mu, i) => {
      const body = this.place(i, ut).pos;
      const to = sub(body, pos);
      const felt = add(sum, scale(to, mu / length(to) ** 3));
      return i === 1 ? felt : sub(felt, scale(body, mu / length(body) ** 3));
    }, ZERO);
  }

  /** A craft's state about Kerbin at `until`, from `s` about Kerbin at `ut`. */
  carry(
    s: State,
    ut: number,
    until: number,
    push?: (ut: number) => Vec3,
  ): State {
    let at = ut;
    let state = s;
    while (at < until - 1e-9) {
      let h = Math.min(push ? BURNING : this.longest, until - at);
      for (const [i, mu] of this.mus.entries()) {
        const far = length(sub(state.pos, this.place(i, at).pos));
        h = Math.min(h, SHARE * Math.sqrt(far ** 3 / mu));
      }
      state = rk4(state, at, h, (pos, t) =>
        push ? add(this.pull(pos, t), push(t)) : this.pull(pos, t),
      );
      at += h;
    }
    return state;
  }

  /** Where a craft falling towards the body at `index`, from `s` about it at `ut`, comes closest to it. */
  closest(index: number, s: State, ut: number): { ut: number; radius: number } {
    return this.turn(index, s, ut, -1);
  }

  /** Where a craft climbing from the body at `index`, from `s` about it at `ut`, is furthest from it. */
  furthest(
    index: number,
    s: State,
    ut: number,
  ): { ut: number; radius: number } {
    return this.turn(index, s, ut, 1);
  }

  /* Where a craft's climb from a body stops having the sign `going`. */
  private turn(index: number, s: State, ut: number, going: 1 | -1) {
    const about = (state: State, t: number) =>
      less(state, this.place(index, t));
    const still = (state: State, t: number) => {
      const near = about(state, t);
      return dot(near.pos, near.vel) * going > 0;
    };
    let at = ut;
    let state = plus(s, this.place(index, ut));
    for (let h = LONGEST; h > 1e-4; h /= 2) {
      for (;;) {
        const next = this.carry(state, at, at + h);
        if (!still(next, at + h)) break;
        state = next;
        at += h;
      }
    }
    return { ut: at, radius: length(about(state, at).pos) };
  }

  async paths(asks: readonly CoastAsk[]): Promise<CoastAnswer[]> {
    const analytic = await keplerSource.paths(asks);
    return asks.map((ask, i) =>
      ask.analytic && analytic?.[i] ? analytic[i] : this.path(ask),
    );
  }

  private path(ask: CoastAsk): CoastAnswer {
    const centre = ask.centreBodyIndex ?? ask.bodyIndex;
    const count = Math.max(2, ask.maxPoints);
    const last = Math.min(count - 1, ask.lastPoint ?? count - 1);
    const toUt = Math.min(ask.toUt, ask.ut + MOST_AT_ONCE);
    const states: ({ ut: number } & State)[] = [];
    let at = ask.ut;
    let state = plus(ask, this.place(ask.bodyIndex, at));
    for (let i = 0; i <= last; i++) {
      const ut = ask.ut + ((toUt - ask.ut) * i) / (count - 1);
      const window = ask.burn?.filter((w) => w.ut <= at + 1e-9).at(-1);
      state = this.carry(
        state,
        at,
        ut,
        window &&
          ((t) =>
            scale(
              window.force,
              1 / (window.mass - (window.massFlow / 1_000) * (t - window.ut)),
            )),
      );
      at = ut;
      if (i >= (ask.firstPoint ?? 0))
        states.push({ ut, ...less(state, this.place(centre, ut)) });
    }
    return { kind: "integrated", centreBodyIndex: centre, states };
  }

  bodies: PathSource["bodies"] = async (ask, listed) => {
    const listedAt = await keplerSource.bodies(ask, listed);
    if (
      ask.answer !== "accurate" ||
      listedAt.kind !== "states" ||
      ask.bodyIndex === ask.centreBodyIndex
    )
      return listedAt;
    return {
      ...listedAt,
      states: listedAt.states.map((s) => ({
        ...s,
        ...less(
          this.place(ask.bodyIndex, s.ut),
          this.place(ask.centreBodyIndex, s.ut),
        ),
      })),
    };
  };
}
