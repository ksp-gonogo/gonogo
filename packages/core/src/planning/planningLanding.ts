import type {
  CraftPart,
  FramedRun,
  ParachuteMark,
} from "@ksp-gonogo/prediction";

/** One moment of a run's descent, in seconds from lift-off and metres above the datum. */
export interface DescentMoment {
  t: number;
  altitude: number;
  /** Speed over the ground, in m/s. */
  speed: number;
}

/** Where, when and how fast a run comes down. */
export interface Touchdown {
  latitude: number;
  longitude: number;
  /** Seconds from lift-off. */
  t: number;
  /** Speed over the ground at touchdown, in m/s. */
  speed: number;
  /** The speed in m/s the craft survives touching down at, the smallest crash tolerance of the parts that meet the ground first. Absent when the run did not work it out. */
  limit?: number;
}

/**
 * The ground a run comes down on, in metres above sea level, and where the
 * height is from:
 *
 * - `"terrain"`: the height of the ground at the touchdown point, from `source`
 * - `"sea-level"`: the touchdown point is at sea level, by the same source
 * - `"assumed"`: nothing gave a height, and the run was flown down to sea level
 */
export interface LandingGround {
  altitude: number;
  basis: "terrain" | "sea-level" | "assumed";
  /** What gave the height, in the words to show. Absent for an assumed one. */
  source?: string;
}

/** The moments the craft's parachutes open in the run the tiles read. Each is absent when no canopy reached it. */
export interface ChuteEvents {
  /** How many parachutes the craft carries. */
  count: number;
  /** The first canopy to open partly. */
  semiDeployed?: DescentMoment;
  /** The first canopy to open fully. */
  deployed?: DescentMoment;
}

/** A range over the runs that came down, in the unit of what it ranges over. */
export interface Spread {
  min: number;
  max: number;
}

/** What planning mode can say of a prediction's landing. */
export interface PlanningLanding {
  /** The run the figures below are of. */
  run: number;
  /** Absent when the run did not come down. */
  touchdown?: Touchdown;
  /**
   * Present when the run was held at rest from its start to its end, so it has
   * no flight to come down from, and says where the craft stands:
   *
   * - `"pad"`: on the pad or runway, before launch
   * - `"ground"`: landed or afloat
   */
  resting?: "pad" | "ground";
  /** Present when the run was cut at its time limit while the craft was still flying, so whether it comes down is not known. */
  cut?: true;
  /** How many of the drawn runs came down, of those flown so far. */
  landed: number;
  of: number;
  /** Time and speed at touchdown across the drawn runs that came down. Absent while none has. */
  timeSpread?: Spread;
  speedSpread?: Spread;
  /** The ground the run came down on. Absent until it is known whether anything gives its height. */
  ground?: LandingGround;
  /** The centre run's speed on the way down, from its highest point to touchdown, one figure a sample. Empty for a run flown without samples. */
  descent: readonly { altitude: number; speed: number }[];
  /** Absent when the craft carries no parachute. */
  chutes?: ChuteEvents;
}

/** How many parachutes the craft carries. A part packed with several canopies is one. */
export const parachuteCount = (parts: readonly CraftPart[]): number =>
  parts.filter((p) => p.parachute || p.canopies?.length).length;

/** Seconds from the run's first stage firing, or from the pad when none has fired. */
const sinceLiftOff = (run: FramedRun, t: number) => t - (run.stages[0]?.t ?? 0);

function chuteEvents(run: FramedRun, count: number): ChuteEvents | undefined {
  if (count === 0) return undefined;
  const first = (state: ParachuteMark["state"]) => {
    const mark = run.parachutes?.find((m) => m.state === state);
    return mark
      ? {
          t: sinceLiftOff(run, mark.t),
          altitude: mark.altitude,
          speed: mark.speed,
        }
      : undefined;
  };
  const semiDeployed = first("semi-deployed");
  const deployed = first("deployed");
  return {
    count,
    ...(semiDeployed ? { semiDeployed } : {}),
    ...(deployed ? { deployed } : {}),
  };
}

function spread(values: readonly number[]): Spread | undefined {
  return values.length === 0
    ? undefined
    : { min: Math.min(...values), max: Math.max(...values) };
}

/**
 * Where, when and how fast the craft comes down in the run the tiles read,
 * with the spread across the drawn runs, the speed it falls at on the way and
 * when its parachutes open. `chuteCount` is how many parachutes the craft
 * carries. `ground` is the ground the run was flown down to, when that is
 * settled. `onPad` says the craft starts on the pad or runway before launch.
 */
export function summariseLanding(
  reading: FramedRun,
  drawn: readonly FramedRun[],
  chuteCount: number,
  ground?: LandingGround,
  onPad?: boolean,
): PlanningLanding {
  const down = drawn.flatMap((r) =>
    r.outcome.kind === "impact"
      ? [{ t: sinceLiftOff(r, r.outcome.t), speed: r.outcome.speed }]
      : [],
  );
  const end = reading.outcome;
  const top = reading.samples.reduce(
    (best, s, i) =>
      s.flight.altitudeAsl > reading.samples[best].flight.altitudeAsl
        ? i
        : best,
    0,
  );
  const fall = reading.samples.slice(top);
  return {
    run: reading.run,
    touchdown:
      end.kind === "impact"
        ? {
            latitude: end.latitude,
            longitude: end.longitude,
            t: sinceLiftOff(reading, end.t),
            speed: end.speed,
            ...(end.touchdownLimit === undefined
              ? {}
              : { limit: end.touchdownLimit }),
          }
        : undefined,
    ...(end.kind === "resting"
      ? { resting: onPad ? ("pad" as const) : ("ground" as const) }
      : {}),
    ...(end.kind === "flying" && end.timeCapped ? { cut: true as const } : {}),
    landed: down.length,
    of: drawn.length,
    timeSpread: spread(down.map((o) => o.t)),
    speedSpread: spread(down.map((o) => o.speed)),
    descent:
      end.kind === "impact"
        ? fall.map((s) => ({
            altitude: s.flight.altitudeAsl,
            speed: s.flight.surfaceSpeed,
          }))
        : [],
    chutes: chuteEvents(reading, chuteCount),
    ...(ground ? { ground } : {}),
  };
}
