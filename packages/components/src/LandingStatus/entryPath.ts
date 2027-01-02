import { isValue } from "@ksp-gonogo/sitrep-sdk";
import type { LiveRun } from "@ksp-gonogo/sitrep-sdk/spine";
import { ENTRY_TOP } from "./entryView";
import { greatCircle } from "./geo";

/** The craft at one instant of its way down, received or predicted. */
export interface EntryPoint {
  ut: number;
  /** Metres above sea level. */
  altitude: number;
  /** Speed over the ground, m/s. */
  speed: number;
  /** What the craft feels, in g. Absent where it is not stated. */
  load?: number;
  /** Degrees. */
  latitude?: number;
  longitude?: number;
  /** An engine is pushing the craft, so its load is not the air's alone. */
  burning: boolean;
}

/** The way down in its two halves, each in the order flown, joined at the last moment received. */
export interface EntryPath {
  /** As received. */
  flown: readonly EntryPoint[];
  /** As predicted, opening with the last point received so the two lines meet. */
  ahead: readonly EntryPoint[];
}

/** One stored sample of a Topic. */
export interface StoredSample {
  validAt: number;
  payload: unknown;
}

/** The longest the predicted way down goes between two points, s, and the most points it is drawn with. */
const STEP_SECONDS = 1;
const MOST_POINTS = 500;

/** One field of a stored payload, which may be anything. */
export function fieldOf(payload: unknown, key: string): unknown {
  return payload !== null && typeof payload === "object" && key in payload
    ? Reflect.get(payload, key)
    : undefined;
}

/** A stored quantity as a finite number in the contract's own unit. */
export function numberOf(payload: unknown, key: string): number | undefined {
  const held = fieldOf(payload, key);
  const n = isValue(held) ? held.valueOf() : held;
  return typeof n === "number" && Number.isFinite(n) ? n : undefined;
}

/** What `samples` last said at or before each of a run of rising instants. */
function heldAt(samples: readonly StoredSample[]) {
  let i = -1;
  return (ut: number): unknown => {
    while (i + 1 < samples.length && samples[i + 1].validAt <= ut) i++;
    return i < 0 ? undefined : samples[i].payload;
  };
}

/**
 * The descent the craft is on, out of everything received of its flight: from
 * where it last came down into the height the entry is drawn from, or from the
 * highest it has been since, for a craft that never was above it.
 */
export function flownFrom(
  flight: readonly StoredSample[],
  propulsion: readonly StoredSample[],
  airDepth: number,
): EntryPoint[] {
  const thrustAt = heldAt(propulsion);
  const points = flight.flatMap(({ validAt: ut, payload }): EntryPoint[] => {
    const altitude = numberOf(payload, "altitudeAsl");
    const speed = numberOf(payload, "surfaceSpeed");
    const thrust = numberOf(thrustAt(ut), "currentThrust") ?? 0;
    return altitude === undefined || speed === undefined
      ? []
      : [
          {
            ut,
            altitude,
            speed,
            load: numberOf(payload, "gForce"),
            latitude: numberOf(payload, "latitude"),
            longitude: numberOf(payload, "longitude"),
            burning: thrust > 0,
          },
        ];
  });
  const top = airDepth * ENTRY_TOP;
  let above = points.length - 1;
  while (above > 0 && points[above].altitude <= top) above -= 1;
  const within = points.slice(Math.max(0, above));
  const highest = within.reduce(
    (best, p, i) => (p.altitude > within[best].altitude ? i : best),
    0,
  );
  return within.slice(highest);
}

/** The run's state at an instant as a point of the way down, or nothing where it states none. */
function runPoint(run: LiveRun, ut: number): EntryPoint | undefined {
  const state = run.stateAt(ut);
  const figures = run.figuresAt?.(ut);
  const speed = figures?.surfaceSpeed;
  if (state === undefined || typeof speed !== "number") return undefined;
  const plain = (n: number | null | undefined) => n ?? undefined;
  return {
    ut,
    altitude: state.altitudeAsl,
    speed,
    load: plain(figures?.gForce),
    latitude: plain(figures?.latitude),
    longitude: plain(figures?.longitude),
    burning: (figures?.currentThrust ?? 0) > 0,
  };
}

/** When the run brings the craft to the ground, or nothing where it does not. */
export function touchdownUt(run: LiveRun | undefined): number | undefined {
  return run?.outcome?.kind === "impact" ? run.outcome.ut : undefined;
}

/**
 * The rest of the way down by the run, from `fromUt`: to the ground, to where
 * the craft climbs out of the height the entry is drawn in, or to where the
 * run stops being known.
 */
export function aheadFrom(
  run: LiveRun,
  fromUt: number,
  airDepth: number,
): EntryPoint[] {
  const from = Math.max(run.startUt, fromUt);
  const to = touchdownUt(run) ?? run.outcome?.ut ?? run.endUt;
  if (!(to > from)) return [];
  const step = Math.max(STEP_SECONDS, (to - from) / MOST_POINTS);
  const uts: number[] = [];
  for (let ut = from; ut < to; ut += step) uts.push(ut);
  const marked = (run.events ?? [])
    .filter((e) => e.kind === "parachute" && e.ut > from && e.ut < to)
    .map((e) => e.ut);
  const points = [...uts, ...marked, to]
    .sort((a, b) => a - b)
    .flatMap((ut) => runPoint(run, ut) ?? []);
  const top = airDepth * ENTRY_TOP;
  const inside = points.findIndex((p) => p.altitude <= top);
  const leaves = points.findIndex(
    (p, i) => inside >= 0 && i > inside && p.altitude > top,
  );
  return leaves < 0 ? points : points.slice(0, leaves + 1);
}

/** Whether the predicted way down ends where the craft climbs back out of the air, short of any landing the run has on a later pass. */
export function leavesAir({ ahead }: EntryPath, airDepth: number): boolean {
  const end = ahead.at(-1);
  return end !== undefined && end.altitude > airDepth * ENTRY_TOP;
}

/**
 * `run` with its landing and its events only as far as the predicted way down
 * goes: a craft that climbs back out of the air on this pass does not land on
 * it, or open on it the parachutes of a later one.
 */
export function runOnPath<Run extends LiveRun | undefined>(
  run: Run,
  path: EntryPath,
  airDepth: number,
): Run {
  const end = path.ahead.at(-1);
  if (run === undefined || end === undefined || !leavesAir(path, airDepth))
    return run;
  return {
    ...run,
    outcome: undefined,
    events: run.events?.filter((e) => e.ut <= end.ut),
  };
}

/** The point of the way down at an instant, drawn straight between the two either side, or nothing outside it. */
export function pointAt(path: EntryPath, ut: number): EntryPoint | undefined {
  const last = path.flown.at(-1);
  const points = last !== undefined && ut <= last.ut ? path.flown : path.ahead;
  const after = points.findIndex((p) => p.ut >= ut);
  if (after < 0) return points.at(-1);
  if (after === 0) return points[0].ut - ut < 1 ? points[0] : undefined;
  const a = points[after - 1];
  const b = points[after];
  const share = (ut - a.ut) / (b.ut - a.ut || 1);
  const between = (x: number, y: number) => x + (y - x) * share;
  return {
    ...(share < 0.5 ? a : b),
    ut,
    altitude: between(a.altitude, b.altitude),
    speed: between(a.speed, b.speed),
  };
}

/**
 * How far along the ground each point of the way down is from the craft, in
 * metres: behind it negative, ahead of it positive. Nothing where a point
 * states no place.
 */
export function alongGround(
  path: EntryPath,
  bodyRadius: number,
): { flown: number[]; ahead: number[] } | undefined {
  const lengths = (points: readonly EntryPoint[]): number[] | undefined => {
    let run = 0;
    const out: number[] = [];
    for (const [i, p] of points.entries()) {
      const was = points[i - 1];
      if (p.latitude === undefined || p.longitude === undefined)
        return undefined;
      if (was?.latitude !== undefined && was.longitude !== undefined)
        run += greatCircle(
          was.latitude,
          was.longitude,
          p.latitude,
          p.longitude,
          bodyRadius,
        ).distanceMeters;
      out.push(run);
    }
    return out;
  };
  const flown = lengths(path.flown);
  const ahead = lengths(path.ahead);
  if (!flown || !ahead) return undefined;
  const behind = flown.at(-1) ?? 0;
  return { flown: flown.map((d) => d - behind), ahead };
}
