import { boxesOf } from "./useFoldSnap";

/** A box in the widget's window, px from the window's top left. */
export interface Place {
  left: number;
  top: number;
  width: number;
  height: number;
}

/** Where a plot is drawn: its frame, and its heading where the board gives it one. */
export interface PlotPlace {
  square: Place;
  heading?: Place;
}

/** Where a readout stands, and the `display` it has there, which the column gives it. */
export interface ReadoutPlace extends Place {
  display: string;
}

/** Where everything that moves between two sets of plots stands on screen. */
export interface Places {
  /** By the plot's subject. */
  plots: ReadonlyMap<string, PlotPlace>;
  cells: ReadonlyMap<string, HTMLElement>;
  /** The column of readouts, as a whole. */
  column?: { el: HTMLElement; place: Place };
  /** Each readout in it. */
  readouts: ReadonlyMap<HTMLElement, ReadoutPlace>;
}

/** Marks a plot drawn over the board while it moves, by its subject. */
export const MOVING_PLOT = "data-moving-plot";

const offsetsOf = (el: HTMLElement): [number, number] => {
  const [x, y] = (el.style.translate ?? "").split(" ").map(Number.parseFloat);
  return [x || 0, y || 0];
};

/**
 * Measures the window. `atRest` leaves out what a movement in progress has
 * shifted, for where things are going. Without it the places are the ones on
 * screen, a moving plot's own included, for where they set out from.
 */
export function placesIn(
  window: HTMLElement,
  stack: HTMLElement | null,
  atRest: boolean,
): Places {
  const origin = window.getBoundingClientRect();
  const layout = window.firstElementChild;
  let columnEl: HTMLElement | null = stack;
  while (columnEl && columnEl.parentElement !== layout)
    columnEl = columnEl.parentElement;
  const columnShift: [number, number] =
    atRest && columnEl ? offsetsOf(columnEl) : [0, 0];

  const placeOf = (el: Element, shift: readonly [number, number] = [0, 0]) => {
    const box = el.getBoundingClientRect();
    return {
      left: box.left - origin.left - shift[0],
      top: box.top - origin.top - shift[1],
      width: box.width,
      height: box.height,
    };
  };

  const plots = new Map<string, PlotPlace>();
  const cells = new Map<string, HTMLElement>();
  const plotIn = (el: HTMLElement, subject: string) => {
    const square = el.querySelector("[data-plot-square]");
    if (!square) return;
    const shift = atRest ? offsetsOf(el) : undefined;
    const heading = el.querySelector("[data-plot-heading]");
    const headed = heading && heading.getBoundingClientRect().height > 0;
    plots.set(subject, {
      square: placeOf(square, shift),
      heading: headed ? placeOf(heading, shift) : undefined,
    });
  };
  for (const el of window.querySelectorAll<HTMLElement>(
    "[data-plot-subject]",
  )) {
    const subject = el.dataset.plotSubject ?? "";
    cells.set(subject, el);
    plotIn(el, subject);
  }
  if (!atRest)
    for (const el of window.querySelectorAll<HTMLElement>(`[${MOVING_PLOT}]`))
      plotIn(el, el.getAttribute(MOVING_PLOT) ?? "");

  const readouts = new Map<HTMLElement, ReadoutPlace>();
  const root = stack?.firstElementChild;
  for (const el of root ? boxesOf(root) : []) {
    const own = atRest ? offsetsOf(el) : [0, 0];
    readouts.set(el, {
      ...placeOf(el, [own[0] + columnShift[0], own[1] + columnShift[1]]),
      display: getComputedStyle(el).display,
    });
  }
  return {
    plots,
    cells,
    column: columnEl
      ? { el: columnEl, place: placeOf(columnEl, columnShift) }
      : undefined,
    readouts,
  };
}
