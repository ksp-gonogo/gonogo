import type {
  AtmosphereTable,
  CraftPart,
  PredictedSample,
  PredictionRun,
} from "@ksp-gonogo/prediction";

/** kPa in one atmosphere, the unit a parachute's opening pressure is given in. */
const KPA_PER_ATM = 101.325;

/** What a run's parachutes need from the craft and the body to be placed in it. */
export interface LandingBasis {
  /** The parachutes on the craft, by part id. */
  chutes: readonly {
    id: string;
    /** The lowest air pressure the canopy opens in, in atmospheres. */
    minPressure: number;
    /** The height above the ground the canopy opens fully at, in metres. */
    deployAltitude: number;
  }[];
  /** The body's air by height, when it has any. */
  air?: AtmosphereTable;
}

/** The parachutes and the air a landing is worked out from, off the craft and the body the prediction flew. */
export function landingBasis(
  parts: readonly CraftPart[],
  air: AtmosphereTable | undefined,
): LandingBasis {
  return {
    chutes: parts.flatMap((p) =>
      p.parachute
        ? [
            {
              id: p.id,
              minPressure: p.parachute.minPressure,
              deployAltitude: p.parachute.deployAltitude,
            },
          ]
        : [],
    ),
    air,
  };
}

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
  /** Absent when the craft carries no parachute, or the run has no samples to place them in. */
  chutes?: ChuteEvents;
}

function pressureAt(air: AtmosphereTable, altitude: number): number {
  const xs = air.altitude;
  if (xs.length === 0) return 0;
  if (altitude <= xs[0]) return air.pressure[0];
  const last = xs.length - 1;
  if (altitude >= xs[last]) return air.pressure[last];
  let i = 1;
  while (xs[i] < altitude) i += 1;
  const f = (altitude - xs[i - 1]) / (xs[i] - xs[i - 1]);
  return air.pressure[i - 1] + f * (air.pressure[i] - air.pressure[i - 1]);
}

/*
 * A canopy is armed when the stage that carries it fires, opens partly once
 * the air is thick enough, and opens fully below its deploy height, as the
 * model flies it.
 */
function chuteEvents(
  run: PredictionRun,
  basis: LandingBasis,
  ground: number,
): ChuteEvents | undefined {
  if (basis.chutes.length === 0) return undefined;
  const events: ChuteEvents = { count: basis.chutes.length };
  const liftOff = run.stages[0]?.t ?? 0;
  if (run.samples.length === 0 || !basis.air) return events;
  const air = basis.air;
  const at = (m: PredictedSample): DescentMoment => ({
    t: m.t - liftOff,
    altitude: m.flight.altitudeAsl,
    speed: m.flight.surfaceSpeed,
  });
  const earlier = (a: DescentMoment | undefined, b: DescentMoment) =>
    a && a.t <= b.t ? a : b;
  for (const chute of basis.chutes) {
    const armedAt = run.stages.find((m) => m.activated.includes(chute.id))?.t;
    if (armedAt === undefined) continue;
    const semi = run.samples.find(
      (s) =>
        s.t >= armedAt &&
        pressureAt(air, s.flight.altitudeAsl) / KPA_PER_ATM >=
          chute.minPressure,
    );
    if (!semi) continue;
    events.semiDeployed = earlier(events.semiDeployed, at(semi));
    const full = run.samples.find(
      (s) =>
        s.t >= semi.t && s.flight.altitudeAsl - ground <= chute.deployAltitude,
    );
    if (full) events.deployed = earlier(events.deployed, at(full));
  }
  return events;
}

/** Seconds from the run's first stage firing, or from the pad when none has fired. */
const sinceLiftOff = (run: PredictionRun, t: number) =>
  t - (run.stages[0]?.t ?? 0);

function spread(values: readonly number[]): Spread | undefined {
  return values.length === 0
    ? undefined
    : { min: Math.min(...values), max: Math.max(...values) };
}

/**
 * Where, when and how fast the craft comes down in the run the tiles read,
 * with the spread across the drawn runs, the speed it falls at on the way and
 * when its parachutes open. `ground` is the ground the run was flown down
 * to, when that is settled.
 */
export function summariseLanding(
  reading: PredictionRun,
  drawn: readonly PredictionRun[],
  basis: LandingBasis,
  ground?: LandingGround,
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
          }
        : undefined,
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
    chutes: chuteEvents(reading, basis, ground?.altitude ?? 0),
    ...(ground ? { ground } : {}),
  };
}
