import { coast, elementsOf, type State, stateOn } from "../conic";
import type {
  CoastAnswer,
  CoastAsk,
  CoastSource,
  PathSource,
} from "../flightPaths";
import { add, length, scale, type Vec3 } from "../math";
import type { CoastReader } from "../transfer";

const gravity = (pos: Vec3, mu: number): Vec3 =>
  scale(pos, -mu / length(pos) ** 3);

/* One-body gravity plus the window's thrust, stepped as the stock provider steps it. */
function flyBurn(ask: CoastAsk, at: number, from: State, to: number): State {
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
function answerAbout(ask: CoastAsk, centre: number): CoastAnswer {
  const sign =
    ask.bodyIndex === KERBIN_INDEX && centre === MUN_INDEX
      ? -1
      : ask.bodyIndex === MUN_INDEX && centre === KERBIN_INDEX
        ? 1
        : 0;
  const own =
    sign === 0 ? undefined : answer({ ...ask, centreBodyIndex: undefined });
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

function answer(ask: CoastAsk): CoastAnswer {
  if (
    ask.centreBodyIndex !== undefined &&
    ask.centreBodyIndex !== ask.bodyIndex
  )
    return answerAbout(ask, ask.centreBodyIndex);
  const count = Math.max(2, ask.maxPoints);
  const start: State = { pos: ask.pos, vel: ask.vel };
  const states = [{ ut: ask.ut, ...start }];
  let last = start;
  for (let i = 1; i < count; i++) {
    const ut = ask.ut + ((ask.toUt - ask.ut) * i) / (count - 1);
    last = ask.burn
      ? flyBurn(ask, states[i - 1].ut, last, ut)
      : coast(start, ask.mu, ut - ask.ut);
    states.push({ ut, ...last });
  }
  return {
    kind: ask.burn ? "integrated" : "analytic",
    centreBodyIndex: ask.bodyIndex,
    states,
  };
}

/** A stand-in for the stock Kepler provider, for tests that fly without the game. */
export const keplerPaths: CoastSource = {
  paths: (asks) => Promise.resolve(asks.map(answer)),
};

/** The stand-in's answer for a search's candidate coast about a body of `mu`, by body name. */
export const keplerCoast =
  (muOf: (body: string) => number): CoastReader =>
  async (body, s, t) =>
  (at) =>
    coast(s, muOf(body), at - t);

/** The stand-in as a whole provider, placing the bodies on their listed orbits as the stock provider does. */
export const keplerSource: PathSource = {
  ...keplerPaths,
  bodies: (ask, listed) =>
    Promise.resolve({
      kind: "states",
      states: ask.uts.map((ut) => ({
        ut,
        ...stateOn(elementsOf(listed.orbit, listed.parentMu), ut),
      })),
    }),
};
