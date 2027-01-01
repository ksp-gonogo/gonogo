/**
 * The gap between cells as a px figure, for the container queries, which
 * cannot read a custom property. It moves only the points at which the column
 * count changes.
 */
const GAP_ALLOWANCE_PX = 8;

/** The height of a double-width cell's row in a single column, where it is half as tall as it is wide, beside a square's: a half, and a little for the heading both carry. */
const DOUBLE_ROW_SHARE = 0.56;

/**
 * The column counts worth offering `count` cells: one, then each count that
 * saves a row over the one before it. Three cells sit in one, two or three
 * columns; four in one, two or four, since three columns of four still take
 * two rows and only narrow the squares. With a `double` cell, one of them
 * takes two places in a row, or about half a row in a single column.
 */
export function squareColumnChoices(
  count: number,
  double = false,
): { cols: number; rows: number }[] {
  const places = double ? count + 1 : count;
  const choices = [
    { cols: 1, rows: double ? count - 1 + DOUBLE_ROW_SHARE : count },
  ];
  for (let cols = 2; cols <= places; cols++) {
    const rows = Math.ceil(places / cols);
    if (rows < (choices.at(-1)?.rows ?? count)) choices.push({ cols, rows });
  }
  return choices;
}

/** How much taller a cell is than its square: the heading band and the gap under it, or nothing with no band. */
export function squareHeadingAllowance(headingPx: number): string {
  if (headingPx === 0) return "0px";
  return `(${headingPx}px + var(--gap-related))`;
}

const across = (cols: number, min: string) =>
  `calc(${cols} * ${min} + ${(cols - 1) * GAP_ALLOWANCE_PX}px)`;

const down = (rows: number, rowMin: string, headingPx: number) =>
  `calc(${rows} * (${rowMin} + ${headingPx + GAP_ALLOWANCE_PX}px) + ${(rows - 1) * GAP_ALLOWANCE_PX}px)`;

/*
 * The height the area asks for, from its width alone: at least what draws
 * every square at `min` (or the column's width, if narrower), at most what
 * draws them as wide as `min` columns allow, and in between the height of the
 * nearest size container, so a grid inside a scroller fills the view and grows
 * no further. No floor square is taller than that container, so each one can
 * be scrolled fully into view. Each width query picks the most columns of that
 * size that fit; `--grid-squares-height` on an ancestor replaces the result.
 *
 * Given `rowMin`, the cells fill the area rather than stay square, so it asks
 * for only the rows at that height and its flex parent grows it to the rest.
 */
export function squareAreaRules(
  count: number,
  min: string,
  headingPx: number,
  gap: string,
  rowMin?: string,
  double = false,
): string {
  const heading = squareHeadingAllowance(headingPx);
  const choices = squareColumnChoices(count, double);
  const widths = choices
    .slice(1)
    .map(
      ({ cols, rows }) => `
  @container grid-squares-width (width >= ${across(cols, min)}) {
    --cell: calc((100cqw - ${cols - 1} * ${gap}) / ${cols});
    --rows: ${rows};
  }`,
    )
    .join("");
  const rowsHeight = (cell: string) =>
    `calc(var(--rows) * (${cell} + ${heading}) + (var(--rows) - 1) * ${gap})`;
  if (rowMin !== undefined)
    return `
  --cell: 100cqw;
  --rows: ${choices[0].rows};
  ${widths}
  min-height: var(--grid-squares-height, ${rowsHeight(rowMin)});
`;
  return `
  --cell: 100cqw;
  --rows: ${choices[0].rows};
  ${widths}
  min-height: var(--grid-squares-height, clamp(${rowsHeight(`min(var(--cell), ${min}, 100cqh - ${heading})`)}, 100cqh, ${rowsHeight("var(--cell)")}));
`;
}

/*
 * Each column count takes over once the area is wide enough, for its height,
 * that its squares outgrow the previous count's: where the two match, less a
 * margin for the heading each row spends. A count also needs columns of `min`,
 * unless the area is too short for the previous count's rows at that size (so
 * the previous count cannot draw squares of `min` either, and the count with
 * more columns draws them larger). When the cells fill the area, the count is
 * instead held to rows of `rowMin` and the area is too short only for its own.
 */
export function squareGridRules(
  count: number,
  min: string,
  headingPx: number,
  rowMin?: string,
  doubleIndex?: number,
): string {
  const double = doubleIndex !== undefined;
  const choices = squareColumnChoices(count, double);
  const fills = rowMin !== undefined;
  const rules = choices
    .slice(1)
    .map(({ cols, rows }, i) => {
      const from = columnsFrom(
        cols,
        choices[i].rows,
        fills ? rows : choices[i].rows,
        min,
        headingPx,
        rowMin,
      );
      return `
  @container grid-squares ${from} {
    --cols: ${cols};
    --rows: ${rows};${
      double
        ? `
    grid-template-rows: repeat(${rows}, minmax(0, 1fr));
    & > :nth-child(${doubleIndex + 1}) {
      grid-column: span 2;
    }`
        : ""
    }
  }`;
    })
    .join("");
  if (!double) return rules;
  // On its own a double-width cell has the whole height: a lone share under one would leave the rest empty.
  const share = count === 1 ? 1 : DOUBLE_ROW_SHARE;
  const stacked = Array.from({ length: count }, (_, i) =>
    i === doubleIndex ? `minmax(0, ${share}fr)` : "minmax(0, 1fr)",
  ).join(" ");
  // A later cell fills the place a double-width one could not start in.
  return `
  grid-auto-flow: dense;
  grid-template-rows: ${stacked};
${rules}`;
}

/** The size of grid that `cols` columns are drawn at, where one count fewer takes `rowsBefore` rows and `shownRows` are to stay in sight. */
function columnsFrom(
  cols: number,
  rowsBefore: number,
  shownRows: number,
  min: string,
  headingPx: number,
  rowMin = min,
): string {
  const aspect = ((0.88 * cols) / rowsBefore).toFixed(2);
  return `(aspect-ratio >= ${aspect}) and ((width >= ${across(cols, min)}) or (height < ${down(shownRows, rowMin, headingPx)}))`;
}

/*
 * The rules a cell's content reads its heading band from. They sit on the
 * cell's children, since a container query styles only what is inside its
 * container, and the cell is the container.
 */
export function squareHeadingRules(
  headingPx: number,
  headingMinPx?: number,
  double?: { index: number; count: number; min: string },
): string {
  const kept = `
  & > * > * {
    --grid-square-heading: ${headingPx === 0 ? "0px" : `calc${squareHeadingAllowance(headingPx)}`};
  }`;
  if (headingPx === 0 || headingMinPx === undefined) return kept;
  const band = headingPx + GAP_ALLOWANCE_PX;
  const dropped = (cell: string, width: number, height: number) => `
  @container (width < ${width}px) or (height < ${height + band}px) {
    & > ${cell} > * {
      --grid-square-heading: 0px;
    }
    & > ${cell} [data-grid-square-heading] {
      display: none;
    }
  }`;
  if (!double) return `${kept}${dropped("*", headingMinPx, headingMinPx)}`;
  // In a single column a double-width cell is as wide as the squares and half as tall, and keeps its heading for as long as they do.
  const nth = `:nth-child(${double.index + 1})`;
  const [stacked, paired] = squareColumnChoices(double.count, true);
  const single = `${kept}${dropped(`:not(${nth})`, headingMinPx, headingMinPx)}${dropped(nth, headingMinPx, headingMinPx / 2)}`;
  // A double-width cell on its own is never in more than one column.
  if (!paired) return single;
  return `${single}
  @container grid-squares ${columnsFrom(paired.cols, stacked.rows, stacked.rows, double.min, headingPx)} {${dropped(nth, 2 * headingMinPx, headingMinPx)}
  }`;
}
