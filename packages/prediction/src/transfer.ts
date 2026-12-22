import {
  type BodyTransferPlan,
  burnFrom,
  type EncounterAsk,
  type MoonTransferInput,
  orbitPeriod,
  planMoonTransferOn,
  type StateLike,
  velocityAfterBurn,
} from "./bodyTransfer";
import {
  periapsisRadius,
  type SolarSystem,
  type State,
  timeToPeriapsis,
} from "./conic";
import {
  conicOf,
  type Encounter,
  encounterOn,
  signedPeriapsis,
} from "./encounter";
import { Unread } from "./flightPaths";
import {
  add,
  cross,
  dot,
  length,
  normalize,
  scale,
  sub,
  type Vec3,
} from "./math";

/**
 * How a search reads a candidate coast from the propagation provider: the
 * craft's state at any time from `t` to `until`, from state `s` about `body`.
 * With `stepped`, the answer may hold only the start of the coast, throwing
 * {@link Unread} past it, and read on through `readTo`: read it with
 * {@link readThrough}.
 */
export type CoastReader = (
  body: string,
  s: State,
  t: number,
  until: number,
  stepped?: boolean,
) => Promise<CoastAt>;

/** A coast's state at a run time, and for one held a stretch at a time, the way to read it further. */
export type CoastAt = ((at: number) => State) & {
  readTo?: (t: number) => Promise<void>;
  /** Asks ahead for what `use` will read, from the provider's analytic outline of the coast. */
  foresee?: (use: (along: (at: number) => State) => unknown) => Promise<void>;
  /** True once the provider has answered with a path it integrated, on which every body pulls. */
  integrated?: () => boolean;
  /** The run time the coast stops at, once it has been read to there. */
  end?: () => number | undefined;
};

/**
 * `use` run on `along`, reading `along` further each time `use` reads past
 * what it holds and running `use` again, so `use` must read nothing else that
 * changes between runs.
 */
export async function readThrough<T>(
  along: CoastAt,
  use: (along: CoastAt) => T,
): Promise<T> {
  await along.foresee?.(use);
  for (;;) {
    try {
      return use(along);
    } catch (e) {
      if (!(e instanceof Unread) || !along.readTo) throw e;
      await along.readTo(e.t);
    }
  }
}

/** What an arrival is read against: each body's own figures, and where it is about its parent at a run time. */
export type Placed = {
  body(name: string): { mu: number; radius: number; soi?: number } | undefined;
  stateAbout(name: string, t: number): State | undefined;
};

/** Seconds a closest approach is found to within. */
const CLOSEST_WITHIN = 0.05;
/** The share of the time to cover the distance left at the present speed that each step towards a closest approach takes, and the shortest step, in seconds. */
const APPROACH_SHARE = 0.05;
const APPROACH_STEP = 5;

/**
 * The state about the target at the closest approach that follows encounter
 * `e`, with `about` the craft's state about the target at a run time.
 * `undefined` where the craft is still closing at `until` or where the path ends.
 */
export function closestAfter(
  e: Encounter,
  about: (at: number) => State | undefined,
  until: number,
  end: () => number | undefined,
): Encounter | undefined {
  let closing = e;
  let passed: Encounter | undefined;
  while (!passed || passed.t - closing.t > CLOSEST_WITHIN) {
    const { pos, vel } = closing.state;
    const at = passed
      ? (closing.t + passed.t) / 2
      : closing.t +
        Math.max(APPROACH_STEP, (APPROACH_SHARE * length(pos)) / length(vel));
    const state = at <= until ? about(at) : undefined;
    if (!state || at > (end() ?? Number.POSITIVE_INFINITY)) return undefined;
    if (dot(state.pos, state.vel) < 0) closing = { t: at, state };
    else passed = { t: at, state };
  }
  return passed;
}

/**
 * How a craft coasting about `from` from state `s` at run time `t` arrives at
 * `target`, which orbits `from`, looking no further than `within` seconds
 * ahead: a state about the target whose conic has the arrival's periapsis. On
 * an analytic coast that is where it enters the target's sphere of influence.
 * On one the provider integrated, the conic there is not the path flown, so it
 * is the closest approach itself, read off the same coast.
 */
async function findArrival(
  system: Placed,
  from: string,
  s: State,
  t: number,
  target: string,
  within: number,
  coast: CoastReader,
): Promise<Encounter | undefined> {
  const soi = system.body(target)?.soi;
  const mu = system.body(from)?.mu;
  if (!soi || !mu) return undefined;
  const craftAt = await coast(from, s, t, t + within, true);
  return readThrough(craftAt, (along) => {
    const e = encounterOn(
      { soi, state: (at) => system.stateAbout(target, at) },
      along,
      t,
      within,
    );
    if (!e || !along.integrated?.()) return e;
    return closestAfter(
      e,
      (at) => {
        const body = system.stateAbout(target, at);
        const craft = along(at);
        return (
          body && {
            pos: sub(craft.pos, body.pos),
            vel: sub(craft.vel, body.vel),
          }
        );
      },
      t + within,
      () => along.end?.(),
    );
  });
}

/** A burn along the craft's path that sends it from its orbit to a body that orbits the same parent. */
export interface TransferPlan {
  /** The run time the burn is centred on. */
  at: number;
  /** The radius of the apoapsis the burn raises the orbit to, in metres. */
  apoapsis: number;
  /** The burn's Δv, in m/s, as if it were instant. */
  dv: number;
  /** The burn's Δv as a vector on the run's axes, in m/s. */
  burn: Vec3;
  /** The burn's Δv along the craft's path at the burn, in m/s, as a manoeuvre node holds it. */
  prograde: number;
  /** The burn's Δv along the craft's orbit normal at the burn, in m/s. */
  normal: number;
  /** The burn's Δv away from the body at the burn, in m/s. */
  radial: number;
  /** The run time of the periapsis at the target the burn leads to. */
  arrivalAt: number;
  /** The height of that periapsis above the target's datum, in metres. */
  arrivalPeriapsis: number;
}

/**
 * The burn that sends a craft on an orbit about `from` to `target`, a moon of
 * `from`, passing it at `arrivalAltitude` above its datum: the one solve the
 * Maneuver Planner uses, {@link planMoonTransfer}, for this run's craft and
 * bodies. The burn is reckoned as instant. Answers `undefined` when no
 * departure meets the target.
 */
export async function planTransfer(
  system: SolarSystem,
  from: string,
  s: State,
  t: number,
  target: string,
  arrivalAltitude: number,
  /** The soonest the burn can be centred on, as run time. */
  earliest: number,
  coast: CoastReader,
  /**
   * Metres above `from`'s datum the craft's periapsis is to be at once it has
   * passed the target and left its sphere, for a transfer it comes back from
   * with no burn. The target is then passed clockwise seen from its pole,
   * round the side away from `from`.
   */
  returnAltitude?: number,
  /** How the path really flown is read, and the bodies where they are on it. The burn found by the search is then aimed again on that path. */
  flown?: { system: Placed; coast: CoastReader },
): Promise<TransferPlan | undefined> {
  const parentRadius = system.body(from)?.radius ?? 0;
  const mu = system.body(from)?.mu;
  const goal = system.body(target);
  const targetAt = system.stateAbout(target, t);
  const clockwise = returnAltitude !== undefined;
  if (!mu || !goal?.soi || !goal.orbit || goal.parent !== from || !targetAt)
    return undefined;
  const orbit = conicOf(s, mu, t);
  if (!(orbit.ecc < 1) || !(orbit.sma > 0)) return undefined;
  const asState = (state: State): StateLike => ({
    position: state.pos,
    velocity: state.vel,
  });
  const period = orbitPeriod(goal.orbit.sma, goal.orbit.mu ?? mu);
  const craftPeriod = 2 * Math.PI * Math.sqrt(orbit.sma ** 3 / mu);
  /* The search reads the craft's own path many times, over the moon's whole orbit and a turn of its own either side. */
  const along = await coast(from, s, t, earliest + period + 3 * craftPeriod);
  const craft = (at: number) => asState(along(at));
  const encounter = async (ask: EncounterAsk) =>
    readThrough(
      await coast(from, ask.from, ask.t, ask.t + ask.within, true),
      (along) => encounterOn(ask.body, along, ask.t, ask.within),
    );
  const moonInput: MoonTransferInput = {
    mu,
    craftPeriod,
    nowUt: t,
    leadSeconds: earliest - t,
    periapsisAltitude: arrivalAltitude,
    ...(clockwise
      ? {
          clockwise,
          returnPeriapsisRadius: parentRadius + returnAltitude,
        }
      : {}),
    moon: {
      mu: goal.mu,
      radius: goal.radius,
      soi: goal.soi,
      period,
      state: (at) => asState(system.stateAbout(target, at) ?? targetAt),
    },
  };
  const plan = await planMoonTransferOn(
    moonInput,
    async () => craft,
    encounter,
  );
  if (!plan) return undefined;
  const onPath = flown
    ? await aimedOnPath(
        flown.system,
        from,
        await stateOnPath(flown.coast, from, s, t, plan.burnUt),
        plan,
        target,
        arrivalAltitude,
        flown.coast,
        returnAltitude,
      )
    : undefined;
  const at = onPath?.craft ?? craft(plan.burnUt);
  const chosen = onPath?.plan ?? plan;
  const velocity = velocityAfterBurn(at, chosen);
  const after = conicOf({ pos: at.position, vel: velocity }, mu, plan.burnUt);
  return {
    at: plan.burnUt,
    apoapsis: after.sma * (1 + after.ecc),
    dv: chosen.deltaV,
    burn: sub(velocity, at.velocity),
    prograde: chosen.prograde,
    normal: chosen.normal,
    radial: chosen.radial,
    arrivalAt: chosen.arrivalUt,
    arrivalPeriapsis: chosen.periapsisAltitude,
  };
}

/** The craft's state at `at` on the path really flown, or `undefined` where every body does not pull on it, since a search's own path is then the one flown. */
export async function stateOnPath(
  coast: CoastReader,
  from: string,
  s: State,
  t: number,
  at: number,
): Promise<State | undefined> {
  const path = await coast(from, s, t, at, true);
  const state = await readThrough(path, (along) => along(at));
  return path.integrated?.() ? state : undefined;
}

/** The share of its own size a burn aimed again on the flown path is found to within. */
const AIMED_AGAIN_WITHIN = 1e-6;

/**
 * The burn a search on analytic paths found, aimed again from `s`, where the
 * craft will be when it lights, on the path really flown, with the arrival that
 * path has. `undefined` with no such state, or where that path does not meet
 * the target.
 */
export async function aimedOnPath(
  system: Placed,
  from: string,
  s: State | undefined,
  plan: BodyTransferPlan,
  target: string,
  arrivalAltitude: number,
  coast: CoastReader,
  returnAltitude?: number,
): Promise<{ craft: StateLike; plan: BodyTransferPlan } | undefined> {
  const goal = system.body(target);
  if (!s || !goal) return undefined;
  const craft: StateLike = { position: s.pos, velocity: s.vel };
  const lit = { pos: s.pos, vel: velocityAfterBurn(craft, plan) };
  const within = 2 * (plan.arrivalUt - plan.burnUt);
  const along = normalize(lit.vel);
  const change =
    returnAltitude === undefined
      ? await planCorrection(
          system,
          from,
          lit,
          plan.burnUt,
          target,
          arrivalAltitude,
          within,
          coast,
          AIMED_AGAIN_WITHIN,
        ).then((c) => c && scale(along, c.dv))
      : await planReturn(
          system,
          from,
          lit,
          plan.burnUt,
          target,
          arrivalAltitude,
          returnAltitude,
          within,
          coast,
        ).then((c) => c?.burn);
  const vel = change ? add(lit.vel, change) : lit.vel;
  const met = await findArrival(
    system,
    from,
    { pos: lit.pos, vel },
    plan.burnUt,
    target,
    within,
    coast,
  );
  if (!met) return undefined;
  return {
    craft,
    plan: {
      ...burnFrom(plan.burnUt, craft, sub(vel, craft.velocity)),
      transferTime: met.t - plan.burnUt,
      arrivalUt: met.t,
      periapsisAltitude: length(met.state.pos) - goal.radius,
    },
  };
}

/** The spans of the way out a pass and the way back are looked for within. */
const THERE_AND_BACK = 2;
const RETURN_STEPS = 12;
/** Metres the pass and the return are each brought to within. */
const PASS_WITHIN = 5;
const RETURN_WITHIN = 50;
/** The burn, in m/s, each way is tried to see how the two move, and the most one step changes it by. */
const RETURN_NUDGE = 0.02;
const RETURN_STEP_MOST = 5;

/**
 * The burn, in m/s and as if instant, that has a craft coasting about `from`
 * pass `target` clockwise at `wanted` metres above its datum and then come back
 * to `back` metres above the datum of `from`, on a path every body pulls on.
 * Both are read off the one path, and a burn along the craft's path and out
 * from the body is stepped towards both by Newton's method. `miss` is how far
 * the pass is from `wanted` with no burn, and `missPerDv` how far it moves for
 * each m/s along the path. `undefined` where the path is analytic, does not
 * pass and return, or the steps do not settle.
 */
export async function planReturn(
  system: Placed,
  from: string,
  s: State,
  t: number,
  target: string,
  wanted: number,
  back: number,
  within: number,
  coast: CoastReader,
): Promise<{ burn: Vec3; miss: number; missPerDv: number } | undefined> {
  const goal = system.body(target);
  const home = system.body(from);
  const soi = goal?.soi;
  if (!goal || !home || !soi) return undefined;
  const until = t + within * THERE_AND_BACK;
  const ahead = normalize(s.vel);
  const outward = normalize(cross(ahead, normalize(cross(s.pos, s.vel))));
  const burnOf = (a: number, o: number) =>
    add(scale(ahead, a), scale(outward, o));
  const misses = async (a: number, o: number) => {
    const path = await coast(
      from,
      { pos: s.pos, vel: add(s.vel, burnOf(a, o)) },
      t,
      until,
      true,
    );
    return readThrough(path, (along) => {
      const end = () => along.end?.();
      const entry = encounterOn(
        { soi, state: (at) => system.stateAbout(target, at) },
        along,
        t,
        within,
      );
      if (!entry || !along.integrated?.()) return undefined;
      const passed = closestAfter(
        entry,
        (at) => {
          const body = system.stateAbout(target, at);
          const craft = along(at);
          return (
            body && {
              pos: sub(craft.pos, body.pos),
              vel: sub(craft.vel, body.vel),
            }
          );
        },
        until,
        end,
      );
      if (!passed) return undefined;
      let falling = { t: passed.t, state: along(passed.t) };
      while (dot(falling.state.pos, falling.state.vel) >= 0) {
        const at =
          falling.t +
          (APPROACH_SHARE * length(falling.state.pos)) /
            length(falling.state.vel);
        if (at > until || at > (end() ?? Number.POSITIVE_INFINITY))
          return undefined;
        falling = { t: at, state: along(at) };
      }
      const low = closestAfter(falling, along, until, end);
      if (!low) return undefined;
      const side = cross(low.state.pos, low.state.vel)[2] < 0 ? -1 : 1;
      return {
        pass: signedPeriapsis(passed, goal.mu) + goal.radius + wanted,
        low: side * length(low.state.pos),
        side,
      };
    });
  };
  let a = 0;
  let o = 0;
  let now = await misses(a, o);
  if (!now) return undefined;
  const miss = now.pass;
  /* The path comes back round the way it already does, so a step through the centre is not taken for one that has arrived. */
  const aim = now.side * (home.radius + back);
  let missPerDv = 0;
  for (let i = 0; i < RETURN_STEPS; i++) {
    const short = now.low - aim;
    if (Math.abs(now.pass) < PASS_WITHIN && Math.abs(short) < RETURN_WITHIN)
      return { burn: burnOf(a, o), miss, missPerDv };
    const [byA, byO] = await Promise.all([
      misses(a + RETURN_NUDGE, o),
      misses(a, o + RETURN_NUDGE),
    ]);
    if (!byA || !byO) return undefined;
    const j11 = (byA.pass - now.pass) / RETURN_NUDGE;
    const j21 = (byA.low - now.low) / RETURN_NUDGE;
    const j12 = (byO.pass - now.pass) / RETURN_NUDGE;
    const j22 = (byO.low - now.low) / RETURN_NUDGE;
    const det = j11 * j22 - j12 * j21;
    if (det === 0) return undefined;
    if (i === 0) missPerDv = Math.abs(j11);
    const da = (-now.pass * j22 + short * j12) / det;
    const dOut = (-short * j11 + now.pass * j21) / det;
    let share = Math.min(1, RETURN_STEP_MOST / Math.hypot(da, dOut));
    let next = await misses(a + da * share, o + dOut * share);
    while (!next && share > 1 / 64) {
      share /= 2;
      next = await misses(a + da * share, o + dOut * share);
    }
    if (!next) return undefined;
    a += da * share;
    o += dOut * share;
    now = next;
  }
  return undefined;
}

/**
 * The periapsis radius an encounter would have if its path came in within
 * the target's equatorial plane, from the in-plane part of its aim, signed as
 * {@link signedPeriapsis} is. It moves smoothly through a path aimed at the
 * centre, where the true periapsis of a tilted path jumps from one side to the
 * other.
 */
function inPlanePeriapsis(e: Encounter, mu: number): number {
  const aim = aimOf(e.state, mu);
  if (!aim) return signedPeriapsis(e, mu);
  const b = Math.abs(aim.across);
  return (
    (Math.sqrt(aim.focus * aim.focus + b * b) - aim.focus) *
    Math.sign(aim.across)
  );
}

/**
 * How far the periapsis a coasting craft about `from` reaches at `target` is
 * from `wanted` metres above the target's datum, signed as
 * {@link signedPeriapsis} is, or `undefined` when the craft does not meet the
 * target within `within` seconds.
 */
export async function arrivalMiss(
  system: Placed,
  from: string,
  s: State,
  t: number,
  target: string,
  wanted: number,
  within: number,
  coast: CoastReader,
  clockwise = false,
): Promise<number | undefined> {
  const goal = system.body(target);
  if (!goal) return undefined;
  const e = await findArrival(system, from, s, t, target, within, coast);
  const aimed = (goal.radius + wanted) * (clockwise ? -1 : 1);
  return e ? signedPeriapsis(e, goal.mu) - aimed : undefined;
}

/** The most Δv, in m/s, a correction on the way to a target is looked for within. */
const CORRECTION_MOST = 40;

/**
 * The Δv along the craft's path, in m/s and negative against it, that brings
 * a coasting craft's periapsis at `target` to `wanted` metres above its datum,
 * as if the burn were instant, found to within `precision` of its own size,
 * with how far the periapsis moves per m/s of it. It
 * walks from no burn along the slope of the miss, no further than
 * {@link CORRECTION_MOST}, then closes on the burn where the miss changes
 * sign, halving the span it lies in. `undefined` for none.
 */
export async function planCorrection(
  system: Placed,
  from: string,
  s: State,
  t: number,
  target: string,
  wanted: number,
  within: number,
  coast: CoastReader,
  precision: number,
  clockwise = false,
): Promise<
  | { dv: number; missPerDv: number; miss: number; resolution: number }
  | undefined
> {
  const along = normalize(s.vel);
  const miss = (dv: number) =>
    arrivalMiss(
      system,
      from,
      { pos: s.pos, vel: add(s.vel, scale(along, dv)) },
      t,
      target,
      wanted,
      within,
      coast,
      clockwise,
    );
  const NUDGE = 0.25;
  const LONGEST_STRIDE = 5;
  /* Each miss is a path asked of the game, so the two first ones go together. */
  let nudgedBy = NUDGE;
  let [atZero, nudged] = await Promise.all([miss(0), miss(nudgedBy)]);
  if (atZero === undefined) return undefined;
  if (atZero === 0) return { dv: 0, missPerDv: 0, miss: 0, resolution: 0 };
  if (nudged === undefined) {
    nudgedBy = -NUDGE;
    nudged = await miss(nudgedBy);
  }
  if (nudged === undefined) return undefined;
  const slope = (nudged - atZero) / nudgedBy;
  if (slope === 0) return undefined;
  const sign = -Math.sign(atZero) * Math.sign(slope);
  const finest = precision * Math.abs(atZero / slope);
  let lo = 0;
  let loMiss = atZero;
  let hi: number | undefined;
  let stride = Math.min(LONGEST_STRIDE, Math.abs(atZero / slope));
  while (Math.abs(lo) < CORRECTION_MOST) {
    const next = lo + sign * Math.min(stride, CORRECTION_MOST - Math.abs(lo));
    const m = await miss(next);
    if (m === undefined) {
      stride /= 2;
      if (stride < finest) return undefined;
      continue;
    }
    if (loMiss * m <= 0) {
      hi = next;
      break;
    }
    const closing = (m - loMiss) / (next - lo);
    lo = next;
    loMiss = m;
    if (closing !== 0)
      stride = Math.min(
        LONGEST_STRIDE,
        Math.max(finest, Math.abs(m / closing)),
      );
  }
  if (hi === undefined) return undefined;
  let far: number = hi;
  /*
   * Each miss is a path asked of the game, and each halving waits on the one
   * before it. So the misses of the next few halvings are asked together,
   * whichever way each halving falls: seven misses for three halvings, read
   * in the order they would have been asked one at a time.
   */
  const HALVINGS_AHEAD = 3;
  const ahead = new Map<number, Promise<number | undefined>>();
  const askAhead = (from: number, to: number, halvings: number) => {
    if (halvings === 0 || !(Math.abs(to - from) > finest)) return;
    const mid = (from + to) / 2;
    const asked = miss(mid);
    /* A miss that is never read must not throw unheard. */
    asked.catch(() => {});
    ahead.set(mid, asked);
    askAhead(from, mid, halvings - 1);
    askAhead(mid, to, halvings - 1);
  };
  while (Math.abs(far - lo) > finest) {
    const mid = (lo + far) / 2;
    if (!ahead.has(mid)) {
      ahead.clear();
      askAhead(lo, far, HALVINGS_AHEAD);
    }
    const m = await ahead.get(mid);
    if (m === undefined) break;
    if (loMiss * m <= 0) far = mid;
    else {
      lo = mid;
      loMiss = m;
    }
  }
  return {
    dv: (lo + far) / 2,
    missPerDv: Math.abs(slope),
    miss: atZero,
    resolution: finest,
  };
}

/**
 * How far a coasting craft about `from` misses `target`, as the aim of its
 * path where it comes in from far off: across, the in-plane offset from the
 * target's centre against the offset that passes `wanted` metres above the
 * datum anticlockwise seen from the pole, and out, the offset out of the
 * target's equatorial plane. Both are metres, and both move smoothly with any
 * burn. `undefined` when the craft does not meet the target within `within`
 * seconds.
 */
export async function arrivalMisses(
  system: Placed,
  from: string,
  s: State,
  t: number,
  target: string,
  wanted: number,
  within: number,
  coast: CoastReader,
  clockwise = false,
): Promise<{ across: number; out: number } | undefined> {
  const goal = system.body(target);
  if (!goal) return undefined;
  const e = await findArrival(system, from, s, t, target, within, coast);
  if (!e) return undefined;
  const aim = aimOf(e.state, goal.mu);
  if (!aim) return undefined;
  const radius = goal.radius + wanted;
  return {
    across:
      aim.across -
      Math.sqrt(radius * radius + 2 * radius * aim.focus) *
        (clockwise ? -1 : 1),
    out: aim.out,
  };
}

/** The most m/s one step of {@link planPlaneCorrection} changes the burn by. */
const STEP_MOST = 20;

/**
 * The burn, as m/s along the craft's path and across its orbit's plane
 * (along the plane's normal), that aims a coasting craft to pass `target` at
 * `wanted` metres above its datum within the target's equatorial plane, as
 * {@link arrivalMisses} measures the aim, as if the burn were instant. It
 * starts from no burn and steps toward both by Newton's method, each step
 * measured by trying small burns either way and held to {@link STEP_MOST}.
 * `undefined` when the steps do not settle within a hundred metres across
 * and a kilometre out of the plane.
 */
export async function planPlaneCorrection(
  system: Placed,
  from: string,
  s: State,
  t: number,
  target: string,
  wanted: number,
  within: number,
  coast: CoastReader,
  clockwise = false,
): Promise<{ along: number; normal: number } | undefined> {
  const along = normalize(s.vel);
  const normal = normalize(cross(s.pos, s.vel));
  const misses = (a: number, n: number) =>
    arrivalMisses(
      system,
      from,
      { pos: s.pos, vel: add(s.vel, add(scale(along, a), scale(normal, n))) },
      t,
      target,
      wanted,
      within,
      coast,
      clockwise,
    );
  let a = 0;
  let n = 0;
  let now = await misses(a, n);
  const NUDGE = 0.5;
  for (let i = 0; i < 60 && now; i++) {
    if (Math.abs(now.across) < 100 && Math.abs(now.out) < 1_000)
      return { along: a, normal: n };
    const [byA, byN] = await Promise.all([
      misses(a + NUDGE, n),
      misses(a, n + NUDGE),
    ]);
    if (!byA || !byN) return undefined;
    const j11 = (byA.across - now.across) / NUDGE;
    const j21 = (byA.out - now.out) / NUDGE;
    const j12 = (byN.across - now.across) / NUDGE;
    const j22 = (byN.out - now.out) / NUDGE;
    const det = j11 * j22 - j12 * j21;
    if (Math.abs(det) < 1e-12) return undefined;
    const da = (-now.across * j22 + now.out * j12) / det;
    const dn = (-now.out * j11 + now.across * j21) / det;
    /*
     * A step is held to a few m/s, so the burn stays the small one near the
     * path the craft is on rather than leaping to another way of meeting the
     * target, and one that loses the encounter is halved until it keeps it.
     */
    let scaleBy = Math.min(1, STEP_MOST / Math.hypot(da, dn));
    let next = await misses(a + da, n + dn);
    while (!next && scaleBy > 1 / 64) {
      scaleBy /= 2;
      next = await misses(a + da * scaleBy, n + dn * scaleBy);
    }
    if (!next) return undefined;
    a += da * scaleBy;
    n += dn * scaleBy;
    now = next;
  }
  return undefined;
}

/**
 * Where a craft on an open path about a body is aimed, from the path's own
 * figures, so it is the same wherever on the path the craft is read: the
 * offset of the line it comes in along from far off, from the body's centre,
 * split into its part in the body's equatorial plane (positive for a pass
 * anticlockwise seen from the pole) and its part out of it. `focus` is the
 * body's pull over the craft's speed from far off squared, the length the
 * offset and the periapsis are related by. `undefined` on a path that does not
 * open.
 */
function aimOf(
  s: State,
  mu: number,
): { across: number; out: number; focus: number } | undefined {
  const { pos, vel } = s;
  const h = cross(pos, vel);
  const eVec = sub(scale(cross(vel, h), 1 / mu), scale(pos, 1 / length(pos)));
  const ecc = length(eVec);
  const excess = dot(vel, vel) - (2 * mu) / length(pos);
  if (ecc <= 1 || excess <= 0) return undefined;
  const eHat = scale(eVec, 1 / ecc);
  const hHat = normalize(h);
  const incoming = add(
    scale(eHat, 1 / ecc),
    scale(cross(hHat, eHat), Math.sqrt(ecc * ecc - 1) / ecc),
  );
  const offset = scale(cross(incoming, hHat), length(h) / Math.sqrt(excess));
  const sideways = normalize(cross(incoming, [0, 0, 1]));
  const upward = cross(incoming, sideways);
  return {
    across: dot(offset, sideways),
    out: dot(offset, upward),
    focus: mu / excess,
  };
}
