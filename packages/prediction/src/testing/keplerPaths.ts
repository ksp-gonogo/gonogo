import { elementsFromState } from "@ksp-gonogo/sitrep-sdk/maths";
import { pathSourceStandIn } from "@ksp-gonogo/sitrep-sdk/testing";
import { orbitPeriod } from "../bodyTransfer";
import { elementsOf, type State, stateOn } from "../conic";
import type {
  CoastAnswer,
  CoastAsk,
  CoastSource,
  PathSource,
} from "../flightPaths";
import { add, length, scale, type Vec3 } from "../math";
import type { CoastReader } from "../transfer";
import type {
  PredictionEphemeris,
  PredictionSystem,
  PredictionVessel,
} from "../types";

const gravity = (pos: Vec3, mu: number): Vec3 =>
  scale(pos, -mu / length(pos) ** 3);

/** Where one-body gravity plus the ask's thrust carries `from` at `at` by `to`, stepped as the stock provider steps it. */
export function flyBurn(
  ask: CoastAsk,
  at: number,
  from: State,
  to: number,
): State {
  const burn = ask.burn ?? [];
  let { pos, vel } = from;
  let t = at;
  while (t < to - 1e-9) {
    const window = [...burn].reverse().find((w) => w.ut <= t + 1e-9);
    const next = burn.find((w) => w.ut > t + 1e-9)?.ut ?? to;
    const h = Math.min(0.5, to - t, next - t);
    const accel = (p: Vec3, time: number): Vec3 => {
      if (!window) return gravity(p, ask.mu);
      const mass = window.mass - (window.massFlow / 1_000) * (time - window.ut);
      return add(gravity(p, ask.mu), scale(window.force, 1 / mass));
    };
    const k1r = vel;
    const k1v = accel(pos, t);
    const k2r = add(vel, scale(k1v, h / 2));
    const k2v = accel(add(pos, scale(k1r, h / 2)), t + h / 2);
    const k3r = add(vel, scale(k2v, h / 2));
    const k3v = accel(add(pos, scale(k2r, h / 2)), t + h / 2);
    const k4r = add(vel, scale(k3v, h));
    const k4v = accel(add(pos, scale(k3r, h)), t + h);
    pos = add(
      pos,
      scale(add(add(k1r, scale(k2r, 2)), add(scale(k3r, 2), k4r)), h / 6),
    );
    vel = add(
      vel,
      scale(add(add(k1v, scale(k2v, 2)), add(scale(k3v, 2), k4v)), h / 6),
    );
    t += h;
  }
  return { pos, vel };
}

const KERBIN_INDEX = 1;
const MUN_INDEX = 2;
const KERBIN_MU = 3_531_600_000_000;
/* The Mun on the stock provider's conic, which the stand-in reads a path about the Mun from. */
const MUN_ORBIT = elementsOf(
  {
    sma: 12_000_000,
    ecc: 0,
    inc: 0,
    lan: 0,
    argPe: 0,
    meanAnomalyAtEpoch: 1.70000004768372,
    epoch: 0,
  },
  KERBIN_MU,
);

/** The ask read about the body it names, on the bodies' own conics, as the stock provider answers it. */
function answerAbout(
  ask: CoastAsk,
  centre: number,
  points: Points,
): CoastAnswer {
  const sign =
    ask.bodyIndex === KERBIN_INDEX && centre === MUN_INDEX
      ? -1
      : ask.bodyIndex === MUN_INDEX && centre === KERBIN_INDEX
        ? 1
        : 0;
  const own =
    sign === 0
      ? undefined
      : answer({ ...ask, centreBodyIndex: undefined }, points);
  if (!own || own.kind === "refused")
    return (
      own ?? {
        kind: "refused",
        refusal:
          "The body table has no conic between the craft's body and the one asked about.",
        stillWorking: false,
      }
    );
  return {
    ...own,
    kind: "analytic",
    centreBodyIndex: centre,
    states: own.states.map((s) => {
      const mun = stateOn(MUN_ORBIT, s.ut);
      return {
        ut: s.ut,
        pos: add(s.pos, scale(mun.pos, sign)),
        vel: add(s.vel, scale(mun.vel, sign)),
      };
    }),
  };
}

/** The indices of the first and last points an answer returns, of the whole spread the ask names. */
interface Points {
  first: number;
  last: number;
}

/* The ask's points from `first` to `last`, each worked out only when it is returned or a burn needs it to step on from. */
function answer(ask: CoastAsk, points: Points): CoastAnswer {
  if (
    ask.centreBodyIndex !== undefined &&
    ask.centreBodyIndex !== ask.bodyIndex
  )
    return answerAbout(ask, ask.centreBodyIndex, points);
  const count = Math.max(2, ask.maxPoints);
  const start: State = { pos: ask.pos, vel: ask.vel };
  /* A coast's points start where the ask says, spread in time whatever spacing it asks for. */
  const from = ask.burn ? ask.ut : (ask.fromUt ?? ask.ut);
  const utOf = (i: number) =>
    i === 0 ? from : from + ((ask.toUt - from) * i) / (count - 1);
  const last = Math.min(points.last, count - 1);
  const states: ({ ut: number } & State)[] = [];
  if (ask.burn) {
    let at = from;
    let state = start;
    for (let i = 0; i <= last; i++) {
      const ut = utOf(i);
      if (i > 0) state = flyBurn(ask, at, state, ut);
      at = ut;
      if (i >= points.first) states.push({ ut, ...state });
    }
  } else {
    const along = coastFrom(start, ask.mu);
    for (let i = points.first; i <= last; i++) {
      const ut = utOf(i);
      const dt = ut - ask.ut;
      states.push({ ut, ...(dt === 0 ? start : along(dt)) });
    }
  }
  return {
    kind: ask.burn ? "integrated" : "analytic",
    centreBodyIndex: ask.bodyIndex,
    states,
  };
}

/* Only the points the ask names, as the game sends them. */
function windowed(ask: CoastAsk): CoastAnswer {
  return answer(ask, {
    first: ask.firstPoint ?? 0,
    last: ask.lastPoint ?? Number.POSITIVE_INFINITY,
  });
}

/** A stand-in for the stock Kepler provider, for tests that fly without the game. */
export const keplerPaths: CoastSource = {
  paths: (asks) => Promise.resolve(asks.map(windowed)),
};

/** The stand-in's answer for a search's candidate coast about a body of `mu`, by body name. */
export const keplerCoast =
  (muOf: (body: string) => number): CoastReader =>
  async (body, s, t) => {
    const along = coastFrom(s, muOf(body));
    return (at) => {
      const dt = at - t;
      return dt === 0 ? s : along(dt);
    };
  };

/** The stand-in as a whole provider, placing the bodies on their listed orbits as the stock provider does. */
export const keplerSource: PathSource = {
  ...keplerPaths,
  bodies: (ask, listed) => {
    // A body asked about itself is asked only for how it turns, which the SDK's stand-in answers as stock does.
    if (ask.bodyIndex === ask.centreBodyIndex)
      return pathSourceStandIn.bodies(ask, listed);
    const orbit = listed?.orbit;
    const parentMu = listed?.parentMu;
    return Promise.resolve(
      orbit !== undefined && parentMu !== undefined
        ? {
            kind: "states",
            states: ask.uts.map((ut) => ({
              ut,
              ...stateOn(elementsOf(orbit, parentMu), ut),
              ...(listed?.turning
                ? { orientation: turnedAbout(listed.turning, ut) }
                : {}),
            })),
          }
        : {
            kind: "refused",
            refusal:
              "The stand-in provider places a body only from the orbit the game lists for it.",
          },
    );
  },
};

/** Where a craft coasting from `s` under a body of `mu` alone is `dt` seconds later. */
export function coast(s: State, mu: number, dt: number): State {
  if (dt === 0) return s;
  return coastFrom(s, mu)(dt);
}

/* Where a craft coasting from `s` is any number of seconds later, its conic worked out once for all of them. */
function coastFrom(s: State, mu: number): (dt: number) => State {
  const elements = elementsFromState(
    { position: s.pos, velocity: s.vel },
    mu,
    0,
  );
  return (dt) => stateOn(elements, dt);
}

/** Seconds ahead of the run's start the stand-in's table of places reaches. */
const PLACES_SPAN = 3_456_000;
/** Points the stand-in's table holds for each turn of a body about its parent. */
const PLACES_PER_ORBIT = 600;

/**
 * The stand-in provider's table of where each body, and each other craft
 * named, is over the run: each on its own conic, as the stock provider places
 * them. A test that flies without asking a provider takes its places from here.
 */
export function conicPlaces(
  system: PredictionSystem,
  vessels: readonly PredictionVessel[] = [],
  span = PLACES_SPAN,
): PredictionEphemeris {
  const byName = new Map(system.bodies.map((b) => [b.name, b]));
  const table = (elements: ReturnType<typeof elementsOf>, period: number) => {
    const step = Math.max(1, period / PLACES_PER_ORBIT);
    const count = Math.ceil(span / step) + 1;
    return Array.from({ length: count }, (_, i) => {
      const ut = system.ut + Math.min(span, i * step);
      return { ut, ...stateOn(elements, ut) };
    });
  };
  const bodies: Record<string, { ut: number; pos: Vec3; vel: Vec3 }[]> = {};
  for (const body of system.bodies) {
    const parent = body.parent ? byName.get(body.parent) : undefined;
    if (!body.orbit || !parent) continue;
    bodies[body.name] = table(
      elementsOf(body.orbit, parent.mu),
      orbitPeriod(body.orbit.sma, parent.mu),
    );
  }
  const craft: Record<string, { ut: number; pos: Vec3; vel: Vec3 }[]> = {};
  for (const vessel of vessels) {
    const about = byName.get(vessel.about);
    if (!about) continue;
    const elements = elementsOf(vessel.orbit, about.mu);
    const period =
      vessel.orbit.sma > 0 ? orbitPeriod(vessel.orbit.sma, about.mu) : span;
    craft[vessel.name] = table(elements, period);
  }
  return { bodies, analyticBodies: bodies, vessels: craft };
}

/** The turn about +Z a body listed with `turning` has at `ut`, as the stock provider answers it. */
function turnedAbout(
  turning: { period: number; initialRotation: number },
  ut: number,
): readonly [number, number, number, number] {
  const half =
    (((turning.initialRotation + (360 * ut) / turning.period) % 360) *
      Math.PI) /
    360;
  return [0, 0, Math.sin(half), Math.cos(half)];
}
