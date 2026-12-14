import type { PorkchopCell } from "@ksp-gonogo/core";
import { kspCalendar, NULL_DISPLAY, useElementSize } from "@ksp-gonogo/ui-kit";
import { type KeyboardEvent, useId, useState } from "react";
import {
  Inspector,
  MapBox,
  MapSvg,
  PorkchopTitle,
  PorkchopWrap,
} from "./styles";
import type { buildTransferPorkchop } from "./transferData";
import type { PorkchopResult } from "./usePorkchop";

// Continuous Δv to colour ramp, violet (cheap optimum) through to red (worst), with no discrete banding. `t` is the capped, normalised Δv in [0,1].
function clamp01(t: number): number {
  if (t < 0) return 0;
  if (t > 1) return 1;
  return t;
}
const rampColor = (t: number): string =>
  `hsl(${(258 * (1 - clamp01(t))).toFixed(1)}, 66%, 48%)`;

/* The drawing is one SVG unit to the screen pixel, so the labels keep their size and only the plot grows. Margins leave room for the ticks and the Δv legend. */
const UNMEASURED = { w: 360, h: 300 };
const M = { top: 12, right: 74, bottom: 34, left: 50 };
const TICK_SIZE = 10;
const TITLE_SIZE = 11;

/** Three tick indices (first, middle, last) for an axis of `n` samples. */
const tickIndices = (n: number): number[] =>
  n <= 1 ? [0] : [...new Set([0, Math.floor((n - 1) / 2), n - 1])];

/**
 * What the Δv plot's place shows while there is no grid: that it is not known,
 * and the game's own words when it refused. Used by the Transfer Window.
 */
export function PorkchopUnknown({
  result,
}: {
  result: Exclude<PorkchopResult, { status: "ready" }>;
}) {
  return (
    <PorkchopWrap>
      <PorkchopTitle>Excess speed v∞: departure vs arrival</PorkchopTitle>
      <Inspector aria-live="polite">
        {result.status === "refused"
          ? `Not known. ${result.why}`
          : result.status === "pending"
            ? "Not known yet."
            : NULL_DISPLAY}
      </Inspector>
    </PorkchopWrap>
  );
}

export function Porkchop({
  grid,
  nowUt,
}: {
  grid: NonNullable<ReturnType<typeof buildTransferPorkchop>>;
  nowUt: number;
}) {
  const [hover, setHover] = useState<PorkchopCell | null>(null);
  const [active, setActive] = useState<{ i: number; j: number } | null>(null);
  const [focused, setFocused] = useState(false);
  const gradientId = useId();
  const { ref: boxRef, size } = useElementSize(UNMEASURED);
  const plotW = Math.max(1, size.w - M.left - M.right);
  const plotH = Math.max(1, size.h - M.top - M.bottom);
  const cols = grid.cells.length; // departure axis (x), cells[i]
  const rows = grid.cells[0]?.length ?? 0; // arrival axis (y), cells[i][j]
  const min = grid.minDeltaV;
  const max = grid.maxDeltaV;
  if (cols === 0 || rows === 0 || min == null || max == null) return null;
  // Capped near the optimum (never past the real max) so the bullseye keeps contour resolution; outliers saturate the top band.
  const scaleMax = Math.min(max, min * 1.8);
  const scaleSpan = scaleMax - min || 1;
  const capped = scaleMax < max;
  const cellW = plotW / cols;
  const cellH = plotH / rows;
  const days = (sec: number) => Math.round(sec / kspCalendar().day);
  const dayOffset = (ut: number) => days(ut - nowUt);
  const kms = (ms: number) => (ms / 1000).toFixed(1);

  // Departure increases left to right; arrival bottom to top, like a canonical porkchop.
  const cellX = (i: number) => M.left + i * cellW;
  const cellY = (j: number) => M.top + (rows - 1 - j) * cellH;

  const best = grid.best;

  const cellId = (i: number, j: number) => `${gradientId}-cell-${i}-${j}`;
  const current = active ?? (best ? { i: best.i, j: best.j } : { i: 0, j: 0 });
  const currentCell = grid.cells[current.i]?.[current.j] ?? null;
  const shown = hover ?? (focused ? currentCell : null);
  const describe = (c: PorkchopCell) =>
    c.deltaV != null
      ? `Departs +${dayOffset(c.depUt)}d · Arrives +${dayOffset(c.arrUt)}d · Transfer ${days(c.tofSec)}d · Δv ${kms(c.deltaV)} km/s`
      : `No transfer solution · Departs +${dayOffset(c.depUt)}d · Arrives +${dayOffset(c.arrUt)}d`;

  const clampTo = (n: number, hi: number) => Math.max(0, Math.min(hi, n));
  const onKeyDown = (e: KeyboardEvent<SVGSVGElement>) => {
    if (e.altKey || e.metaKey) return;
    let { i, j } = current;
    switch (e.key) {
      case "ArrowRight":
        i += 1;
        break;
      case "ArrowLeft":
        i -= 1;
        break;
      case "ArrowUp":
        j += 1;
        break;
      case "ArrowDown":
        j -= 1;
        break;
      case "Home":
        if (e.ctrlKey) j = rows - 1;
        i = 0;
        break;
      case "End":
        if (e.ctrlKey) j = 0;
        i = cols - 1;
        break;
      default:
        return;
    }
    e.preventDefault();
    setHover(null);
    setActive({ i: clampTo(i, cols - 1), j: clampTo(j, rows - 1) });
  };

  return (
    <PorkchopWrap>
      <PorkchopTitle>Excess speed v∞: departure vs arrival</PorkchopTitle>
      <Inspector aria-live="polite">
        {shown && (hover == null || hover.deltaV != null)
          ? describe(shown)
          : `Best ${best ? `${kms(best.deltaV)} km/s, depart +${dayOffset(best.depUt)}d` : NULL_DISPLAY} · hover a cell or use the arrow keys for its numbers.`}
      </Inspector>
      <MapBox ref={boxRef}>
        <MapSvg
          viewBox={`0 0 ${size.w} ${size.h}`}
          role="grid"
          tabIndex={0}
          aria-activedescendant={cellId(current.i, current.j)}
          onKeyDown={onKeyDown}
          onFocus={() => setFocused(true)}
          onBlur={() => setFocused(false)}
          aria-label={`Excess speed contour plot, departure against arrival date. Arrow keys move between cells. Best transfer ${best ? `${Math.round(best.deltaV)} metres per second of excess speed departing ${dayOffset(best.depUt)} days from now` : "none"}.`}
        >
          <defs>
            {/* Legend ramp: worst at top, cheap at bottom, matching the plot's scale. */}
            <linearGradient id={gradientId} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor={rampColor(1)} />
              <stop offset="25%" stopColor={rampColor(0.75)} />
              <stop offset="50%" stopColor={rampColor(0.5)} />
              <stop offset="75%" stopColor={rampColor(0.25)} />
              <stop offset="100%" stopColor={rampColor(0)} />
            </linearGradient>
          </defs>
          {/* The off-scale colour fills the plot; cells on the scale paint over it, and so do unsolved ones, in the background's own colour. */}
          <rect
            x={M.left}
            y={M.top}
            width={plotW}
            height={plotH}
            fill={rampColor(1)}
            pointerEvents="none"
          />
          {Array.from({ length: rows }, (_, r) => {
            const j = rows - 1 - r;
            return (
              // biome-ignore lint/a11y/useSemanticElements: an SVG group cannot be a tr
              <g role="row" key={`row-${j}`} aria-rowindex={r + 1}>
                {grid.cells.map((col, i) => {
                  const c = col[j];
                  const painted =
                    c.deltaV != null && (c.deltaV - min) / scaleSpan < 1;
                  const unpainted =
                    c.deltaV == null ? "var(--color-surface-sunken)" : "none";
                  return (
                    // biome-ignore lint/a11y/useSemanticElements: an SVG rect cannot be a td
                    <rect
                      role="gridcell"
                      id={cellId(i, j)}
                      aria-colindex={i + 1}
                      aria-label={describe(c)}
                      className={painted ? "porkchop-cell" : undefined}
                      key={`${c.depUt.toFixed(0)}-${c.arrUt.toFixed(0)}`}
                      x={cellX(i)}
                      y={cellY(j)}
                      width={cellW + 0.6}
                      height={cellH + 0.6}
                      fill={
                        painted && c.deltaV != null
                          ? rampColor((c.deltaV - min) / scaleSpan)
                          : unpainted
                      }
                      pointerEvents={painted ? undefined : "none"}
                      onMouseEnter={painted ? () => setHover(c) : undefined}
                    />
                  );
                })}
              </g>
            );
          })}

          {focused && (
            <rect
              data-porkchop-focus=""
              x={cellX(current.i)}
              y={cellY(current.j)}
              width={cellW + 0.6}
              height={cellH + 0.6}
              fill="none"
              stroke="var(--color-focus)"
              strokeWidth={3.5}
              pointerEvents="none"
            />
          )}

          {best && (
            <g
              stroke="var(--color-accent-fg)"
              strokeWidth={1.4}
              fill="none"
              pointerEvents="none"
            >
              <circle
                cx={cellX(best.i) + cellW / 2}
                cy={cellY(best.j) + cellH / 2}
                r={4.5}
              />
            </g>
          )}

          <rect
            x={M.left}
            y={M.top}
            width={plotW}
            height={plotH}
            fill="none"
            stroke="var(--color-border-subtle)"
            strokeWidth={1}
            pointerEvents="none"
          />

          {tickIndices(cols).map((i) => (
            <text
              key={`xt-${i}`}
              x={cellX(i) + cellW / 2}
              y={M.top + plotH + 12}
              fontSize={TICK_SIZE}
              textAnchor="middle"
              fill="var(--color-text-dim)"
            >
              +{dayOffset(grid.departureUts[i])}
            </text>
          ))}
          <text
            x={M.left + plotW / 2}
            y={size.h - 4}
            fontSize={TITLE_SIZE}
            textAnchor="middle"
            fill="var(--color-text-muted)"
          >
            departure: days from now
          </text>

          {tickIndices(rows).map((j) => (
            <text
              key={`yt-${j}`}
              x={M.left - 6}
              y={cellY(j) + cellH / 2 + 3}
              fontSize={TICK_SIZE}
              textAnchor="end"
              fill="var(--color-text-dim)"
            >
              +{dayOffset(grid.arrivalUts[j])}
            </text>
          ))}
          <text
            x={12}
            y={M.top + plotH / 2}
            fontSize={TITLE_SIZE}
            textAnchor="middle"
            fill="var(--color-text-muted)"
            transform={`rotate(-90 12 ${M.top + plotH / 2})`}
          >
            arrival: days from now
          </text>

          <rect
            x={size.w - M.right + 20}
            y={M.top}
            width={12}
            height={plotH}
            fill={`url(#${gradientId})`}
          />
          <text
            x={size.w - M.right + 38}
            y={M.top + 7}
            fontSize={TICK_SIZE}
            textAnchor="start"
            fill="var(--color-text-dim)"
          >
            {capped ? "≥" : ""}
            {kms(scaleMax)}
          </text>
          <text
            x={size.w - M.right + 38}
            y={M.top + plotH / 2 + 3}
            fontSize={TICK_SIZE}
            textAnchor="start"
            fill="var(--color-text-dim)"
          >
            {kms((min + scaleMax) / 2)}
          </text>
          <text
            x={size.w - M.right + 38}
            y={M.top + plotH}
            fontSize={TICK_SIZE}
            textAnchor="start"
            fill="var(--color-text-dim)"
          >
            {kms(min)}
          </text>
          <text
            x={size.w - M.right + 20}
            y={M.top + plotH + 12}
            fontSize={TITLE_SIZE}
            textAnchor="start"
            fill="var(--color-text-muted)"
          >
            v∞ km/s
          </text>
        </MapSvg>
      </MapBox>
    </PorkchopWrap>
  );
}
