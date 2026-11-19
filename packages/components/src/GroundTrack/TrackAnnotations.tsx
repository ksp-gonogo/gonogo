import {
  useEvents,
  useTelemetryOverlay,
  useTelemetrySourceFor,
} from "@ksp-gonogo/sitrep-sdk/spine";
import { RECKONING_MARK, Tooltip } from "@ksp-gonogo/ui-kit";
import { useCallback, useMemo, useSyncExternalStore } from "react";
import { TrackEventTarget } from "./GroundTrack.styles";

const FLIGHT = "vessel.flight";
/** How strong one run's line is. Lines lie over each other where runs agree, so the colour builds there. */
const RUN_OPACITY = 0.3;
/** Up to this many runs, each is a line of its own. Past it lines cannot be told apart, and the runs are counted on a grid. */
const LINES_UP_TO = 12;
/** Cells along each side of the grid the runs are counted on. */
const GRID = 128;
/** How far either side of an event's moment a place on the path may be taken from, in seconds. */
const NEAR_SECONDS = 5;
const TICK_PX = 9;

interface Place {
  ut: number;
  lat: number;
  lon: number;
}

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
): Place[] {
  return samples.flatMap((sample): Place[] => {
    const payload = (sample.payload ?? {}) as Record<string, unknown>;
    const lat = num(payload.latitude);
    const lon = num(payload.longitude);
    return lat === undefined || lon === undefined
      ? []
      : [{ ut: sample.validAt, lat, lon }];
  });
}

/**
 * The runs counted on a small grid, as a picture: a cell is as strong as the
 * share of the runs that have passed through it by `atUt`, each run counted
 * once however long it stays. Drawn small and stretched over the map, which
 * also softens it. `null` where there is nothing to count or no canvas.
 */
function densityPicture(
  runs: readonly (readonly Place[])[],
  atUt: number,
  colour: string,
): {
  url: string;
  north: number;
  south: number;
  west: number;
  east: number;
} | null {
  if (typeof document === "undefined") return null;
  let south = Infinity;
  let north = -Infinity;
  let west = Infinity;
  let east = -Infinity;
  for (const run of runs) {
    for (const p of run) {
      south = Math.min(south, p.lat);
      north = Math.max(north, p.lat);
      west = Math.min(west, p.lon);
      east = Math.max(east, p.lon);
    }
  }
  if (!(north > south) && !(east > west)) return null;
  // Room round the paths, and never a strip with no width.
  const pad = Math.max(north - south, east - west) * 0.08 || 0.01;
  south -= pad;
  north += pad;
  west -= pad;
  east += pad;
  const counts = new Uint16Array(GRID * GRID);
  // The last run to have marked each cell, so a run marks a cell once.
  const markedBy = new Uint16Array(GRID * GRID);
  const mark = (run: number, lat: number, lon: number) => {
    const cx = Math.floor(((lon - west) / (east - west)) * GRID);
    const cy = Math.floor(((north - lat) / (north - south)) * GRID);
    // The cell and the ones touching it, so a path one cell wide still reads once stretched.
    for (let y = cy - 1; y <= cy + 1; y++) {
      for (let x = cx - 1; x <= cx + 1; x++) {
        if (x < 0 || y < 0 || x >= GRID || y >= GRID) continue;
        const cell = y * GRID + x;
        if (markedBy[cell] === run) continue;
        markedBy[cell] = run;
        counts[cell] = (counts[cell] ?? 0) + 1;
      }
    }
  };
  const step = Math.min(north - south, east - west) / GRID || 1;
  runs.forEach((run, index) => {
    let prev: Place | undefined;
    for (const p of run) {
      if (p.ut > atUt) break;
      if (prev) {
        const span = Math.max(
          Math.abs(p.lat - prev.lat),
          Math.abs(p.lon - prev.lon),
        );
        const pieces = Math.max(1, Math.ceil(span / step));
        for (let k = 1; k <= pieces; k++) {
          const f = k / pieces;
          mark(
            index + 1,
            prev.lat + (p.lat - prev.lat) * f,
            prev.lon + (p.lon - prev.lon) * f,
          );
        }
      } else {
        mark(index + 1, p.lat, p.lon);
      }
      prev = p;
    }
  });
  const canvas = document.createElement("canvas");
  canvas.width = GRID;
  canvas.height = GRID;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  const image = ctx.createImageData(GRID, GRID);
  let any = false;
  for (let cell = 0; cell < counts.length; cell++) {
    const share = (counts[cell] ?? 0) / runs.length;
    if (share === 0) continue;
    any = true;
    // A square root, so a cell a few runs cross is still seen beside one most of them cross.
    image.data[cell * 4 + 3] = Math.round(255 * Math.sqrt(share));
  }
  if (!any) return null;
  ctx.putImageData(image, 0, 0);
  // The counts are the picture's strength; its colour is laid in over them.
  ctx.globalCompositeOperation = "source-in";
  ctx.fillStyle = colour;
  ctx.fillRect(0, 0, GRID, GRID);
  return { url: canvas.toDataURL(), north, south, west, east };
}

/**
 * What the map draws from the craft's history besides its path: the other
 * runs of a craft flown several ways, as far as the moment on screen and
 * stronger where more of them agree, and a tick across the path at each event
 * with what happened on the tick. A few runs are each a faint line; many are
 * counted on a grid and drawn as one picture.
 */
export function TrackAnnotations({
  project,
}: {
  /** Where a latitude and longitude fall on the map, in its own pixels. */
  project: (lat: number, lon: number) => { x: number; y: number };
}) {
  const overlay = useTelemetryOverlay();
  const { store } = useTelemetrySourceFor(FLIGHT);
  const events = useEvents();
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
  const path = useMemo<Place[]>(
    () => places(store?.sampleRange(FLIGHT, -Infinity, Infinity) ?? []),
    [store, held],
  );
  const others = useMemo(
    () => (overlay?.runs?.(FLIGHT) ?? []).map(places),
    [overlay],
  );
  const counted = others.length > LINES_UP_TO;
  // Each run as far as the moment on screen, so the picture grows as the Timeline moves.
  const flown = useMemo(
    () =>
      counted
        ? []
        : others
            .map((run) => run.filter((p) => p.ut <= atUt + 1))
            .filter((run) => run.length > 1),
    [counted, others, atUt],
  );
  const picture = useMemo(() => {
    if (!counted) return null;
    const colour =
      typeof document === "undefined"
        ? RECKONING_MARK.modelled.fallback
        : getComputedStyle(document.documentElement)
            .getPropertyValue(RECKONING_MARK.modelled.cssVar)
            .trim() || RECKONING_MARK.modelled.fallback;
    return densityPicture([path, ...others], atUt + 1, colour);
  }, [counted, path, others, atUt]);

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

  if (flown.length === 0 && !picture && ticks.length === 0) return null;
  const corner = picture ? project(picture.north, picture.west) : undefined;
  const far = picture ? project(picture.south, picture.east) : undefined;
  return (
    <div
      data-track-annotations
      style={{
        position: "absolute",
        inset: 0,
        overflow: "hidden",
        pointerEvents: "none",
      }}
    >
      {picture && corner && far ? (
        <img
          alt=""
          aria-hidden="true"
          data-runs-counted={others.length + 1}
          src={picture.url}
          style={{
            position: "absolute",
            opacity: 0.85,
            left: corner.x,
            top: corner.y,
            width: far.x - corner.x,
            height: far.y - corner.y,
          }}
        />
      ) : null}
      <svg
        aria-hidden="true"
        style={{
          position: "absolute",
          inset: 0,
          width: "100%",
          height: "100%",
        }}
        data-runs={flown.length}
      >
        {flown.map((run, index) => (
          <polyline
            // biome-ignore lint/suspicious/noArrayIndexKey: the runs keep their order for as long as the layer stands
            key={index}
            points={run
              .map((p) => {
                const at = project(p.lat, p.lon);
                return `${at.x},${at.y}`;
              })
              .join(" ")}
            fill="none"
            stroke={RECKONING_MARK.modelled.color}
            strokeOpacity={RUN_OPACITY}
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
