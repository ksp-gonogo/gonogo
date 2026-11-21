import { isValue } from "@ksp-gonogo/sitrep-sdk";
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
  heatColour,
  LANDING_FIELD,
  landingField,
  type RunPlace,
  runLineOpacity,
  type WeightedRun,
} from "./runDensity";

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

/* A latitude or longitude read straight off the store or a run, in degrees: a decoded field is a quantity, an undecoded one a bare number of degrees. */
function num(v: unknown): number | undefined {
  if (typeof v === "number") return v;
  return isValue(v) ? v.in("°").valueOf() : undefined;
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

/**
 * What the map draws from the craft's history besides its path: the other
 * runs of a craft flown several ways, as far as the moment on screen, and a
 * tick across the path at each event with what happened on the tick.
 *
 * The heat map is of landings only: where the runs that end on the ground
 * come down, the ground between neighbouring landings filled in, coloured
 * from violet where few come down to yellow where most do, and clear where
 * none does. The flight itself is the craft's own line. The other runs may be
 * drawn beside it as thin faint lines.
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
        .map((run) => ({
          weight: run.weight,
          landed: run.landed,
          path: places(run.samples),
        }))
        .filter((run) => run.weight > 0 && run.path.length > 1),
    [overlay],
  );
  // Where the runs come down. It does not wait for the Timeline: it is where the flight is expected to end.
  const landings = useMemo(() => landingField(runs, LANDING_FIELD), [runs]);
  const bounds = landings?.field.bounds;
  // Each other run as far as the moment on screen.
  const lines = useMemo(
    () =>
      runs
        .map((run) => run.path.filter((p) => p.ut <= atUt + 1))
        .filter((flown) => flown.length > 1),
    [runs, atUt],
  );
  const canvas = useRef<HTMLCanvasElement>(null);
  const corner = bounds ? project(bounds.north, bounds.west) : undefined;
  const far = bounds
    ? project(bounds.north - bounds.side, bounds.west + bounds.side)
    : undefined;
  const side = corner && far ? far.x - corner.x : 0;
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

  if (lines.length === 0 && !bounds && ticks.length === 0) return null;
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
        style={{
          position: "absolute",
          display: corner && far ? "block" : "none",
          left: corner?.x,
          top: corner?.y,
          width: side,
          height: corner && far ? far.y - corner.y : 0,
        }}
      />
      {landings || lines.length > 0 ? (
        <div
          data-landings-key
          style={{
            position: "absolute",
            left: 8,
            bottom: 8,
            display: "flex",
            flexDirection: "column",
            gap: 2,
            padding: "var(--inset-chip-readout)",
            borderRadius: "var(--radius-regular)",
            background: "var(--color-surface-panel)",
            color: "var(--color-text-muted)",
            fontSize: "var(--font-size-compact)",
          }}
        >
          {lines.length > 0 ? (
            <span
              data-spread-key
              style={{ display: "flex", alignItems: "center", gap: 6 }}
            >
              <span
                aria-hidden="true"
                style={{
                  width: 24,
                  height: 0,
                  borderTop: `2px solid ${RECKONING_MARK.modelled.color}`,
                  opacity: 0.6,
                }}
              />
              <span>Predicted spread</span>
            </span>
          ) : null}
          {landings ? (
            <span style={{ display: "flex", alignItems: "center", gap: 6 }}>
              {/* The ramp carries the key's whole name, so the words beside it are not read twice. */}
              <span aria-hidden="true">Prediction density</span>
              <span
                role="img"
                aria-label="Prediction density, low to high"
                style={{
                  width: 72,
                  height: 8,
                  borderRadius: 2,
                  background: LEGEND,
                }}
              />
            </span>
          ) : null}
        </div>
      ) : null}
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
            strokeOpacity={runLineOpacity(lines.length)}
            strokeWidth={1.5}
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
