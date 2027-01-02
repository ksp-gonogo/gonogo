import {
  Children,
  type ComponentPropsWithoutRef,
  type HTMLAttributes,
  type ReactNode,
  useLayoutEffect,
  useRef,
} from "react";
import styled, { css } from "styled-components";
import {
  squareAreaRules,
  squareGridRules,
  squareHeadingRules,
} from "./gridSquares";
import { NARROW_PANEL_QUERY } from "./narrowPanel";
import { ScrollArea } from "./Panel";
import { GAP_VAR, type GapToken } from "./scales";

/**
 * Vertical alignment of the cells in a {@link Grid} row.
 * Useful for lining up cards or readouts of different heights in one row.
 *
 * @category Layout
 */
export type GridAlign = "center" | "start" | "baseline" | "stretch";

/**
 * Props for {@link Grid}. Any other `div` attribute passes through.
 * Useful for laying out cards or readouts that reflow with the width of the
 * panel. Used by {@link Grid}.
 *
 * @category Layout
 */
export interface GridProps extends HTMLAttributes<HTMLDivElement> {
  /**
   * `align-items` shorthand. Defaults to `center`; `baseline` is what a
   * label/value grid wants, so a caption and a larger value share a baseline;
   * `stretch` makes every cell in a row as tall as the tallest.
   */
  align?: GridAlign;
  /**
   * `justify-items` shorthand. Defaults to `stretch`, where every cell fills its
   * column's width; `start` keeps each cell at its own width at the column's
   * start, so buttons of different words stay their own size and line up on
   * their left edges.
   */
  justify?: "stretch" | "start";
  /**
   * Fixed column template (e.g. `"120px 1fr 60px"`). Takes precedence over
   * `minColWidth` when both are set. `"auto 1fr"` is the label and value
   * template, which goes to one column where the two do not fit side by side.
   *
   * With that template, an element in a cell marked `data-grid-whole` stays on
   * one line beside its label, and wraps once the grid is one column. Marking
   * the grid itself `data-grid-clipped` keeps its cells clear of the panel's
   * gutter, for a panel whose body cuts what runs into it.
   */
  cols?: string;
  /**
   * Responsive columns: as many equal columns of at least this width as fit
   * (`repeat(auto-fill, minmax(min(minColWidth, 100%), 1fr))`). A container
   * narrower than `minColWidth` gets one column of its own width rather than
   * overflowing. Ignored when `cols` is set.
   */
  minColWidth?: string;
  /**
   * Auto-fit rather than auto-fill the `minColWidth` columns: a row with fewer
   * cells than columns stretches them across the row instead of leaving empty
   * tracks beside them. Only meaningful with `minColWidth`.
   */
  fit?: boolean;
  /** Gap between cells, one of the {@link GapToken} names. Defaults to `related-dense`. */
  gap?: GapToken;
  /**
   * Row gap, when it differs from the column gap: a label/value grid usually
   * wants its rows tighter than its columns.
   */
  rowGap?: GapToken;
  /**
   * Lay the cells out to hold equal squares in the height the grid is given,
   * rather than in rows of their own height. The grid takes its height from
   * its container as a flex or grid item with room to grow, and picks as many
   * columns as draws the squares largest: a tall grid stacks its cells, a wide
   * one sets them in a row. `minColWidth` (default `120px`) is the narrowest
   * column while the grid has the height to draw squares that wide, and the
   * smallest square it shrinks to before asking for more height and letting
   * its container scroll. Inside a size container (`container-type: size`,
   * such as the content of a scroller) it grows to that container's height and
   * no further, and no square is taller than it; a container that sizes the
   * grid itself sets `--grid-squares-height` on an ancestor to replace the
   * height it asks for. Each cell is a size container, so a child draws its
   * square with `min(100cqw, 100cqh)`, less any heading band. `cols` and `fit`
   * are ignored.
   */
  squares?: boolean;
  /**
   * With `squares`, the height in px of a band above each square, such as a
   * heading, which the column choice allows for. Defaults to `0`.
   */
  squareHeadingPx?: number;
  /**
   * With `squareHeadingPx`, the smallest square, in px, that keeps its
   * heading band. In a cell too small for a square this wide under the band,
   * the band goes to the square: any element in the cell marked
   * `data-grid-square-heading` is not drawn, and `--grid-square-heading`,
   * which a cell's content reads for the room its heading takes, is `0px`.
   * Without it the band is always kept.
   */
  squareHeadingMinPx?: number;
  /**
   * With `squares`, the place of one child, counted from `0`, whose cell is
   * two squares side by side wherever there are two columns or more. In a
   * single column its row is about half as tall as a square's. Its content
   * draws the full cell with `min(100cqw, 2 * 100cqh)` at twice as wide as
   * tall, less any heading band. A later child fills a place left empty
   * beside it. Useful for one picture that is wider than the others, such as
   * a landscape.
   */
  doubleSquareIndex?: number;
  /**
   * With `squares`, the cells fill the grid instead of staying square, and a
   * row shrinks to this height (a px figure) before the grid asks for more
   * height. The column count still follows the shape of the grid, and the
   * grid takes the room its flex container leaves rather than a size
   * container's height. Once the rows no longer fit at this height the grid
   * scrolls inside its own {@link ScrollArea}, which draws the edge glow, and
   * it never shrinks below one row of that height. Without `minRowHeight` the
   * grid has no scroller of its own. Useful for cells that hold a line or two
   * of text, such as a station's name and state, rather than a drawing.
   */
  minRowHeight?: string;
  /** The cells, filled in reading order. */
  children?: ReactNode;
}

const ALIGN_ITEMS: Record<GridAlign, string> = {
  center: "center",
  start: "start",
  baseline: "baseline",
  stretch: "stretch",
};

/**
 * A CSS grid, either with a fixed column template (`cols`) or with as many
 * equal columns of at least `minColWidth` as fit. With neither it is a single
 * column. With `squares` it fills the height it is given with equal square
 * cells instead. Useful for laying out cards or readouts that should reflow
 * with the width of the panel, or drawings that should share a scale and fill
 * the tile. Used by the comm signal and docking HUD widgets, by a landing
 * widget's plots, and by the GO/NO-GO board's stations.
 *
 * @category Layout
 */
export function Grid({
  cols,
  minColWidth,
  fit = false,
  gap = "related-dense",
  rowGap,
  align = "center",
  squares = false,
  squareHeadingPx = 0,
  squareHeadingMinPx,
  minRowHeight,
  children,
  ...rest
}: GridProps) {
  /* Read from the rest rather than the parameter list, which the published surface records. */
  const { justify = "stretch", doubleSquareIndex, ...attrs } = rest;
  if (squares) {
    const count = Children.toArray(children).length;
    const min = minColWidth ?? "120px";
    const double =
      doubleSquareIndex !== undefined && doubleSquareIndex < count
        ? doubleSquareIndex
        : undefined;
    const area = (
      <Grid__SquaresArea
        $count={count}
        $min={min}
        $headingPx={squareHeadingPx}
        $gap={GAP_VAR[gap]}
        $rowMin={minRowHeight}
        $double={double !== undefined}
      >
        <Grid__Squares
          $count={count}
          $min={min}
          $headingPx={squareHeadingPx}
          $gap={GAP_VAR[gap]}
          $rowMin={minRowHeight}
          $headingMin={squareHeadingMinPx}
          $double={double}
          data-grid-squares=""
        >
          {children}
        </Grid__Squares>
      </Grid__SquaresArea>
    );
    return (
      <Grid__SquaresWidth $rowMin={minRowHeight} {...attrs}>
        {minRowHeight === undefined ? (
          area
        ) : (
          <Grid__Scroll>{area}</Grid__Scroll>
        )}
      </Grid__SquaresWidth>
    );
  }
  const Root = cols === LABEL_VALUE_COLS ? LabelValueGrid : Grid__Root;
  return (
    <Root
      $cols={cols}
      $minColWidth={minColWidth}
      $fit={fit}
      $gap={gap}
      $rowGap={rowGap}
      $align={align}
      $justify={justify}
      {...attrs}
    >
      {children}
    </Root>
  );
}

/** The label and value template, which stacks where the two do not fit side by side. */
const LABEL_VALUE_COLS = "auto 1fr";

/** How far the two columns may run past the grid and still be read in the panel's gutter. */
const GUTTER_SPILL_PX = 8;

const labelValueStacks = css`
  min-width: 0;

  &[data-grid-stacked] {
    grid-template-columns: minmax(0, 1fr);
    /* Half the panel's right gutter, which a long label needs more than the margin does. */
    margin-right: calc(-0.5 * var(--gutter-panel));

    & > * {
      min-width: 0;
      overflow-wrap: break-word;
    }
  }

  /* Stacking is decided from the columns' content, so side by side they keep its full width in a narrow panel too. */
  &&&:not([data-grid-stacked]) > * {
    min-width: auto;
    overflow-x: visible;
  }

  /* Stacked in a narrow panel, a word too long for the tile is shortened rather than split. */
  ${NARROW_PANEL_QUERY} {
    &[data-grid-stacked] > * {
      overflow-wrap: normal;
    }
  }

  & [data-grid-whole] {
    white-space: nowrap;
  }

  &[data-grid-stacked] [data-grid-whole] {
    display: inline-block;
    white-space: normal;
  }

  /* A tile narrower than one figure breaks inside it. */
  @container (width < 5rem) {
    &[data-grid-stacked] [data-grid-whole] * {
      white-space: normal;
    }
  }

  /*
   * The border counts once towards the width the columns need and once against
   * the room they have, so half the gutter allowance takes all of it back.
   */
  &[data-grid-clipped] {
    border-right: ${GUTTER_SPILL_PX / 2}px solid transparent;
  }

  &&&[data-grid-clipped][data-grid-stacked] {
    border-right: 0;
    margin-right: 0;

    & > * {
      overflow-wrap: anywhere;
    }
  }
`;

/** The grids waiting to be measured, in the order they asked, each with the key of what is drawn in it. */
const awaitingMeasure = new Map<HTMLElement, string>();

/** The width each grid was last measured against, which a resize is compared with. */
const measuredRoom = new WeakMap<HTMLElement, number>();

/** What one measure of a grid found: the width its columns need, and the width it had for them. */
interface Fit {
  needed: number;
  room: number;
}

/**
 * What each grid measured since its last resize, by the key of what was drawn
 * in it. A live figure goes back and forth between a few lengths many times a
 * second, and each length is worth one measure.
 */
const knownFits = new WeakMap<HTMLElement, Map<string, Fit>>();

/** How many fits a grid remembers, so text that is never the same twice does not pile up. */
const KNOWN_FITS_MAX = 64;

function stacks({ needed, room }: Fit): boolean {
  return needed > room + GUTTER_SPILL_PX;
}

function rememberFit(grid: HTMLElement, key: string, fit: Fit): void {
  /* A font still loading changes the width of the same words. */
  if (document.fonts?.status === "loading") return;
  const known = knownFits.get(grid) ?? new Map<string, Fit>();
  if (known.size >= KNOWN_FITS_MAX) known.clear();
  known.set(key, fit);
  knownFits.set(grid, known);
}

/** Lays `grid` out for a fit it measured before. Writes only a change and reads nothing. */
function applyKnownFit(grid: HTMLElement, fit: Fit): void {
  awaitingMeasure.delete(grid);
  measuredRoom.set(grid, fit.room);
  grid.toggleAttribute("data-grid-stacked", stacks(fit));
}

function measureAwaiting(): void {
  /*
   * Reading a width after a style was written makes the browser lay the page
   * out again, so the grids are taken together: every write, then every read.
   * A pass that drew forty grids then costs two layouts and not eighty.
   *
   * Always read from the two column form, so the answer does not flip-flop.
   * The columns' own minimum is compared rather than the scroll width, which
   * also counts marks that hang past a figure by design.
   */
  const asked = [...awaitingMeasure].filter(([grid]) => grid.isConnected);
  awaitingMeasure.clear();
  const grids = asked.map(([grid]) => grid);
  const styles = grids.map((grid) => {
    grid.removeAttribute("data-grid-stacked");
    const style = grid.getAttribute("style");
    // As a flex item its basis would win over the width being asked for.
    grid.style.flex = "none";
    grid.style.width = "min-content";
    return style;
  });
  const needed = grids.map((grid) => grid.offsetWidth);
  grids.forEach((grid, index) => {
    const style = styles[index];
    if (style === null) grid.removeAttribute("style");
    else grid.setAttribute("style", style);
  });
  const room = grids.map((grid) => grid.clientWidth);
  asked.forEach(([grid, key], index) => {
    const fit = { needed: needed[index], room: room[index] };
    measuredRoom.set(grid, fit.room);
    rememberFit(grid, key, fit);
    if (stacks(fit)) grid.setAttribute("data-grid-stacked", "");
  });
}

/** A digit in the text of some markup, never one inside a tag. */
const TEXT_DIGIT = /\d(?=[^<>]*(?:<|$))/g;

/** An attribute whose words are shown on hover or read out, and take no room in the grid. */
const UNDRAWN_WORDS =
  / (?:data-tooltip|title|aria-label|aria-description)="[^"]*"/g;

/**
 * What decides the width a grid's columns need, as a key. Figures are set in a
 * font whose digits are all one width, so a figure that only changed digits
 * needs the width it had, and so does one whose tooltip alone changed.
 */
function widthKey(grid: HTMLElement): string {
  const drawn = grid.innerHTML.replace(UNDRAWN_WORDS, "");
  return `${grid.className}\n${drawn.replace(TEXT_DIGIT, "0")}`;
}

/** Measures `grid`, which draws what `key` names, with every other grid that asks before the page is next drawn. */
function measureSoon(grid: HTMLElement, key: string): void {
  if (awaitingMeasure.size === 0) queueMicrotask(measureAwaiting);
  awaitingMeasure.set(grid, key);
}

/**
 * A label and value grid that goes to one column when its widest label and
 * widest value cannot share a line. The width that takes depends on the words,
 * so it is measured rather than set as a breakpoint.
 */
function LabelValueGrid(props: ComponentPropsWithoutRef<typeof Grid__Root>) {
  const ref = useRef<HTMLDivElement>(null);
  const drawn = useRef<string | undefined>(undefined);
  useLayoutEffect(() => {
    const grid = ref.current;
    if (!grid) return;
    /* The width the columns need follows from what is drawn in them, so a pass that drew as wide a thing again has nothing to measure. */
    const now = widthKey(grid);
    if (now === drawn.current) return;
    drawn.current = now;
    const known = knownFits.get(grid)?.get(now);
    if (known) applyKnownFit(grid, known);
    else measureSoon(grid, now);
  });
  useLayoutEffect(() => {
    const grid = ref.current;
    if (!grid || typeof ResizeObserver === "undefined") return;
    let frame = 0;
    const resize = new ResizeObserver(() => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        /* An observer reports once when it starts, at the width already measured against. */
        if (grid.clientWidth === measuredRoom.get(grid)) return;
        knownFits.delete(grid);
        measureSoon(grid, widthKey(grid));
      });
    });
    resize.observe(grid);
    return () => {
      cancelAnimationFrame(frame);
      resize.disconnect();
    };
  }, []);
  return <Grid__Root ref={ref} {...props} />;
}

const Grid__Root = styled.div<{
  $cols?: string;
  $minColWidth?: string;
  $fit: boolean;
  $gap: GapToken;
  $rowGap?: GapToken;
  $align: GridAlign;
  $justify: "stretch" | "start";
}>`
  display: grid;
  align-items: ${({ $align }) => ALIGN_ITEMS[$align]};
  justify-items: ${({ $justify }) => $justify};
  gap: ${({ $gap, $rowGap }) =>
    $rowGap ? `${GAP_VAR[$rowGap]} ${GAP_VAR[$gap]}` : GAP_VAR[$gap]};
  grid-template-columns: ${({ $cols, $minColWidth, $fit }) => {
    if ($cols) return $cols;
    if ($minColWidth)
      return `repeat(${$fit ? "auto-fit" : "auto-fill"}, minmax(min(${$minColWidth}, 100%), 1fr))`;
    return "1fr";
  }};
  ${({ $cols }) => ($cols === LABEL_VALUE_COLS ? labelValueStacks : "")}
`;

const Grid__SquaresWidth = styled.div<{ $rowMin?: string }>`
  container: grid-squares-width / inline-size;
  flex: 1 1 auto;
  min-width: 0;
  display: flex;
  flex-direction: column;
  ${({ $rowMin }) =>
    $rowMin &&
    `
  flex-basis: 0;
  min-height: ${$rowMin};
`}
`;

/*
 * The area stays a flex child of the scroller's inner element, so it grows to
 * the room there is and overflows into a scroll only once its rows reach their
 * floor.
 */
const Grid__Scroll = styled(ScrollArea)`
  & > [data-scroll-area-inner] {
    display: flex;
    flex-direction: column;
  }
`;

const Grid__SquaresArea = styled.div<{
  $count: number;
  $min: string;
  $headingPx: number;
  $gap: string;
  $rowMin?: string;
  $double: boolean;
}>`
  container: grid-squares / size;
  flex: 1 1 auto;
  display: flex;
  flex-direction: column;
  ${({ $count, $min, $headingPx, $gap, $rowMin, $double }) =>
    squareAreaRules($count, $min, $headingPx, $gap, $rowMin, $double)}
`;

const Grid__Squares = styled.div<{
  $count: number;
  $min: string;
  $headingPx: number;
  $gap: string;
  $rowMin?: string;
  $headingMin?: number;
  $double?: number;
}>`
  --cols: 1;
  --rows: ${({ $count }) => $count};
  display: grid;
  flex: 1 1 0;
  min-height: 0;
  grid-template-columns: repeat(var(--cols), minmax(0, 1fr));
  grid-template-rows: repeat(var(--rows), minmax(0, 1fr));
  gap: ${({ $gap }) => $gap};
  ${({ $count, $min, $headingPx, $rowMin, $double }) =>
    squareGridRules($count, $min, $headingPx, $rowMin, $double)}
  /*
   * The counts change with the size, several times over within one layout, and
   * an inherited property that changes restyles everything under it. They stop
   * at the cells, so a change of size leaves what is drawn in them alone.
   */
  & > * {
    container-type: size;
    min-width: 0;
    min-height: 0;
    --cell: initial;
    --cols: initial;
    --rows: initial;
  }
  ${({ $headingPx, $headingMin, $double, $count, $min }) =>
    squareHeadingRules(
      $headingPx,
      $headingMin,
      $double === undefined
        ? undefined
        : { index: $double, count: $count, min: $min },
    )}
`;
