import { useContributions } from "@ksp-gonogo/core";
import type { PlotLayer } from "@ksp-gonogo/sitrep-sdk";
import {
  Grid,
  HeldFigure,
  heldWord,
  SectionTitle,
  useElementSize,
} from "@ksp-gonogo/ui-kit";
import { type CSSProperties, memo, type ReactNode, useMemo } from "react";
import { GraphView } from "../Graph";
import { sameContent } from "../shared/sameContent";
import { type MergedPlot, mergePlots } from "./mergePlots";

/**
 * The `plots` arranger: it decides how many plots sit across, the gutters,
 * each heading, and whether the plots region exists at all, and nothing a plot
 * said about itself. A plot arrives having decided it is relevant by returning
 * entries from `compute`. Zero drawable plots renders nothing, not an empty
 * frame.
 */

/**
 * The smallest a plot is drawn: narrower, its corner readouts crowd the marks, so the board takes the height to keep its plots this large and its host scrolls past it, unless the host's visible height is shorter still.
 */
export const MIN_PLOT_PX = 120;

/** The height of a plot's heading row with the held mark on the title, which the row keeps without one so a mark arriving moves nothing below it. */
const HEADING_ROW_PX = 17;

/** The narrowest square whose heading holds a reserved plot's whole title: below it the heading row is given to the plot, and the title stays in the plot's accessible name and tooltip. */
const TITLED_PLOT_PX = 128;

/** The gap between plots and under a heading as a px figure, for working out an arrangement. */
const GAP_ALLOWANCE_PX = 8;

/** How close two arrangements' squares must be for the one with more columns to be preferred. */
const NEAR_TIE = 0.95;

/** The smallest square a board fitted to a height draws: below it the board asks for the height to draw this and its host scrolls. */
const FITTED_FLOOR_PX = 40;

/**
 * The size a board at most `width` px wide takes to draw `count` squares as
 * large as a room `room` px tall allows: it tries each column count that saves
 * a row, keeps the one whose squares come out largest (or nearly so, with more
 * columns), and gives the heading band to squares too small for a title unless
 * `keepHeadings`. It takes no more than those squares need either way, so a
 * tall, narrow room leaves no gaps between them and a wide one leaves its spare
 * width to the board's host.
 */
export function fittedBoardSize(
  count: number,
  width: number,
  room: number,
  keepHeadings = false,
): { width: number; height: number } {
  const g = GAP_ALLOWANCE_PX;
  const band = HEADING_ROW_PX + g;
  let best = { side: 0, cols: 1, rows: 1, titled: true };
  let lastRows = Number.POSITIVE_INFINITY;
  for (let cols = 1; cols <= count; cols++) {
    const rows = Math.ceil(count / cols);
    if (rows >= lastRows) continue;
    lastRows = rows;
    const across = (width - (cols - 1) * g) / cols;
    const down = (room - (rows - 1) * g) / rows;
    const withBand = Math.min(across, down - band);
    const titled = keepHeadings || withBand >= TITLED_PLOT_PX;
    const side = titled ? withBand : Math.min(across, down);
    // Within a few percent, the arrangement with more columns wins: it fills the width and leaves the host more height under it.
    if (side >= best.side * NEAR_TIE) best = { side, cols, rows, titled };
  }
  const side = Math.max(FITTED_FLOOR_PX, best.side);
  const rowHeight = best.titled ? side + band : side;
  return {
    width: Math.ceil(Math.min(width, best.cols * side + (best.cols - 1) * g)),
    height: Math.floor(best.rows * rowHeight + (best.rows - 1) * g),
  };
}

/**
 * The width a single row of `count` plots takes as tall as the nearest size container, for a host that sets the board beside its other content. The row allows no heading band, so a row too short for headings draws its plots the full height.
 */
export function plotRowWidth(count: number): string {
  return `calc(${count} * 100cqh + ${count - 1} * var(--gap-related))`;
}

/** The plots a board draws: the host's reserved slots, then any contributed beyond them. */
export function usePlotSlots(reserve: readonly PlotSlot[] = []) {
  const contributed = useContributions("plots");
  // Grouped by subject, so two contributions describing one plot draw as one.
  const plots = useMemo(() => mergePlots(contributed), [contributed]);
  return slotsOf(plots, reserve);
}

/** A place the board keeps for a plot whether or not it has anything to draw: its frame stays, and `note` is what the frame says until the plot arrives. */
export interface PlotSlot {
  /** The subject of the plot that fills the slot. */
  subject: string;
  /** The heading above the slot while its plot is absent. */
  title: string;
  /** What the empty frame says. */
  note: string;
}

export interface PlotBoardProps {
  /** Rendered above the plots when there is at least one. Omit when the host already wrote a heading. */
  title?: string;
  /** The smallest a plot is drawn, for a host whose plots carry corner readouts that crowd one another below it. Defaults to `MIN_PLOT_PX`. */
  minPlotPx?: number;
  /** The height in px the board fits its plots into, as large as that room allows and no larger than they need, for a host that sets the plots under other content in a window that should show them whole. Without it the board grows into the height of its size container. */
  fitHeight?: number;
  /** Plots the host expects through its whole life, in the order they sit: each keeps its place, drawn as an empty frame while its plot is absent, so a plot arriving or leaving moves nothing. Plots contributed beyond them follow. */
  reserve?: readonly PlotSlot[];
  /** Marks the host adds to a contributed plot, by its subject, for a figure only the host holds. */
  added?: Readonly<Record<string, readonly PlotLayer[]>>;
}

interface Slot {
  key: string;
  plot?: MergedPlot;
  empty?: PlotSlot;
}

function slotsOf(
  plots: readonly MergedPlot[],
  reserve: readonly PlotSlot[],
): Slot[] {
  const reserved = new Set(reserve.map((r) => r.subject));
  return [
    ...reserve.map((r) => ({
      key: r.subject,
      plot: plots.find((p) => p.subject === r.subject),
      empty: r,
    })),
    ...plots
      .filter((p) => !reserved.has(p.subject))
      .map((p) => ({ key: p.key, plot: p })),
  ];
}

export function PlotBoard({
  title,
  minPlotPx = MIN_PLOT_PX,
  fitHeight,
  reserve = [],
  added,
}: Readonly<PlotBoardProps>) {
  const slots = usePlotSlots(reserve).map((slot) => {
    const extra = slot.plot && added?.[slot.plot.subject];
    return slot.plot && extra
      ? {
          ...slot,
          plot: { ...slot.plot, layers: [...slot.plot.layers, ...extra] },
        }
      : slot;
  });
  if (slots.length === 0) return null;
  return (
    <PlotGrid
      slots={slots}
      title={title}
      minPlotPx={minPlotPx}
      fitHeight={fitHeight}
    />
  );
}

/** The plots a host draws from its own data, laid out as a board lays out its own, for a host whose plots are not contributed. */
export function DrawnPlots({
  plots,
  ...rest
}: Readonly<
  Pick<PlotBoardProps, "title" | "minPlotPx" | "fitHeight"> & {
    plots: readonly MergedPlot[];
  }
>) {
  if (plots.length === 0) return null;
  return (
    <PlotGrid
      slots={plots.map((p) => ({ key: p.key, plot: p }))}
      minPlotPx={rest.minPlotPx ?? MIN_PLOT_PX}
      title={rest.title}
      fitHeight={rest.fitHeight}
    />
  );
}

function PlotGrid({
  slots,
  title,
  minPlotPx,
  fitHeight,
}: Readonly<{
  slots: readonly Slot[];
  title?: string;
  minPlotPx: number;
  fitHeight?: number;
}>) {
  const { ref, size } = useElementSize({ w: 0, h: 0 });
  // A held mark has to be seen, so while any plot carries one every heading row stays and the squares stay level.
  const keepHeadings = slots.some((slot) => slot.plot?.held !== undefined);
  const fitted =
    fitHeight !== undefined && size.w > 0
      ? fittedBoardSize(slots.length, size.w, fitHeight, keepHeadings)
      : undefined;

  return (
    <div
      ref={ref}
      style={
        {
          display: "flex",
          flexDirection: "column",
          gap: "var(--gap-related)",
          flex: "1 1 auto",
          minHeight: 0,
          ...(fitted === undefined
            ? {}
            : { "--grid-squares-height": `${fitted.height}px` }),
        } as CSSProperties
      }
    >
      {title && <SectionTitle>{title}</SectionTitle>}
      {/* Every plot the same square, in as many columns as draws them largest in the room the host gives the board. */}
      <Grid
        squares
        squareHeadingPx={HEADING_ROW_PX}
        squareHeadingMinPx={keepHeadings ? undefined : TITLED_PLOT_PX}
        minColWidth={`${minPlotPx}px`}
        gap="related"
        // The squares packed together at the start of the row, so a board with width to spare leaves no gutter between its columns; on the grid rather than the measured root, which must keep the full width the board was given.
        style={fitted === undefined ? undefined : { maxWidth: fitted.width }}
        data-plot-board=""
      >
        {slots.map((slot) =>
          slot.plot ? (
            <Plot key={slot.key} plot={slot.plot} />
          ) : slot.empty ? (
            <EmptyPlot key={slot.key} slot={slot.empty} />
          ) : null,
        )}
      </Grid>
    </div>
  );
}

/**
 * One cell of the board: the largest square the cell holds, centred, under a
 * heading row every plot keeps while the board gives it one.
 */
function PlotCell({
  heading,
  children,
}: {
  heading: ReactNode;
  children: ReactNode;
}) {
  return (
    <div
      data-plot-cell=""
      style={{
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
      }}
    >
      <div
        style={{
          width: "min(100cqw, 100cqh - var(--grid-square-heading))",
          display: "flex",
          flexDirection: "column",
          gap: "var(--gap-related)",
        }}
      >
        <div
          data-plot-heading=""
          data-grid-square-heading=""
          style={{ minWidth: 0, height: HEADING_ROW_PX }}
        >
          {heading}
        </div>
        <div
          data-plot-square=""
          style={{
            display: "flex",
            flexDirection: "column",
            width: "100%",
            aspectRatio: "1 / 1",
            minHeight: 0,
          }}
        >
          {children}
        </div>
      </div>
    </div>
  );
}

const ONE_LINE = {
  minWidth: 0,
  overflow: "hidden",
  textOverflow: "ellipsis",
  whiteSpace: "nowrap",
} as const;

/**
 * One contributed plot, in the same square as every other, its title carrying
 * the held mark while any contribution to it is held. A contribution builds its
 * layers again on every sample, so a plot is compared by what it draws.
 */
const Plot = memo(function Plot({ plot }: { plot: MergedPlot }) {
  return (
    <PlotCell
      heading={
        // One line whatever the plot's width, so a held mark arriving never pushes the plot down mid-flight. The full title is in the tooltip and the chart's own name.
        <SectionTitle style={ONE_LINE} data-tooltip={plot.title}>
          {plot.held === undefined ? (
            plot.title
          ) : (
            <HeldFigure caption={heldWord(plot.held)}>{plot.title}</HeldFigure>
          )}
        </SectionTitle>
      }
    >
      <GraphView
        chrome="bare"
        aria-label={plot.title}
        layers={plot.layers}
        config={{
          series: [],
          windowSec: 0,
          xDomain: plot.frame.xDomain,
          xUnit: plot.frame.xUnit,
          hideXAxis: plot.frame.hideXAxis,
          spatial: plot.frame.kind === "spatial",
          gridScale: plot.frame.gridScale,
          yDomainPrimary: plot.frame.yDomain,
          yUnit: plot.frame.yUnit,
          yDomainSecondary: plot.frame.ySecondaryDomain,
          yScalePrimary: plot.frame.yScale === "log" ? "log" : "linear",
        }}
      />
    </PlotCell>
  );
}, sameContent);

/** A reserved slot with no plot: the same heading and square as a plot, its frame drawn empty with the note across it. */
const EmptyPlot = memo(function EmptyPlot({ slot }: { slot: PlotSlot }) {
  return (
    <PlotCell
      heading={
        <SectionTitle style={ONE_LINE} data-tooltip={slot.title}>
          {slot.title}
        </SectionTitle>
      }
    >
      <GraphView
        chrome="bare"
        aria-label={`${slot.title}: ${slot.note}`}
        // The note is a caption, so the frame has a layer and the chart draws it rather than its own "configure series" notice, whose placement would move with the plot's size.
        layers={[
          {
            kind: "caption",
            id: "awaiting",
            anchor: "top-left",
            text: slot.note,
            tone: "neutral",
          },
        ]}
        config={{
          series: [],
          windowSec: 0,
          xDomain: [-1, 1],
          spatial: true,
          yDomainPrimary: [-1, 1],
        }}
      />
    </PlotCell>
  );
}, sameContent);
