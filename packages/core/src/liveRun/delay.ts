import type {
  PredictedSample,
  PredictionVessel,
  SolarSystem,
} from "@ksp-gonogo/prediction";
import type {
  CommsConfiguration,
  CommsContacts,
  CommsEnd,
  CommsFrames,
} from "@ksp-gonogo/sitrep-sdk";
import type { LiveRunDelay } from "@ksp-gonogo/sitrep-sdk/spine";
import { onRunAxes, place } from "../planning/commsContacts";
import { num } from "../planning/editorAdapter";
import { reasons } from "./reasons";

type Vec3 = readonly [number, number, number];

/** The figures of a run's sample that the pass over the route home reads. */
export interface DelaySample {
  t: number;
  body: string;
  state: PredictedSample["state"];
  propulsion: Pick<PredictedSample["propulsion"], "currentThrust">;
}

/** The part of `trackingStation.catalog` the pass reads: each craft's orbit about the body it is on. */
export interface DelayCatalog {
  entries: readonly {
    vesselId: string;
    bodyIndex?: number | null;
    orbit?: {
      sma?: unknown;
      ecc?: unknown;
      inc?: unknown;
      lan?: unknown;
      argPe?: unknown;
      meanAnomalyAtEpoch?: unknown;
      epoch?: unknown;
    } | null;
  }[];
}

/** The part of `comms.groundStations` the pass reads: where each station stands. */
export interface DelayStations {
  stations: readonly {
    id: string;
    name: string;
    bodyName?: string | null;
    latitude?: unknown;
    longitude?: unknown;
  }[];
}

/** The part of `trackingStation.bodies` the pass reads: each body's number, name and radius. */
export interface DelayBodies {
  bodies: readonly {
    index: number;
    name?: string | null;
    radius?: unknown;
  }[];
}

/** What the pass over the route home reads of the comms Topics, as they last arrived. */
export interface DelayWorld {
  /** The craft the run flies, in the `commandCentre.roster` vocabulary: `vessel:<guid>`. */
  ownId: string;
  /** The home command centre's contact plan, or `undefined` before it has been heard. */
  contacts: CommsContacts | undefined;
  stations: DelayStations | undefined;
  catalog: DelayCatalog | undefined;
  bodies: DelayBodies;
  /** Metres a second signals travel at, `null` when signals are not delayed, `undefined` when it is not read. */
  signalSpeed: number | null | undefined;
  /**
   * The comms model set up for the craft, whose answer for a link carries its
   * strength, from 0 to 1, or the cost a router pays to cross it. Where the
   * open links state route costs the route is the one of least total cost,
   * crossing a hop toward a relay only at the minimum receiver tech level;
   * where every open link states a strength it is the one with the greatest
   * product of strengths; otherwise the shortest. Each is how the game
   * chooses for the model that answers so.
   */
  linkAt?: CommsConfiguration["linkAt"];
  /**
   * The lowest receiver tech level a relay is crossed at, for a model that
   * routes by cost and states receiver levels; `undefined` where the model's
   * data does not say.
   */
  minRelayTechLevel?: number;
}

/**
 * The lowest receiver tech level a relay is crossed at, from the comms model's
 * configuration: `undefined` while there is none or the model states no such
 * rule, which is the one case the run says it cannot check a relay against the
 * minimum, and 0 where the model's data states no minimum, which gates nothing.
 */
export function minRelayTechLevelOf(
  configuration: { minRelayTechLevel?: number | null } | undefined,
): number | undefined {
  const level = configuration?.minRelayTechLevel;
  if (level === undefined) return undefined;
  return level !== null && level > 0 ? level : 0;
}

/** The relays the contact plan names and the catalog gives an orbit for, as the provider is asked for them. */
export interface RelayAsks {
  vessels: PredictionVessel[];
}

const isGround = (id: string) => id.startsWith("ground:");

/**
 * The craft other than the active one and the ground stations that the
 * contact plan names, each with the orbit the catalog holds for it, so the
 * provider can be asked where it is over the span.
 */
export function relayAsks(world: DelayWorld): RelayAsks {
  const vessels: PredictionVessel[] = [];
  const named = new Set<string>();
  for (const pair of world.contacts?.pairs ?? [])
    for (const id of [pair.a, pair.b])
      if (id !== world.ownId && !isGround(id)) named.add(id);
  for (const id of named) {
    const guid = id.slice("vessel:".length);
    const entry = world.catalog?.entries.find((e) => e.vesselId === guid);
    const about = world.bodies.bodies.find((b) => b.index === entry?.bodyIndex);
    const orbit = entry?.orbit;
    const element = orbit && {
      sma: num(orbit.sma),
      ecc: num(orbit.ecc),
      inc: num(orbit.inc),
      lan: num(orbit.lan),
      argPe: num(orbit.argPe),
      meanAnomalyAtEpoch: num(orbit.meanAnomalyAtEpoch),
      epoch: num(orbit.epoch),
    };
    if (
      !id.startsWith("vessel:") ||
      !about?.name ||
      !element ||
      !Object.values(element).every((v) => v !== undefined)
    ) {
      continue;
    }
    vessels.push({
      name: id,
      about: about.name,
      orbit: element as NonNullable<PredictionVessel["orbit"]>,
    });
  }
  return { vessels };
}

/** What the run states of the delay at each evaluated sample, one array per figure. */
export interface DelayColumns {
  /** Seconds from the run's start. */
  t: number[];
  /** The state at each sample: 0 a delay, 1 no link home open, 2 not known. */
  kind: (0 | 1 | 2)[];
  /** Seconds, at a sample whose state is a delay; 0 elsewhere. */
  seconds: number[];
  /** The node ids the route runs through, at a sample whose state is a delay. */
  route: string[][];
  /** Why the delay is not known, at a sample whose state is that. */
  reason: string[];
  /** What the delay takes for granted, one sentence each. */
  gaps: string[];
}

const KNOWN = 0;
const NO_ROUTE = 1;
const UNKNOWN = 2;

/** The stretch between two evaluated samples is at least this long, in seconds, however long the run. */
const STEP = 60;
/** The most samples a run is evaluated at. */
const MOST = 720;

/** The run times a run of `span` seconds is evaluated at: its first sample, every step after, and its last. */
export function delayTimes(
  samples: readonly DelaySample[],
  span: number,
): number[] {
  if (samples.length === 0) return [];
  const step = Math.max(STEP, span / MOST);
  const out: number[] = [];
  let kept = Number.NEGATIVE_INFINITY;
  for (const [i, s] of samples.entries()) {
    if (i === 0 || i === samples.length - 1 || s.t - kept >= step) {
      out.push(s.t);
      kept = s.t;
    }
  }
  return out;
}

/** The game times, by body, the provider's turning is needed at to place the stations the plan names at `times`. */
export function orientationAsk(
  world: DelayWorld,
  baseUt: number,
  launchBody: string,
  times: readonly number[],
): Record<string, number[]> {
  const bodies = new Set<string>([launchBody]);
  for (const s of world.stations?.stations ?? [])
    if (s.bodyName) bodies.add(s.bodyName);
  const uts = [baseUt, ...times.map((t) => baseUt + t)];
  return Object.fromEntries(
    [...bodies].map((b) => [b, [...new Set(uts)].sort((a, c) => a - c)]),
  );
}

interface Link {
  a: string;
  b: string;
  /** Metres, or `undefined` where an end could not be placed. */
  length: number | undefined;
  /** Why an end could not be placed, when it could not. */
  placing?: string;
  /** True where the plan cannot say whether the link is open. */
  maybe: boolean;
  /** What the comms model says of the link crossed from `a` to `b`, where it says anything. */
  fwd?: Direction;
  /** The same crossed from `b` to `a`. */
  back?: Direction;
}

/** What a comms model's answer says of crossing a link one way: each figure is absent where the model does not state it. */
interface Direction {
  /** From 0 to 1; 0 is a link that does not carry. */
  strength?: number;
  /** What a router that adds up costs pays to cross. */
  routeCost?: number;
  /** The tech level of the antenna that receives. */
  techLevel?: number;
}

const span = (s: { fromUt?: unknown; toUt?: unknown }, ut: number): boolean => {
  const from = num(s.fromUt);
  const to = num(s.toUt);
  return (from === undefined || from <= ut) && (to === undefined || ut < to);
};

/**
 * The delay along the route home at each of the run's evaluated samples.
 *
 * At each sample the links the contact plan has open are the edges of a graph
 * whose nodes are the craft, the relays and the ground stations, each placed
 * where the run, the provider's tables and the provider's turning of the body
 * put it. The route is the one with the greatest product of link strengths
 * where the comms model states a strength for every open link, as the game
 * chooses it, and otherwise the shortest path, which the run names in its
 * gaps. The delay is its length over the speed signals travel at. A
 * link the plan cannot call open or shut, or an end that cannot be placed,
 * ends the figure as not known at the first sample it could improve the route,
 * so no stand-in length is ever used.
 */
export function delayColumnsOf(
  world: DelayWorld,
  samples: readonly DelaySample[],
  times: readonly number[],
  system: SolarSystem,
  baseUt: number,
  relays: RelayAsks,
): DelayColumns | { notKnown: string } {
  if (world.signalSpeed === undefined)
    return { notKnown: reasons.delaySpeedUnread };
  const out: DelayColumns = {
    t: [],
    kind: [],
    seconds: [],
    route: [],
    reason: [],
    gaps: [],
  };
  let usedShortest = false;
  const push = (
    t: number,
    kind: 0 | 1 | 2,
    seconds = 0,
    route: string[] = [],
    reason = "",
  ) => {
    out.t.push(t);
    out.kind.push(kind);
    out.seconds.push(seconds);
    out.route.push(route);
    out.reason.push(reason);
  };
  if (world.signalSpeed === null) {
    for (const t of times) push(t, KNOWN, 0, []);
    return out;
  }
  const speed = world.signalSpeed;
  if (!(speed > 0)) return { notKnown: reasons.delaySpeedUnread };
  const contacts = world.contacts;
  if (!contacts) return { notKnown: reasons.delayNoPlan };
  if (!world.stations) return { notKnown: reasons.delayStationsUnread };
  if (!contacts.pairs.some((p) => p.a === world.ownId || p.b === world.ownId))
    return { notKnown: reasons.delayCraftNotInPlan };
  const horizon = num(contacts.horizonUt);
  const byTime = new Map(samples.map((s) => [s.t, s]));
  const burnsFrom = samples.find((s) => s.propulsion.currentThrust > 0)?.t;
  const stationOf = (id: string) =>
    world.stations?.stations.find(
      (s) =>
        id === s.id || id === `ground:${s.id}` || id === `ground:${s.name}`,
    );
  const indexOf = (name: string) =>
    world.bodies.bodies.find((b) => b.name === name)?.index;
  const nameOf = (index: number) =>
    world.bodies.bodies.find((b) => b.index === index)?.name ?? undefined;
  const frames = (t0: number): CommsFrames => ({
    bodyPosition: (index, ut) => {
      const name = nameOf(index);
      return name ? system.relativeToLaunch(name, ut - t0).pos : [0, 0, 0];
    },
    bodyOrientation: (index, ut) => {
      const name = nameOf(index);
      return name ? system.orientationAt(name, ut - t0) : undefined;
    },
    bodyRadius: (index) => {
      const name = nameOf(index);
      return name ? radiusOf(name) : undefined;
    },
  });
  const endOf = (id: string, position: Vec3): CommsEnd => ({
    id,
    position,
    isGroundStation: isGround(id),
  });
  const stateOf = (a: string, b: string, from: Vec3, to: Vec3, ut: number) =>
    world.linkAt?.(endOf(a, from), endOf(b, to), ut, frames(baseUt));
  const answerOf = (
    a: string,
    b: string,
    from: Vec3,
    to: Vec3,
    ut: number,
  ): Direction | undefined => {
    const state = stateOf(a, b, from, to, ut);
    if (!state?.known) return undefined;
    const figure = (v: number | null | undefined) =>
      v !== undefined && v !== null && Number.isFinite(v) ? v : undefined;
    const out: Direction = {};
    const strength = figure(state.strength);
    const routeCost = figure(state.routeCost);
    const techLevel = figure(state.receiverTechLevel);
    if (strength !== undefined) out.strength = strength;
    if (routeCost !== undefined) out.routeCost = routeCost;
    if (techLevel !== undefined) out.techLevel = techLevel;
    return out;
  };
  const radiusOf = (body: string) =>
    num(world.bodies.bodies.find((b) => b.name === body)?.radius);

  const placed = (
    id: string,
    t: number,
    sample: DelaySample,
  ): { at: Vec3 } | { why: string } => {
    if (id === world.ownId) {
      const home = system.relativeToLaunch(sample.body, t).pos;
      const p = sample.state.position;
      return { at: [home[0] + p[0], home[1] + p[1], home[2] + p[2]] };
    }
    if (isGround(id)) {
      const station = stationOf(id);
      const latitude = num(station?.latitude);
      const longitude = num(station?.longitude);
      const radius = station?.bodyName ? radiusOf(station.bodyName) : undefined;
      if (
        !station?.bodyName ||
        latitude === undefined ||
        longitude === undefined ||
        radius === undefined
      )
        return { why: reasons.delayStationUnplaced(id) };
      const turned = onRunAxes(
        system,
        station.bodyName,
        t,
        place(latitude, longitude, radius),
      );
      if (!turned) return { why: reasons.delayBodyNotTurned(station.bodyName) };
      const home = system.relativeToLaunch(station.bodyName, t).pos;
      return {
        at: [home[0] + turned[0], home[1] + turned[1], home[2] + turned[2]],
      };
    }
    const asked = relays.vessels.find((v) => v.name === id);
    if (!asked) return { why: reasons.delayRelayUnplaced };
    try {
      const state = system.craftAbout(asked.about, t, asked.name);
      if (!state) return { why: reasons.delayRelayUnplaced };
      const home = system.relativeToLaunch(asked.about, t).pos;
      return {
        at: [
          home[0] + state.pos[0],
          home[1] + state.pos[1],
          home[2] + state.pos[2],
        ],
      };
    } catch {
      return { why: reasons.delayRelayUnplaced };
    }
  };

  for (const t of times) {
    const sample = byTime.get(t);
    if (!sample) continue;
    const ut = baseUt + t;
    /*
     * From the first burning sample the plan's windows were worked out on the
     * orbit the craft was heard in, so the links are worked out again from the
     * flown places with the comms model's own reach. A model that cannot be
     * asked leaves the figure not known.
     */
    const reach = burnsFrom !== undefined && t >= burnsFrom;
    if (reach && world.linkAt === undefined) {
      push(t, UNKNOWN, 0, [], reasons.delayBurn);
      continue;
    }
    if (horizon !== undefined && ut > horizon) {
      push(t, UNKNOWN, 0, [], reasons.delayPlanEnds);
      continue;
    }
    const links: Link[] = [];
    const cache = new Map<string, { at: Vec3 } | { why: string }>();
    const at = (id: string) => {
      let got = cache.get(id);
      if (!got) {
        got = placed(id, t, sample);
        cache.set(id, got);
      }
      return got;
    };
    for (const pair of contacts.pairs) {
      if (isGround(pair.a) && isGround(pair.b)) continue;
      const until = num(pair.horizonUt);
      if (until !== undefined && ut > until) continue;
      const from = at(pair.a);
      const to = at(pair.b);
      const why = "why" in from ? from.why : "why" in to ? to.why : undefined;
      const reached =
        reach && "at" in from && "at" in to
          ? [
              stateOf(pair.a, pair.b, from.at, to.at, ut),
              stateOf(pair.b, pair.a, to.at, from.at, ut),
            ]
          : undefined;
      const open = reached
        ? reached.every((s) => s?.known === true && s.connected)
        : !reach &&
          pair.windows.some((w) => {
            const o = num(w.openUt);
            const c = num(w.closeUt);
            return (o === undefined || o <= ut) && (c === undefined || ut < c);
          });
      const maybe = reach
        ? !reached || reached.some((s) => s?.known !== true)
        : (pair.notKnown ?? []).some((s) => span(s, ut));
      if (!open && !maybe) continue;
      const fwd =
        "at" in from && "at" in to
          ? answerOf(pair.a, pair.b, from.at, to.at, ut)
          : undefined;
      const back =
        "at" in from && "at" in to
          ? answerOf(pair.b, pair.a, to.at, from.at, ut)
          : undefined;
      links.push({
        a: pair.a,
        b: pair.b,
        length:
          "at" in from && "at" in to
            ? Math.hypot(
                from.at[0] - to.at[0],
                from.at[1] - to.at[1],
                from.at[2] - to.at[2],
              )
            : undefined,
        ...(why ? { placing: why } : {}),
        maybe: maybe && !open,
        ...(fwd ? { fwd } : {}),
        ...(back ? { back } : {}),
      });
    }
    const isOpen = (l: Link) => l.length !== undefined && !l.maybe;
    const open = links.filter(isOpen);
    const toward = (l: Link, from: string) => (l.a === from ? l.fwd : l.back);
    /*
     * A model that states route costs routes by them, and its strength is only
     * shown; a model that states strengths for every open link routes by their
     * product; with neither, the shortest route stands in, and the run says so.
     */
    const byCost =
      world.linkAt !== undefined &&
      open.some(
        (l) =>
          l.fwd?.routeCost !== undefined || l.back?.routeCost !== undefined,
      );
    const byStrength =
      !byCost &&
      world.linkAt !== undefined &&
      open.length > 0 &&
      open.every((l) => l.fwd?.strength !== undefined);
    const minRelay = world.minRelayTechLevel;
    /* A link not yet known to be open, or not placed, costs nothing in the bound, so a route through it that beats the known one cannot be ruled out. */
    const step = (l: Link, from: string, to: string): number | undefined => {
      if (!isOpen(l)) return 0;
      if (byCost) {
        const d = toward(l, from);
        if (d?.routeCost === undefined) return undefined;
        if (!isGround(to) && minRelay !== undefined) {
          if (d.techLevel === undefined || d.techLevel < minRelay)
            return undefined;
        }
        return d.routeCost;
      }
      if (byStrength) {
        const strength = l.fwd?.strength;
        return strength === undefined || strength <= 0
          ? undefined
          : -Math.log(strength);
      }
      return l.length ?? 0;
    };
    const known = shortest(open, world.ownId, step);
    const bound = shortest(links, world.ownId, step);
    if (bound && (!known || bound.cost < known.cost - 1e-9)) {
      const doubtful = links.find(
        (l) =>
          (l.length === undefined || l.maybe) &&
          bound.route.some(
            (n, i) =>
              (n === l.a && bound.route[i + 1] === l.b) ||
              (n === l.b && bound.route[i + 1] === l.a),
          ),
      );
      push(t, UNKNOWN, 0, [], doubtful?.placing ?? reasons.delayLinkUnknown);
      continue;
    }
    if (!known) {
      push(t, NO_ROUTE);
      continue;
    }
    let metres = 0;
    for (const [i, n] of known.route.entries()) {
      const next = known.route[i + 1];
      if (next === undefined) break;
      metres +=
        open.find(
          (l) => (l.a === n && l.b === next) || (l.b === n && l.a === next),
        )?.length ?? 0;
    }
    /* A model that states receiver levels has a minimum to compare them with, which the model's data names; where it has not been read, a route that crosses a relay cannot be checked against it. */
    const levelled = known.route.some((n, i) => {
      const next = known.route[i + 1];
      if (next === undefined || isGround(next)) return false;
      const l = open.find(
        (x) => (x.a === n && x.b === next) || (x.b === n && x.a === next),
      );
      return l !== undefined && toward(l, n)?.techLevel !== undefined;
    });
    if (byCost && minRelay === undefined && levelled) {
      push(t, UNKNOWN, 0, [], reasons.delayMinRelayUnread);
      continue;
    }
    if (!byCost && !byStrength) usedShortest = true;
    push(t, KNOWN, metres / speed, known.route);
  }
  if (usedShortest) out.gaps = [reasons.delayRouteRule];
  return out;
}

/** The cheapest route from `from` to any ground station over `links`, with its cost and the nodes it passes, or `undefined` where none reaches one. `step` is what crossing a link from one node to the next costs, or `undefined` where it is not crossed that way. */
function shortest(
  links: readonly Link[],
  from: string,
  step: (l: Link, from: string, to: string) => number | undefined,
): { cost: number; route: string[] } | undefined {
  const dist = new Map<string, number>([[from, 0]]);
  const via = new Map<string, string>();
  const done = new Set<string>();
  for (;;) {
    let here: string | undefined;
    for (const [n, d] of dist)
      if (!done.has(n) && (here === undefined || d < (dist.get(here) ?? 0)))
        here = n;
    if (here === undefined) return undefined;
    if (isGround(here) && here !== from) {
      const route = [here];
      for (let n = via.get(here); n !== undefined; n = via.get(n))
        route.unshift(n);
      return { cost: dist.get(here) ?? 0, route };
    }
    done.add(here);
    for (const l of links) {
      const next = l.a === here ? l.b : l.b === here ? l.a : undefined;
      if (next === undefined || done.has(next)) continue;
      const c = step(l, here, next);
      if (c === undefined) continue;
      const d = (dist.get(here) ?? 0) + c;
      if (d < (dist.get(next) ?? Number.POSITIVE_INFINITY)) {
        dist.set(next, d);
        via.set(next, here);
      }
    }
  }
}

/**
 * What the run states of the delay `t` seconds into it: the figure of the last
 * evaluated sample at or before `t`, drawn straight toward the next when both
 * are a delay along the same route. Where the route changes between two
 * samples the figure changes at the later one, the sample the run finds the new
 * route at. `undefined` outside the span the samples cover.
 */
export function delayAtColumns(
  c: DelayColumns,
  t: number,
): LiveRunDelay | undefined {
  if (c.t.length === 0 || t < c.t[0] || t > c.t[c.t.length - 1])
    return undefined;
  let lo = 0;
  let hi = c.t.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (c.t[mid] <= t) lo = mid;
    else hi = mid - 1;
  }
  if (c.kind[lo] === NO_ROUTE) return { noRoute: true };
  if (c.kind[lo] === UNKNOWN) return { notKnown: c.reason[lo] };
  const j = lo + 1;
  const sameRoute =
    j < c.t.length &&
    c.kind[j] === KNOWN &&
    c.route[j].join(">") === c.route[lo].join(">");
  const along = sameRoute ? (t - c.t[lo]) / (c.t[j] - c.t[lo]) : 0;
  return {
    oneWaySeconds: sameRoute
      ? c.seconds[lo] + along * (c.seconds[j] - c.seconds[lo])
      : c.seconds[lo],
    route: c.route[lo],
    gaps: c.gaps,
  };
}
