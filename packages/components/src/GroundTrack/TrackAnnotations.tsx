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
 * What the map draws from the craft's history besides its path: the other
 * runs of a craft flown several ways, each a faint line up to the moment on
 * screen so the colour is stronger where more of them agree, and a tick
 * across the path at each event with what happened on the tick.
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
  // Each run as far as the moment on screen, so the picture grows as the Timeline moves.
  const flown = useMemo(
    () =>
      others
        .map((run) => run.filter((p) => p.ut <= atUt + 1))
        .filter((run) => run.length > 1),
    [others, atUt],
  );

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

  if (flown.length === 0 && ticks.length === 0) return null;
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
