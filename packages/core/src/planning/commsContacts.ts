import type { SolarSystem, TrackPoint } from "@ksp-gonogo/prediction";
import type {
  CommsConfiguration,
  CommsEditorLinks,
  CommsEnd,
  CommsFrames,
  CommsGroundStations,
  CommsLinkState,
  CommsOcclusion,
  EditorParts,
  ModeBand,
  VesselParts,
} from "@ksp-gonogo/sitrep-sdk";
import { num } from "./editorAdapter";

/** A ground station on the body the craft launches from, by the place it stands. */
export interface ContactStation {
  /** The station's id as `comms.groundStations` gives it, which names it to a comms model as `ground:<id>`. */
  id?: string;
  name: string;
  latitude: number;
  longitude: number;
  /** The station's height above the body's radius in metres, as the game places it. Absent where the game gave none: the station then stands nowhere the sweep can place, and what it reaches is not known. */
  altitude?: number;
  /** The greatest distance in metres at which the craft and the station carry a link. Absent applies no range limit, so line of sight alone decides. */
  reach?: number;
}

/**
 * What a contact sweep needs of the world: the craft's launch body with the
 * radius the comms model treats as blocking a radio path, the ground
 * stations standing on it, and whether the craft carries an antenna at all.
 */
export interface ContactWorld {
  body: string;
  /** The body's own radius in metres, which a station on its surface and the craft's height are measured from. */
  radius: number;
  /** What the comms model treats as blocking a radio path through the body, in metres. */
  occludingRadius: number;
  stations: readonly ContactStation[];
  /** Every body the comms model lists, with the radius the craft's height is measured from and the radius that blocks a path. */
  occluders: readonly {
    name: string;
    /** The index the comms model names the body by. */
    index?: number;
    radius: number;
    occludingRadius: number;
  }[];
  /** The prediction's own solar system, which places every body and turns the launch body. Absent sweeps the flight about the launch body alone. */
  system?: SolarSystem;
  hasAntenna: boolean;
  /** The id the comms model names the craft by: `vessel:<guid>` for a craft in flight. Absent for the craft in the vehicle editor, which is `craft`. */
  craftId?: string;
  /** The speed signals travel at under the game's delay setting, in metres per second. Absent with signal delay off. */
  signalSpeed?: number;
  /**
   * The comms model in force, asked for each station's link to the craft. Where it is
   * given and the world has a system, it decides contact, in place of each station's
   * stated reach and the bodies' blocking radii, and a station it cannot answer for
   * is not known and never in reach. Absent, the sweep goes by reach and line of sight.
   */
  link?: CommsConfiguration;
  /**
   * The other craft that may pass the signal on, each by the id the comms
   * model names it with and the name the system's tables place it by. Read only
   * where the comms model decides contact. Each is taken to keep its charge for
   * the whole flight. Absent or empty, the craft reaches a station directly or
   * not at all.
   */
  relays?: readonly ContactRelay[];
}

/** Another craft of the save that may pass the craft's signal on to a station. */
export interface ContactRelay {
  /** The id the comms model names the craft by, `vessel:<guid>`, which is also the name the system's tables hold its path under. */
  id: string;
  /** The craft's name, as the Comms tab's chart labels its row. */
  name: string;
  /** The body it orbits or rests on, by name. */
  about: string;
  /**
   * Where a craft landed, splashed or on the pad rests on `about`: degrees of
   * latitude and longitude and metres above the body's radius. Absent for a
   * craft in flight, which the system's tables place. A figure left out is one
   * the game did not give, and the craft then has no place, so a link through
   * it is not known.
   */
  surface?: { latitude?: number; longitude?: number; altitude?: number };
}

/**
 * Why a stretch is out of contact, where the comms model said: `"range"` when no station is
 * within range, `"blocked"` when a body is in the way of every station, `"both"` when some
 * stations are out of range and the rest blocked, `"unstated"` where the model gave none.
 */
export type ContactCause = "range" | "blocked" | "both" | "unstated";

/** One stretch of a predicted flight in which the craft can or cannot be reached. */
export interface ContactSpan {
  startUt: number;
  endUt: number;
  inContact: boolean;
  /** For a stretch out of contact under a comms model: the cause it gave. Absent where no model decides or it gave none. */
  cause?: ContactCause;
}

/**
 * Why a prediction shows no contact bands, or what it leaves out. `no-antenna`
 * is a finding about the craft; `no-model` and `no-stations` mean the comms
 * model has not said enough to predict; `not-heard` means the game or the
 * sweep gave no answer after the allowed tries.
 */
export type ContactState =
  | "ready"
  | "no-antenna"
  | "no-model"
  | "no-stations"
  | "not-heard";

/** The contact bands of a predicted flight, as the Planning pane summarises them. */
export interface PlanningContacts {
  state: ContactState;
  /** The body the sweep is about. */
  body: string;
  /** The stretches each station's link carries the signal, the nearest station that reaches the craft, over the same flight and in the same order as `spans`. */
  stations: readonly { name: string; spans: readonly ContactSpan[] }[];
  /** The stretches each other craft is the first the craft's signal passes through on its way to a station, over the same flight and in the same order as `spans`. Empty where no other craft can pass it on. */
  relays: readonly { name: string; spans: readonly ContactSpan[] }[];
  /** The stretches the sweep covers, in order and without gaps, from the start of the flight to the last moment the craft is about the launch body. */
  spans: readonly ContactSpan[];
  /** Seconds of the flight the sweep covers. */
  coveredSeconds: number;
  /** Seconds of the covered flight in contact. */
  contactSeconds: number;
  /** The number of stretches out of contact. */
  lossCount: number;
  /** The longest stretch out of contact, in seconds. */
  longestGapSeconds: number;
  /** The distance to the nearest station along the flight, with whether any station reaches the craft there. Drawn as the line of the contact graph, in the colours of its bars. */
  trace: readonly {
    ut: number;
    distance: number;
    /** The index in `stations` of the station whose link carries the signal, or the number of stations plus the index in `relays` of the other craft the signal first passes through, absent out of contact. */
    carrier?: number;
  }[];
  /** The stretches in which some of the drawn runs are in contact and some are not, so the prediction cannot say which. Empty when the runs agree, and before any drawn run has flown. */
  uncertain: readonly { from: number; to: number }[];
  /** The stretches, in game time, of which nothing can be said: the provider gives no orientation for the launch body, so the stations' places are not known, or no station reaches the craft and at least one cannot be answered for, by the comms model or because the game gave it no height, or the samples either side are more than `MAX_SAMPLE_GAP_SECONDS` apart. They are neither contact nor a loss of signal, and count towards neither the covered time nor the losses. Absent when every stretch is known. */
  notKnown?: readonly { from: number; to: number }[];
  /** The one-way delay in seconds along the flight, to the nearest station that reaches the craft, `null` where none does. Empty when signal delay is off. */
  delay: readonly { ut: number; seconds: number | null }[];
  /**
   * The data rate of the route from the craft to a ground station along the
   * flight: each entry holds from its `t`, in seconds since the run began, to
   * the next entry's, in megabytes a second, 1 megabyte being 8,000,000 bits.
   * It is the greatest rate any station's own link to the craft carries, 0
   * where none carries, and `null` where it is not known: no comms model
   * decides, the model cannot say, or a link that carries is given no rate.
   * Empty where the sweep covers nothing.
   */
  linkRate: readonly { t: number; megabytesPerSecond: number | null }[];
  /** The longest one-way delay in seconds to a station that reaches the craft, when signal delay is on. Absent with delay off or no contact. */
  maxDelaySeconds?: number;
  /** True when the flight goes on past the last moment the sweep covers, into a place it cannot place the craft. */
  flightEnds: boolean;
}

const MODULE_ANTENNA = (name: string) =>
  name === "ModuleDataTransmitter" ||
  (name.includes("Antenna") && name !== "ModuleDeployableAntenna");

/** Whether any part of the craft carries a module that sends or receives radio. */
export function hasAntenna(
  parts: Pick<EditorParts | VesselParts, "parts">["parts"],
): boolean {
  return parts.some((p) =>
    ((p as { modules?: readonly string[] }).modules ?? []).some(MODULE_ANTENNA),
  );
}

/** The world a sweep reads, from what the comms Topics last said, or why there is none. */
export function contactWorld(input: {
  bodyName: string;
  occlusion: CommsOcclusion | undefined;
  stations: CommsGroundStations | undefined;
  /** How far the craft would reach each station, when the comms model has said. */
  links?: CommsEditorLinks | undefined;
  antenna: boolean;
  /** The comms model in force, when one has an input for the craft. */
  link?: CommsConfiguration | undefined;
  /** The other craft that may pass the signal on. */
  relays?: readonly ContactRelay[] | undefined;
  /** The id the comms model names the craft by, absent for the craft in the vehicle editor. */
  craftId?: string | undefined;
}): ContactWorld | "no-model" | "no-stations" {
  const body = input.occlusion?.bodies.find((b) => b.name === input.bodyName);
  const radius = num(body?.radiusMeters);
  const occluding = num(body?.occludingRadiusMeters);
  if (!body || !radius || !occluding) return "no-model";
  const stations = (input.stations?.stations ?? []).flatMap((s) => {
    const latitude = num(s.latitude);
    const longitude = num(s.longitude);
    if (
      s.bodyName !== input.bodyName ||
      latitude === undefined ||
      longitude === undefined
    )
      return [];
    const reach = num(
      input.links?.nodes.find((n) => n.id === s.id)?.reachMeters,
    );
    const altitude = num(s.altitude);
    return [
      {
        id: s.id,
        name: s.name,
        latitude,
        longitude,
        ...(altitude === undefined ? {} : { altitude }),
        ...(reach === undefined ? {} : { reach }),
      },
    ];
  });
  if (stations.length === 0) return "no-stations";
  /* A craft in flight has no editor links, and the game-wide speed `comms.occlusion` states is the same figure. */
  const signalSpeed = num(
    input.links
      ? input.links.signalSpeed
      : input.occlusion?.signalSpeedMetersPerSecond,
  );
  return {
    body: input.bodyName,
    radius,
    occludingRadius: occluding,
    stations,
    occluders: (input.occlusion?.bodies ?? []).flatMap((b) => {
      const r = num(b.radiusMeters);
      const o = num(b.occludingRadiusMeters);
      const index = num(b.index);
      return b.name && r && o !== undefined
        ? [
            {
              name: b.name,
              ...(index === undefined ? {} : { index }),
              radius: r,
              occludingRadius: o,
            },
          ]
        : [];
    }),
    hasAntenna: input.antenna,
    ...(input.craftId === undefined ? {} : { craftId: input.craftId }),
    ...(signalSpeed === undefined ? {} : { signalSpeed }),
    ...(input.link === undefined ? {} : { link: input.link }),
    ...(input.relays && input.relays.length > 0
      ? { relays: input.relays }
      : {}),
  };
}

type Vec3 = readonly [number, number, number];

const RAD = Math.PI / 180;

export const place = (
  latitude: number,
  longitude: number,
  radius: number,
  turn = 0,
): Vec3 => [
  radius * Math.cos(latitude * RAD) * Math.cos(longitude * RAD + turn),
  radius * Math.cos(latitude * RAD) * Math.sin(longitude * RAD + turn),
  radius * Math.sin(latitude * RAD),
];

const add = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const lerpVec = (a: Vec3, b: Vec3, f: number): Vec3 => [
  a[0] + (b[0] - a[0]) * f,
  a[1] + (b[1] - a[1]) * f,
  a[2] + (b[2] - a[2]) * f,
];

/**
 * Whether the straight line between two points passes clear of a sphere: the
 * least distance from its centre to the segment is at least `radius`.
 */
function clearOf(a: Vec3, b: Vec3, centre: Vec3, radius: number): boolean {
  const from = sub(a, centre);
  const d = sub(b, a);
  const len2 = d[0] * d[0] + d[1] * d[1] + d[2] * d[2];
  const t =
    len2 === 0
      ? 0
      : Math.max(
          0,
          Math.min(
            1,
            -(from[0] * d[0] + from[1] * d[1] + from[2] * d[2]) / len2,
          ),
        );
  const p = add(from, [d[0] * t, d[1] * t, d[2] * t]);
  return p[0] * p[0] + p[1] * p[1] + p[2] * p[2] >= radius * radius;
}

/** Where a station, the craft and every body that blocks a path are at one moment, on one set of axes. */
interface Scene {
  /** The run time the scene is at, in seconds from the run's start. */
  t: number;
  /** False where the provider does not turn the launch body, so the stations' places are not known and nothing reaches the craft. */
  known: boolean;
  craft: Vec3;
  /** Where each station stands, in the stations' order, `undefined` for one the game gave no height for. */
  stations: readonly (Vec3 | undefined)[];
  blockers: readonly { centre: Vec3; radius: number }[];
  /**
   * What the comms model says of each station's link to the craft, in the stations' order:
   * the distance where it carries, `undefined` where it does not, and `null` where the model
   * cannot say. Absent where no model decides.
   */
  answers?: readonly StationAnswer[];
  /** The strength the comms model states for each station's link to the craft, in the stations' order, `undefined` where it states none or the link does not carry. */
  strengths?: readonly (number | undefined)[];
  /** The data rate in bits a second the comms model gives each station's link to the craft, in the stations' order: `null` where the link carries and the model gives no rate, `undefined` where the link does not carry. */
  rates?: readonly (number | null | undefined)[];
  /**
   * The route home through other craft, where the world has any that may pass
   * the signal on: the route the comms model's game takes, `undefined` where
   * no route reaches a station, and `null` where a link that could make or
   * better the route cannot be answered for. Absent where the world has none.
   */
  route?: RelayRoute | null;
}

/** A route from the craft to a ground station, direct or through other craft. */
interface RelayRoute {
  /** The index in the world's relays of the first craft the signal passes through, absent for a route straight to a station. */
  relay?: number;
  /** The index of the station the route ends at. */
  station: number;
  /** The length of the route, in metres. */
  metres: number;
  /** The data rate the route carries in bits a second, the least of its links' rates toward the station, or `null` where a link gives none. */
  rate: number | null;
}

/** The craft's track as the axes it is swept on see it: a place for each sample, and the scene at a moment. */
export interface ContactFrame {
  /** The craft's place for a sample, or `undefined` once the flight has left what the frame can place. */
  craftAt(p: TrackPoint): Vec3 | undefined;
  /** The stations and blockers at run time `t`, with the craft at `craft`. */
  scene(t: number, craft: Vec3): Scene;
}

/**
 * The launch body's own axes, turning with it. A station stands still on them,
 * so the craft's latitude, longitude and height place it directly and nothing
 * else moves. Used when the prediction carries no solar system, and the
 * flight is swept only while it is about the launch body.
 */
function bodyFrame(world: ContactWorld): ContactFrame {
  const stations = world.stations.map((s) =>
    s.altitude === undefined
      ? undefined
      : place(s.latitude, s.longitude, world.radius + s.altitude),
  );
  const blockers = [
    { centre: [0, 0, 0] as Vec3, radius: world.occludingRadius },
  ];
  return {
    craftAt: (p) =>
      p.body === undefined
        ? place(p.latitude, p.longitude, world.radius + p.altitude)
        : undefined,
    scene: (t, craft) => ({ t, known: true, craft, stations, blockers }),
  };
}

/** Whether `name` is the launch body or a body that orbits it, directly or through others. */
function withinLaunchBody(system: SolarSystem, name: string): boolean {
  for (
    let at: string | undefined = name;
    at !== undefined;
    at = system.body(at)?.parent
  ) {
    if (at === system.launchBody) return true;
  }
  return false;
}

/** A direction `v` turned to `q v q*`, `q` a unit quaternion `[x, y, z, w]`. */
function turned(q: readonly [number, number, number, number], v: Vec3): Vec3 {
  const [x, y, z, w] = q;
  const tx = 2 * (y * v[2] - z * v[1]);
  const ty = 2 * (z * v[0] - x * v[2]);
  const tz = 2 * (x * v[1] - y * v[0]);
  return [
    v[0] + w * tx + (y * tz - z * ty),
    v[1] + w * ty + (z * tx - x * tz),
    v[2] + w * tz + (x * ty - y * tx),
  ];
}

/**
 * A point fixed to a body, given on the body's own axes, at run time `t` on
 * the run's axes, put where the provider turns the body, or `undefined` when
 * it gives no orientation for the body at `t`, or for the launch body at the
 * run's start. The run's +X runs through the launch body's prime meridian at
 * its start, so the turned point is turned back by the azimuth of that
 * meridian.
 */
export function onRunAxes(
  system: SolarSystem,
  body: string,
  t: number,
  fixed: Vec3,
): Vec3 | undefined {
  const q = system.orientationAt(body, t);
  const start = system.orientationAt(system.launchBody, 0);
  if (!q || !start) return undefined;
  const meridian = turned(start, [1, 0, 0]);
  const back = -Math.atan2(meridian[1], meridian[0]);
  const p = turned(q, fixed);
  const c = Math.cos(back);
  const s = Math.sin(back);
  return [p[0] * c - p[1] * s, p[0] * s + p[1] * c, p[2]];
}

/**
 * Where a craft resting on `body` at `surface` is at run time `t` on the run's
 * axes, or `undefined` where a figure of its place is missing or the provider
 * does not turn the body at `t`.
 */
function restingAt(
  system: SolarSystem,
  body: string,
  surface: NonNullable<ContactRelay["surface"]>,
  t: number,
): Vec3 | undefined {
  const { latitude, longitude, altitude } = surface;
  const radius = system.body(body)?.radius;
  if (
    latitude === undefined ||
    longitude === undefined ||
    altitude === undefined ||
    radius === undefined
  )
    return undefined;
  const fixed = onRunAxes(
    system,
    body,
    t,
    place(latitude, longitude, radius + altitude),
  );
  if (!fixed) return undefined;
  if (body === system.launchBody) return fixed;
  try {
    return add(system.relativeToLaunch(body, t).pos, fixed);
  } catch {
    return undefined;
  }
}

/**
 * Where each station stands at run time `t` on the run's axes, `undefined` for
 * a station the game gave no height for, or `undefined` for them all where the
 * provider does not turn the launch body.
 */
function stationsAt(
  world: ContactWorld,
  system: SolarSystem,
  t: number,
): (Vec3 | undefined)[] | undefined {
  /* Asked of a fixed point, so a world none of whose stations has a height still says whether the body is turned. */
  if (!onRunAxes(system, system.launchBody, t, [1, 0, 0])) return undefined;
  return world.stations.map((s) =>
    s.altitude === undefined
      ? undefined
      : onRunAxes(
          system,
          system.launchBody,
          t,
          place(s.latitude, s.longitude, world.radius + s.altitude),
        ),
  );
}

/**
 * A comms model's answer for one station: the distance where the link carries, the reason
 * where it does not (`"none"` where the model gave none), and `null` where it cannot say.
 */
type StationAnswer = number | "range" | "blocked" | "none" | null;

/** The id the craft is given to a comms model, for the craft in the vehicle editor. */
const EDITOR_CRAFT = "craft";

/**
 * What the comms model says of each station's link to the craft at run time `t`: the
 * distance where it carries, `undefined` where it does not, `null` where the model cannot
 * say, which includes a station the world gave no id for, with the strength it states for
 * each link that carries. The bodies are placed by the prediction's own system, on the run's
 * axes, the same axes the craft and the stations are on.
 */
function modelAnswers(
  world: ContactWorld,
  link: CommsConfiguration,
  system: SolarSystem,
  baseUt: number,
  t: number,
  craft: Vec3,
  stations: readonly (Vec3 | undefined)[],
  relays: readonly (Vec3 | undefined)[],
): Required<Pick<Scene, "answers" | "strengths" | "rates">> &
  Pick<Scene, "route"> {
  const byIndex = new Map<number, ContactWorld["occluders"][number]>();
  for (const o of world.occluders)
    if (o.index !== undefined) byIndex.set(o.index, o);
  /* A body the comms model lists and the system does not hold has no place, so whether it is in the way of any link is not known. */
  if ([...byIndex.values()].some((o) => system.body(o.name) === undefined))
    return {
      answers: world.stations.map(() => null),
      strengths: world.stations.map(() => undefined),
      rates: world.stations.map(() => undefined),
      ...(world.relays?.length ? { route: null } : {}),
    };
  /*
   * A model reads every body's place for each link it is asked about, and a
   * scene asks about every pair of ends, so each body is placed and turned
   * once for the scene.
   */
  const places = new Map<number, Vec3>();
  const turns = new Map<number, ReturnType<SolarSystem["orientationAt"]>>();
  const frames: CommsFrames = {
    nodePosition: (id, ut) => {
      if (Math.abs(ut - baseUt - t) > 1e-6) return undefined;
      if (id === (world.craftId ?? EDITOR_CRAFT)) return craft;
      const relay = (world.relays ?? []).findIndex((r) => r.id === id);
      if (relay >= 0) return relays[relay];
      const i = world.stations.findIndex((s) => `ground:${s.id}` === id);
      return i < 0 ? undefined : stations[i];
    },
    bodyPosition: (index) => {
      const had = places.get(index);
      if (had) return had;
      const body = byIndex.get(index);
      const at: Vec3 = body
        ? system.relativeToLaunch(body.name, t).pos
        : [0, 0, 0];
      places.set(index, at);
      return at;
    },
    bodyOrientation: (index) => {
      if (turns.has(index)) return turns.get(index);
      const body = byIndex.get(index);
      const turned = body ? system.orientationAt(body.name, t) : undefined;
      turns.set(index, turned);
      return turned;
    },
    bodyRadius: (index) => byIndex.get(index)?.radius,
  };
  const launchIndex = world.occluders.find((o) => o.name === world.body)?.index;
  const own: CommsEnd = {
    id: world.craftId ?? EDITOR_CRAFT,
    position: craft,
    isGroundStation: false,
    isRouteStart: true,
    ...(launchIndex === undefined ? {} : { bodyIndex: launchIndex }),
  };
  const strengths: (number | undefined)[] = world.stations.map(() => undefined);
  const rates: (number | null | undefined)[] = world.stations.map(
    () => undefined,
  );
  const stationEnds = world.stations.map((s, i): CommsEnd | undefined => {
    const at = stations[i];
    return s.id === undefined || at === undefined
      ? undefined
      : {
          id: `ground:${s.id}`,
          position: at,
          isGroundStation: true,
          ...(launchIndex === undefined ? {} : { bodyIndex: launchIndex }),
        };
  });
  const direct: (CommsLinkState | undefined)[] = [];
  const answers = world.stations.map((_, i) => {
    const at = stations[i];
    const there = stationEnds[i];
    if (there === undefined || at === undefined) return null;
    const answer = link.linkAt(own, there, baseUt + t, frames);
    direct[i] = answer;
    if (!answer.known) return null;
    if (!answer.connected) return answer.reason ?? "none";
    if (typeof answer.strength === "number" && answer.strength > 0)
      strengths[i] = answer.strength;
    rates[i] =
      typeof answer.rateBitsPerSecond === "number" &&
      Number.isFinite(answer.rateBitsPerSecond)
        ? answer.rateBitsPerSecond
        : null;
    const [dx, dy, dz] = sub(craft, at);
    return Math.hypot(dx, dy, dz);
  });
  if (!world.relays?.length) return { answers, strengths, rates };
  /* Where a station is reached directly under a game that searches in link order, the craft is in contact, and the route it takes is left to the stations' links as before. */
  const inOrder = link.routeSearch === "linkOrder";
  if (inOrder && answers.some((a) => typeof a === "number"))
    return { answers, strengths, rates };
  const relayEnds = world.relays.map((r, i): CommsEnd | undefined => {
    const at = relays[i];
    const index = world.occluders.find((o) => o.name === r.about)?.index;
    return at === undefined
      ? undefined
      : {
          id: r.id,
          position: at,
          isGroundStation: false,
          ...(index === undefined ? {} : { bodyIndex: index }),
        };
  });
  const route = routeHome(
    own,
    relayEnds,
    stationEnds,
    direct,
    link.minRelayTechLevel,
    (from, to) => link.linkAt(from, to, baseUt + t, frames),
  );
  /* The order such a game's links form in is not predicted, so a route another craft could carry is not known: neither contact nor a loss of signal. */
  if (inOrder)
    return {
      answers,
      strengths,
      rates,
      ...(route === undefined ? {} : { route: null }),
    };
  return { answers, strengths, rates, route };
}

/** One direction of a link, as the route search reads the comms model's answer for it. */
interface Way {
  rate: number | null;
  strength?: number;
  routeCost?: number;
  techLevel?: number;
}

/** A link of the route search between two nodes: 0 is the craft, then the other craft in the world's order, then the stations in theirs. */
interface Hop {
  a: number;
  b: number;
  /** The distance between the two nodes in metres. */
  length: number;
  /** False for a link the comms model cannot answer for, which may or may not carry. */
  sure: boolean;
  /** The link from `a` to `b`, absent where it is not sure. */
  fwd?: Way;
  /** The link from `b` to `a`, absent where it is not sure. */
  back?: Way;
}

const finiteOr = (v: number | null | undefined): number | undefined =>
  v !== undefined && v !== null && Number.isFinite(v) ? v : undefined;

const wayOf = (state: CommsLinkState): Way => {
  const strength = finiteOr(state.strength);
  const routeCost = finiteOr(state.routeCost);
  const techLevel = finiteOr(state.receiverTechLevel);
  return {
    rate: finiteOr(state.rateBitsPerSecond) ?? null,
    ...(strength === undefined ? {} : { strength }),
    ...(routeCost === undefined ? {} : { routeCost }),
    ...(techLevel === undefined ? {} : { techLevel }),
  };
};

/**
 * The route from the craft to a ground station, straight or through the other
 * craft, as the comms model's game chooses it: by the least total route cost
 * where the open links state one, crossing toward another craft only at the
 * model's minimum receiver level, by the greatest product of strengths where
 * every open link states a strength, and otherwise the shortest. A link
 * between two craft, or a craft and a station, is open where the model says it
 * carries both ways. `undefined` where no route reaches a station, and `null`
 * where a link the model cannot answer for could make a route or better the
 * one found, or where the minimum receiver level is needed and not read.
 */
function routeHome(
  own: CommsEnd,
  relays: readonly (CommsEnd | undefined)[],
  stations: readonly (CommsEnd | undefined)[],
  direct: readonly (CommsLinkState | undefined)[],
  minRelayStated: number | null | undefined,
  ask: (from: CommsEnd, to: CommsEnd) => CommsLinkState,
): RelayRoute | null | undefined {
  const firstStation = 1 + relays.length;
  const isStation = (n: number) => n >= firstStation;
  const endOf = (n: number): CommsEnd | undefined =>
    n === 0 ? own : isStation(n) ? stations[n - firstStation] : relays[n - 1];
  const between = (a: CommsEnd, b: CommsEnd) =>
    Math.hypot(
      a.position[0] - b.position[0],
      a.position[1] - b.position[1],
      a.position[2] - b.position[2],
    );
  const hops: Hop[] = [];
  for (const [i, state] of direct.entries()) {
    const there = stations[i];
    if (!state || !there) {
      /* A station that cannot be placed is one the craft may or may not reach. */
      hops.push({ a: 0, b: firstStation + i, length: 0, sure: false });
      continue;
    }
    if (!state.known) {
      hops.push({ a: 0, b: firstStation + i, length: 0, sure: false });
      continue;
    }
    if (state.connected)
      hops.push({
        a: 0,
        b: firstStation + i,
        length: between(own, there),
        sure: true,
        fwd: wayOf(state),
      });
  }
  /* The other craft are asked about outward from the craft, so one nothing reaches costs no answers. */
  const reached = new Set<number>();
  const pending: number[] = [0];
  const link = (a: number, b: number): boolean => {
    const from = endOf(a);
    const to = endOf(b);
    if (!from || !to) {
      hops.push({ a, b, length: 0, sure: false });
      return true;
    }
    const fwd = ask(from, to);
    const back = ask(to, from);
    if (!fwd.known || !back.known) {
      hops.push({ a, b, length: 0, sure: false });
      return true;
    }
    if (!fwd.connected || !back.connected) return false;
    hops.push({
      a,
      b,
      length: between(from, to),
      sure: true,
      fwd: wayOf(fwd),
      back: wayOf(back),
    });
    return true;
  };
  for (let from = pending.shift(); from !== undefined; from = pending.shift()) {
    for (let r = 1; r < firstStation; r++) {
      if (r === from || reached.has(r)) continue;
      if (link(from, r)) {
        reached.add(r);
        pending.push(r);
      }
    }
    if (from === 0) continue;
    for (let s = firstStation; s < firstStation + stations.length; s++)
      link(from, s);
  }
  const open = hops.filter((h) => h.sure);
  const toward = (h: Hop, from: number) => (h.a === from ? h.fwd : h.back);
  const byCost = open.some(
    (h) => h.fwd?.routeCost !== undefined || h.back?.routeCost !== undefined,
  );
  const byStrength =
    !byCost &&
    open.length > 0 &&
    open.every((h) => h.fwd?.strength !== undefined);
  const minRelay =
    minRelayStated === undefined
      ? undefined
      : minRelayStated !== null && minRelayStated > 0
        ? minRelayStated
        : 0;
  /* A link that is not sure costs nothing in the bound, so a route through it that beats the sure one cannot be ruled out. */
  const step = (h: Hop, from: number, to: number): number | undefined => {
    if (!h.sure) return 0;
    const way = toward(h, from);
    if (byCost) {
      if (way?.routeCost === undefined) return undefined;
      if (!isStation(to) && minRelay !== undefined) {
        if (way.techLevel === undefined || way.techLevel < minRelay)
          return undefined;
      }
      return way.routeCost;
    }
    if (byStrength) {
      const strength = h.fwd?.strength;
      return strength === undefined || strength <= 0
        ? undefined
        : -Math.log(strength);
    }
    return h.length;
  };
  const sure = leastRoute(open, isStation, step);
  const bound = leastRoute(hops, isStation, step);
  if (bound && (!sure || bound.cost < sure.cost - 1e-9)) return null;
  if (!sure) return undefined;
  let metres = 0;
  let rate: number | null = Number.POSITIVE_INFINITY;
  let levelled = false;
  for (const [i, n] of sure.route.entries()) {
    const next = sure.route[i + 1];
    if (next === undefined) break;
    const h = open.find(
      (x) => (x.a === n && x.b === next) || (x.b === n && x.a === next),
    );
    const way = h && toward(h, n);
    metres += h?.length ?? 0;
    rate =
      rate === null || way === undefined || way.rate === null
        ? null
        : Math.min(rate, way.rate);
    if (!isStation(next) && way?.techLevel !== undefined) levelled = true;
  }
  if (byCost && minRelay === undefined && levelled) return null;
  const first = sure.route[1];
  const last = sure.route[sure.route.length - 1];
  return {
    ...(first !== undefined && !isStation(first) ? { relay: first - 1 } : {}),
    station: last - firstStation,
    metres,
    rate,
  };
}

/** The cheapest route from the craft, node 0, to any station over `hops`, with its cost and the nodes it passes, or `undefined` where none reaches one. `step` is what crossing a link from one node to the next costs, or `undefined` where it is not crossed that way. */
function leastRoute(
  hops: readonly Hop[],
  isStation: (n: number) => boolean,
  step: (h: Hop, from: number, to: number) => number | undefined,
): { cost: number; route: number[] } | undefined {
  const dist = new Map<number, number>([[0, 0]]);
  const via = new Map<number, number>();
  const done = new Set<number>();
  for (;;) {
    let here: number | undefined;
    for (const [n, d] of dist)
      if (!done.has(n) && (here === undefined || d < (dist.get(here) ?? 0)))
        here = n;
    if (here === undefined) return undefined;
    if (isStation(here)) {
      const route = [here];
      for (let n = via.get(here); n !== undefined; n = via.get(n))
        route.unshift(n);
      return { cost: dist.get(here) ?? 0, route };
    }
    done.add(here);
    for (const h of hops) {
      const next = h.a === here ? h.b : h.b === here ? h.a : undefined;
      if (next === undefined || done.has(next)) continue;
      const c = step(h, here, next);
      if (c === undefined) continue;
      const d = (dist.get(here) ?? 0) + c;
      if (d < (dist.get(next) ?? Number.POSITIVE_INFINITY)) {
        dist.set(next, d);
        via.set(next, here);
      }
    }
  }
}

/** Bits in a megabyte, as the game's data rates are turned into megabytes. */
const BITS_IN_A_MEGABYTE = 8_000_000;

/**
 * The megabytes a second the route home carries in `scene`: the greatest rate
 * of the stations' links that carry, 0 where none carries, and `null` where
 * nothing can be said of contact, no comms model decides, or a link that
 * carries is given no rate.
 */
function linkRateAt(world: ContactWorld, scene: Scene): number | null {
  if (!scene.rates || notKnownAt(world, scene)) return null;
  if (scene.route === null) return null;
  if (scene.route)
    return scene.route.rate === null
      ? null
      : scene.route.rate / BITS_IN_A_MEGABYTE;
  let best = 0;
  for (const [i, s] of world.stations.entries()) {
    if (reachedAt(scene, i, s.reach) === undefined) continue;
    const rate = scene.rates[i];
    if (rate === null || rate === undefined) return null;
    best = Math.max(best, rate);
  }
  return best / BITS_IN_A_MEGABYTE;
}

/**
 * The launch body's centre as the origin and its pole along +Z, as the
 * prediction's own solar system places every body: the stations turn with the
 * launch body, a craft about another body is that body's place plus its own,
 * and each body in the comms model's list blocks a path at the radius the
 * model gives it. The system is the prediction's own, so every body is where
 * the flight itself finds it.
 */
function systemFrame(
  world: ContactWorld,
  system: SolarSystem,
  baseUt: number,
): ContactFrame {
  const radii = new Map(world.occluders.map((o) => [o.name, o]));
  const blocking = world.occluders.filter(
    (o) => withinLaunchBody(system, o.name) && o.occludingRadius > 0,
  );
  const sceneAt = (t: number, craft: Vec3): Scene => {
    const stations = stationsAt(world, system, t);
    const relays = (world.relays ?? []).map((r): Vec3 | undefined => {
      if (r.surface) return restingAt(system, r.about, r.surface, t);
      /* A craft the tables do not hold at `t` has no place, and a link to it is not known. */
      try {
        const about = system.craftAbout(r.about, t, r.id);
        return about
          ? add(system.relativeToLaunch(r.about, t).pos, about.pos)
          : undefined;
      } catch {
        return undefined;
      }
    });
    return {
      t,
      known: stations !== undefined,
      craft,
      ...(stations && world.link
        ? modelAnswers(
            world,
            world.link,
            system,
            baseUt,
            t,
            craft,
            stations,
            relays,
          )
        : {}),
      stations: stations ?? world.stations.map(() => undefined),
      blockers: blocking.map((o) => ({
        centre: system.relativeToLaunch(o.name, t).pos,
        radius: o.occludingRadius,
      })),
    };
  };
  /*
   * A scene asks the comms model of every pair of ends, and the figures of one
   * flight read the same moment more than once: the edge of a stretch in
   * contact is the edge of a station's, and the delay is stated at moments the
   * sweep tests. Each moment's scene is worked out once for the frame.
   */
  const scenes = new Map<number, Scene>();
  return {
    craftAt: (p) => {
      const name = p.body ?? system.launchBody;
      const body = radii.get(name);
      if (!body || !withinLaunchBody(system, name)) return undefined;
      const fixed = place(p.latitude, p.longitude, body.radius + p.altitude);
      const turnedOn = onRunAxes(system, name, p.t, fixed);
      /* Where the provider does not turn the launch body no station is known, so the craft's place about it decides nothing. A craft about another body, whose turning is not given, cannot be placed. */
      const own = turnedOn ?? (name === system.launchBody ? fixed : undefined);
      if (!own) return undefined;
      return add(system.relativeToLaunch(name, p.t).pos, own);
    },
    scene: (t, craft) => {
      const had = scenes.get(t);
      if (
        had &&
        had.craft[0] === craft[0] &&
        had.craft[1] === craft[1] &&
        had.craft[2] === craft[2]
      )
        return had;
      const made = sceneAt(t, craft);
      scenes.set(t, made);
      return made;
    },
  };
}

/**
 * The axes one flight in `world` is swept on, for the run that starts at game
 * time `baseUt`. The sweeps of one flight handed the same frame work out each
 * moment once between them. A frame holds what it worked out, so it is kept
 * no longer than the flight's sweeps take.
 */
export function contactFrame(
  world: ContactWorld,
  baseUt: number,
): ContactFrame {
  return world.system
    ? systemFrame(world, world.system, baseUt)
    : bodyFrame(world);
}

/** The distance from a station to the craft, in metres, when the station reaches it, or `undefined` when a body is in the way or the station states a shorter reach. */
function reachedAt(
  scene: Scene,
  index: number,
  reach: number | undefined,
): number | undefined {
  if (!scene.known) return undefined;
  if (scene.answers) {
    const answer = scene.answers[index];
    return typeof answer === "number" ? answer : undefined;
  }
  const station = scene.stations[index];
  if (!station) return undefined;
  for (const b of scene.blockers) {
    if (!clearOf(station, scene.craft, b.centre, b.radius)) return undefined;
  }
  const [dx, dy, dz] = sub(scene.craft, station);
  const distance = Math.hypot(dx, dy, dz);
  return reach === undefined || distance <= reach ? distance : undefined;
}

/** Whether a station, or any station when `only` is not given, reaches the craft in `scene`. */
function seen(world: ContactWorld, scene: Scene, only?: number): boolean {
  if (only === undefined && scene.known && scene.route) return true;
  const indices = only === undefined ? world.stations.map((_, i) => i) : [only];
  return indices.some(
    (i) => reachedAt(scene, i, world.stations[i].reach) !== undefined,
  );
}

/**
 * The index of the station whose link carries the signal in `scene`, or
 * `undefined` when none reaches the craft. Where the comms model states a
 * strength for every station that reaches the craft it is the one with the
 * greatest, the first listed of equals, which is the station the game routes
 * a craft with only direct links to. Otherwise it is the nearest.
 */
function carrierOf(world: ContactWorld, scene: Scene): number | undefined {
  /* Where the route home is through another craft, that craft carries the signal and no station does. */
  if (scene.route?.relay !== undefined) return undefined;
  if (scene.route) return scene.route.station;
  const reaching = world.stations.flatMap((s, i) => {
    const d = reachedAt(scene, i, s.reach);
    return d === undefined ? [] : [{ i, d, strength: scene.strengths?.[i] }];
  });
  const stated = reaching.every((r) => r.strength !== undefined);
  let best: (typeof reaching)[number] | undefined;
  for (const r of reaching) {
    const better =
      best === undefined ||
      (stated ? (r.strength ?? 0) > (best.strength ?? 0) : r.d < best.d);
    if (better) best = r;
  }
  return best?.i;
}

/** The distance in metres to the station nearest the craft in `scene`, whether or not a body is in the way, or `undefined` where no station has a place. */
function nearestStation(scene: Scene): number | undefined {
  let best: number | undefined;
  for (const s of scene.stations) {
    if (!s) continue;
    const [dx, dy, dz] = sub(scene.craft, s);
    const d = Math.hypot(dx, dy, dz);
    if (best === undefined || d < best) best = d;
  }
  return best;
}

/** The distance in metres to the station whose link carries the signal in `scene`, or `undefined` when none reaches the craft. */
function nearest(world: ContactWorld, scene: Scene): number | undefined {
  if (scene.known && scene.route) return scene.route.metres;
  const carrier = carrierOf(world, scene);
  return carrier === undefined
    ? undefined
    : reachedAt(scene, carrier, world.stations[carrier].reach);
}

const lerp = (a: number, b: number, f: number) => a + (b - a) * f;

/** One placed sample of the flight. */
interface Placed {
  t: number;
  craft: Vec3;
}

const BISECTIONS = 14;

/** Seconds between the samples a sweep tests, over a long coast. */
const SWEEP_STEP_SECONDS = 5;

/**
 * The most seconds between two samples of a sweep over which contact is
 * interpolated. The run samples a coast at least once a minute, so a stretch
 * with no sample for longer than twice that was not looked at, and says
 * nothing of contact.
 */
const MAX_SAMPLE_GAP_SECONDS = 120;

/**
 * The game times, by body, the provider's orientation is asked at so that
 * `tracks` can be swept for contact and their delay stated every `delayEvery`
 * seconds: the launch body, which the stations stand on, about every sample,
 * and a body a craft is about about the samples it is about it. Each sample is
 * read between the two instants of the body's grid either side of it, a grid
 * of whole multiples of `gridSeconds(body)` in game time, so the ask grows
 * with the span the runs cover and not with how many samples they hold, and
 * the same instants are asked whatever runs are drawn. Times are ascending
 * and without repeats.
 */
export function contactInstants(
  launchBody: string,
  tracks: readonly (readonly TrackPoint[])[],
  baseUt: number,
  delayEvery: number,
  gridSeconds: (body: string) => number,
): Record<string, number[]> {
  const wanted = new Map<string, Set<number>>();
  const want = (body: string, ut: number) => {
    const set = wanted.get(body) ?? new Set<number>();
    const step = gridSeconds(body);
    const below = Math.floor(ut / step);
    set.add(below * step);
    if (below * step < ut) set.add((below + 1) * step);
    wanted.set(body, set);
  };
  for (const track of tracks) {
    let sweepKept = Number.NEGATIVE_INFINITY;
    let delayKept = Number.NEGATIVE_INFINITY;
    let sweeping = false;
    let delaying = false;
    for (const [i, p] of track.entries()) {
      const final = i === track.length - 1;
      sweeping = i === 0 || final || p.t - sweepKept >= SWEEP_STEP_SECONDS;
      delaying = i === 0 || final || p.t - delayKept >= delayEvery;
      if (!sweeping && !delaying) continue;
      if (sweeping) sweepKept = p.t;
      if (delaying) delayKept = p.t;
      want(launchBody, baseUt + p.t);
      if (p.body !== undefined && p.body !== launchBody)
        want(p.body, baseUt + p.t);
    }
  }
  // The run's start fixes the axes it is swept on.
  want(launchBody, baseUt);
  return Object.fromEntries(
    [...wanted].map(([body, uts]) => [body, [...uts].sort((a, b) => a - b)]),
  );
}

/** Grid instants a body's orientation is asked at in each of its turns. */
const ORIENTATIONS_PER_TURN = 64;
/** Seconds between grid instants for a body whose turning is not listed. */
const UNLISTED_TURN_GRID_SECONDS = 60;

/**
 * Seconds between the instants a body's orientation is asked at: a 64th of
 * its turn, so the blend between two neighbours, which turns at a constant
 * rate the shorter way round, follows a body turning steadily exactly.
 */
export function orientationGridSeconds(rotationPeriod: number | undefined) {
  return rotationPeriod && rotationPeriod > 0
    ? Math.abs(rotationPeriod) / ORIENTATIONS_PER_TURN
    : UNLISTED_TURN_GRID_SECONDS;
}

/**
 * The moment between two samples, in seconds, that `test` changes at, found
 * by halving. The craft is taken as moving in a straight line between them.
 */
function edgeBetween(
  test: (t: number, craft: Vec3) => boolean,
  a: Placed,
  b: Placed,
  from: boolean,
): number {
  let lo = 0;
  let hi = 1;
  for (let i = 0; i < BISECTIONS; i++) {
    const mid = (lo + hi) / 2;
    if (test(lerp(a.t, b.t, mid), lerpVec(a.craft, b.craft, mid)) === from)
      lo = mid;
    else hi = mid;
  }
  return lerp(a.t, b.t, (lo + hi) / 2);
}

/**
 * The stretches of the flight, from its first sample to its last, over which
 * `test` holds and fails in turn. `at` gives what `test` says at each sample,
 * where that is already worked out, and `test` is then asked only between two
 * samples that differ.
 */
function spansOf(
  test: (t: number, craft: Vec3) => boolean,
  home: readonly Placed[],
  baseUt: number,
  at: (i: number) => boolean = (i) => test(home[i].t, home[i].craft),
  /** What a stretch between samples further apart than {@link MAX_SAMPLE_GAP_SECONDS} is taken as, since nothing was looked at in it. */
  unsampled = false,
): ContactSpan[] {
  const spans: ContactSpan[] = [];
  let start = home[0].t;
  let now = at(0);
  for (let i = 1; i < home.length; i++) {
    const next = at(i);
    if (home[i].t - home[i - 1].t > MAX_SAMPLE_GAP_SECONDS) {
      const before = home[i - 1].t;
      if (before > start)
        spans.push({
          startUt: baseUt + start,
          endUt: baseUt + before,
          inContact: now,
        });
      spans.push({
        startUt: baseUt + before,
        endUt: baseUt + home[i].t,
        inContact: unsampled,
      });
      start = home[i].t;
      now = next;
      continue;
    }
    if (next === now) continue;
    const edge = edgeBetween(test, home[i - 1], home[i], now);
    spans.push({
      startUt: baseUt + start,
      endUt: baseUt + edge,
      inContact: now,
    });
    start = edge;
    now = next;
  }
  spans.push({
    startUt: baseUt + start,
    endUt: baseUt + home[home.length - 1].t,
    inContact: now,
  });
  return spans;
}

/**
 * Whether nothing can be said of contact at a scene: the stations' places are
 * not known, or no station reaches the craft and at least one cannot be
 * answered for, by the comms model or for want of the station's height.
 */
function notKnownAt(world: ContactWorld, scene: Scene): boolean {
  if (!scene.known) return true;
  if (scene.route) return false;
  const answers = scene.answers;
  if (scene.route === null && !answers?.some((a) => typeof a === "number"))
    return true;
  if (!answers)
    return scene.stations.some((s) => s === undefined) && !seen(world, scene);
  return (
    !answers.some((a) => typeof a === "number") &&
    answers.some((a) => a === null)
  );
}

/** The cause of a stretch out of contact at one scene, from what the model said of each station. */
function causeAt(scene: Scene): ContactCause | undefined {
  const answers = scene.answers;
  if (!answers) return undefined;
  const range = answers.some((a) => a === "range");
  const blocked = answers.some((a) => a === "blocked");
  if (range && blocked) return "both";
  if (range) return "range";
  return blocked ? "blocked" : "unstated";
}

/** The craft's place at run time `t`, between the two samples that hold it. */
function craftAtTime(home: readonly Placed[], t: number): Vec3 {
  for (let i = 1; i < home.length; i++) {
    if (t <= home[i].t) {
      const span = home[i].t - home[i - 1].t;
      return lerpVec(
        home[i - 1].craft,
        home[i].craft,
        span === 0 ? 0 : (t - home[i - 1].t) / span,
      );
    }
  }
  return home[home.length - 1].craft;
}

/** The `notKnown` field of a sweep: the stretches the stations' places are not known, or nothing when every stretch is. */
function notKnownOf(
  world: ContactWorld,
  frame: ContactFrame,
  home: readonly Placed[],
  baseUt: number,
  at: (i: number) => boolean,
): { notKnown?: { from: number; to: number }[] } {
  const spans = spansOf(
    (t, craft) => notKnownAt(world, frame.scene(t, craft)),
    home,
    baseUt,
    at,
    true,
  )
    .filter((s) => s.inContact)
    .map((s) => ({ from: s.startUt, to: s.endUt }));
  return spans.length > 0 ? { notKnown: spans } : {};
}

/**
 * The stretches of a predicted flight in which a ground station reaches the
 * craft, as a whole and for each station, from the run's track. `baseUt` is
 * the game time of the run's start.
 *
 * With the world's solar system the sweep follows the craft wherever it flies
 * within the launch body's sphere of influence, about the launch body or any
 * body that orbits it, and every body the comms model lists blocks a path at
 * its blocking radius. Without one it covers the part of the flight about the
 * launch body. The sweep ends where the flight leaves what it can place.
 *
 * A station that states a reach reaches the craft only within it; one that
 * states none reaches it wherever it can see it. The one-way delay is the
 * distance to the nearest station that reaches the craft over the world's
 * signal speed.
 */
export function sweepContacts(
  world: ContactWorld,
  track: readonly TrackPoint[],
  baseUt: number,
  frame: ContactFrame = contactFrame(world, baseUt),
): PlanningContacts {
  const home: Placed[] = [];
  let lastKept = Number.NEGATIVE_INFINITY;
  let ended = false;
  for (const [i, p] of track.entries()) {
    const craft = frame.craftAt(p);
    if (craft === undefined) {
      ended = true;
      break;
    }
    const final = i === track.length - 1;
    if (home.length === 0 || final || p.t - lastKept >= SWEEP_STEP_SECONDS) {
      home.push({ t: p.t, craft });
      lastKept = p.t;
    }
  }
  const test = (only?: number) => (t: number, craft: Vec3) =>
    seen(world, frame.scene(t, craft), only);
  const none = (state: ContactState): PlanningContacts => ({
    state,
    body: world.body,
    spans: [],
    stations: [],
    relays: [],
    trace: [],
    uncertain: [],
    delay: [],
    linkRate: [],
    coveredSeconds: 0,
    contactSeconds: 0,
    lossCount: 0,
    longestGapSeconds: 0,
    flightEnds: ended,
  });
  if (!world.hasAntenna) return none("no-antenna");
  if (home.length < 2) return none("ready");
  const speed = world.signalSpeed;
  const delayed = speed !== undefined && speed > 0;
  /*
   * Each sample's scene is worked out once and every figure of the sample read
   * from it. A scene places every station and asks the comms model of each, so
   * working it out again for each figure cost as many times the sweep.
   */
  const facts = home.map((p) => {
    const scene = frame.scene(p.t, p.craft);
    return {
      seen: seen(world, scene),
      notKnown: notKnownAt(world, scene),
      carrier: carrierOf(world, scene),
      /* The other craft the signal first passes through, where the route home is through one. */
      relay: scene.known ? scene.route?.relay : undefined,
      distance: nearestStation(scene),
      nearest: delayed ? nearest(world, scene) : undefined,
      rate: linkRateAt(world, scene),
    };
  });
  const spans = spansOf(test(), home, baseUt, (i) => facts[i].seen).map(
    (span) => {
      if (span.inContact || !world.link) return span;
      const t = (span.startUt + span.endUt) / 2 - baseUt;
      const cause = causeAt(frame.scene(t, craftAtTime(home, t)));
      return cause === undefined ? span : { ...span, cause };
    },
  );
  const last = home[home.length - 1].t;
  const unknown = notKnownOf(
    world,
    frame,
    home,
    baseUt,
    (i) => facts[i].notKnown,
  );
  /* A stretch not known is neither a gap nor time in contact, so the figures count only what the sweep can say. */
  const gaps = knownGaps({ spans, notKnown: unknown.notKnown });
  const notKnownSeconds = (unknown.notKnown ?? []).reduce(
    (sum, u) => sum + (u.to - u.from),
    0,
  );
  let maxDelay: number | undefined;
  const delay: { ut: number; seconds: number | null }[] = [];
  if (delayed) {
    for (const [i, p] of home.entries()) {
      const d = facts[i].nearest;
      const seconds = d === undefined ? null : d / (speed as number);
      delay.push({ ut: baseUt + p.t, seconds });
      if (seconds !== null && (maxDelay === undefined || seconds > maxDelay))
        maxDelay = seconds;
    }
  }
  return {
    state: "ready",
    body: world.body,
    spans,
    stations: world.stations.map((s, i) => ({
      name: s.name,
      spans: spansOf(
        (t, craft) => carrierOf(world, frame.scene(t, craft)) === i,
        home,
        baseUt,
        (k) => facts[k].carrier === i,
      ),
    })),
    relays: (world.relays ?? []).map((r, i) => ({
      name: r.name,
      spans: spansOf(
        (t, craft) => {
          const scene = frame.scene(t, craft);
          return scene.known && scene.route?.relay === i;
        },
        home,
        baseUt,
        (k) => facts[k].relay === i,
      ),
    })),
    trace: home.flatMap((p, i) => {
      const { distance, relay } = facts[i];
      if (distance === undefined) return [];
      const carrier =
        relay === undefined ? facts[i].carrier : world.stations.length + relay;
      return [
        {
          ut: baseUt + p.t,
          distance,
          ...(carrier === undefined ? {} : { carrier }),
        },
      ];
    }),
    uncertain: [],
    ...unknown,
    delay,
    linkRate: home.map((p, i) => ({
      t: p.t,
      megabytesPerSecond: facts[i].rate,
    })),
    coveredSeconds: last - home[0].t - notKnownSeconds,
    /* A stretch out of contact that only resumes after one not known is the same loss, not another. */
    lossCount: gaps.filter(
      (g, k) =>
        k === 0 ||
        !(unknown.notKnown ?? []).some(
          (u) => u.from === gaps[k - 1].endUt && u.to === g.startUt,
        ),
    ).length,
    contactSeconds: spans
      .filter((s) => s.inContact)
      .reduce((sum, s) => sum + (s.endUt - s.startUt), 0),
    longestGapSeconds: gaps.reduce(
      (most, s) => Math.max(most, s.endUt - s.startUt),
      0,
    ),
    ...(maxDelay === undefined ? {} : { maxDelaySeconds: maxDelay }),
    flightEnds: ended,
  };
}

/**
 * The stretches of one run's flight in which any station reaches the craft,
 * for the drawn runs of a prediction, which are swept for contact alone.
 */
export function runSpans(
  world: ContactWorld,
  track: readonly TrackPoint[],
  baseUt: number,
  frame: ContactFrame = contactFrame(world, baseUt),
): ContactSpan[] {
  if (!world.hasAntenna) return [];
  const placed: Placed[] = [];
  let lastKept = Number.NEGATIVE_INFINITY;
  for (const [i, p] of track.entries()) {
    const craft = frame.craftAt(p);
    if (craft === undefined) break;
    if (
      placed.length === 0 ||
      i === track.length - 1 ||
      p.t - lastKept >= SWEEP_STEP_SECONDS
    ) {
      placed.push({ t: p.t, craft });
      lastKept = p.t;
    }
  }
  if (placed.length < 2) return [];
  return spansOf(
    (t, craft) => seen(world, frame.scene(t, craft)),
    placed,
    baseUt,
  );
}

/**
 * The one-way delay along one run's flight, in seconds from the run's start,
 * to the nearest station that reaches the craft, `null` where none does, one
 * sample every `every` seconds. Empty without signal delay or an antenna.
 */
export function runDelay(
  world: ContactWorld,
  track: readonly TrackPoint[],
  baseUt: number,
  every: number,
  frame: ContactFrame = contactFrame(world, baseUt),
): { ut: number; seconds: number | null }[] {
  const speed = world.signalSpeed;
  if (!world.hasAntenna || speed === undefined || speed <= 0) return [];
  const out: { ut: number; seconds: number | null }[] = [];
  let lastKept = Number.NEGATIVE_INFINITY;
  for (const [i, p] of track.entries()) {
    const craft = frame.craftAt(p);
    if (craft === undefined) break;
    if (out.length === 0 || i === track.length - 1 || p.t - lastKept >= every) {
      const d = nearest(world, frame.scene(p.t, craft));
      out.push({
        ut: baseUt + p.t,
        seconds: d === undefined ? null : d / speed,
      });
      lastKept = p.t;
    }
  }
  return out;
}

/** The seconds between `from` and `to`, game times, in which the craft is out of contact. */
export function outOfContactBetween(
  contacts: PlanningContacts,
  from: number,
  to: number,
): number {
  return knownGaps(contacts).reduce(
    (sum, s) =>
      sum + Math.max(0, Math.min(s.endUt, to) - Math.max(s.startUt, from)),
    0,
  );
}

/**
 * The stretches in which some of the runs, by their spans, are in contact and
 * some are out of it. A run is in contact at a moment when a span of its own
 * that holds the moment is. Spans of a run that ended earlier say nothing of
 * the moments after, so only the moments every run covers are judged.
 */
export function uncertainSpans(
  runs: readonly (readonly ContactSpan[])[],
): { from: number; to: number }[] {
  const covered = runs.filter((r) => r.length > 0);
  if (covered.length < 2) return [];
  const from = Math.max(...covered.map((r) => r[0].startUt));
  const to = Math.min(...covered.map((r) => r[r.length - 1].endUt));
  const edges = [
    ...new Set([
      from,
      to,
      ...covered
        .flatMap((r) => r.flatMap((s) => [s.startUt, s.endUt]))
        .filter((t) => t > from && t < to),
    ]),
  ].sort((a, b) => a - b);
  const out: { from: number; to: number }[] = [];
  for (let i = 1; i < edges.length; i++) {
    const mid = (edges[i - 1] + edges[i]) / 2;
    const inside = covered.filter((r) =>
      r.some((s) => s.inContact && s.startUt <= mid && mid <= s.endUt),
    ).length;
    if (inside === 0 || inside === covered.length) continue;
    const last = out.at(-1);
    if (last && last.to === edges[i - 1]) last.to = edges[i];
    else out.push({ from: edges[i - 1], to: edges[i] });
  }
  return out;
}

/** The contact bands of a flight, or why there are none: `world` is what {@link contactWorld} answered. */
export function contactsFor(
  world: ContactWorld | "no-model" | "no-stations" | "not-heard",
  bodyName: string,
  track: readonly TrackPoint[],
  baseUt: number,
  frame?: ContactFrame,
): PlanningContacts {
  if (typeof world === "string")
    return {
      state: world,
      body: bodyName,
      spans: [],
      stations: [],
      relays: [],
      trace: [],
      uncertain: [],
      delay: [],
      linkRate: [],
      coveredSeconds: 0,
      contactSeconds: 0,
      lossCount: 0,
      longestGapSeconds: 0,
      flightEnds: false,
    };
  return sweepContacts(world, track, baseUt, frame);
}

/** The stretches out of contact with the stretches not known taken out, which are shown as their own. */
function knownGaps(
  contacts: Pick<PlanningContacts, "spans" | "notKnown">,
): ContactSpan[] {
  const unknown = contacts.notKnown ?? [];
  return contacts.spans
    .filter((s) => !s.inContact)
    .flatMap((s) => {
      let pieces: ContactSpan[] = [s];
      for (const u of unknown) {
        pieces = pieces.flatMap((p) => {
          if (u.to <= p.startUt || u.from >= p.endUt) return [p];
          return [
            ...(u.from > p.startUt ? [{ ...p, endUt: u.from }] : []),
            ...(u.to < p.endUt ? [{ ...p, startUt: u.to }] : []),
          ];
        });
      }
      return pieces;
    });
}

/** Whether the middle of a piece of the trace lies inside a stretch not known. */
function withinNotKnown(
  contacts: Pick<PlanningContacts, "notKnown">,
  points: ChartPoints,
): boolean {
  const starts = [0, ...points.breaks];
  return starts.every((from, k) => {
    const to = (starts[k + 1] ?? points.x.length) - 1;
    const middle = (points.x[from] + points.x[to]) / 2;
    return (contacts.notKnown ?? []).some(
      (u) => u.from <= middle && middle <= u.to,
    );
  });
}

/** What a loss of signal is put down to: the cause a comms model gave, a plain statement where it gave none, and behind the body only for the sweep's own line of sight. */
function lossReason(cause: ContactCause | undefined, body: string): string {
  if (cause === "range") return "out of range";
  if (cause === "both") return `out of range or behind ${body}`;
  if (cause === "unstated") return "not in contact with any station";
  return `behind ${body}`;
}

/** What a band over a stretch out of contact says at each of its ends. `gap` is the whole span, or what a stretch not known leaves of one. */
function gapEdges(
  contacts: PlanningContacts,
  gap: ContactSpan,
): Pick<ModeBand, "label" | "endLabel" | "open"> {
  const i = contacts.spans.findIndex(
    (s) => !s.inContact && s.startUt <= gap.startUt && gap.endUt <= s.endUt,
  );
  const span = contacts.spans[i];
  /* The start of the flight is no loss, and neither is the moment a stretch not known gives way to one out of contact. */
  const unknown = contacts.notKnown ?? [];
  const label =
    i > 0 &&
    gap.startUt === span.startUt &&
    !unknown.some((u) => u.to === gap.startUt)
      ? `Loss of signal: ${lossReason(span.cause, contacts.body)}`
      : "No contact";
  if (gap.endUt < span.endUt || unknown.some((u) => u.from === gap.endUt))
    return { label, endLabel: "Contact not known" };
  if (i < contacts.spans.length - 1)
    return { label, endLabel: "Acquisition of signal" };
  if (contacts.flightEnds)
    return { label, endLabel: "Contact prediction ends" };
  return { label, endLabel: "No acquisition in the plan", open: true };
}

/** The Timeline's bands for a sweep: a routine one over each stretch out of contact, saying how it begins and ends, and a caution one over each stretch not known. */
export function contactBands(contacts: PlanningContacts): ModeBand[] {
  return [
    ...knownGaps(contacts)
      .filter((s) => s.endUt > s.startUt)
      .map((s) => ({
        startUt: s.startUt,
        endUt: s.endUt,
        ...gapEdges(contacts, s),
        tone: "no-go" as const,
        routine: true,
      })),
    ...(contacts.notKnown ?? [])
      .filter((s) => s.to > s.from)
      .map((s) => ({
        startUt: s.from,
        endUt: s.to,
        label: "Contact not known",
        tone: "caution" as const,
        notKnown: true,
      })),
  ];
}

/** Parallel arrays for a line, with the indices at which a hole comes before the sample. */
export interface ChartPoints {
  x: number[];
  y: number[];
  breaks: number[];
}

/** Parallel arrays for a band, between `y` and `y2`, with the indices at which a hole comes before the sample. */
export interface BandPoints extends ChartPoints {
  y2: number[];
}

/**
 * What the two stacked charts of the contact section draw, on one time axis in
 * minutes from `start` to `end`: the distance to the nearest station as a
 * line cut into pieces, each piece the link that carries the signal there or
 * the stretches out of contact, shaded stretches behind it, and for each
 * station the stretches its link carries the signal as one band of a row.
 */
export interface ContactSeries {
  start: number;
  end: number;
  /** The top of the distance axis, in metres. */
  top: number;
  /** The distance line in metres. `carrier` is the index of the station whose link carries it, absent for the stretches out of contact. */
  line: {
    carrier: number | undefined;
    /** True for a stretch of the line over a stretch not known, which is no link and no gap. */
    notKnown?: true;
    points: ChartPoints;
  }[];
  /** The stretches out of contact, as bands the height of the distance axis. */
  noContact: BandPoints;
  /** The stretches the provider gives no orientation for the launch body, as bands the height of the distance axis. */
  notKnown: BandPoints;
  /** The stretches the drawn runs disagree on, as bands the height of the distance axis. */
  uncertain: BandPoints;
  /** One row for each station and then each other craft that can pass the signal on, in the order of the sweep, with the stretches it carries the signal. */
  rows: { label: string; band: BandPoints }[];
}

/** The pieces of the trace where `piece` is the same: each a run of samples, with the sample that ends it, so neighbouring pieces meet. */
function pieces(
  trace: PlanningContacts["trace"],
): { carrier: number | undefined; points: ChartPoints }[] {
  const out: { carrier: number | undefined; points: ChartPoints }[] = [];
  const byCarrier = new Map<number | undefined, ChartPoints>();
  const group = (carrier: number | undefined) => {
    let g = byCarrier.get(carrier);
    if (!g) {
      g = { x: [], y: [], breaks: [] };
      byCarrier.set(carrier, g);
      out.push({ carrier, points: g });
    }
    return g;
  };
  let open: number | undefined | null = null;
  trace.forEach((p, i) => {
    const g = group(p.carrier);
    /* Samples further apart than the sweep looks at say nothing between them, so no line joins them. */
    const unsampled = i > 0 && p.ut - trace[i - 1].ut > MAX_SAMPLE_GAP_SECONDS;
    if (open !== p.carrier || unsampled) {
      /* A piece starts from the sample before it, so it meets the piece it follows, and a hole comes between its own stretches. */
      if (g.x.length > 0) g.breaks.push(g.x.length);
      if (i > 0 && !unsampled) {
        g.x.push(trace[i - 1].ut);
        g.y.push(trace[i - 1].distance);
      }
    }
    g.x.push(p.ut);
    g.y.push(p.distance);
    open = p.carrier;
  });
  return out;
}

/** Bands from `low` to `high` over each stretch of `spans` that is in contact when `keep` is true and out of it when false, with a hole between. */
function bandsOf(
  spans: readonly ContactSpan[],
  keep: boolean,
  low: number,
  high: number,
): BandPoints {
  const out: BandPoints = { x: [], y: [], y2: [], breaks: [] };
  for (const s of spans) {
    if (s.inContact !== keep || s.endUt <= s.startUt) continue;
    if (out.x.length > 0) out.breaks.push(out.x.length);
    out.x.push(s.startUt, s.endUt);
    out.y.push(low, low);
    out.y2.push(high, high);
  }
  return out;
}

const SECONDS_PER_MINUTE = 60;

/** The points with their x moved from game time to minutes after `origin`. */
function inMinutes<T extends ChartPoints>(points: T, origin: number): T {
  return {
    ...points,
    x: points.x.map((ut) => (ut - origin) / SECONDS_PER_MINUTE),
  };
}

/**
 * The series of the contact section's charts for a sweep, with the time axis
 * in minutes after `origin`, the game time the prediction began, as the
 * Flight Plan's other whole-plan figures count it. `undefined` when the sweep
 * covers no flight.
 */
export function contactSeries(
  contacts: PlanningContacts,
  origin: number,
): ContactSeries | undefined {
  const first = contacts.spans[0]?.startUt;
  const last = contacts.spans.at(-1)?.endUt;
  if (first === undefined || last === undefined || contacts.trace.length < 2)
    return undefined;
  const top = Math.max(...contacts.trace.map((p) => p.distance)) * 1.05 || 1;
  /* The other craft that pass the signal on are rows under the stations', and the line counts them after the stations. */
  const carriers = [...contacts.stations, ...contacts.relays];
  const rowCount = carriers.length;
  return {
    start: (first - origin) / SECONDS_PER_MINUTE,
    end: (last - origin) / SECONDS_PER_MINUTE,
    top,
    line: pieces(contacts.trace).map((l) => ({
      carrier: l.carrier,
      ...(l.carrier === undefined && withinNotKnown(contacts, l.points)
        ? { notKnown: true as const }
        : {}),
      points: inMinutes(l.points, origin),
    })),
    noContact: inMinutes(bandsOf(knownGaps(contacts), false, 0, top), origin),
    notKnown: inMinutes(
      {
        x: (contacts.notKnown ?? []).flatMap((u) => [u.from, u.to]),
        y: (contacts.notKnown ?? []).flatMap(() => [0, 0]),
        y2: (contacts.notKnown ?? []).flatMap(() => [top, top]),
        breaks: (contacts.notKnown ?? [])
          .map((_, i) => i * 2)
          .filter((i) => i > 0),
      },
      origin,
    ),
    uncertain: inMinutes(
      {
        x: contacts.uncertain.flatMap((u) => [u.from, u.to]),
        y: contacts.uncertain.flatMap(() => [0, 0]),
        y2: contacts.uncertain.flatMap(() => [top, top]),
        breaks: contacts.uncertain.map((_, i) => i * 2).filter((i) => i > 0),
      },
      origin,
    ),
    rows: carriers.map((st, i) => ({
      label: st.name,
      /* The first station is at the top, so it has the highest band. */
      band: inMinutes(
        bandsOf(
          st.spans,
          true,
          rowCount - 1 - i + 0.15,
          rowCount - 1 - i + 0.85,
        ),
        origin,
      ),
    })),
  };
}
