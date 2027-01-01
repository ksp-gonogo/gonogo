/** What the tile has for the attitude column, in CSS pixels. None of it depends on whether a dial or the control row is drawn, bar `columnHeight`. */
export interface AttitudeRoom {
  columnWidth: number;
  /** The column's height as it is laid out now. */
  columnHeight: number;
  /** The height the attitude section would have with the control row out. */
  room: number;
  /** The height the control row takes from that room when it is drawn, its gap included; 0 with no row to draw. */
  controlRowCost: number;
}

/** The boxes the room is read around. */
export interface AttitudeBoxes {
  column: HTMLElement;
  /** The column's own size, from its ResizeObserver report. */
  columnSize: { width: number; height: number };
  /** The control row's box, drawn or only laid out to be measured; null with no row wanted. */
  controlRow: HTMLElement | null;
  /** Whether the fly-by-wire banner shares the control row's section. */
  bannerDrawn: boolean;
}

/**
 * Reads the attitude column's room off the panel body it is laid out in. The
 * column's own height is no measure of it: under the numeric readout the column
 * cannot be shorter than the readout, and beside the control row it is shorter
 * by the row. Everything else in the body keeps its height whatever the column
 * draws, so the room is what those leave.
 *
 * Computed lengths, since they are fractional and unaffected by a transform on
 * an ancestor.
 */
export function readAttitudeRoom({
  column,
  columnSize,
  controlRow,
  bannerDrawn,
}: AttitudeBoxes): AttitudeRoom {
  const columnWidth = columnSize.width;
  const columnHeight = columnSize.height;
  const unframed = {
    columnWidth,
    columnHeight,
    room: columnHeight,
    controlRowCost: 0,
  };
  const section = column.parentElement;
  const body = column.closest<HTMLElement>("[data-panel-body]");
  // A compact tile's column sits in the panel's centring box and never holds a dial.
  if (section === null || body === null || section.parentElement !== body) {
    return unframed;
  }
  const bodyHeight = contentHeight(body);
  if (bodyHeight <= 0) return unframed;

  const grid = section.nextElementSibling;
  const rowDrawn = controlRow !== null && grid?.contains(controlRow) === true;
  // The section the row is drawn in, which the banner keeps on the tile when the row is not.
  const controls = rowDrawn || bannerDrawn ? grid?.firstElementChild : null;
  const sharesGrid = [...(grid?.children ?? [])].some(
    (el) => el !== controls && outerHeight(el) > 0,
  );
  // The row adds the gap of the innermost box that holds something else as well.
  const shared = sharesGrid ? grid : null;
  const host = (bannerDrawn ? controls : shared) ?? body;
  const rowHeight = controlRow === null ? 0 : outerHeight(controlRow);
  const controlRowCost = rowHeight > 0 ? rowHeight + rowGap(host) : 0;

  let room = bodyHeight;
  for (const child of body.children) {
    // Alone in its grid, the row takes the whole grid with it when it goes.
    const isRowAlone = child === grid && rowDrawn && host === body;
    if (child === section || isRowAlone) continue;
    const height = outerHeight(child);
    if (height <= 0) continue;
    room -= height + rowGap(body);
    if (child === grid && rowDrawn) room += controlRowCost;
  }
  return { columnWidth, columnHeight, room, controlRowCost };
}

/** A computed length in pixels; 0 for `auto`, `normal` and a box that is not laid out. */
function px(length: string): number {
  return Number.parseFloat(length) || 0;
}

function rowGap(el: Element): number {
  return px(getComputedStyle(el).rowGap);
}

function blockEdges(style: CSSStyleDeclaration): number {
  return (
    px(style.paddingTop) +
    px(style.paddingBottom) +
    px(style.borderTopWidth) +
    px(style.borderBottomWidth)
  );
}

function contentHeight(el: Element): number {
  const style = getComputedStyle(el);
  const height = px(style.height);
  return style.boxSizing === "border-box" ? height - blockEdges(style) : height;
}

/** An element's height with its margins; 0 when it is not laid out. */
function outerHeight(el: Element): number {
  const style = getComputedStyle(el);
  const height = px(style.height);
  if (height <= 0) return 0;
  const box =
    style.boxSizing === "border-box" ? height : height + blockEdges(style);
  return box + px(style.marginTop) + px(style.marginBottom);
}
