import type { HeldGrade, PlotLayer } from "@ksp-gonogo/sitrep-sdk";
import {
  type CSSProperties,
  type RefObject,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { flushSync } from "react-dom";
import { GraphView } from "../Graph";
import type { GraphViewConfig } from "../Graph/types";
import type { MergedPlot } from "../Plots/mergePlots";
import {
  EMPTY_CONFIG,
  noteLayers,
  type PlotSlot,
  plotConfig,
} from "../Plots/PlotBoard";
import {
  PlotHeading,
  PROFILE_SUBJECT,
  SIDE_SUBJECT,
  TRAJECTORY_TITLE,
} from "./EntryPlots";
import {
  type EntryDrawing,
  type EntryPlot,
  entryProfile,
  type PlotSize,
  trajectory,
} from "./entryLayers";
import { domainsBetween, ease, marksOf, mix, ramp } from "./plotMotion";
import type { ViewChange } from "./useViewChange";
import {
  MOVING_PLOT,
  type Place,
  type Places,
  placesIn,
  type ReadoutPlace,
} from "./viewPlaces";

/** How long the change takes, on the clock on the wall. */
export const CHANGE_MS = 750;

/** When the plot of the ground comes in over the trajectory, as shares of the way from one view to the other: once its range has closed in on the last of the way. */
const GROUND_FROM = 0.45;
const GROUND_TO = 0.9;
/** When what only the new view has comes in, as shares of the movement, and when what only the old one had is gone. */
const COMES_IN = 0.45;
const GONE_BY = 0.18;

/** When a plot that changes its name has lost the old one, before it passes over the other plot, and when the new one starts to come in. */
const NAMED_UNTIL = 0.1;
const NAMED_FROM = 0.6;

/** The frame's border, either side of the plot. */
const BORDERS_PX = 2;

const NO_PLACES: Places["plots"] = new Map();

/** One slot of the board after the change, filled or not. */
export interface BoardSlot {
  empty?: PlotSlot;
  plot?: MergedPlot;
}

interface Frame {
  /** 0 to 1, eased. */
  e: number;
  to: Places | undefined;
}

/**
 * The change between the two plots of the way down through the air and the
 * plots of the ground under it. The descent profile goes from its wide place
 * to its square one with its range following. The trajectory goes to the side
 * view's, its range closing in on the craft and the touchdown, and the side
 * view comes in over it drawn so that both marks fall where the trajectory has
 * them. The widget is already laid out for the view it is going to: what moves
 * is drawn over it here, and the rest of it is shifted back to where it stood
 * and let go.
 */
export function ChangingPlots({
  change,
  drawing,
  held,
  slots,
  window,
  stack,
  reached,
  onEnd,
}: Readonly<{
  change: ViewChange;
  drawing: EntryDrawing;
  held?: HeldGrade;
  slots: readonly BoardSlot[];
  window: RefObject<HTMLElement>;
  stack: RefObject<HTMLElement>;
  /** Where the plots have come to, between the entry, 0, and the ground, 1. */
  reached: RefObject<number>;
  onEnd: () => void;
}>) {
  const [{ e, to }, setFrame] = useState<Frame>({ e: 0, to: undefined });
  const shifted = useRef(new Set<HTMLElement>());
  const leftBehind = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    const box = window.current;
    const touched = shifted.current;
    const behind = leftBehind.current;
    if (!box || !behind) return;
    const step = (share: number) => {
      const places = placesIn(box, stack.current, true);
      settle(change, places, share, touched, behind);
      return places;
    };
    let share = 0;
    step(share);
    /* Both sets of plots are sized after they are first laid out, and the entry's are not there until then. Each time what stands around them moves before it is ever painted. */
    const sized = new ResizeObserver(() => step(share));
    const watch = () => {
      for (const el of box.querySelectorAll(
        "[data-plot-subject] [data-plot-square]",
      ))
        sized.observe(el);
    };
    watch();
    const added = new MutationObserver(() => {
      watch();
      step(share);
    });
    /* The layout alone, and not what is drawn over it here. */
    if (box.firstElementChild)
      added.observe(box.firstElementChild, { childList: true, subtree: true });
    let started: number | undefined;
    let frame = requestAnimationFrame(function draw(now) {
      started ??= now;
      const p = Math.min(1, (now - started) / CHANGE_MS);
      if (p >= 1) {
        onEnd();
        return;
      }
      share = ease(p);
      const places = step(share);
      // Drawn in this frame, so the plots keep step with the readouts shifted above.
      flushSync(() => setFrame({ e: share, to: places }));
      frame = requestAnimationFrame(draw);
    });
    return () => {
      cancelAnimationFrame(frame);
      sized.disconnect();
      added.disconnect();
      for (const el of touched) {
        el.style.translate = "";
        el.style.opacity = "";
        el.style.visibility = "";
      }
      touched.clear();
      behind.replaceChildren();
    };
  }, [change, window, stack, onEnd]);

  /* A plot that arrives during the change is a new element of the board, and is hidden with the one it replaces. */
  useLayoutEffect(() => {
    for (const subject of MOVING) {
      const cell = window.current?.querySelector<HTMLElement>(
        `[data-plot-subject="${subject}"]`,
      );
      if (!cell || !isCarried(change, to, subject)) continue;
      cell.style.visibility = "hidden";
      shifted.current.add(cell);
    }
  });

  const s = mix(change.setOut, change.to === "site" ? 1 : 0, e);
  useLayoutEffect(() => {
    (reached as { current: number }).current = s;
  }, [reached, s]);

  const wide = change.entryPlaces ?? to?.plots ?? NO_PLACES;
  const profile = useDrawnFor(
    wide.get(PROFILE_SUBJECT)?.square,
    drawing,
    entryProfile,
  );
  const flown = useDrawnFor(
    wide.get(SIDE_SUBJECT)?.square,
    drawing,
    trajectory,
  );

  const moving = (subject: string, title: string, entry?: EntryPlot) => {
    const slot = slots.find(
      (one) => (one.plot?.subject ?? one.empty?.subject) === subject,
    );
    const from = change.from.plots.get(subject);
    if (!from) return null;
    if (!isCarried(change, to, subject)) return null;
    const end = to?.plots.get(subject) ?? from;
    const square = between(from.square, end.square, e);
    const heading =
      from.heading && end.heading
        ? between(from.heading, end.heading, e)
        : (from.heading ?? end.heading);
    const siteTitle = slot?.plot?.title ?? slot?.empty?.title ?? title;
    return (
      <MovingPlot
        key={subject}
        subject={subject}
        square={square}
        heading={heading}
        headingShown={
          from.heading && end.heading
            ? 1
            : from.heading
              ? 1 - ramp(e, 0, GONE_BY)
              : ramp(e, COMES_IN, 1)
        }
        titles={[title, siteTitle]}
        held={held}
        entry={entry}
        slot={slot}
        share={s}
      />
    );
  };

  const leaving =
    change.to === "entry"
      ? slots.filter(({ plot, empty }) => {
          const subject = plot?.subject ?? empty?.subject ?? "";
          return (
            change.from.plots.has(subject) &&
            !(to?.plots.has(subject) ?? MOVING.includes(subject))
          );
        })
      : [];
  const going = 1 - ramp(e, 0, GONE_BY);

  return (
    <div
      aria-hidden="true"
      data-view-change=""
      style={{ position: "absolute", inset: 0, pointerEvents: "none" }}
    >
      <div ref={leftBehind} />
      {going > 0 &&
        leaving.map((slot) => {
          const subject = slot.plot?.subject ?? slot.empty?.subject ?? "";
          const title = slot.plot?.title ?? slot.empty?.title ?? "";
          const from = change.from.plots.get(subject);
          if (!from) return null;
          return (
            <div key={subject} style={{ opacity: going }}>
              {from.heading && (
                <div data-plot-heading="" style={placed(from.heading)}>
                  <PlotHeading title={title} held={held} />
                </div>
              )}
              <PlotAt place={from.square} {...drawnIn(slot)} title={title} />
            </div>
          );
        })}
      {moving(PROFILE_SUBJECT, "Descent profile", profile)}
      {moving(SIDE_SUBJECT, TRAJECTORY_TITLE, flown)}
    </div>
  );
}

/** A plot of the entry for the wide place it has there, drawn again only when the flight or that place's size changes. */
function useDrawnFor(
  place: Place | undefined,
  drawing: EntryDrawing,
  draw: (drawing: EntryDrawing, size: PlotSize) => EntryPlot | undefined,
): EntryPlot | undefined {
  const { width = 0, height = 0 } = place ? insideOf(place) : {};
  return useMemo(
    () => (width > 0 ? draw(drawing, { width, height }) : undefined),
    [draw, drawing, width, height],
  );
}

/** The plots that are drawn in both views. */
const MOVING = [PROFILE_SUBJECT, SIDE_SUBJECT];

/** Whether a plot goes from one view to the other: it has a place in both. Before the new one is measured, one with a place in the old is taken to. */
function isCarried(
  change: ViewChange,
  to: Places | undefined,
  subject: string,
): boolean {
  return (
    change.from.plots.has(subject) &&
    (to === undefined || to.plots.has(subject))
  );
}

/** Puts what is not drawn here where it stands `e` of the way: the readouts, shifted back towards where they were, and the plots, hidden while they are drawn here or coming in where they are new. */
function settle(
  change: ViewChange,
  to: Places,
  e: number,
  touched: Set<HTMLElement>,
  behind: HTMLElement,
): void {
  const { from } = change;
  const left = 1 - e;
  const coming = String(ramp(e, COMES_IN, 1));
  const shift = (el: HTMLElement, x: number, y: number) => {
    el.style.translate = `${x}px ${y}px`;
    touched.add(el);
  };
  const back = (was: Place, is: Place): [number, number] => [
    (was.left - is.left) * left,
    (was.top - is.top) * left,
  ];

  const column: [number, number] =
    from.column && to.column
      ? back(from.column.place, to.column.place)
      : [0, 0];
  if (to.column) shift(to.column.el, ...column);
  /* Measured again at the outset once the board has sized its plots, which can put a readout in another column. */
  const leaves = e === 0;
  if (leaves) {
    behind.replaceChildren();
    for (const [el, was] of from.readouts)
      if (was.height > 0 && !to.readouts.has(el))
        behind.append(copyAt(el, was));
  }
  behind.style.opacity = String(1 - ramp(e, 0, GONE_BY));
  for (const [el, is] of to.readouts) {
    const was = from.readouts.get(el);
    touched.add(el);
    if (!was || was.height === 0) {
      el.style.opacity = coming;
      continue;
    }
    if (changesColumn(from, was, to, is)) {
      /* It would cross the readouts between its two columns, and the scroller cuts it off outside them, so a copy goes from where it was. */
      if (leaves) behind.append(copyAt(el, was));
      el.style.translate = "";
      el.style.opacity = coming;
      continue;
    }
    const [x, y] = back(was, is);
    shift(el, x - column[0], y - column[1]);
    /* One that says more than it did has no room for it until those under it have moved off. */
    el.style.opacity =
      is.height > was.height + 1 ? String(ramp(e, COMES_IN, 1)) : "";
  }

  for (const [subject, cell] of to.cells) {
    touched.add(cell);
    const was = from.plots.get(subject);
    const is = to.plots.get(subject);
    if (MOVING.includes(subject) && was) {
      cell.style.visibility = "hidden";
      continue;
    }
    if (was && is) {
      shift(cell, ...back(was.square, is.square));
      continue;
    }
    cell.style.opacity = coming;
  }
}

/** Whether a readout stands in another of the readouts' columns after the change. */
function changesColumn(from: Places, was: Place, to: Places, is: Place) {
  const inset = (places: Places, place: Place) =>
    place.left - (places.column?.place.left ?? 0);
  return Math.abs(inset(from, was) - inset(to, is)) > 1;
}

/** A still copy of a readout, standing at `place`. */
function copyAt(el: HTMLElement, place: ReadoutPlace): HTMLElement {
  const copy = el.cloneNode(true) as HTMLElement;
  for (const named of [copy, ...copy.querySelectorAll("[id]")])
    named.removeAttribute("id");
  Object.assign(copy.style, {
    display: place.display,
    position: "absolute",
    left: `${place.left}px`,
    top: `${place.top}px`,
    width: `${place.width}px`,
    margin: "0",
    translate: "",
    opacity: "",
  });
  return copy;
}

function between(a: Place, b: Place, e: number): Place {
  return {
    left: mix(a.left, b.left, e),
    top: mix(a.top, b.top, e),
    width: mix(a.width, b.width, e),
    height: mix(a.height, b.height, e),
  };
}

const placed = ({ left, top, width, height }: Place): CSSProperties => ({
  position: "absolute",
  left,
  top,
  width,
  height,
});

const insideOf = ({ width, height }: Place) => ({
  width: Math.max(1, Math.floor(width - BORDERS_PX)),
  height: Math.max(1, Math.floor(height - BORDERS_PX)),
});

/** What a slot of the board draws: its plot, or what it waits for. */
function drawnIn({ plot, empty }: BoardSlot): {
  layers: readonly PlotLayer[];
  config: GraphViewConfig;
} {
  return plot
    ? { layers: plot.layers, config: plotConfig(plot.frame) }
    : { layers: noteLayers(empty?.note ?? ""), config: EMPTY_CONFIG };
}

/** A chart at a place of its own, sized by it and never measured. */
function PlotAt({
  place,
  layers,
  config,
  title,
}: {
  place: Place;
  layers: readonly PlotLayer[];
  config: GraphViewConfig;
  title: string;
}) {
  return (
    <div style={{ ...placed(place), display: "flex", flexDirection: "column" }}>
      {/* The layers carry values already read, and with no series GraphView fetches no Topic */}
      {/* gonogo:reads none */}
      <GraphView
        chrome="bare"
        aria-label={title}
        plotSize={insideOf(place)}
        layers={layers}
        config={config}
      />
    </div>
  );
}

/** A plot on its way between the two views: the entry's, with the board's coming in over it. */
function MovingPlot({
  subject,
  square,
  heading,
  headingShown,
  titles,
  held,
  entry,
  slot,
  share,
}: {
  subject: string;
  square: Place;
  heading: Place | undefined;
  headingShown: number;
  /** In the entry, and on the board. */
  titles: readonly [string, string];
  held?: HeldGrade;
  entry: EntryPlot | undefined;
  slot: BoardSlot | undefined;
  /** How far from the entry, 0, to the board, 1. */
  share: number;
}) {
  const board = drawnIn(slot ?? {});
  const [entryOver, boardOver] = betweenPlots(entry, slot?.plot, board, share);
  const boardShown = entry ? ramp(share, GROUND_FROM, GROUND_TO) : 1;
  const [before, after] = titles;
  const named = (title: string, opacity: number) => (
    <div style={{ position: "absolute", inset: 0, opacity }}>
      <PlotHeading title={title} held={held} />
    </div>
  );
  return (
    <div {...{ [MOVING_PLOT]: subject }}>
      {heading && (
        <div
          data-plot-heading=""
          style={{ ...placed(heading), opacity: headingShown }}
        >
          {before === after ? (
            named(before, 1)
          ) : (
            <>
              {named(before, 1 - ramp(share, 0, NAMED_UNTIL))}
              {named(after, ramp(share, NAMED_FROM, 1))}
            </>
          )}
        </div>
      )}
      <div data-plot-square="" style={placed(square)}>
        {entry && boardShown < 1 && (
          <PlotAt
            place={{ ...square, left: 0, top: 0 }}
            title={before}
            layers={entry.layers}
            config={{ ...ENTRY_CONFIG, ...entryOver }}
          />
        )}
        {boardShown > 0 && (
          <div style={{ opacity: boardShown }}>
            <PlotAt
              place={{ ...square, left: 0, top: 0 }}
              title={after}
              layers={board.layers}
              config={{ ...board.config, ...boardOver }}
            />
          </div>
        )}
      </div>
    </div>
  );
}

const ENTRY_CONFIG: GraphViewConfig = {
  series: [],
  windowSec: 0,
  hideXAxis: true,
  spatial: true,
};

type Ranges = Pick<GraphViewConfig, "xDomain" | "yDomainPrimary">;

/** What each of the two is drawn over, so the marks they share are in one place. */
function betweenPlots(
  entry: EntryPlot | undefined,
  plot: MergedPlot | undefined,
  board: ReturnType<typeof drawnIn>,
  share: number,
): [Ranges, Ranges] {
  const own = entry && {
    xDomain: entry.xDomain,
    yDomainPrimary: entry.yDomain,
  };
  const { xDomain, yDomainPrimary } = board.config;
  if (!entry || !plot || !xDomain || !yDomainPrimary) return [own ?? {}, {}];
  const [a, b] = domainsBetween(
    { ...entry, ...marksOf(entry.layers) },
    { xDomain, yDomain: yDomainPrimary, ...marksOf(plot.layers) },
    share,
  );
  return [
    { xDomain: a.xDomain, yDomainPrimary: a.yDomain },
    { xDomain: b.xDomain, yDomainPrimary: b.yDomain },
  ];
}
