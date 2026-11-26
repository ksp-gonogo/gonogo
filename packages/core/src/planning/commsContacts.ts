import type { SolarSystem, TrackPoint } from "@ksp-gonogo/prediction";
import type {
  CommsConfiguration,
  CommsEditorLinks,
  CommsEnd,
  CommsFrames,
  CommsGroundStations,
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
  /** The speed signals travel at under the game's delay setting, in metres per second. Absent with signal delay off. */
  signalSpeed?: number;
  /**
   * The comms model in force, asked for each station's link to the craft. Where it is
   * given and the world has a system, it decides contact, in place of each station's
   * stated reach and the bodies' blocking radii, and a station it cannot answer for
   * is not known and never in reach. Absent, the sweep goes by reach and line of sight.
   */
  link?: CommsConfiguration;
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
 * model has not said enough to predict.
 */
export type ContactState = "ready" | "no-antenna" | "no-model" | "no-stations";

/** The contact bands of a predicted flight, as the Planning pane summarises them. */
export interface PlanningContacts {
  state: ContactState;
  /** The body the sweep is about. */
  body: string;
  /** The stretches each station's link carries the signal, the nearest station that reaches the craft, over the same flight and in the same order as `spans`. */
  stations: readonly { name: string; spans: readonly ContactSpan[] }[];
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
    /** The index in `stations` of the station whose link carries the signal, absent out of contact. */
    carrier?: number;
  }[];
  /** The stretches in which some of the drawn runs are in contact and some are not, so the prediction cannot say which. Empty when the runs agree, and before any drawn run has flown. */
  uncertain: readonly { from: number; to: number }[];
  /** The stretches, in game time, of which nothing can be said: the provider gives no orientation for the launch body, so the stations' places are not known, or no station reaches the craft and at least one cannot be answered for, by the comms model or because the game gave it no height. They count as out of contact. Absent when every stretch is known. */
  notKnown?: readonly { from: number; to: number }[];
  /** The one-way delay in seconds along the flight, to the nearest station that reaches the craft, `null` where none does. Empty when signal delay is off. */
  delay: readonly { ut: number; seconds: number | null }[];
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
  const signalSpeed = num(input.links?.signalSpeed);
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
    ...(signalSpeed === undefined ? {} : { signalSpeed }),
    ...(input.link === undefined ? {} : { link: input.link }),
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
}

/** The craft's track as the axes it is swept on see it: a place for each sample, and the scene at a moment. */
interface Frame {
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
function bodyFrame(world: ContactWorld): Frame {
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
const CRAFT_ID = "craft";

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
): Required<Pick<Scene, "answers" | "strengths">> {
  const byIndex = new Map<number, ContactWorld["occluders"][number]>();
  for (const o of world.occluders)
    if (o.index !== undefined) byIndex.set(o.index, o);
  const frames: CommsFrames = {
    nodePosition: (id, ut) => {
      if (Math.abs(ut - baseUt - t) > 1e-6) return undefined;
      if (id === CRAFT_ID) return craft;
      const i = world.stations.findIndex((s) => `ground:${s.id}` === id);
      return i < 0 ? undefined : stations[i];
    },
    bodyPosition: (index) => {
      const body = byIndex.get(index);
      return body ? system.relativeToLaunch(body.name, t).pos : [0, 0, 0];
    },
    bodyOrientation: (index) => {
      const body = byIndex.get(index);
      return body ? system.orientationAt(body.name, t) : undefined;
    },
    bodyRadius: (index) => byIndex.get(index)?.radius,
  };
  const launchIndex = world.occluders.find((o) => o.name === world.body)?.index;
  const own: CommsEnd = {
    id: CRAFT_ID,
    position: craft,
    isGroundStation: false,
    isRouteStart: true,
    ...(launchIndex === undefined ? {} : { bodyIndex: launchIndex }),
  };
  const strengths: (number | undefined)[] = world.stations.map(() => undefined);
  const answers = world.stations.map((s, i) => {
    const at = stations[i];
    if (s.id === undefined || at === undefined) return null;
    const there: CommsEnd = {
      id: `ground:${s.id}`,
      position: at,
      isGroundStation: true,
      ...(launchIndex === undefined ? {} : { bodyIndex: launchIndex }),
    };
    const answer = link.linkAt(own, there, baseUt + t, frames);
    if (!answer.known) return null;
    if (!answer.connected) return answer.reason ?? "none";
    if (typeof answer.strength === "number" && answer.strength > 0)
      strengths[i] = answer.strength;
    const [dx, dy, dz] = sub(craft, at);
    return Math.hypot(dx, dy, dz);
  });
  return { answers, strengths };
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
): Frame {
  const radii = new Map(world.occluders.map((o) => [o.name, o]));
  const blocking = world.occluders.filter(
    (o) => withinLaunchBody(system, o.name) && o.occludingRadius > 0,
  );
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
      const stations = stationsAt(world, system, t);
      return {
        t,
        known: stations !== undefined,
        craft,
        ...(stations && world.link
          ? modelAnswers(world, world.link, system, baseUt, t, craft, stations)
          : {}),
        stations: stations ?? world.stations.map(() => undefined),
        blockers: blocking.map((o) => ({
          centre: system.relativeToLaunch(o.name, t).pos,
          radius: o.occludingRadius,
        })),
      };
    },
  };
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
 * The game times, by body, the provider's orientation is needed at to sweep
 * `tracks` for contact and to state their delay every `delayEvery` seconds:
 * the launch body, which the stations stand on, at every sample, and a body a
 * craft is about at the samples it is about it. Times are `baseUt` plus run
 * time, ascending and without repeats.
 */
export function contactInstants(
  launchBody: string,
  tracks: readonly (readonly TrackPoint[])[],
  baseUt: number,
  delayEvery: number,
): Record<string, number[]> {
  const wanted = new Map<string, Set<number>>();
  const want = (body: string, ut: number) => {
    const set = wanted.get(body) ?? new Set<number>();
    set.add(ut);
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

/** The stretches of the flight, from its first sample to its last, over which `test` holds and fails in turn. */
function spansOf(
  test: (t: number, craft: Vec3) => boolean,
  home: readonly Placed[],
  baseUt: number,
): ContactSpan[] {
  const spans: ContactSpan[] = [];
  let start = home[0].t;
  let now = test(home[0].t, home[0].craft);
  for (let i = 1; i < home.length; i++) {
    const next = test(home[i].t, home[i].craft);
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
  const answers = scene.answers;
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
  frame: Frame,
  home: readonly Placed[],
  baseUt: number,
): { notKnown?: { from: number; to: number }[] } {
  const spans = spansOf(
    (t, craft) => notKnownAt(world, frame.scene(t, craft)),
    home,
    baseUt,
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
): PlanningContacts {
  const frame = world.system
    ? systemFrame(world, world.system, baseUt)
    : bodyFrame(world);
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
    trace: [],
    uncertain: [],
    delay: [],
    coveredSeconds: 0,
    contactSeconds: 0,
    lossCount: 0,
    longestGapSeconds: 0,
    flightEnds: ended,
  });
  if (!world.hasAntenna) return none("no-antenna");
  if (home.length < 2) return none("ready");
  const spans = spansOf(test(), home, baseUt).map((span) => {
    if (span.inContact || !world.link) return span;
    const t = (span.startUt + span.endUt) / 2 - baseUt;
    const cause = causeAt(frame.scene(t, craftAtTime(home, t)));
    return cause === undefined ? span : { ...span, cause };
  });
  const last = home[home.length - 1].t;
  const unknown = notKnownOf(world, frame, home, baseUt);
  /* A stretch not known is neither a gap nor time in contact, so the figures count only what the sweep can say. */
  const gaps = knownGaps({ spans, notKnown: unknown.notKnown });
  const notKnownSeconds = (unknown.notKnown ?? []).reduce(
    (sum, u) => sum + (u.to - u.from),
    0,
  );
  let maxDelay: number | undefined;
  const delay: { ut: number; seconds: number | null }[] = [];
  const speed = world.signalSpeed;
  if (speed !== undefined && speed > 0) {
    for (const p of home) {
      const d = nearest(world, frame.scene(p.t, p.craft));
      const seconds = d === undefined ? null : d / speed;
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
      ),
    })),
    trace: home.flatMap((p) => {
      const scene = frame.scene(p.t, p.craft);
      const distance = nearestStation(scene);
      if (distance === undefined) return [];
      const carrier = carrierOf(world, scene);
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
    coveredSeconds: last - home[0].t - notKnownSeconds,
    lossCount: gaps.length,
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
): ContactSpan[] {
  if (!world.hasAntenna) return [];
  const frame = world.system
    ? systemFrame(world, world.system, baseUt)
    : bodyFrame(world);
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
): { ut: number; seconds: number | null }[] {
  const speed = world.signalSpeed;
  if (!world.hasAntenna || speed === undefined || speed <= 0) return [];
  const frame = world.system
    ? systemFrame(world, world.system, baseUt)
    : bodyFrame(world);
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
  return contacts.spans
    .filter((s) => !s.inContact)
    .reduce(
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
  world: ContactWorld | "no-model" | "no-stations",
  bodyName: string,
  track: readonly TrackPoint[],
  baseUt: number,
): PlanningContacts {
  if (typeof world === "string")
    return {
      state: world,
      body: bodyName,
      spans: [],
      stations: [],
      trace: [],
      uncertain: [],
      delay: [],
      coveredSeconds: 0,
      contactSeconds: 0,
      lossCount: 0,
      longestGapSeconds: 0,
      flightEnds: false,
    };
  return sweepContacts(world, track, baseUt);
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
  const middle = (points.x[0] + points.x[points.x.length - 1]) / 2;
  return (contacts.notKnown ?? []).some(
    (u) => u.from <= middle && middle <= u.to,
  );
}

/** The Timeline's bands for a sweep: one over each stretch out of contact, and one over each stretch not known. */
export function contactBands(contacts: PlanningContacts): ModeBand[] {
  return [
    ...knownGaps(contacts)
      .filter((s) => s.endUt > s.startUt)
      .map((s) => ({
        startUt: s.startUt,
        endUt: s.endUt,
        label: "No contact",
        tone: "no-go" as const,
      })),
    ...(contacts.notKnown ?? [])
      .filter((s) => s.to > s.from)
      .map((s) => ({
        startUt: s.from,
        endUt: s.to,
        label: "Contact not known",
        tone: "caution" as const,
      })),
  ];
}

/** How readily a loss of signal's label prints on the Timeline, above a plan step's (1). */
const LOSS_PRIORITY = 2;

/** What a loss of signal is put down to: the cause a comms model gave, a plain statement where it gave none, and behind the body only for the sweep's own line of sight. */
function lossReason(cause: ContactCause | undefined, body: string): string {
  if (cause === "range") return "out of range";
  if (cause === "both") return `out of range or behind ${body}`;
  if (cause === "unstated") return "not in contact with any station";
  return `behind ${body}`;
}

/** The Timeline's marks for a sweep: where contact is lost and where it returns. The start of the flight is not an edge. */
export function contactMarks(
  contacts: PlanningContacts,
): { ut: number; label: string; priority?: number }[] {
  return contacts.spans.slice(1).map((s) => ({
    ut: s.startUt,
    label: s.inContact
      ? "Acquisition of signal"
      : `Loss of signal: ${lossReason(s.cause, contacts.body)}`,
    /* A loss keeps its label over a plan step's where the two collide: the steps' own marks are priority 1. */
    ...(s.inContact ? {} : { priority: LOSS_PRIORITY }),
  }));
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
  /** One row for each station, in the order of the sweep, with the stretches its link carries the signal. */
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
    if (open !== p.carrier) {
      /* A piece starts from the sample before it, so it meets the piece it follows, and a hole comes between its own stretches. */
      if (g.x.length > 0) g.breaks.push(g.x.length);
      if (i > 0) {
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
  const rowCount = contacts.stations.length;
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
    rows: contacts.stations.map((st, i) => ({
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
