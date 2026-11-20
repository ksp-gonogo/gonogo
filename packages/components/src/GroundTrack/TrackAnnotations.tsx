import {
  useEvents,
  useTelemetryOverlay,
  useTelemetrySourceFor,
} from "@ksp-gonogo/sitrep-sdk/spine";
import { RECKONING_MARK, Tooltip } from "@ksp-gonogo/ui-kit";
import {
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
  useSyncExternalStore,
} from "react";
import { TrackEventTarget } from "./GroundTrack.styles";
import {
  densityBounds,
  densityShare,
  type RunPlace,
  runDensity,
  type WeightedRun,
} from "./runDensity";

const FLIGHT = "vessel.flight";
/** How strong one run's line is at most. Lines lie over each other where runs agree, so the colour builds there. */
const RUN_OPACITY = 0.3;
/** No more runs than this are drawn as lines, the first to arrive. By the time there are more, the lines are fading out. */
const LINES_AT_MOST = 32;
/** Cells along each side of the grid the runs are counted on. */
const GRID = 128;
/** How far either side of an event's moment a place on the path may be taken from, in seconds. */
const NEAR_SECONDS = 5;
const TICK_PX = 9;

/* A sample read straight off the store or a run: a decoded field is a quantity, an undecoded one a bare number. */
function num(v: unknown): number | undefined {
  if (typeof v === "number") return v;
  const m =
    v !== null && typeof v === "object"
      ? (v as { magnitude?: unknown }).magnitude
      : undefined;
  return typeof m === "number" ? m : undefined;
}

function places(
  samples: readonly { validAt: number; payload: unknown }[],
): RunPlace[] {
  return samples.flatMap((sample): RunPlace[] => {
    const payload = (sample.payload ?? {}) as Record<string, unknown>;
    const lat = num(payload.latitude);
    const lon = num(payload.longitude);
    return lat === undefined || lon === undefined
      ? []
      : [{ ut: sample.validAt, lat, lon }];
  });
}

/** The colour of a modelled value, as a canvas takes it: the theme's own where the page gives one. */
function modelledColour(): [number, number, number] {
  const fallback: [number, number, number] = [170, 156, 255];
  if (typeof document === "undefined") return fallback;
  const probe = document.createElement("span");
  probe.style.color = RECKONING_MARK.modelled.color;
  document.body.appendChild(probe);
  const rgb = getComputedStyle(probe).color.match(/[\d.]+/g);
  probe.remove();
  return rgb && rgb.length >= 3
    ? [Number(rgb[0]), Number(rgb[1]), Number(rgb[2])]
    : fallback;
}

/**
 * What the map draws from the craft's history besides its path: the other
 * runs of a craft flown several ways, as far as the moment on screen, and a
 * tick across the path at each event with what happened on the tick.
 *
 * A few runs are each a faint line, so the colour is stronger where they
 * agree. As more arrive the lines fade and a picture of the runs counted by
 * weight takes their place, stronger where more of the weight has passed.
 * The picture is drawn straight onto a canvas that stays mounted, so a batch
 * of runs arriving changes it in place.
 */
export function TrackAnnotations({
  project,
}: {
  /** Where a latitude and longitude fall on the map, in its own pixels. */
  project: (lat: number, lon: number) => { x: number; y: number };
}) {
  const overlay = useTelemetryOverlay();
  const { store } = useTelemetrySourceFor(FLIGHT);
  const subscribe = useCallback(
    (cb: () => void) => (store ? store.subscribeFrame(cb) : () => {}),
    [store],
  );
  const held = useSyncExternalStore(subscribe, () =>
    store ? (store.sampleRange(FLIGHT, -Infinity, Infinity)?.length ?? 0) : 0,
  );
  // The moment on screen, to the second: the picture of the runs grows with it.
  const atUt = useSyncExternalStore(subscribe, () =>
    store ? Math.floor(store.clock.viewUt()) : 0,
  );
  // biome-ignore lint/correctness/useExhaustiveDependencies: `held` changes when the store holds another sample, which is when the range must be read again
  const path = useMemo<RunPlace[]>(
    () => places(store?.sampleRange(FLIGHT, -Infinity, Infinity) ?? []),
    [store, held],
  );
  // The events of the stretch the path covers, which is the stretch the map draws.
  const events = useEvents(
    path[0]?.ut ?? Number.POSITIVE_INFINITY,
    path[path.length - 1]?.ut ?? Number.NEGATIVE_INFINITY,
  );
  const runs = useMemo<WeightedRun[]>(
    () =>
      (overlay?.runs?.(FLIGHT) ?? [])
        .map((run) => ({ weight: run.weight, path: places(run.samples) }))
        .filter((run) => run.weight > 0 && run.path.length > 1),
    [overlay],
  );
  const share = useMemo(
    () => densityShare(runs.map((run) => run.weight)),
    [runs],
  );
  const bounds = useMemo(
    () => (share > 0 ? densityBounds(runs) : null),
    [share, runs],
  );
  // Each run as far as the moment on screen, so the picture grows as the Timeline moves.
  const lines = useMemo(
    () =>
      share >= 1
        ? []
        : runs
            .slice(0, LINES_AT_MOST)
            .map((run) => run.path.filter((p) => p.ut <= atUt + 1))
            .filter((flown) => flown.length > 1),
    [share, runs, atUt],
  );
  const canvas = useRef<HTMLCanvasElement>(null);
  const colour = useMemo(modelledColour, []);
  useLayoutEffect(() => {
    const ctx = canvas.current?.getContext("2d");
    if (!ctx || !bounds) return;
    const grid = runDensity(runs, atUt + 1, bounds, GRID);
    const image = ctx.createImageData(GRID, GRID);
    for (let cell = 0; cell < grid.length; cell++) {
      const strength = grid[cell] ?? 0;
      if (strength === 0) continue;
      image.data[cell * 4] = colour[0];
      image.data[cell * 4 + 1] = colour[1];
      image.data[cell * 4 + 2] = colour[2];
      // A square root, so ground a small share of the weight reaches is still seen beside ground most of it does.
      image.data[cell * 4 + 3] = Math.round(255 * Math.sqrt(strength));
    }
    ctx.putImageData(image, 0, 0);
  }, [runs, atUt, bounds, colour]);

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

  if (lines.length === 0 && !bounds && ticks.length === 0) return null;
  const corner = bounds ? project(bounds.north, bounds.west) : undefined;
  const far = bounds
    ? project(bounds.north - bounds.side, bounds.west + bounds.side)
    : undefined;
  return (
    <div
      data-track-annotations
      data-runs={runs.length}
      data-density-share={share.toFixed(2)}
      style={{
        position: "absolute",
        inset: 0,
        overflow: "hidden",
        pointerEvents: "none",
      }}
    >
      <canvas
        ref={canvas}
        width={GRID}
        height={GRID}
        style={{
          position: "absolute",
          opacity: 0.9 * share,
          display: corner && far ? "block" : "none",
          left: corner?.x,
          top: corner?.y,
          width: corner && far ? far.x - corner.x : 0,
          height: corner && far ? far.y - corner.y : 0,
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
        {lines.map((run, index) => (
          <polyline
            // biome-ignore lint/suspicious/noArrayIndexKey: runs arrive in order and keep it for as long as the layer stands
            key={index}
            points={run
              .map((p) => {
                const at = project(p.lat, p.lon);
                return `${at.x},${at.y}`;
              })
              .join(" ")}
            fill="none"
            stroke={RECKONING_MARK.modelled.color}
            strokeOpacity={RUN_OPACITY * (1 - share)}
            strokeWidth={3}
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
}
