import {
  LIVE_RUN_FIGURES,
  type RelayedRun,
} from "@ksp-gonogo/sitrep-sdk/spine";

/**
 * An entry flown whole by the app's own prediction from a made start, with the
 * temperature of every part beside it. Nothing in it was recorded from a game.
 */
export interface FlownEntry {
  body: {
    name: string;
    radius: number;
    mu: number;
    rotationPeriod: number;
    depth: number;
  };
  parts: readonly {
    id: string;
    title: string;
    maxTemp: number;
    skinMaxTemp: number;
  }[];
  /** Each part's skin and insides at each sample of the run, in kelvin. */
  temps: Readonly<Record<string, readonly (readonly number[] | null)[]>>;
  run: RelayedRun;
}

/** The game time the flight begins at. */
export const BEGAN = 1_000;

interface Emit {
  channel: string;
  value: unknown;
  at: number;
}

export interface EntryScene {
  /** The instant on show. */
  ut: number;
  /** Every Topic received up to then, oldest first. */
  emits: Emit[];
  /** The prediction flown from the last reading, as a station is sent it. */
  run: RelayedRun;
}

export interface SceneOptions {
  /** Seconds into the flight the craft is at. */
  at: number;
  /** Seconds into the flight the last reading came at, for a craft not heard of since. */
  heard?: number;
  /** Seconds into the flight the first reading came at, after a stretch with none. */
  silent?: readonly [from: number, to: number];
  /** The height of the ground under the whole of the way, m. */
  ground?: number;
}

const G0 = 9.80665;
/** The mod reads the ground once the craft would reach it within this, s. */
const GROUND_READ_WITHIN = 180;

/** Ground at one height all round the site, in the shape the mod samples it. */
const levelGround = (height: number) => ({
  groundTrackDistances: Array.from({ length: 48 }, (_, i) => i * 25 - 200),
  groundTrackElevations: Array<number>(48).fill(height),
  siteHeights: Array<number>(24 * 24).fill(height),
  siteHeightsSize: 24,
  siteHeightsExtentMeters: 352,
  horizonAngles: Array<number>(72).fill(0),
});

/** The nth value of a run's figure, which is one entry long where it never changes. */
const nth = (column: readonly (number | null)[] | undefined, i: number) =>
  column?.[column.length === 1 ? 0 : i] ?? undefined;

/** The index of the last sample at or before `t`. */
const indexAt = (times: readonly number[], t: number) => {
  const next = times.findIndex((at) => at > t);
  return next === -1 ? times.length - 1 : Math.max(0, next - 1);
};

const chuteAt = (flown: FlownEntry, t: number): string => {
  const opened = (flown.run.events ?? []).filter(
    (e) => e.kind === "parachute" && e.ut <= t,
  );
  return opened.at(-1)?.opening ?? "armed";
};

const carriesParachute = (flown: FlownEntry) =>
  flown.parts.some((p) => p.title.includes("Parachute"));

/** What the craft reports at one sample of the flight. */
function readingsAt(
  flown: FlownEntry,
  i: number,
  ground: number,
): Record<string, unknown> {
  const { columns, outcome } = flown.run;
  const t = columns.t[i];
  const figure = (name: keyof NonNullable<typeof columns.figures>) =>
    nth(columns.figures?.[name], i);
  const altitude = columns.altitudeAsl[i];
  const height = altitude - ground;
  const sink = figure("verticalSpeed") ?? 0;
  const speed = figure("surfaceSpeed") ?? 0;
  const g = figure("gForce") ?? 0;
  const inAir = altitude < flown.body.depth;
  const weight = flown.body.mu / (flown.body.radius + altitude) ** 2;
  const ratio = Math.max(1e-4, (g * G0) / weight);
  const terminal = speed / Math.sqrt(ratio);
  const chute = carriesParachute(flown) ? chuteAt(flown, t) : null;
  const down = outcome?.kind === "impact" ? outcome : undefined;
  const falling = sink < 0 && height / -sink < GROUND_READ_WITHIN;
  return {
    "vessel.flight": {
      latitude: figure("latitude"),
      longitude: figure("longitude"),
      altitudeAsl: altitude,
      altitudeTerrain: height,
      verticalSpeed: sink,
      surfaceSpeed: speed,
      orbitalSpeed: columns.orbitalSpeed[i],
      gForce: g,
      atmDensity: figure("atmDensity") ?? 0,
      mach: inAir ? speed / 300 : 0,
    },
    "vessel.parts": {
      parts: flown.parts.map((part) => {
        const [skinTemp, currentTemp] = flown.temps[part.id]?.[i] ?? [300, 300];
        return {
          ...part,
          name: part.title,
          skinTemp,
          currentTemp,
          moduleStates: part.title.includes("Parachute")
            ? [
                {
                  type: "parachute",
                  state: chute === "armed" ? "armed" : "extended",
                },
              ]
            : [],
        };
      }),
    },
    "vessel.surface": {
      biome: "Water",
      landedAt: null,
      heightFromTerrain: height,
    },
    "vessel.propulsion": {
      totalMass: 4,
      dryMass: 4,
      currentThrust: figure("currentThrust") ?? 0,
      availableThrust: 0,
    },
    "vessel.orbit": {
      referenceBodyIndex: 1,
      sma: columns.sma[i],
      ecc: columns.ecc[i],
      inc: columns.inc[i],
      lan: columns.lan[i],
      argPe: columns.argPe[i],
      meanAnomalyAtEpoch: columns.meanAnomalyAtEpoch[i],
      epoch: BEGAN + t,
      mu: flown.body.mu,
      horizon: { kind: 1, trajectoryKind: 1 },
    },
    ...(falling
      ? {
          "vessel.landing": {
            outcome: inAir ? "atmosphere-modelled" : "terrain-assessed",
            sampleSource: "predicted",
            predictedLatitude: down?.latitude ?? 0,
            predictedLongitude: down?.longitude ?? 0,
            predictedTerrainElevation: ground,
            predictedSlopeAngle: 0,
            predictedSlopeHeading: 120,
            predictedRoughness: 0,
            predictedBiome: "Water",
            ...levelGround(ground),
            siteHeightsLatitude: down?.latitude ?? 0,
            siteHeightsLongitude: down?.longitude ?? 0,
            parachuteState: chute === null ? null : chute,
            parachuteDeployment: chute,
            parachuteDeploySafety:
              chute === "armed" ? (speed < 500 ? "safe" : "unsafe") : null,
            ...(inAir
              ? {
                  terminalVelocity: terminal,
                  projectedTouchdownSpeed: down?.speed ?? terminal,
                  atmosphericTimeToImpact: (down?.ut ?? t) - t,
                  dragToWeightRatio: ratio,
                  descentRegime:
                    Math.abs(ratio - 1) < 0.05
                      ? "at-terminal"
                      : ratio > 1
                        ? "decelerating"
                        : "accelerating",
                  touchdownLimit: 14,
                }
              : {}),
          },
        }
      : {}),
  };
}

/** The run as it is flown from `from` seconds on: the same flight, with what was before it gone. */
function runFrom(flown: FlownEntry, from: number): RelayedRun {
  const { run } = flown;
  const first = indexAt(run.columns.t, from);
  const began = run.columns.t[first];
  const cut = <T>(column: readonly T[]): T[] =>
    column.length === 1 ? [...column] : column.slice(first);
  const was = run.columns;
  const figures: typeof was.figures = { ...was.figures };
  for (const name of LIVE_RUN_FIGURES) {
    const column = figures[name];
    if (column) figures[name] = cut(column);
  }
  const columns: RelayedRun["columns"] = {
    t: was.t.slice(first).map((t) => t - began),
    body: cut(was.body),
    altitudeAsl: cut(was.altitudeAsl),
    orbitalSpeed: cut(was.orbitalSpeed),
    sma: cut(was.sma),
    ecc: cut(was.ecc),
    inc: cut(was.inc),
    lan: cut(was.lan),
    argPe: cut(was.argPe),
    meanAnomalyAtEpoch: cut(was.meanAnomalyAtEpoch),
    mu: cut(was.mu),
    figures,
  };
  const opened = (run.events ?? []).some(
    (e) => e.kind === "parachute" && e.ut <= began,
  );
  const hottest = flown.parts
    .flatMap((part) =>
      (flown.temps[part.id] ?? []).flatMap((pair, i) =>
        pair && i >= first
          ? [
              {
                i,
                part,
                temperature: pair[0],
                share: pair[0] / part.skinMaxTemp,
              },
              { i, part, temperature: pair[1], share: pair[1] / part.maxTemp },
            ]
          : [],
      ),
    )
    .reduce<
      | {
          i: number;
          part: FlownEntry["parts"][number];
          temperature: number;
          share: number;
        }
      | undefined
    >((a, b) => (a && a.share >= b.share ? a : b), undefined);
  return {
    ...run,
    startUt: BEGAN + began,
    endUt: BEGAN + run.endUt,
    columns,
    ...(run.outcome
      ? { outcome: { ...run.outcome, ut: BEGAN + run.outcome.ut } }
      : {}),
    events: (run.events ?? [])
      .filter((e) => e.ut > began)
      .map((e) => ({ ...e, ut: BEGAN + e.ut })),
    chuteSafe: opened ? undefined : run.chuteSafe,
    peakHeat: hottest && {
      ut: BEGAN + run.columns.t[hottest.i],
      partId: hottest.part.id,
      title: hottest.part.title,
      temperature: hottest.temperature,
      share: hottest.share,
    },
  };
}

/** The body as the game describes it. */
export const bodyOf = (flown: FlownEntry) => ({
  name: flown.body.name,
  index: 1,
  parentIndex: 0,
  radius: flown.body.radius,
  gravParameter: flown.body.mu,
  rotationPeriod: flown.body.rotationPeriod,
  atmosphere: { depth: flown.body.depth },
  hasOcean: flown.body.name !== "Duna",
  orbit: null,
});

/** One instant of a made entry: everything received up to it, and the prediction flown from the last of it. */
export function entryScene(
  flown: FlownEntry,
  { at, heard = at, silent, ground = 0 }: SceneOptions,
): EntryScene {
  const { t: times } = flown.run.columns;
  const first = readingsAt(flown, 0, ground)["vessel.flight"];
  const standing: Emit[] = [
    {
      channel: "trackingStation.bodies",
      value: {
        bodies: [bodyOf(flown)],
      },
      at: BEGAN,
    },
    {
      channel: "vessel.identity",
      value: {
        vesselId: "entry-capsule",
        name: "Capsule 4",
        vesselType: 0,
        situation: first ? 4 : 5,
        parentBodyIndex: 1,
        launchUt: null,
      },
      at: BEGAN,
    },
    {
      channel: "comms.delay",
      value: { source: 0, oneWaySeconds: 0 },
      at: BEGAN,
    },
  ];
  /* A reading a second, as the game gives a craft's flight, and the one the scene is at. */
  const seconds = Array.from({ length: Math.floor(heard) + 1 }, (_, t) => t)
    .filter((t) => !(silent && t > silent[0] && t < silent[1]))
    .concat(heard % 1 === 0 ? [] : [heard]);
  const indexes = [...new Set(seconds.map((t) => indexAt(times, t)))];
  const flight = indexes.flatMap((i) =>
    Object.entries(readingsAt(flown, i, ground)).map(
      ([channel, value]): Emit => ({ channel, value, at: BEGAN + times[i] }),
    ),
  );
  return {
    ut: BEGAN + (heard === at ? times[indexAt(times, at)] : at),
    emits: [...standing, ...flight],
    run: runFrom(flown, heard),
  };
}
