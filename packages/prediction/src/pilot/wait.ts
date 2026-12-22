import type { SolarSystem, State } from "../conic";
import {
  NO_PROVIDER,
  type PathedState,
  PathReader,
  PathRefused,
  type PathStart,
  turnAlong,
} from "../flightPaths";
import { cross, DEG, dot, length, normalize } from "../math";
import type { PilotState } from "../providers";
import type { Apsis } from "../suppliedCoast";
import type { PlanStep } from "../types";
import {
  CORE_STEPS,
  quantityInput as qty,
  stringInput as str,
  waitUntil,
} from "./stepVocabulary";

const { wait: WAIT, manual: MANUAL } = CORE_STEPS;

/** The step kinds that hold a craft in flight on its path until a time or a condition. */
export const WAIT_KINDS: ReadonlySet<string> = new Set([WAIT.id, MANUAL.id]);

/**
 * How long a step that holds the craft for a time asks it to, as seconds from
 * when the step starts or as a game time in UT seconds. A manual step names
 * one only when its `duration` or its `ut` is set, the duration first.
 * `undefined` for a step that names no time.
 */
export function timedHold(
  step: PlanStep,
): { duration: number } | { ut: number } | undefined {
  const until = waitUntil(step);
  if (until === "time elapsed") {
    const duration = qty(step, WAIT, "duration", "s");
    return duration === undefined
      ? undefined
      : { duration: Math.max(0, duration) };
  }
  if (until === "game time") {
    const ut = qty(step, WAIT, "ut", "ut");
    return ut === undefined ? undefined : { ut };
  }
  if (step.kind === MANUAL.id) {
    const duration = qty(step, MANUAL, "duration", "s");
    if (duration !== undefined) return { duration: Math.max(0, duration) };
    const ut = qty(step, MANUAL, "ut", "ut");
    if (ut !== undefined) return { ut };
  }
  return undefined;
}

/** What a wait reads of the run beyond the craft's own state. */
export interface WaitContext {
  /** The gravitational parameter of the body the craft is about. */
  mu: number;
  /** The radius of that body. */
  radius: number;
  /** The game time the run started at, in UT seconds, when the bodies are known. */
  startUt: number | undefined;
  system: SolarSystem | undefined;
  /** Run seconds past which a wait that has not ended is given up. */
  horizon: number;
}

/** Seconds a search along the path steps at most, so no crossing is stepped over. */
const LONGEST_STEP = 600;
/** Steps a search takes per orbit, at least. */
const STEPS_PER_ORBIT = 120;
/** Seconds to which a crossing is narrowed. */
const NARROW = 0.5;

/** The signed angle from `a` to `b` about `axis`, in degrees, from -180 to 180. */
function angleAbout(a: State["pos"], b: State["pos"], axis: State["pos"]) {
  return Math.atan2(dot(normalize(axis), cross(a, b)), dot(a, b)) / DEG;
}

/** The difference `a - b` of two angles in degrees, wrapped to -180 to 180. */
const wrap = (d: number) => ((((d + 180) % 360) + 360) % 360) - 180;

/**
 * The first run time after `t0`, within the context's horizon, at which
 * `sign` along the craft's coast changes from what it is at `from`, narrowed
 * to a fraction of a second. `undefined` when it does not change, or the
 * provider's path stops first.
 */
async function changeFrom(
  from: State,
  t0: number,
  ctx: WaitContext,
  sign: (state: State, t: number) => number,
  read: (t: number) => Promise<State | undefined>,
): Promise<number | undefined> {
  const r = length(from.pos);
  const energy = dot(from.vel, from.vel) / 2 - ctx.mu / r;
  const sma = energy < 0 ? -ctx.mu / (2 * energy) : r;
  const period = 2 * Math.PI * Math.sqrt(sma ** 3 / ctx.mu);
  const step = Math.min(LONGEST_STEP, period / STEPS_PER_ORBIT);
  const now = sign(from, t0);
  let before = 0;
  for (let dt = step; t0 + dt <= ctx.horizon; dt += step) {
    const there = await read(t0 + dt);
    if (!there) return undefined;
    if (sign(there, t0 + dt) !== now) {
      let lo = before;
      let hi = dt;
      while (hi - lo > NARROW) {
        const mid = (lo + hi) / 2;
        const middle = await read(t0 + mid);
        if (middle && sign(middle, t0 + mid) === now) lo = mid;
        else hi = mid;
      }
      return t0 + hi;
    }
    before = dt;
  }
  return undefined;
}

/** A wait whose end cannot be worked out for want of something that is not known, with what that is. */
export interface WaitNotKnown {
  notKnown: string;
}

/* Thrown from inside a search to end it with a {@link WaitNotKnown}. */
class NotKnown extends Error {}

/**
 * The run time a wait step ends at, worked out when the craft reaches it,
 * `undefined` when it would not end inside the context's horizon, or what is
 * not known that the end is worked out from. A wait for a sphere change is
 * not worked out here: it ends when the craft's body does.
 */
export function waitEnd(
  step: PlanStep,
  s: PathedState,
  ctx: WaitContext,
):
  | number
  | undefined
  | WaitNotKnown
  | Promise<number | undefined | WaitNotKnown> {
  const hold = timedHold(step);
  if (hold && "duration" in hold) return s.t + hold.duration;
  if (hold) {
    if (ctx.startUt === undefined)
      return step.kind === MANUAL.id ? s.t : undefined;
    return Math.max(s.t, hold.ut - ctx.startUt);
  }
  const at = waitUntil(step);
  if (at === "time elapsed" || at === "game time") return undefined;
  /* A manual step with no time passes at once. */
  if (step.kind === MANUAL.id) return s.t;
  if (at === "apoapsis" || at === "periapsis") return apsisEnd(at, s, ctx);
  return searched(step, s, ctx);
}

/** Seconds of path asked for to see whether the provider integrates it. */
const FIRST_STRETCH = 3_600;

/**
 * The run time the craft next reaches `apsis`: where it turns on the
 * provider's path when the provider integrates it, and the conic's own figure
 * when the path is that conic. A craft held on the ground stands at an apsis
 * already.
 */
function apsisEnd(
  apsis: Apsis,
  s: PathedState,
  ctx: WaitContext,
): number | undefined | Promise<number | undefined> {
  const onConic = apsis === "apoapsis" ? s.timeToApoapsis : s.timeToPeriapsis;
  if (onConic === 0) return s.t;
  return apsisOnPath(apsis, s, ctx, onConic);
}

async function apsisOnPath(
  apsis: Apsis,
  s: PathedState,
  ctx: WaitContext,
  onConic: number | undefined,
): Promise<number | undefined> {
  const ask = s.askPath;
  if (!ask) throw new PathRefused(NO_PROVIDER);
  const from: PathStart = {
    t: s.t,
    body: s.body,
    pos: s.position,
    vel: s.velocity,
  };
  const first = await ask(from, s.t + FIRST_STRETCH);
  if (first.kind === "refused") throw new PathRefused(first.refusal);
  if (!first.path.integrated)
    return onConic === undefined ? undefined : s.t + onConic;
  const turn = await turnAlong(
    ask,
    from,
    apsis,
    { mu: ctx.mu, soi: ctx.system?.body(s.body)?.soi },
    { held: first.path },
  );
  return turn?.t;
}

/** A wait that ends where something changes along the provider's path of the craft's coast. */
async function searched(
  step: PlanStep,
  s: PathedState,
  ctx: WaitContext,
): Promise<number | undefined | WaitNotKnown> {
  try {
    return await searchedFor(step, s, ctx);
  } catch (e) {
    if (e instanceof NotKnown) return { notKnown: e.message };
    throw e;
  }
}

async function searchedFor(
  step: PlanStep,
  s: PathedState,
  ctx: WaitContext,
): Promise<number | undefined> {
  const along = new PathReader({
    t: s.t,
    body: s.body,
    pos: s.position,
    vel: s.velocity,
  });
  const read = (t: number) => along.at(s, t);
  const firstChange = (sign: (state: State, t: number) => number) =>
    changeFrom({ pos: s.position, vel: s.velocity }, s.t, ctx, sign, read);
  const until = waitUntil(step);
  if (until === "altitude") {
    const wanted = qty(step, WAIT, "altitude", "m");
    if (wanted === undefined) return undefined;
    const side = (state: State) =>
      Math.sign(length(state.pos) - ctx.radius - wanted);
    const direction = str(step, WAIT, "direction");
    if (direction !== "rising" && direction !== "falling")
      return firstChange(side);
    /*
     * With a direction the wait ends at the first crossing that goes that way:
     * a crossing the other way is passed over and the search goes on from it.
     */
    let from: State = { pos: s.position, vel: s.velocity };
    let t0 = s.t;
    for (let tries = 0; tries < 4; tries += 1) {
      const met = await changeFrom(from, t0, ctx, side, read);
      if (met === undefined) return undefined;
      const there = await read(met);
      if (!there) return undefined;
      if (side(there) > 0 === (direction === "rising")) return met;
      from = there;
      t0 = met;
    }
    return undefined;
  }
  if (until === "phase angle") {
    const target = str(step, WAIT, "to");
    const wanted = qty(step, WAIT, "angle", "°");
    const system = ctx.system;
    const goal = target ? system?.body(target) : undefined;
    if (!system || !goal || wanted === undefined) return undefined;
    /*
     * The angle is the craft's to a target that orbits the body the craft is
     * about, or the body's own to a target beside it about their parent: the
     * angle a transfer to it is timed by. It counts in the direction of motion.
     */
    const around = goal.parent === s.body;
    const parent = system.body(s.body)?.parent;
    if (!around && goal.parent !== parent) return undefined;
    const phase = (state: State, t: number) => {
      const target = system.stateAbout(goal.name, t);
      const home = around ? state : system.stateAbout(s.body, t);
      if (!target || !home)
        throw new NotKnown(`The phase angle to ${goal.name} is not known`);
      if (around)
        return angleAbout(state.pos, target.pos, cross(state.pos, state.vel));
      return angleAbout(home.pos, target.pos, cross(home.pos, home.vel));
    };
    /*
     * The difference to the angle wanted changes sign where it is met, and
     * also where it wraps round at half a turn: a crossing of the second kind
     * is passed over and the search goes on from it.
     */
    const off = (state: State, t: number) => wrap(phase(state, t) - wanted);
    const side = (state: State, t: number) => Math.sign(off(state, t));
    let from: State = { pos: s.position, vel: s.velocity };
    let t0 = s.t;
    for (let tries = 0; tries < 4; tries += 1) {
      const met = await changeFrom(from, t0, ctx, side, read);
      if (met === undefined) return undefined;
      const there = await read(met);
      if (!there) return undefined;
      if (Math.abs(off(there, met)) < 90) return met;
      from = there;
      t0 = met;
    }
    return undefined;
  }
  {
    const at = until;
    if (at === "ascending node" || at === "descending node") {
      /* The craft crosses the equator going north at the ascending node and south at the descending one, so the second crossing is taken when the first goes the other way. */
      const north = at === "ascending node";
      const side = (state: State) => Math.sign(state.pos[2]);
      const from: State = { pos: s.position, vel: s.velocity };
      const first = await changeFrom(from, s.t, ctx, side, read);
      if (first === undefined) return undefined;
      const there = await read(first);
      if (!there) return undefined;
      if (there.vel[2] > 0 === north) return first;
      return changeFrom(there, first, ctx, side, read);
    }
    if (at === "sunlight" || at === "shadow") {
      const system = ctx.system;
      if (!system) return undefined;
      const wantLit = at === "sunlight";
      const litNow = litAt(system, s.body, s.position, s.t);
      if (litNow === wantLit) return s.t;
      /* About the star the light never changes, and with no star listed it is not known, so the wait does not end. */
      const star = system.star(s.body, s.position, s.t);
      if (!star || star.circled) return undefined;
      const lit = (state: State, t: number) =>
        litAt(system, s.body, state.pos, t) ? 1 : 0;
      return firstChange(lit);
    }
  }
  return undefined;
}

/**
 * Whether a craft at `pos` about `body` at run time `t` is in the star's
 * light: always about the star itself, where no body casts a shadow, and
 * `undefined` with no star listed.
 */
export function litAt(
  system: SolarSystem,
  body: string,
  pos: State["pos"],
  t: number,
): boolean | undefined {
  const star = system.star(body, pos, t);
  if (star) return !star.shadowed;
  const about = system.body(body);
  return about && !about.parent ? true : undefined;
}

/** True for a wait that ends when the craft passes into another body's sphere of influence. */
export const waitsForSphere = (step: PlanStep): boolean =>
  waitUntil(step) === "sphere change";
