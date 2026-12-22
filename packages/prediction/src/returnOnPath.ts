import {
  type BodyTransferPlan,
  burnFrom,
  type StateLike,
  velocityAfterBurn,
} from "./bodyTransfer";
import type { State } from "./conic";
import type { Encounter } from "./encounter";
import { add, cross, dot, length, normalize, scale, sub } from "./math";
import { type CoastReader, closestAfter, readThrough } from "./transfer";

/** The share of the time to cover the distance left at the present speed that each look for the craft falling back takes. */
const LOOK_SHARE = 0.05;
/** The times the radius asked for within which a fall is read off a path of its own, and the times to cover the distance left it is read over. */
const CLOSE = 5;
const CROSSINGS = 3;
/** Metres the periapsis is brought to within, and the most paths asked for in doing so. */
const WITHIN = 50;
const TRIES = 24;
/** The burn, in m/s, first tried to see how the periapsis moves, and the most one try changes it by. */
const NUDGE = 0.25;
const MOST = 20;

/**
 * The burn a search on analytic paths found to leave a body for the one it
 * orbits, aimed again along the craft's motion on the path really flown, with
 * the arrival that path has. `lit` is the craft about the body it leaves at
 * `plan.burnUt`. `coast` reads its path about `home`, the body it returns to,
 * and `near` one from `home` about it. `undefined` where the path does not come
 * back.
 */
export async function aimedHome(
  from: string,
  lit: State,
  plan: BodyTransferPlan,
  home: { name: string; radius: number },
  periapsisAltitude: number,
  coast: CoastReader,
  near: CoastReader,
): Promise<BodyTransferPlan | undefined> {
  const wanted = home.radius + periapsisAltitude;
  const craft: StateLike = { position: lit.pos, velocity: lit.vel };
  const lift = velocityAfterBurn(craft, plan);
  const ahead = normalize(lift);
  const flight = plan.arrivalUt - plan.burnUt;
  const until = plan.arrivalUt + flight / 2;
  const velocityOf = (dv: number) => add(lift, scale(ahead, dv));
  const lowOf = async (dv: number) => {
    const path = await coast(
      from,
      { pos: lit.pos, vel: velocityOf(dv) },
      plan.burnUt,
      until,
    );
    const last = Math.min(until, path.end?.() ?? until);
    /* Halfway home the craft is clear of the body it left, whose own orbit would read as rising and falling. */
    let at = plan.burnUt + flight / 2;
    let falling: Encounter | undefined;
    for (;;) {
      if (at > last) return undefined;
      const state = path(at);
      const down = dot(state.pos, state.vel) < 0;
      if (falling && !down) break;
      if (down) falling = { t: at, state };
      if (down && length(state.pos) < CLOSE * wanted) break;
      at += (LOOK_SHARE * length(state.pos)) / length(state.vel);
    }
    if (!falling) return undefined;
    /* The long path's answers can be minutes apart, so the turn is read off one asked for from close by. */
    const { t, state } = falling;
    const out = t + (CROSSINGS * length(state.pos)) / length(state.vel);
    const pass = await near(home.name, state, t, out, true);
    const low = await readThrough(pass, (along) =>
      closestAfter({ t, state }, along, out, () => along.end?.()),
    );
    return (
      low && {
        t: low.t,
        radius: length(low.state.pos),
        turn: cross(low.state.pos, low.state.vel),
      }
    );
  };
  let dv = 0;
  let low = await lowOf(dv);
  if (!low) return undefined;
  /* Signed by the way round the path goes, so a try that falls past the centre is not read as one that rose. */
  const way = low.turn;
  const missOf = (l: NonNullable<typeof low>) =>
    (dot(l.turn, way) < 0 ? -1 : 1) * l.radius - wanted;
  let tried = NUDGE;
  for (let n = 0; n < TRIES && Math.abs(missOf(low)) > WITHIN; n++) {
    const next = await lowOf(dv + tried);
    if (!next) {
      tried /= 2;
      continue;
    }
    const slope = (missOf(next) - missOf(low)) / tried;
    dv += tried;
    low = next;
    if (slope === 0) break;
    tried = Math.max(-MOST, Math.min(MOST, -missOf(low) / slope));
  }
  return {
    ...burnFrom(plan.burnUt, craft, sub(velocityOf(dv), craft.velocity)),
    transferTime: low.t - plan.burnUt,
    arrivalUt: low.t,
    periapsisAltitude: low.radius - home.radius,
  };
}
