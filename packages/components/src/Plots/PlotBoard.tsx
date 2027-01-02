import { useContributions } from "@ksp-gonogo/core";
import {
  Grid,
  HeldFigure,
  heldWord,
  SectionTitle,
  useElementSize,
} from "@ksp-gonogo/ui-kit";
import {
  type CSSProperties,
  memo,
  type ReactNode,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { GraphView } from "../Graph";
import type { GraphViewConfig } from "../Graph/types";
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

/** The height of a plot's heading row with a title on one line and the held mark on it, which the row keeps without one so a mark arriving moves nothing below it. */
const HEADING_ROW_PX = 17;

/** The narrowest square whose heading holds a plot's whole title: below it the heading row is given to the plot, and the title stays in the plot's accessible name and tooltip. */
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
 * width to the board's host. On a `wide` board one of the plots is twice as
 * wide as tall: it takes two places in a row, or half a square's height in a
 * single column.
 */
export function fittedBoardSize(
  count: number,
  width: number,
  room: number,
  keepHeadings = false,
  wide = false,
): { width: number; height: number } {
  const g = GAP_ALLOWANCE_PX;
  const band = HEADING_ROW_PX + g;
  const places = wide ? count + 1 : count;
  let best = { side: 0, spare: 0, cols: 1, rows: 1, squares: 1, titled: true };
  let lastRows = Number.POSITIVE_INFINITY;
  for (let cols = 1; cols <= places; cols++) {
    const rows = cols === 1 ? count : Math.ceil(places / cols);
    // How many squares tall the plots stand, less their headings.
    const squares = wide && cols === 1 ? count - 0.5 : rows;
    if (rows >= lastRows) continue;
    lastRows = rows;
    const across = (width - (cols - 1) * g) / cols;
    // A wide plot spans the gap between its two columns as well, so its row is half a gap taller than a square.
    const spare = wide && cols > 1 ? (rows * g) / 2 : 0;
    const down = room - (rows - 1) * g - spare;
    const withBand = Math.min(across, (down - rows * band) / squares);
    const titled = keepHeadings || withBand >= TITLED_PLOT_PX;
    const side = titled ? withBand : Math.min(across, down / squares);
    // Within a few percent, the arrangement with more columns wins: it fills the width and leaves the host more height under it. In a single column a wide plot is only half as tall as the squares, so a wide board leaves one as soon as two columns draw the squares at their smallest.
    if (
      side >= best.side * NEAR_TIE ||
      (wide && best.cols === 1 && side >= MIN_PLOT_PX)
    )
      best = { side, spare, cols, rows, squares, titled };
  }
  const side = Math.max(FITTED_FLOOR_PX, best.side);
  const headings = best.titled ? best.rows * band : 0;
  return {
    width: Math.ceil(Math.min(width, best.cols * side + (best.cols - 1) * g)),
    height: Math.floor(
      best.squares * side + best.spare + headings + (best.rows - 1) * g,
    ),
  };
}

/**
 * The width a single row of `count` plots takes as tall as the nearest size container, for a host that sets the board beside its other content. The row allows no heading band, so a row too short for headings draws its plots the full height. On a `wide` board one of them is two squares wide.
 */
export function plotRowWidth(plots: number, wide = false): string {
  const count = wide ? plots + 1 : plots;
  return `calc(${count} * 100cqh + ${count - 1} * var(--gap-related))`;
}

/** Every contributed plot, in the order its authors placed it, with two contributions that describe one plot drawn as one. */
export function useContributedPlots(): readonly MergedPlot[] {
  const contributed = useContributions("plots");
  return useMemo(() => mergePlots(contributed), [contributed]);
}

export interface DrawnPlotsProps {
  /** In the order they stand. With none, nothing is drawn. */
  plots: readonly MergedPlot[];
  /** Rendered above the plots when there is at least one. Omit when the host already wrote a heading. */
  title?: string;
  /** The smallest a plot is drawn, for a host whose plots carry corner readouts that crowd one another below it. Defaults to `MIN_PLOT_PX`. */
  minPlotPx?: number;
  /** The height in px the board fits its plots into, as large as that room allows and no larger than they need, for a host that sets the plots under other content in a window that should show them whole. Without it the board grows into the height of its size container. */
  fitHeight?: number;
  /** The subject of the one plot drawn twice as wide as the others. It is always drawn twice as wide as tall, so a true-scale frame there has to be. */
  wide?: string;
}

/** The plots a host gives it, each the same square, in as many columns as draws them largest. */
export function DrawnPlots({
  plots,
  minPlotPx = MIN_PLOT_PX,
  ...rest
}: Readonly<DrawnPlotsProps>) {
  if (plots.length === 0) return null;
  return <PlotGrid plots={plots} minPlotPx={minPlotPx} {...rest} />;
}

function PlotGrid({
  plots,
  title,
  minPlotPx,
  fitHeight,
  wide,
}: Readonly<DrawnPlotsProps & { minPlotPx: number }>) {
  const { ref, size } = useElementSize({ w: 0, h: 0 });
  // A held mark has to be seen, so while any plot carries one every heading row stays and the squares stay level.
  const keepHeadings = plots.some((plot) => plot.held !== undefined);
  const wideAt = plots.findIndex((plot) => plot.subject === wide);
  const fitted =
    fitHeight !== undefined && size.w > 0
      ? fittedBoardSize(
          plots.length,
          size.w,
          fitHeight,
          keepHeadings,
          wideAt >= 0,
        )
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
        doubleSquareIndex={wideAt >= 0 ? wideAt : undefined}
        minColWidth={`${minPlotPx}px`}
        gap="related"
        // The squares packed together at the start of the row, so a board with width to spare leaves no gutter between its columns; on the grid rather than the measured root, which must keep the full width the board was given.
        style={fitted === undefined ? undefined : { maxWidth: fitted.width }}
        data-plot-board=""
      >
        {plots.map((plot, i) => (
          <Plot key={plot.key} plot={plot} wide={i === wideAt} />
        ))}
      </Grid>
    </div>
  );
}

/** How the chart is set up for a plot's own frame. */
export function plotConfig(frame: MergedPlot["frame"]): GraphViewConfig {
  return {
    series: [],
    windowSec: 0,
    xDomain: frame.xDomain,
    xUnit: frame.xUnit,
    hideXAxis: frame.hideXAxis,
    spatial: frame.kind === "spatial",
    gridScale: frame.gridScale,
    yDomainPrimary: frame.yDomain,
    yUnit: frame.yUnit,
    yDomainSecondary: frame.ySecondaryDomain,
    yScalePrimary: frame.yScale === "log" ? "log" : "linear",
  };
}

/**
 * One cell of the board: the largest square the cell holds, centred, or in the
 * wide place the largest frame twice as wide as tall, under a heading row every
 * plot keeps while the board gives it one. The shape is the place's and never
 * the frame's, which changes from one reading to the next.
 */
function PlotCell({
  subject,
  heading,
  wide = false,
  children,
}: {
  subject: string;
  heading: ReactNode;
  /** Whether the cell is the wide one, whose plot stands at the left under the plots above it. */
  wide?: boolean;
  children: ReactNode;
}) {
  const aspect = wide ? 2 : 1;
  const { ref, extra } = useExtraHeadingPx();
  const room = `100cqh - var(--grid-square-heading) - ${extra}px`;
  return (
    <div
      data-plot-cell=""
      data-plot-subject={subject}
      style={{
        display: "flex",
        // Against the top of its row, so the headings of a row stay level whatever shape its plots are.
        alignItems: "flex-start",
        justifyContent: wide ? "flex-start" : "center",
      }}
    >
      <div
        style={{
          width: wide
            ? `min(100cqw, ${aspect} * (${room}))`
            : `min(100cqw, ${room})`,
          display: "flex",
          flexDirection: "column",
          gap: "var(--gap-related)",
        }}
      >
        <div
          ref={ref}
          data-plot-heading=""
          data-grid-square-heading=""
          style={{ minWidth: 0, minHeight: HEADING_ROW_PX }}
        >
          {heading}
        </div>
        <div
          data-plot-square=""
          style={
            {
              display: "flex",
              flexDirection: "column",
              width: "100%",
              aspectRatio: `${aspect} / 1`,
              minHeight: 0,
              // Inherited, it would restyle every mark of the plot each time the cell is measured at another size.
              "--grid-square-heading": "initial",
            } as CSSProperties
          }
        >
          {children}
        </div>
      </div>
    </div>
  );
}

/** How much taller than one line a plot's heading stands, which its square gives up so the two stay inside the cell. */
function useExtraHeadingPx() {
  const ref = useRef<HTMLDivElement>(null);
  const [extra, setExtra] = useState(0);
  useEffect(() => {
    const heading = ref.current;
    if (!heading || typeof ResizeObserver === "undefined") return;
    // Not `useElementSize`, which ignores a height of nothing: a dropped heading has to give its lines back.
    const observer = new ResizeObserver(() =>
      setExtra(Math.max(0, heading.offsetHeight - HEADING_ROW_PX)),
    );
    observer.observe(heading);
    return () => observer.disconnect();
  }, []);
  return { ref, extra };
}

const WHOLE_TITLE = { minWidth: 0, textWrap: "balance" } as const;

/**
 * One contributed plot, in the same square as every other, its title carrying
 * the held mark while any contribution to it is held. A contribution builds its
 * layers again on every sample, so a plot is compared by what it draws.
 */
const Plot = memo(function Plot({
  plot,
  wide,
}: {
  plot: MergedPlot;
  wide?: boolean;
}) {
  return (
    <PlotCell
      subject={plot.subject}
      wide={wide}
      heading={
        // Whole at any width, wrapping where it must: a title can end in a figure, which an ellipsis would take.
        <SectionTitle style={WHOLE_TITLE} data-tooltip={plot.title}>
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
        config={plotConfig(plot.frame)}
      />
    </PlotCell>
  );
}, sameContent);
