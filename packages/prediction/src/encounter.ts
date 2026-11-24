import {
  elementsFromState,
  type OrbitElements,
} from "@ksp-gonogo/sitrep-sdk/maths";
import { periapsisRadius, type State, stateOn } from "./conic";
import { cross, length, sub } from "./math";

/** A craft entering a body's sphere of influence: when, and its state relative to that body. */
export interface Encounter {
  t: number;
  state: State;
}

/** A body a coasting craft can meet: its sphere of influence and its state about the body the craft orbits. */
export interface EncounterBody {
  soi: number;
  state(t: number): State | undefined;
}

export const conicOf = (s: State, mu: number, t: number): OrbitElements =>
  elementsFromState({ position: s.pos, velocity: s.vel }, mu, t);

/**
 * When a craft coasting about a body of gravitational parameter `mu` from
 * state `s` at time `t` first enters `target`'s sphere of influence, looking
 * no further than `within` seconds ahead.
 */
export function encounterWith(
  target: EncounterBody,
  mu: number,
  s: State,
  t: number,
  within: number,
): Encounter | undefined {
  const orbit = conicOf(s, mu, t);
  return encounterOn(target, (at) => stateOn(orbit, at), t, within);
}

/**
 * The same search along a path the caller holds: `craftAt` is the craft's
 * state about the body at a time from `t` to `t + within`.
 */
export function encounterOn(
  target: EncounterBody,
  craftAt: (at: number) => State,
  t: number,
  within: number,
): Encounter | undefined {
  const { soi } = target;
  const gap = (at: number) => {
    const craft = craftAt(at);
    const body = target.state(at);
    if (!body) return undefined;
    return {
      distance: length(sub(craft.pos, body.pos)),
      closing: length(sub(craft.vel, body.vel)),
    };
  };
  let at = t;
  let before = t;
  for (let steps = 0; steps < 5_000 && at <= t + within; steps++) {
    const g = gap(at);
    if (!g) return undefined;
    if (g.distance < soi) {
      /* Narrows the crossing down to a tenth of a second between the last time outside and the first inside. */
      let lo = before;
      let hi = at;
      while (hi - lo > 0.1) {
        const mid = (lo + hi) / 2;
        if ((gap(mid)?.distance ?? Number.POSITIVE_INFINITY) < soi) hi = mid;
        else lo = mid;
      }
      const craft = craftAt(hi);
      const body = target.state(hi);
      if (!body) return undefined;
      return {
        t: hi,
        state: { pos: sub(craft.pos, body.pos), vel: sub(craft.vel, body.vel) },
      };
    }
    before = at;
    /* A step the craft cannot close the gap in, even at twice its present closing speed. */
    at += Math.max(5, (g.distance - soi) / (2 * g.closing + 100));
  }
  return undefined;
}

/**
 * The periapsis radius of an encounter, negative where the craft passes the
 * body clockwise seen from the pole: zero is a path through the body's
 * centre, and the value moves smoothly from one side to the other.
 */
export function signedPeriapsis(e: Encounter, mu: number): number {
  const turn = cross(e.state.pos, e.state.vel)[2];
  return periapsisRadius(e.state, mu) * (turn >= 0 ? 1 : -1);
}
