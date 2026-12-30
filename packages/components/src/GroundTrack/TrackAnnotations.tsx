import { isValue } from "@ksp-gonogo/sitrep-sdk";
import {
  useEvents,
  useTelemetryOverlay,
  useTelemetrySourceFor,
} from "@ksp-gonogo/sitrep-sdk/spine";
import { RECKONING_MARK, Tooltip } from "@ksp-gonogo/ui-kit";
import {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useSyncExternalStore,
} from "react";
import { TrackEventTarget } from "./GroundTrack.styles";
import { splitAtAntimeridian, splitAtSeam } from "./groundTrackPaths";
import {
  heatColour,
  LANDING_FIELD,
  landingField,
  type RunPlace,
  runLineOpacity,
  type WeightedRun,
} from "./runDensity";
import { currentStretchStart, overFirstBody } from "./storedTrail";

const FLIGHT = "vessel.flight";
/** The most pixels along a side the field is drawn at. */
const DRAWN_AT_MOST = 1400;
/** The heat scale as 256 steps of red, green, blue and opacity. */
const HEAT = Uint8ClampedArray.from(
  Array.from({ length: 256 }, (_, step) => heatColour(step / 255)).flat(),
);
const LEGEND = `linear-gradient(to right, ${[0.06, 0.25, 0.5, 0.75, 1]
  .map((s) => {
    const [r, g, b, a] = heatColour(s);
    return `rgba(${r}, ${g}, ${b}, ${(a / 255).toFixed(2)}) ${Math.round(s * 100)}%`;
  })
  .join(", ")})`;
/** How far either side of an event's moment a place on the path may be taken from, in seconds. */
const NEAR_SECONDS = 5;
const TICK_PX = 9;
/** How strong what was on show before is drawn while a new result forms, against what it was drawn at. */
const OLD_STRENGTH = 0.35;
/** The share of a forming prediction its finished runs must stand for before what was on show before is taken away, one batch of 8 in 96. */
const OLD_LEAVES_AT = 1 / 12;
const NO_PATH: readonly RunPlace[] = [];
const NO_RUNS: readonly WeightedRun[] = [];

/* A latitude or longitude read straight off the store or a run, in degrees: a decoded field is a quantity, an undecoded one a bare number of degrees. One that is not finite is no place on the map. */
function num(v: unknown): number | undefined {
  const degrees = isValue(v) ? v.in("°").valueOf() : v;
  return typeof degrees === "number" && Number.isFinite(degrees)
    ? degrees
    : undefined;
}

/* One field of a payload that may be anything a run or the store holds. */
function field(payload: unknown, key: string): unknown {
  if (payload === null || typeof payload !== "object") return undefined;
  return key in payload ? Reflect.get(payload, key) : undefined;
}

function places(
  samples: readonly { validAt: number; payload: unknown }[],
): RunPlace[] {
  return samples.flatMap((sample): RunPlace[] => {
    const lat = num(field(sample.payload, "latitude"));
    const lon = num(field(sample.payload, "longitude"));
    return lat === undefined || lon === undefined
      ? []
      : [{ ut: sample.validAt, lat, lon }];
  });
}

/* The places of each run's samples, read once for as long as the samples stand: a prediction that gains a run is published again with the runs it had, each with the samples it had. */
const placesOfRun = new WeakMap<object, RunPlace[]>();

function runPlaces(
  samples: readonly { validAt: number; payload: unknown }[],
): RunPlace[] {
  const had = placesOfRun.get(samples);
  if (had) return had;
  const read = places(samples);
  placesOfRun.set(samples, read);
  return read;
}

/** Which keys the annotations on the map need in the legend. */
export interface TrackKeys {
  /** The other runs are drawn as thin lines. */
  predictedSpread: boolean;
  /** The landing heat is drawn. */
  landingSpread: boolean;
}

/** The ramp the landing spread key draws, from few landings to most. */
export const LANDING_SPREAD_RAMP = LEGEND;

/**
 * What the map draws from the craft's history besides its path: the other
 * runs of a craft flown several ways, each to its end, and a
 * tick across the path at each event with what happened on the tick.
 *
 * Over a plan, the planned path is also drawn as a clear line. While the
 * plan's prediction is still forming, the paths being flown are drawn as they
 * grow, and the last finished prediction stays beside them, faded, its lines
 * and its landing heat together, until the finished runs of the new one are a
 * twelfth of it. A prediction replaced before it finished is never the faded
 * one.
 *
 * The heat map is of landings only: where the runs that end on the ground
 * come down, the ground between neighbouring landings filled in, coloured
 * from violet where few come down to yellow where most do, and clear where
 * none does. The flight itself is the craft's own line. The other runs may be
 * drawn beside it as thin faint lines.
 */
export const TrackAnnotations = memo(function TrackAnnotations({
  project,
  period,
  onKeys,
}: {
  /** Where a latitude and longitude fall on the map, in its own pixels. */
  project: (lat: number, lon: number) => { x: number; y: number };
  /** The width in pixels of one repeat of the world on the map, which a run is broken at the jump across. */
  period: number;
  /** Told which keys the legend under the map owes this layer, each time that changes. */
  onKeys?: (keys: TrackKeys) => void;
}) {
  const overlay = useTelemetryOverlay();
  const { store } = useTelemetrySourceFor(FLIGHT);
  const subscribe = useCallback(
    (cb: () => void) => (store ? store.subscribeFrame(cb) : () => {}),
    [store],
  );
  /* Only the current craft's stretch over the body on the map: a tick from another craft or body would land at its places on this map. */
  const from = useSyncExternalStore(subscribe, () =>
    store ? currentStretchStart(store) : Number.NEGATIVE_INFINITY,
  );
  const held = useSyncExternalStore(subscribe, () =>
    store ? (store.sampleRange(FLIGHT, from, Infinity)?.length ?? 0) : 0,
  );
  /* A run is drawn about the body it starts over: its places on another body's map would land on that body's ground. */
  const overRunsBody = useSyncExternalStore(subscribe, () =>
    store ? overFirstBody(store) : true,
  );
  // biome-ignore lint/correctness/useExhaustiveDependencies: `held` changes when the store holds another sample, which is when the range must be read again
  const path = useMemo<RunPlace[]>(
    () => places(store?.sampleRange(FLIGHT, from, Infinity) ?? []),
    [store, from, held],
  );
  // The events of the stretch the path covers, which is the stretch the map draws.
  const events = useEvents(
    path[0]?.ut ?? Number.POSITIVE_INFINITY,
    path[path.length - 1]?.ut ?? Number.NEGATIVE_INFINITY,
  );
  const given = useMemo<WeightedRun[]>(
    () =>
      (overRunsBody ? (overlay?.runs?.(FLIGHT) ?? []) : [])
        .map((run) => ({
          weight: run.weight,
          landed: run.landed,
          path: runPlaces(run.samples),
        }))
        .filter((run) => run.weight > 0 && run.path.length > 1),
    [overlay, overRunsBody],
  );
  /* A forming result lays the overlay again each time a path grows, with the same runs, which keep one identity so the heat is not worked out and painted again for them. */
  const said = given
    .map((r) => {
      const end = r.path[r.path.length - 1];
      return `${r.weight}:${r.landed}:${r.path.length}:${end?.lat}:${end?.lon}`;
    })
    .join();
  // biome-ignore lint/correctness/useExhaustiveDependencies: `said` changes when the runs do, which is when they are taken again
  const runs = useMemo(() => given, [said]);
  const planning = overlay?.mode === "planning";
  const forming = overlay?.forming;
  const superseded = forming?.superseded === true;
  const plannedPath = planning ? path : NO_PATH;
  /*
   * The last finished result, drawn faded beside the one now forming until
   * enough of that one is finished to stand on its own. A result replaced
   * while still forming never takes its place: it may hold the main run alone.
   * A map first drawn during a prediction has seen no finished result, so it
   * takes what is on show until the new one starts to replace it. Weights are
   * shares of the whole, and sums of them are compared with a margin for
   * rounding.
   */
  const before = useRef({ path: NO_PATH, runs: NO_RUNS });
  const holdsNothing =
    before.current.runs.length === 0 && before.current.path.length < 2;
  if (
    (!forming || (superseded && holdsNothing)) &&
    (before.current.path !== plannedPath || before.current.runs !== runs)
  )
    before.current = { path: plannedPath, runs };
  const covered =
    !superseded &&
    runs.reduce((sum, r) => sum + r.weight, 0) > OLD_LEAVES_AT - 1e-9;
  const old = forming && !covered ? before.current : undefined;
  const freshRuns = superseded ? NO_RUNS : runs;
  // Where the runs come down. It does not wait for the Timeline: it is where the flight is expected to end.
  const freshLandings = useMemo(
    () => landingField(freshRuns, LANDING_FIELD),
    [freshRuns],
  );
  const oldLandings = useMemo(
    () => (old ? landingField(old.runs, LANDING_FIELD) : null),
    [old],
  );
  /* One heat is drawn at a time, so the old one gives way when the old lines do. The new one's first few landings make a square too small to see. */
  const oldHeat = oldLandings !== null;
  const landings = oldLandings ?? freshLandings;
  const bounds = landings?.field.bounds;
  /* Worked out again only when what it is drawn from changes: a heavy run set is thousands of points to project, and this redraws for every batch of a forming prediction. */
  const forms = forming?.paths;
  /*
   * Each path's lines as the map draws them, written out once for as long as
   * the path and the map stand. A forming prediction lays itself over the map
   * again each time one of its paths grows, and the finished runs beside it
   * are tens of thousands of places to put on the map and write out.
   */
  // biome-ignore lint/correctness/useExhaustiveDependencies: the lines kept are of one projection and one period, and are let go when either changes
  const written = useMemo(
    () => new WeakMap<readonly { lat: number; lon: number }[], string[]>(),
    [project, period],
  );
  const { drawn, oldCount, othersCount } = useMemo(() => {
    const linesOf = (path: readonly { lat: number; lon: number }[]) => {
      const had = written.get(path);
      if (had) return had;
      const lines = splitAtAntimeridian(path)
        .flatMap((points) =>
          splitAtSeam(
            points.map((p) => project(p.lat, p.lon)),
            period,
          ),
        )
        .map((at) => at.map((p) => `${p.x},${p.y}`).join(" "));
      written.set(path, lines);
      return lines;
    };
    const as = (kind: string, path: readonly { lat: number; lon: number }[]) =>
      linesOf(path).map((points) => ({ kind, points }));
    const flown = (runs: readonly { path: readonly RunPlace[] }[]) =>
      runs.map((run) => run.path).filter((path) => path.length > 1);
    /* The paths being flown are about the body the prediction starts over, like its finished runs: on another body's map they would land on that body's ground. */
    const flying = (overRunsBody ? (forms ?? []) : []).map((p) => ({
      main: p.main === true,
      path: p.places.flatMap(({ latitude, longitude }) =>
        Number.isFinite(latitude) && Number.isFinite(longitude)
          ? [{ ut: 0, lat: latitude, lon: longitude }]
          : [],
      ),
    }));
    // Each other run to its end: the craft's own marker is what shows the Timeline's moment.
    const oldRuns = flown(old?.runs ?? NO_RUNS);
    const others = flown([...freshRuns, ...flying.filter((p) => !p.main)]);
    const main =
      flying.find((p) => p.main)?.path ?? (superseded ? NO_PATH : plannedPath);
    return {
      drawn: [
        ...oldRuns.flatMap((path) => as("old-run", path)),
        ...(old && old.path.length > 1 ? as("old-main", old.path) : []),
        ...others.flatMap((path) => as("run", path)),
        ...(main.length > 1 ? as("main", main) : []),
      ],
      oldCount: oldRuns.length,
      othersCount: others.length,
    };
  }, [
    old,
    freshRuns,
    forms,
    overRunsBody,
    superseded,
    plannedPath,
    project,
    period,
    written,
  ]);
  const STROKE: Record<string, { opacity: number; width: number }> = {
    "old-run": {
      opacity: runLineOpacity(oldCount) * OLD_STRENGTH,
      width: 1.5,
    },
    "old-main": { opacity: OLD_STRENGTH, width: 2.5 },
    run: { opacity: runLineOpacity(othersCount), width: 1.5 },
    main: { opacity: 1, width: 2.5 },
  };
  const predictedSpread = drawn.length > 0;
  const landingSpread = landings !== null;
  useEffect(() => {
    onKeys?.({ predictedSpread, landingSpread });
    return () => onKeys?.({ predictedSpread: false, landingSpread: false });
  }, [onKeys, predictedSpread, landingSpread]);
  const canvas = useRef<HTMLCanvasElement>(null);
  /* Placed from its middle: its two edges projected apart can each land in a different repeat of the world. */
  const middle = bounds ? bounds.west + bounds.side / 2 : 0;
  const side = bounds ? (bounds.side / 360) * period : 0;
  /* The map ends at its poles, so a square reaching past one is placed from a latitude on the map, at the map's scale of a degree. */
  const onMap = bounds ? Math.max(-90, Math.min(90, bounds.north)) : 0;
  const north = bounds?.north;
  const corner = useMemo(() => {
    if (north === undefined) return undefined;
    const top = project(onMap, middle);
    return {
      x: top.x - side / 2,
      y: top.y - ((north - onMap) / 360) * period,
    };
  }, [north, onMap, middle, side, project, period]);
  const ratio =
    typeof window === "undefined" ? 1 : window.devicePixelRatio || 1;
  // The canvas has as many pixels as the screen shows it at, up to a limit.
  const pixels = Math.max(1, Math.min(DRAWN_AT_MOST, Math.round(side * ratio)));
  useLayoutEffect(() => {
    const target = canvas.current;
    const ctx = target?.getContext("2d");
    if (!target || !ctx || !landings) return;
    const field = landings.field;
    if (target.width !== pixels) {
      target.width = pixels;
      target.height = pixels;
    }
    const image = ctx.createImageData(pixels, pixels);
    for (let y = 0; y < pixels; y++) {
      const v = (y + 0.5) / pixels;
      for (let x = 0; x < pixels; x++) {
        const step = Math.round(255 * field.at((x + 0.5) / pixels, v)) * 4;
        if (HEAT[step + 3] === 0) continue;
        const at = (y * pixels + x) * 4;
        image.data[at] = HEAT[step] ?? 0;
        image.data[at + 1] = HEAT[step + 1] ?? 0;
        image.data[at + 2] = HEAT[step + 2] ?? 0;
        image.data[at + 3] = HEAT[step + 3] ?? 0;
      }
    }
    ctx.putImageData(image, 0, 0);
  }, [landings, pixels]);

  const ticks = events.flatMap((event) => {
    let i = -1;
    for (let k = 0; k < path.length; k++) {
      if ((path[k]?.ut ?? Infinity) <= event.ut) i = k;
      else break;
    }
    const at = path[Math.max(i, 0)];
    if (!at || Math.abs(at.ut - event.ut) > NEAR_SECONDS) return [];
    const next = path[Math.max(i, 0) + 1] ?? path[Math.max(i, 0) - 1];
    const here = project(at.lat, at.lon);
    const there = next ? project(next.lat, next.lon) : undefined;
    // Across the path where its direction is known; level where the craft has not moved.
    const dx = there ? there.x - here.x : 0;
    const dy = there ? there.y - here.y : 0;
    const length = Math.hypot(dx, dy);
    const across =
      length > 0.01 ? { x: -dy / length, y: dx / length } : { x: 1, y: 0 };
    return [{ event, here, across }];
  });

  if (drawn.length === 0 && !bounds && ticks.length === 0) return null;
  return (
    <div
      data-track-annotations
      data-runs={runs.length}
      data-landings={landings?.landed ?? 0}
      style={{
        position: "absolute",
        inset: 0,
        overflow: "hidden",
        pointerEvents: "none",
      }}
    >
      <canvas
        ref={canvas}
        data-track-heat={oldHeat ? "old" : "new"}
        style={{
          opacity: oldHeat ? OLD_STRENGTH : 1,
          position: "absolute",
          display: corner ? "block" : "none",
          left: corner?.x,
          top: corner?.y,
          width: side,
          height: corner ? side : 0,
        }}
      />
      <svg
        aria-hidden="true"
        style={{
          position: "absolute",
          inset: 0,
          width: "100%",
          height: "100%",
        }}
      >
        {drawn.map(({ kind, points }, index) => (
          <polyline
            // biome-ignore lint/suspicious/noArrayIndexKey: runs arrive in order and keep it for as long as the layer stands
            key={index}
            data-track-line={kind}
            points={points}
            fill="none"
            stroke={RECKONING_MARK.modelled.color}
            strokeOpacity={STROKE[kind]?.opacity}
            strokeWidth={STROKE[kind]?.width}
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        ))}
        {ticks.map(({ event, here, across }) => (
          <line
            key={`${event.ut}:${event.label}`}
            x1={here.x - across.x * TICK_PX}
            y1={here.y - across.y * TICK_PX}
            x2={here.x + across.x * TICK_PX}
            y2={here.y + across.y * TICK_PX}
            stroke="var(--color-text-primary)"
            strokeWidth={2}
            strokeLinecap="round"
          />
        ))}
      </svg>
      {ticks.map(({ event, here }) => (
        <Tooltip
          key={`${event.ut}:${event.label}`}
          text={event.label}
          announce={false}
        >
          <TrackEventTarget
            type="button"
            aria-label={event.label}
            data-track-event={event.label}
            style={{ left: here.x, top: here.y }}
          />
        </Tooltip>
      ))}
    </div>
  );
});
