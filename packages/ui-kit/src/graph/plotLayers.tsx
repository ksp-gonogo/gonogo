import type { PlotEmphasis, PlotLayer } from "@ksp-gonogo/sitrep-sdk";
import { type ReactElement, useId, useMemo, useRef } from "react";
import { TONE_MARK, TONE_TEXT } from "../tone";
import { VesselMarkSvg } from "../vesselMark";
import { RELIEF_RESOLUTION, sampleGrid } from "./reliefGrid";
import { SECTION_FILL_ALPHA, useStillWater, WaterLayer } from "./waterLayer";

/**
 * Draws the `PlotLayer` vocabulary inside `LineChart`'s plot rect. Layers arrive in data space, so a
 * contributor never sees pixels, margins, clip or paint order, and the host's own marks take the same
 * path. Paint order is by kind (field, region, series, marker), with `z` ordering only within a kind,
 * so one contributor's wash cannot bury another's curve.
 */

const EMPHASIS_OPACITY: Record<PlotEmphasis, number> = {
  faint: 0.45,
  normal: 0.85,
  bright: 1,
};

const BASE_STROKE_WIDTH = 1.5;
/** Larger than a scatter point, so a lone mark does not read as one sample of a series. */
const BASE_MARKER_RADIUS = 5;
/** The vessel mark is drawn a little under the plot's other marks, as the map draws it against its own. */
const VESSEL_MARK_SCALE = 0.9;
const ANNOTATION_HALF = 7;
const CAPTION_PAD = 6;
/** This svg has no viewBox, so font sizes are CSS px and stay off the type scale. */
const CAPTION_SIZE = 10;
const CAPTION_LABEL_SIZE = 9;
const CAPTION_LINE = 12;
/** Width of one bold caption character at {@link CAPTION_SIZE}, and the padding the backing leaves round the words. */
const CAPTION_CHAR_PX = 6.2;
const CAPTION_BACK_PAD = 4;
/** The most of a plot's width a corner readout's heading takes on one line. */
const HEADING_WIDTH_SHARE = 0.65;
const REGION_LABEL_SIZE = 9;
/** Width a rotated edge word takes, for a corner readout to clear. */
const EDGE_STRIP_PX = 13;
/** Length of one letter of a region's edge words, with the spacing after it. */
const REGION_CHAR_PX = 6.7;
/** Half the thickness of the heaviest line that runs along a region's boundary, and a little air. */
const LINE_ROOM_PX = 4;
const DEFAULT_REGION_OPACITY = 0.1;
/** Cuts a plot's own lines and fills away under its words, so a label crossing a ring or an edge stays readable. */
const TEXT_HALO = {
  paintOrder: "stroke",
  strokeWidth: 3,
  strokeLinejoin: "round",
} as const;

/** Spacing between hatch lines, px. */
const HATCH_PITCH = 5;

const DEFAULT_HATCH_OPACITY = 0.5;
const DEFAULT_FIELD_OPACITY = 0.5;

/** A layer's lines, fills and dots. */
function toneColor(layer: PlotLayer): string {
  return TONE_MARK[layer.tone ?? "neutral"];
}

/** The words a layer draws: its tone's text colour, which clears 4.5:1 where a mark need only clear 3:1. */
function toneText(layer: PlotLayer): string {
  return TONE_TEXT[layer.tone ?? "neutral"];
}

function toneOpacity(layer: PlotLayer): number {
  return EMPHASIS_OPACITY[layer.emphasis ?? "normal"];
}

export interface PlotLayerFrame {
  scaleX: (v: number) => number;
  scaleYPrimary: (v: number) => number;
  scaleYSecondary: (v: number) => number;
  plotX0: number;
  plotX1: number;
  plotY0: number;
  plotY1: number;
  /** Unique per chart instance: every `<defs>` id below is suffixed with it. */
  uid: string;
  /** False drops every label and caption; each layer's description still reaches the accessible name. */
  labels: boolean;
}

function scaleYOf(frame: PlotLayerFrame, layer: PlotLayer) {
  return layer.axis === "secondary"
    ? frame.scaleYSecondary
    : frame.scaleYPrimary;
}

/**
 * The range of data a plot layer covers on each axis; a rule constrains one axis only. Useful for
 * widening a graph's domain so a layer such as a body surface or a limit line is not cut off at the
 * edge. Used by the graph widget when it works out an x range from its layers.
 *
 * @category Graph
 */
export function plotLayerExtent(layer: PlotLayer): {
  xs: number[];
  ys: number[];
  axis: "primary" | "secondary";
} {
  const axis = layer.axis === "secondary" ? "secondary" : "primary";
  switch (layer.kind) {
    case "series":
      return {
        xs: layer.points.map((p) => p.x),
        ys: layer.points.map((p) => p.y),
        axis,
      };
    case "region":
      return {
        xs: [...layer.boundary, ...(layer.boundaryHigh ?? [])].map((p) => p.x),
        ys: [...layer.boundary, ...(layer.boundaryHigh ?? [])].map((p) => p.y),
        axis,
      };
    case "rule":
      return layer.along === "y"
        ? { xs: [], ys: [layer.value], axis }
        : { xs: [layer.value], ys: [], axis };
    case "marker":
    case "annotation":
      return { xs: [layer.at.x], ys: [layer.at.y], axis };
    // Context must never decide the scale the readings are drawn at.
    default:
      return { xs: [], ys: [], axis };
  }
}

/** A label already on the plot. Placement is the host's job, since a contributor cannot know what else was contributed. */
interface PlacedLabel {
  x0: number;
  x1: number;
  y0: number;
  y1: number;
}

/** A straight run of a drawn line, which a label placed after it keeps off. */
interface Run {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

/** Room left between a label's letters and a line passing them, for the width of its stroke. */
const LINE_CLEARANCE_PX = 2;

/** Whether any of a run lies inside a box, by cutting the run down to each side of the box in turn. */
function crosses(run: Run, box: PlacedLabel): boolean {
  const dx = run.x1 - run.x0;
  const dy = run.y1 - run.y0;
  let from = 0;
  let to = 1;
  for (const [step, room] of [
    [-dx, run.x0 - box.x0],
    [dx, box.x1 - run.x0],
    [-dy, run.y0 - box.y0],
    [dy, box.y1 - run.y0],
  ]) {
    // A run parallel to this side is wholly inside it or wholly out.
    if (step === 0 && room < 0) return false;
    if (step < 0) from = Math.max(from, room / step);
    if (step > 0) to = Math.min(to, room / step);
  }
  return from < to;
}

/** The runs of every line a plot draws, in screen coordinates. */
function lineRuns(layers: readonly PlotLayer[], frame: PlotLayerFrame): Run[] {
  return layers.flatMap((layer) => {
    if (layer.kind !== "series" || layer.style === "scatter") return [];
    const scaleY = scaleYOf(frame, layer);
    const points = layer.points.flatMap((p, i) => {
      const at = { x: frame.scaleX(p.x), y: scaleY(p.y) };
      // A step runs across to its next point before it rises or falls to it.
      return layer.style === "step" && i > 0
        ? [{ x: at.x, y: scaleY(layer.points[i - 1].y) }, at]
        : [at];
    });
    return points.slice(1).map((to, i) => ({
      x0: points[i].x,
      y0: points[i].y,
      x1: to.x,
      y1: to.y,
    }));
  });
}

const LABEL_CHAR_PX = 5.8;
const LABEL_LINE_PX = 11;
const LABEL_NUDGES = 4;

function placeLabel(
  placed: PlacedLabel[],
  opts: {
    anchorX: number;
    anchorY: number;
    gap: number;
    text: string;
    frame: PlotLayerFrame;
    /** The strips taken by words up each edge of the plot, which a label keeps clear of. */
    edges: { left: number; right: number };
    /** The plot's lines. The label goes anywhere across the plot to be clear of them, before it lies on one. */
    lines?: readonly Run[];
  },
): { x: number; y: number; anchor: "start" | "end" } {
  const width = opts.text.length * LABEL_CHAR_PX;
  const { frame, edges } = opts;
  const least = frame.plotX0 + 4 + edges.left * EDGE_STRIP_PX;
  const most = frame.plotX1 - 4 - edges.right * EDGE_STRIP_PX;
  // Flip to the left when the whole label would not fit, not merely when the mark is near the edge.
  const rightX = opts.anchorX + opts.gap;
  const leftX = opts.anchorX - opts.gap;
  const fitsRight = rightX + width <= most;
  // With room on neither side the label lies across its mark, off the mark's own line.
  const lies = !fitsRight && leftX - width < least;
  const anchor: "start" | "end" = fitsRight || lies ? "start" : "end";
  const x = lies
    ? Math.max(least, Math.min(opts.anchorX - width / 2, most - width))
    : fitsRight
      ? rightX
      : leftX;
  const x0 = anchor === "start" ? x : x - width;
  const x1 = x0 + width;

  const overlaps = (y: number) =>
    placed.some(
      (p) => x0 < p.x1 && x1 > p.x0 && y - LABEL_LINE_PX < p.y1 && y + 2 > p.y0,
    );
  // Held inside the plot before it is tested, so a spot past the edge is never taken for a free one.
  const inside = (at: number) =>
    Math.min(
      Math.max(at, frame.plotY0 + LABEL_LINE_PX),
      frame.plotY1 - LABEL_LINE_PX,
    );
  const beside = inside(opts.anchorY + 3);
  const spot = (lines: number) => inside(beside + lines * LABEL_LINE_PX);
  const reach = Math.ceil((frame.plotY1 - frame.plotY0) / LABEL_LINE_PX);
  const lines = Array.from({ length: reach }, (_, i) => i + 1);
  const near = lines.filter((n) => n <= LABEL_NUDGES);
  const far = lines.filter((n) => n > LABEL_NUDGES);
  // Near its mark first, and as far as the plot goes only where everything near it is taken.
  const tries = [
    ...(lies ? [] : [0]),
    ...near,
    ...near.map((n) => -n),
    ...far,
    ...far.map((n) => -n),
  ];
  const clear = clearOfLines(
    placed,
    opts.lines ?? [],
    // Beside the mark on either side first, then against either edge.
    [
      { x, anchor },
      { x: rightX, anchor: "start" as const },
      { x: leftX, anchor: "end" as const },
      { x: most, anchor: "end" as const },
      { x: least, anchor: "start" as const },
    ],
    width,
    tries.map(spot),
    { least, most },
  );
  const at = clear ?? {
    x,
    anchor,
    y: tries.map(spot).find((y) => !overlaps(y)) ?? spot(-LABEL_NUDGES),
  };
  const from = at.anchor === "start" ? at.x : at.x - width;
  placed.push({
    x0: from,
    x1: from + width,
    y0: at.y - LABEL_LINE_PX,
    y1: at.y + 2,
  });
  return at;
}

/**
 * The first place a label stands clear of every line and every label already
 * down, trying each side at one height before going further from its mark.
 * Nothing where there are no lines to avoid, or no such place.
 */
function clearOfLines(
  placed: readonly PlacedLabel[],
  lines: readonly Run[],
  sides: readonly { x: number; anchor: "start" | "end" }[],
  width: number,
  heights: readonly number[],
  { least, most }: { least: number; most: number },
): { x: number; y: number; anchor: "start" | "end" } | undefined {
  if (lines.length === 0) return undefined;
  const free = (x0: number, y: number) => {
    const box = {
      x0: x0 - LINE_CLEARANCE_PX,
      x1: x0 + width + LINE_CLEARANCE_PX,
      y0: y - LABEL_LINE_PX,
      y1: y + LINE_CLEARANCE_PX,
    };
    return (
      !placed.some(
        (p) => box.x0 < p.x1 && box.x1 > p.x0 && box.y0 < p.y1 && box.y1 > p.y0,
      ) && !lines.some((run) => crosses(run, box))
    );
  };
  for (const y of heights) {
    for (const side of sides) {
      const x0 = side.anchor === "start" ? side.x : side.x - width;
      if (x0 >= least && x0 + width <= most && free(x0, y))
        return { ...side, y };
    }
  }
  return undefined;
}

function pathFrom(points: readonly { x: number; y: number }[]): string {
  return points
    .map((p, i) => `${i === 0 ? "M" : "L"}${p.x.toFixed(2)},${p.y.toFixed(2)}`)
    .join(" ");
}

function stepPathFrom(points: readonly { x: number; y: number }[]): string {
  if (points.length === 0) return "";
  const parts = [`M${points[0].x.toFixed(2)},${points[0].y.toFixed(2)}`];
  for (let i = 1; i < points.length; i++) {
    parts.push(`H${points[i].x.toFixed(2)}`, `V${points[i].y.toFixed(2)}`);
  }
  return parts.join(" ");
}

/** The edge of the drawing a region's side lies along: "right" is the side of the larger X, which a range given highest first draws on the left. */
function drawnSide<Side extends string>(
  side: Side,
  { scaleX }: Pick<PlotLayerFrame, "scaleX">,
): Side | "left" | "right" {
  if (scaleX(1) >= scaleX(0)) return side;
  if (side === "right") return "left";
  return side === "left" ? "right" : side;
}

/** Close a half-plane along the plot edges, appending the boundary's end corner first so the ring never crosses itself. */
export function closeHalfPlane(
  pts: readonly { x: number; y: number }[],
  side: "left" | "right" | "above" | "below",
  frame: PlotLayerFrame,
): { x: number; y: number }[] {
  if (pts.length === 0) return [];
  const first = pts[0];
  const last = pts[pts.length - 1];
  const out = [...pts];
  if (side === "right" || side === "left") {
    const edge =
      drawnSide(side, frame) === "right" ? frame.plotX1 : frame.plotX0;
    out.push({ x: edge, y: last.y }, { x: edge, y: first.y });
  } else {
    const edge = side === "above" ? frame.plotY0 : frame.plotY1;
    out.push({ x: last.x, y: edge }, { x: first.x, y: edge });
  }
  return out;
}

/**
 * Whether a screen point lies on one of the solid (unhatched) regions or on a
 * sampled relief, so a background lattice can be kept to the open space. Rings are the ones the
 * regions draw.
 */
export function solidRegionCover(
  layers: readonly PlotLayer[],
  frame: PlotLayerFrame,
): (x: number, y: number) => boolean {
  const rings: { x: number; y: number }[][] = [];
  for (const layer of layers) {
    if (layer.kind === "relief" || layer.kind === "water") {
      const scaleY = scaleYOf(frame, layer);
      const { x0, y0, x1, y1 } = layer.bounds;
      rings.push([
        { x: frame.scaleX(x0), y: scaleY(y0) },
        { x: frame.scaleX(x1), y: scaleY(y0) },
        { x: frame.scaleX(x1), y: scaleY(y1) },
        { x: frame.scaleX(x0), y: scaleY(y1) },
      ]);
      continue;
    }
    if (layer.kind !== "region" || layer.hatched) continue;
    const scaleY = scaleYOf(frame, layer);
    const boundary = layer.boundary.map((p) => ({
      x: frame.scaleX(p.x),
      y: scaleY(p.y),
    }));
    if (boundary.length < 2) continue;
    if (layer.side === "between") {
      if (!layer.boundaryHigh) continue;
      rings.push([
        ...boundary,
        ...layer.boundaryHigh
          .map((p) => ({ x: frame.scaleX(p.x), y: scaleY(p.y) }))
          .reverse(),
      ]);
    } else {
      rings.push(closeHalfPlane(boundary, layer.side, frame));
    }
  }
  return (x, y) =>
    rings.some((ring) => {
      let inside = false;
      for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
        const a = ring[i];
        const b = ring[j];
        if (
          a.y > y !== b.y > y &&
          x < ((b.x - a.x) * (y - a.y)) / (b.y - a.y) + a.x
        ) {
          inside = !inside;
        }
      }
      return inside;
    });
}

function FieldLayer({
  layer,
  frame,
}: {
  layer: Extract<PlotLayer, { kind: "field" }>;
  frame: PlotLayerFrame;
}) {
  if (layer.stops.length === 0) return null;
  const scaleY = scaleYOf(frame, layer);
  const span =
    layer.along === "y"
      ? frame.plotY1 - frame.plotY0
      : frame.plotX1 - frame.plotX0;
  if (span <= 0) return null;
  const origin = layer.along === "y" ? frame.plotY0 : frame.plotX0;
  const place = layer.along === "y" ? scaleY : frame.scaleX;
  const max = layer.maxOpacity ?? DEFAULT_FIELD_OPACITY;
  const tint = layer.tint ?? toneColor(layer);
  // A blur fades a rect's own edges to nothing, so a blurred field is drawn past the plot area and the plot's clip trims it: the wash then runs to the frame's inner edge.
  const bleed = layer.blur !== undefined ? Math.ceil(layer.blur * 3) : 0;
  const gradientId = `plot-field-${layer.id}-${frame.uid}`;
  const blurId = `plot-field-blur-${layer.id}-${frame.uid}`;
  const far = layer.along === "y" ? frame.plotY1 : frame.plotX1;
  const stops = layer.stops
    .map((s) => ({
      offset: ((place(s.at) - origin) / span) * 100,
      intensity: Math.max(0, Math.min(1, s.intensity)),
    }))
    .sort((a, b) => a.offset - b.offset);

  return (
    <>
      <defs>
        <linearGradient
          id={gradientId}
          gradientUnits="userSpaceOnUse"
          x1={frame.plotX0}
          y1={frame.plotY0}
          x2={layer.along === "x" ? far : frame.plotX0}
          y2={layer.along === "y" ? far : frame.plotY0}
        >
          {stops.map((s, i) => (
            <stop
              // biome-ignore lint/suspicious/noArrayIndexKey: a stop's position IS its identity, and two stops may share an offset on a collapsed domain
              key={i}
              offset={`${s.offset.toFixed(2)}%`}
              stopColor={tint}
              stopOpacity={max * s.intensity}
            />
          ))}
        </linearGradient>
        {layer.blur !== undefined && (
          <filter id={blurId}>
            <feGaussianBlur stdDeviation={layer.blur} />
          </filter>
        )}
      </defs>
      <rect
        data-plot-layer={layer.id}
        data-plot-layer-kind="field"
        x={frame.plotX0 - bleed}
        y={frame.plotY0 - bleed}
        width={frame.plotX1 - frame.plotX0 + 2 * bleed}
        height={frame.plotY1 - frame.plotY0 + 2 * bleed}
        fill={`url(#${gradientId})`}
        filter={layer.blur !== undefined ? `url(#${blurId})` : undefined}
      />
    </>
  );
}

/*
 * Relief: hypsometric colour is the reading and band edges are the iso-lines; no lighting model, since
 * a sun direction biases which slopes look steep. Values are bilinearly resampled to a fixed grid first
 * so bands follow the terrain instead of the coarse data cells. Rects rather than a canvas keep the
 * renderer stateless and deterministic for the visual gate.
 */

const DEFAULT_RELIEF_BANDS = 6;
/** Low-key on purpose: this is context under the marks. */
const HYPSO: ReadonlyArray<
  readonly [number, readonly [number, number, number]]
> = [
  [0.0, [26, 32, 40]],
  [0.35, [36, 52, 56]],
  [0.6, [58, 70, 66]],
  [0.8, [90, 90, 74]],
  [1.0, [132, 130, 116]],
];

function hypso(t: number): readonly [number, number, number] {
  const x = Math.max(0, Math.min(1, t));
  for (let i = 1; i < HYPSO.length; i++) {
    if (x <= HYPSO[i][0]) {
      const [t0, c0] = HYPSO[i - 1];
      const [t1, c1] = HYPSO[i];
      const f = t1 > t0 ? (x - t0) / (t1 - t0) : 0;
      return [
        Math.round(c0[0] + (c1[0] - c0[0]) * f),
        Math.round(c0[1] + (c1[1] - c0[1]) * f),
        Math.round(c0[2] + (c1[2] - c0[2]) * f),
      ];
    }
  }
  return HYPSO[HYPSO.length - 1][1];
}

/** The colour that ground with no data is drawn in. */
const NO_DATA_RGB = [150, 156, 160] as const;
/** The red a hidden stretch of ground is tinted with. */
const HIDDEN_TINT = [200, 80, 70] as const;

/** The state of a cell nothing is drawn in: it has no rect, no iso-line of its own, and its value sways no cell beside it. */
const EMPTY_CELL = 4;
/** The state of a cell of open water: one flat colour, with no iso-line, and like an empty one it sways no cell beside it. */
const WATER_CELL = 5;

/** Whether a cell in this state has ground whose height is drawn. */
const isGround = (state: number | undefined): boolean =>
  state !== EMPTY_CELL && state !== WATER_CELL;

/** A relief colour under a state: plain, outside the view, hidden by terrain, or without data. */
function veiled(
  rgb: readonly [number, number, number],
  state: number,
): readonly [number, number, number] {
  if (state === 3) return NO_DATA_RGB;
  if (state !== 1 && state !== 2) return rgb;
  const grey = 0.3 * rgb[0] + 0.59 * rgb[1] + 0.11 * rgb[2];
  const mix = (c: number, k: number, to: number) => c + (to - c) * k;
  const flat = rgb.map((c) => mix(mix(c, 0.5, grey), 0.06, 235)) as [
    number,
    number,
    number,
  ];
  if (state === 1) return flat;
  return flat.map((c, i) => mix(c, 0.3, HIDDEN_TINT[i])) as [
    number,
    number,
    number,
  ];
}

/** The colour step of an absolute band: the bands repeat up and down the ramp, so no height is out of range and the same height is always the same colour. */
function cycledStep(band: number, bands: number): number {
  const period = 2 * (bands - 1);
  const k = ((band % period) + period) % period;
  return k < bands ? k : period - k;
}

/** What a run of open water is filled with in place of a colour, which only the page's theme can give. */
const WATER_FILL = "water";

/** A cell's colour, or none for an empty one. Darkened where the band differs from the neighbour above or left, drawing iso-lines without a second pass. */
function fillFor(
  bandAt: Int16Array,
  veilAt: Uint8Array,
  grid: number,
  bands: number,
  absolute: boolean,
  row: number,
  col: number,
): string {
  const at = row * grid + col;
  if (veilAt[at] === EMPTY_CELL) return "";
  if (veilAt[at] === WATER_CELL) return WATER_FILL;
  const band = bandAt[at];
  const step = absolute ? cycledStep(band, bands) : band;
  const [r, g, b] = veiled(hypso(step / (bands - 1)), veilAt[at]);
  // A neighbour that is not ground has no band, so the ground beside it gets no iso-line there.
  const bandBeside = (beside: number) =>
    isGround(veilAt[beside]) ? bandAt[beside] : band;
  const leftBand = col > 0 ? bandBeside(at - 1) : band;
  const upBand = row > 0 ? bandBeside(at - grid) : band;
  const edge = leftBand !== band || upBand !== band ? 0.5 : 1;
  return `rgb(${Math.round(r * edge)}, ${Math.round(g * edge)}, ${Math.round(b * edge)})`;
}

/** Where a relief grid lands on the plot, in pixels. */
interface ReliefPlacement {
  left: number;
  top: number;
  cellW: number;
  cellH: number;
  flipRows: boolean;
}

function reliefPlacement(
  layer: Extract<PlotLayer, { kind: "relief" }>,
  frame: PlotLayerFrame,
): ReliefPlacement | null {
  const { bounds } = layer;
  const scaleY = scaleYOf(frame, layer);
  // `bounds` need not be min-first, and the plot Y axis may run either way.
  const sx0 = frame.scaleX(bounds.x0);
  const sx1 = frame.scaleX(bounds.x1);
  const sy0 = scaleY(bounds.y0);
  const sy1 = scaleY(bounds.y1);
  const cellW = Math.abs(sx1 - sx0) / RELIEF_RESOLUTION;
  const cellH = Math.abs(sy1 - sy0) / RELIEF_RESOLUTION;
  if (!(cellW > 0) || !(cellH > 0)) return null;
  return {
    left: Math.min(sx0, sx1),
    top: Math.min(sy0, sy1),
    cellW,
    cellH,
    flipRows: sy0 < sy1,
  };
}

/** The relief's runs of same-coloured cells as rects, the open water's apart and without a colour, or null for a grid that cannot be drawn. */
function reliefCells(
  layer: Extract<PlotLayer, { kind: "relief" }>,
  placement: ReliefPlacement | null,
): { ground: ReactElement[]; water: ReactElement[] } | null {
  const { size, values } = layer;
  if (!placement || size < 2 || values.length < size * size) return null;
  const { left, top, cellW, cellH, flipRows } = placement;

  let lo = Number.POSITIVE_INFINITY;
  let hi = Number.NEGATIVE_INFINITY;
  for (let i = 0; i < size * size; i++) {
    const v = values[i];
    // A grid with a hole draws nothing rather than a field with a wrong range.
    if (!Number.isFinite(v)) return null;
    if (!isGround(layer.veil?.[i])) continue;
    if (v < lo) lo = v;
    if (v > hi) hi = v;
  }
  const range = hi - lo;
  const bandMetres =
    layer.bandMetres != null && layer.bandMetres > 0 ? layer.bandMetres : null;
  const veil = layer.veil;
  const bands = Math.max(2, layer.bands ?? DEFAULT_RELIEF_BANDS);
  const grid = RELIEF_RESOLUTION;

  const bandAt = new Int16Array(grid * grid);
  const veilAt = new Uint8Array(grid * grid);
  const hasVeil = veil != null && veil.length >= size * size;
  const hasGaps = hasVeil && !veil.every(isGround);
  /** Whether any of the four values about a point belongs to a cell with no ground, which has no height to blend in. */
  const besideGap = (gx: number, gy: number) =>
    [Math.floor(gy), Math.ceil(gy)].some((r) =>
      [Math.floor(gx), Math.ceil(gx)].some(
        (c) => !isGround(veil?.[r * size + c]),
      ),
    );
  for (let row = 0; row < grid; row++) {
    for (let col = 0; col < grid; col++) {
      const gx = (col / (grid - 1)) * (size - 1);
      const gy = (row / (grid - 1)) * (size - 1);
      if (hasVeil) {
        // The nearest value's state: a state does not blend.
        veilAt[row * grid + col] =
          veil[Math.round(gy) * size + Math.round(gx)] ?? 0;
      }
      const v =
        hasGaps && besideGap(gx, gy)
          ? values[Math.round(gy) * size + Math.round(gx)]
          : sampleGrid(values, size, gx, gy);
      if (bandMetres != null) {
        bandAt[row * grid + col] = Math.floor(v / bandMetres);
        continue;
      }
      const t = range > 0 ? (v - lo) / range : 0.5;
      bandAt[row * grid + col] = Math.max(
        0,
        Math.min(bands - 1, Math.floor(t * bands)),
      );
    }
  }

  // One rect per run of same-coloured cells, not per cell, to keep the node count reconcilable every frame.
  const ground: ReactElement[] = [];
  const water: ReactElement[] = [];
  for (let row = 0; row < grid; row++) {
    const screenRow = flipRows ? row : grid - 1 - row;
    let runStart = 0;
    let runFill = "";
    for (let col = 0; col <= grid; col++) {
      const fill =
        col < grid
          ? fillFor(bandAt, veilAt, grid, bands, bandMetres != null, row, col)
          : "";
      if (col === 0) {
        runFill = fill;
        continue;
      }
      if (fill === runFill && col < grid) continue;
      if (runFill !== "") {
        const wet = runFill === WATER_FILL;
        (wet ? water : ground).push(
          <rect
            key={`${row}-${runStart}`}
            x={left + runStart * cellW}
            y={top + screenRow * cellH}
            // A hairline overlap stops the rasteriser painting seams between runs. The last run ends on the edge, where another relief may begin: both are translucent, so an overlap would show as a line.
            width={(col - runStart) * cellW + (col < grid ? 0.5 : 0)}
            height={cellH + 0.5}
            fill={wet ? undefined : runFill}
          />,
        );
      }
      runStart = col;
      runFill = fill;
    }
  }
  return { ground, water };
}

function ReliefLayer({
  layer,
  frame,
}: {
  layer: Extract<PlotLayer, { kind: "relief" }>;
  frame: PlotLayerFrame;
}) {
  const placement = reliefPlacement(layer, frame);
  /*
   * The host redraws on every frame its readings move, and a relief has thousands of cells to
   * colour, so the rects are rebuilt only when the grid or where it lands changes. Each part the
   * cells are read from is its own dependency, since the frame is a fresh object on every draw.
   */
  const { values, size, veil, bandMetres, bands } = layer;
  const { left, top, cellW, cellH, flipRows } = placement ?? {};
  // biome-ignore lint/correctness/useExhaustiveDependencies: the cells read only these parts of `layer` and `placement`, each listed
  const cells = useMemo(
    () => reliefCells(layer, placement),
    [values, size, veil, bandMetres, bands, left, top, cellW, cellH, flipRows],
  );
  const group = useRef<SVGGElement>(null);
  const wet = (cells?.water.length ?? 0) > 0;
  const liquid = useStillWater(group, layer.waterTint, wet);
  if (!cells) return null;

  return (
    // biome-ignore lint/a11y/noAriaHiddenOnFocusable: an SVG <g> with no tabindex and no interactive descendant is not focusable; the rule treats every <g> as one
    <g
      ref={group}
      data-plot-layer={layer.id}
      data-plot-layer-kind="relief"
      shapeRendering="crispEdges"
      opacity={toneOpacity(layer)}
      aria-hidden="true"
    >
      {cells.ground}
      {wet && liquid && (
        // The group is what is see-through, not each rect, so the overlap between two runs does not show.
        <g data-open-water="" fill={liquid} opacity={SECTION_FILL_ALPHA}>
          {cells.water}
        </g>
      )}
    </g>
  );
}

/** The edge a region is worded up, or undefined where it has no words or its boundary would run through them. */
function wordedEdge(
  layer: PlotLayer,
  frame: PlotLayerFrame,
): "left" | "right" | undefined {
  if (layer.kind !== "region" || !layer.label) return undefined;
  const edge = drawnSide(layer.side, frame);
  if (edge !== "left" && edge !== "right") return undefined;
  const scaleY = scaleYOf(frame, layer);
  const middle = (frame.plotY0 + frame.plotY1) / 2;
  const half = (layer.label.length * REGION_CHAR_PX) / 2;
  const [top, bottom] = [middle - half, middle + half];
  const edgeX = edge === "left" ? frame.plotX0 : frame.plotX1;
  const line = layer.boundary.map((p) => ({
    x: frame.scaleX(p.x),
    y: scaleY(p.y),
  }));
  const crossed = line.slice(1).some((b, i) => {
    const a = line[i];
    const from = Math.max(top, Math.min(a.y, b.y));
    const to = Math.min(bottom, Math.max(a.y, b.y));
    if (from > to) return false;
    const xAt = (y: number) =>
      a.y === b.y ? a.x : a.x + ((b.x - a.x) * (y - a.y)) / (b.y - a.y);
    const ends = a.y === b.y ? [a.x, b.x] : [xAt(from), xAt(to)];
    return ends.some((x) => Math.abs(x - edgeX) < EDGE_STRIP_PX + LINE_ROOM_PX);
  });
  return crossed ? undefined : edge;
}

function RegionLayer({
  layer,
  frame,
}: {
  layer: Extract<PlotLayer, { kind: "region" }>;
  frame: PlotLayerFrame;
}) {
  const hatchId = useId();
  const scaleY = scaleYOf(frame, layer);
  const project = (p: { x: number; y: number }) => ({
    x: frame.scaleX(p.x),
    y: scaleY(p.y),
  });
  const boundary = layer.boundary.map(project);
  if (boundary.length < 2) return null;
  const ring =
    layer.side === "between"
      ? [...boundary, ...(layer.boundaryHigh ?? []).map(project).reverse()]
      : closeHalfPlane(boundary, layer.side, frame);
  if (layer.side === "between" && !layer.boundaryHigh) return null;

  // The region's free edge is the only part reliably clear of what is drawn over it.
  const edge = drawnSide(layer.side, frame);
  const labelX =
    edge === "right"
      ? frame.plotX1 - 4
      : edge === "left"
        ? frame.plotX0 + 11
        : boundary[boundary.length - 1].x;
  // Centred on the edge, where it clears both corners and the free edge's curve.
  const labelY = (frame.plotY0 + frame.plotY1) / 2;
  const worded =
    (edge !== "left" && edge !== "right") ||
    wordedEdge(layer, frame) !== undefined;

  return (
    <>
      {layer.hatched && (
        <defs>
          <pattern
            id={hatchId}
            width={HATCH_PITCH}
            height={HATCH_PITCH}
            patternUnits="userSpaceOnUse"
            patternTransform="rotate(45)"
          >
            <line
              x1={0}
              y1={0}
              x2={0}
              y2={HATCH_PITCH}
              stroke={toneColor(layer)}
              strokeWidth={1}
              strokeOpacity={layer.opacity ?? DEFAULT_HATCH_OPACITY}
            />
          </pattern>
        </defs>
      )}
      <polygon
        data-plot-layer={layer.id}
        data-plot-layer-kind="region"
        data-hatched={layer.hatched ? "" : undefined}
        points={ring
          .map((p) => `${p.x.toFixed(2)},${p.y.toFixed(2)}`)
          .join(" ")}
        fill={layer.hatched ? `url(#${hatchId})` : toneColor(layer)}
        fillOpacity={
          layer.hatched ? undefined : (layer.opacity ?? DEFAULT_REGION_OPACITY)
        }
      />
      {frame.labels && layer.label && worded && (
        <text
          x={labelX}
          y={labelY}
          transform={`rotate(-90 ${labelX} ${labelY})`}
          textAnchor="middle"
          fontSize={REGION_LABEL_SIZE}
          letterSpacing="0.14em"
          fill="var(--color-text-muted)"
          stroke="var(--color-surface-raised)"
          {...TEXT_HALO}
        >
          {layer.label}
        </text>
      )}
    </>
  );
}

function SeriesLayer({
  layer,
  frame,
}: {
  layer: Extract<PlotLayer, { kind: "series" }>;
  frame: PlotLayerFrame;
}) {
  const scaleY = scaleYOf(frame, layer);
  const pts = layer.points.map((p) => ({
    x: frame.scaleX(p.x),
    y: scaleY(p.y),
  }));
  if (pts.length === 0) return null;
  const width = BASE_STROKE_WIDTH * (layer.weight ?? 1);
  if (layer.style === "scatter") {
    const r =
      layer.radius === undefined
        ? width
        : Math.abs(frame.scaleX(layer.radius) - frame.scaleX(0));
    return (
      <g
        data-plot-layer={layer.id}
        data-plot-layer-kind="series"
        fill={toneColor(layer)}
        opacity={toneOpacity(layer)}
      >
        {pts.map((p, i) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: scatter points have no other identity
          <circle key={i} cx={p.x} cy={p.y} r={r} />
        ))}
      </g>
    );
  }
  return (
    <path
      data-plot-layer={layer.id}
      data-plot-layer-kind="series"
      d={layer.style === "step" ? stepPathFrom(pts) : pathFrom(pts)}
      fill="none"
      stroke={toneColor(layer)}
      strokeOpacity={toneOpacity(layer)}
      strokeWidth={width}
      strokeLinecap="round"
      strokeLinejoin="round"
      strokeDasharray={layer.dashed ? "5 3.5" : undefined}
    />
  );
}

function RuleLayer({
  layer,
  frame,
}: {
  layer: Extract<PlotLayer, { kind: "rule" }>;
  frame: PlotLayerFrame;
}) {
  const scaleY = scaleYOf(frame, layer);
  const dashed = layer.dashed ?? true;
  const color = toneColor(layer);
  const horizontal = layer.along === "y";
  const at = horizontal ? scaleY(layer.value) : frame.scaleX(layer.value);
  /* A vertical rule's words change sides where they would leave the plot. */
  const leftOfLine =
    !horizontal &&
    at + 3 + (layer.label?.length ?? 0) * LABEL_CHAR_PX > frame.plotX1;
  const besideLine = leftOfLine ? at - 3 : at + 3;
  return (
    <>
      <line
        data-plot-layer={layer.id}
        data-plot-layer-kind="rule"
        x1={horizontal ? frame.plotX0 : at}
        x2={horizontal ? frame.plotX1 : at}
        y1={horizontal ? at : frame.plotY0}
        y2={horizontal ? at : frame.plotY1}
        stroke={color}
        strokeOpacity={toneOpacity(layer)}
        strokeWidth={1}
        strokeDasharray={dashed ? "4 3" : undefined}
      />
      {frame.labels && layer.label && (
        <text
          data-rule-label=""
          x={horizontal ? frame.plotX1 - 4 : besideLine}
          y={horizontal ? at - 3 : frame.plotY0 + 10}
          textAnchor={horizontal || leftOfLine ? "end" : "start"}
          fill={toneText(layer)}
          fontSize={CAPTION_LABEL_SIZE}
        >
          {layer.label}
        </text>
      )}
    </>
  );
}

function AnnotationLayer({
  layer,
  frame,
  placed,
  edges,
  lines,
}: {
  layer: Extract<PlotLayer, { kind: "annotation" }>;
  frame: PlotLayerFrame;
  placed: PlacedLabel[];
  edges: { left: number; right: number };
  lines: readonly Run[];
}) {
  const scaleY = scaleYOf(frame, layer);
  const x = frame.scaleX(layer.at.x);
  const y = scaleY(layer.at.y);
  const across = layer.across ?? "x";
  const color = toneColor(layer);
  const spot =
    frame.labels && layer.label
      ? placeLabel(placed, {
          anchorX: x,
          anchorY: y,
          gap: ANNOTATION_HALF + 3,
          text: layer.label,
          frame,
          edges,
          lines,
        })
      : null;
  return (
    <>
      <line
        data-plot-layer={layer.id}
        data-plot-layer-kind="annotation"
        x1={across === "x" ? x - ANNOTATION_HALF : x}
        x2={across === "x" ? x + ANNOTATION_HALF : x}
        y1={across === "x" ? y : y - ANNOTATION_HALF}
        y2={across === "x" ? y : y + ANNOTATION_HALF}
        stroke={color}
        strokeOpacity={toneOpacity(layer)}
        strokeWidth={1.75}
        strokeLinecap="round"
      />
      {spot && layer.label && (
        <text
          x={spot.x}
          y={spot.y}
          textAnchor={spot.anchor}
          fontSize={CAPTION_LABEL_SIZE}
          letterSpacing="0.05em"
          fill={toneText(layer)}
          fillOpacity={toneOpacity(layer)}
          stroke="var(--color-surface-raised)"
          {...TEXT_HALO}
        >
          {layer.label}
        </text>
      )}
    </>
  );
}

function MarkerLayer({
  layer,
  frame,
}: {
  layer: Extract<PlotLayer, { kind: "marker" }>;
  frame: PlotLayerFrame;
}) {
  const scaleY = scaleYOf(frame, layer);
  const x = frame.scaleX(layer.at.x);
  const y = scaleY(layer.at.y) + (layer.offsetPx ?? 0);
  const r = BASE_MARKER_RADIUS * (layer.scale ?? 1);
  const color = toneColor(layer);
  const shape = layer.shape ?? "dot";
  const common = {
    "data-plot-layer": layer.id,
    "data-plot-layer-kind": "marker",
    opacity: toneOpacity(layer),
  } as const;

  const mark =
    shape === "none" ? null : shape === "vessel" ? (
      // The shared vessel mark, so the craft reads the same here as on the map: shape and fill say how its position is known.
      <g {...common}>
        <VesselMarkSvg
          state={layer.markState ?? "current"}
          x={x}
          y={y}
          r={r * VESSEL_MARK_SCALE}
          keyline
        />
      </g>
    ) : shape === "dot" ? (
      <circle
        {...common}
        cx={x}
        cy={y}
        r={r}
        fill={color}
        stroke="var(--color-surface-raised)"
        strokeWidth={1.5}
      />
    ) : shape === "ring" ? (
      <circle
        {...common}
        cx={x}
        cy={y}
        r={r}
        fill="none"
        stroke={color}
        strokeWidth={1.5}
      />
    ) : shape === "cross" ? (
      <path
        {...common}
        d={`M${x - r},${y} L${x + r},${y} M${x},${y - r} L${x},${y + r}`}
        stroke={color}
        strokeWidth={1.5}
        strokeLinecap="round"
      />
    ) : shape === "chevron-up" || shape === "chevron-down" ? (
      // An open chevron: a filled arrowhead would read as a direction of travel.
      <polyline
        {...common}
        points={
          shape === "chevron-up"
            ? `${x - r},${y + r * 0.5} ${x},${y - r * 0.5} ${x + r},${y + r * 0.5}`
            : `${x - r},${y - r * 0.5} ${x},${y + r * 0.5} ${x + r},${y - r * 0.5}`
        }
        fill="none"
        stroke={color}
        strokeWidth={1.25}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    ) : null;

  // A bare label is held wholly inside the plot, so one placed at an edge is not cut off by it.
  const halfLabel = ((layer.label?.length ?? 0) * LABEL_CHAR_PX) / 2 + 3;
  const labelX =
    shape === "none"
      ? Math.min(
          Math.max(x, frame.plotX0 + halfLabel),
          frame.plotX1 - halfLabel,
        )
      : x + r + 3;
  const labelY =
    shape === "none"
      ? Math.min(
          Math.max(y + 3, frame.plotY0 + CAPTION_LABEL_SIZE + 3),
          frame.plotY1 - 4,
        )
      : y + 3;

  return (
    <>
      {mark}
      {frame.labels && layer.label && (
        <text
          x={labelX}
          y={labelY}
          textAnchor={shape === "none" ? "middle" : undefined}
          fontSize={CAPTION_LABEL_SIZE}
          fill={toneText(layer)}
          fillOpacity={toneOpacity(layer)}
          stroke="var(--color-surface-raised)"
          {...TEXT_HALO}
        >
          {layer.label}
        </text>
      )}
    </>
  );
}

/** Captions sharing an anchor stack as a list rather than overprinting. */
/** A corner readout's words broken into lines of at most `maxChars`, at spaces only. */
function wrapCaption(text: string, maxChars: number): string[] {
  const lines: string[] = [];
  for (const word of text.split(" ")) {
    const last = lines[lines.length - 1];
    if (last === undefined || last.length + 1 + word.length > maxChars) {
      lines.push(word);
    } else {
      lines[lines.length - 1] = `${last} ${word}`;
    }
  }
  return lines;
}

/** The lines a corner readout's words take on this plot, which is one wherever they fit across it. */
function captionWords(
  text: string,
  frame: PlotLayerFrame,
  edges: EdgeStrips,
): string[] {
  const room =
    frame.plotX1 -
    frame.plotX0 -
    CAPTION_PAD -
    (edges.left + edges.right) * EDGE_STRIP_PX -
    CAPTION_BACK_PAD;
  return wrapCaption(text, Math.floor(room / CAPTION_CHAR_PX));
}

/** A corner readout's heading, on one line unless that would take most of the plot's width. */
function headingWords(heading: string, frame: PlotLayerFrame): string[] {
  const room = (frame.plotX1 - frame.plotX0) * HEADING_WIDTH_SHARE;
  return heading.length * LABEL_CHAR_PX <= room
    ? [heading]
    : wrapCaption(heading, Math.floor(room / LABEL_CHAR_PX));
}

/** How many strips of rotated text run up each edge of a plot, which a corner readout must step inboard of. */
interface EdgeStrips {
  left: number;
  right: number;
}

type CaptionPlotLayer = Extract<PlotLayer, { kind: "caption" }>;

/** Where a corner readout's words and their backing sit, given the height of the readouts already stacked in its corner. */
function cornerCaption(
  layer: CaptionPlotLayer,
  frame: PlotLayerFrame,
  taken: number,
  edges: EdgeStrips,
) {
  const top = layer.anchor.startsWith("top");
  const right = layer.anchor.endsWith("right");
  const inset = (strips: number) => CAPTION_PAD + strips * EDGE_STRIP_PX;
  const x = right
    ? frame.plotX1 - inset(edges.right)
    : frame.plotX0 + inset(edges.left);
  const words = captionWords(layer.text, frame, edges);
  const heading = layer.caption ? headingWords(layer.caption, frame) : [];
  const lines = words.length + heading.length;
  /* A bottom corner stacks upward, so the last of the words sits on the corner's baseline. */
  const baseY = top
    ? frame.plotY0 + CAPTION_PAD + CAPTION_SIZE + taken
    : frame.plotY1 - CAPTION_PAD - taken - (words.length - 1) * CAPTION_LINE;
  const width =
    Math.max(
      Math.max(...words.map((w) => w.length)) * CAPTION_CHAR_PX,
      Math.max(0, ...heading.map((w) => w.length)) * LABEL_CHAR_PX,
    ) +
    2 * CAPTION_BACK_PAD;
  const height = lines * CAPTION_LINE + 1;
  const left = right ? x - width + CAPTION_BACK_PAD : x - CAPTION_BACK_PAD;
  const upper =
    (top ? baseY : baseY - heading.length * CAPTION_LINE) - CAPTION_SIZE - 1;
  const backing = { x: left, y: upper, width, height };
  return { top, right, x, heading, words, lines, baseY, backing };
}

/** Each caption's place in the stack at its anchor, in draw order, and the backing of those in a corner. */
function stackCaptions(
  ordered: readonly PlotLayer[],
  frame: PlotLayerFrame,
  edges: EdgeStrips,
) {
  const stacks = new Map<string, { row: number; taken: number }>();
  const slots = new Map<PlotLayer, { row: number; taken: number }>();
  const backings: PlacedLabel[] = [];
  for (const layer of ordered) {
    if (layer.kind !== "caption") continue;
    const slot = stacks.get(layer.anchor) ?? { row: 0, taken: 0 };
    const { lines, backing } = cornerCaption(layer, frame, slot.taken, edges);
    slots.set(layer, slot);
    stacks.set(layer.anchor, {
      row: slot.row + 1,
      taken: slot.taken + lines * CAPTION_LINE + 2,
    });
    if (layer.anchor.endsWith("-edge")) continue;
    backings.push({
      x0: backing.x,
      x1: backing.x + backing.width,
      y0: backing.y,
      y1: backing.y + backing.height,
    });
  }
  return { slots, backings };
}

/** A readout's words as the lines they were broken into, each starting at `x`. */
function captionLines(lines: readonly string[], x: number, right: boolean) {
  if (lines.length === 1) return lines[0];
  return lines.map((line, i) => (
    <tspan
      // biome-ignore lint/suspicious/noArrayIndexKey: the lines of one sentence, which never reorder
      key={i}
      x={x}
      dy={i === 0 ? 0 : CAPTION_LINE}
    >
      {/* The space between two lines goes on the side away from the edge, where it moves no words */}
      {right && i > 0 ? ` ${line}` : line}
      {!right && i < lines.length - 1 ? " " : ""}
    </tspan>
  ));
}

function CaptionLayer({
  layer,
  frame,
  row,
  taken,
  edges,
}: {
  layer: CaptionPlotLayer;
  frame: PlotLayerFrame;
  row: number;
  /** Height in px of the readouts already stacked in this corner. */
  taken: number;
  edges: EdgeStrips;
}) {
  if (layer.anchor === "left-edge" || layer.anchor === "right-edge") {
    const x =
      layer.anchor === "left-edge"
        ? frame.plotX0 + CAPTION_PAD + row * CAPTION_LINE
        : frame.plotX1 - CAPTION_PAD - row * CAPTION_LINE;
    const y = frame.plotY1 - 34;
    return (
      <text
        data-plot-layer={layer.id}
        data-plot-layer-kind="caption"
        x={x}
        y={y}
        transform={`rotate(-90 ${x} ${y})`}
        fontSize={CAPTION_LABEL_SIZE}
        letterSpacing="0.14em"
        fill={toneText(layer)}
        fillOpacity={toneOpacity(layer)}
        stroke="var(--color-surface-raised)"
        {...TEXT_HALO}
      >
        {layer.text}
      </text>
    );
  }
  const { top, right, x, heading, words, baseY, backing } = cornerCaption(
    layer,
    frame,
    taken,
    edges,
  );
  const headingY = top ? baseY : baseY - heading.length * CAPTION_LINE;
  return (
    <g
      data-plot-layer={layer.id}
      data-plot-layer-kind="caption"
      textAnchor={right ? "end" : "start"}
    >
      {/* So a ring or an edge passing a corner does not run between the letters. */}
      <rect
        {...backing}
        rx={3}
        fill="var(--color-surface-raised)"
        fillOpacity={0.8}
      />
      {layer.caption && (
        <text
          x={x}
          y={headingY}
          fontSize={CAPTION_LABEL_SIZE}
          letterSpacing="0.05em"
          fill="var(--color-text-faint)"
          stroke="var(--color-surface-raised)"
          {...TEXT_HALO}
        >
          {captionLines(heading, x, right)}
        </text>
      )}
      <text
        x={x}
        y={top ? baseY + heading.length * CAPTION_LINE : baseY}
        fontSize={CAPTION_SIZE}
        fontWeight={700}
        fill={toneText(layer)}
        fillOpacity={toneOpacity(layer)}
        stroke="var(--color-surface-raised)"
        {...TEXT_HALO}
      >
        {captionLines(words, x, right)}
      </text>
    </g>
  );
}

const KIND_ORDER: Record<PlotLayer["kind"], number> = {
  relief: -1,
  field: 0,
  region: 1,
  // Over the ground it covers, under every mark.
  water: 1.5,
  series: 2,
  rule: 3,
  annotation: 4,
  marker: 5,
  caption: 6,
};

/** `background` sits under the gridlines, `foreground` over them with the series, and `caption` outside the clip. */
export type PlotLayerPass = "background" | "foreground" | "caption";

const KIND_PASS: Record<PlotLayer["kind"], PlotLayerPass> = {
  relief: "background",
  water: "background",
  field: "background",
  region: "background",
  series: "foreground",
  rule: "foreground",
  annotation: "foreground",
  marker: "foreground",
  caption: "caption",
};

export function PlotLayers({
  layers,
  frame,
  pass,
}: {
  layers: readonly PlotLayer[];
  frame: PlotLayerFrame;
  pass: PlotLayerPass;
}) {
  const drawOrder = layers
    .map((layer, index) => ({ layer, index }))
    .sort(
      (a, b) =>
        KIND_ORDER[a.layer.kind] - KIND_ORDER[b.layer.kind] ||
        (a.layer.z ?? 0) - (b.layer.z ?? 0) ||
        a.index - b.index,
    );
  const ordered = drawOrder.filter(
    ({ layer }) => KIND_PASS[layer.kind] === pass,
  );

  /* The regions named up an edge share its outermost strip, and each caption there takes one of its own inboard of it. */
  const regionStrip = (edge: "left" | "right") =>
    layers.some((l) => wordedEdge(l, frame) === edge) ? 1 : 0;
  const strips = (edge: "left" | "right") =>
    regionStrip(edge) +
    layers.filter((l) => l.kind === "caption" && l.anchor === `${edge}-edge`)
      .length;
  const edges = { left: strips("left"), right: strips("right") };
  const edgeStrip = (anchor: string) =>
    anchor === "left-edge"
      ? regionStrip("left")
      : anchor === "right-edge"
        ? regionStrip("right")
        : 0;
  const captions = stackCaptions(
    drawOrder.map(({ layer }) => layer),
    frame,
    edges,
  );
  // The corner readouts are drawn in a later pass over the same plot, so a label placed now has to leave their room.
  const placedLabels: PlacedLabel[] = [...captions.backings];
  const runs = lineRuns(layers, frame);

  return (
    <>
      {ordered.map(({ layer, index }) => {
        const key = `${layer.id}-${index}`;
        switch (layer.kind) {
          case "relief":
            return <ReliefLayer key={key} layer={layer} frame={frame} />;
          case "water":
            return <WaterLayer key={key} layer={layer} frame={frame} />;
          case "field":
            return <FieldLayer key={key} layer={layer} frame={frame} />;
          case "region":
            return <RegionLayer key={key} layer={layer} frame={frame} />;
          case "series":
            return <SeriesLayer key={key} layer={layer} frame={frame} />;
          case "rule":
            return <RuleLayer key={key} layer={layer} frame={frame} />;
          case "annotation":
            return (
              <AnnotationLayer
                key={key}
                layer={layer}
                frame={frame}
                placed={placedLabels}
                edges={edges}
                lines={runs}
              />
            );
          case "marker":
            return <MarkerLayer key={key} layer={layer} frame={frame} />;
          case "caption": {
            const { row, taken } = captions.slots.get(layer) ?? {
              row: 0,
              taken: 0,
            };
            return (
              <CaptionLayer
                key={key}
                layer={layer}
                frame={frame}
                row={row + edgeStrip(layer.anchor)}
                taken={taken}
                edges={edges}
              />
            );
          }
          default:
            return null;
        }
      })}
    </>
  );
}

/** Accessible-name clauses in draw order; a layer with nothing to say adds nothing. */
export function plotLayerDescriptions(layers: readonly PlotLayer[]): string[] {
  return layers
    .map((l) => l.description)
    .filter((d): d is string => typeof d === "string" && d.length > 0);
}
