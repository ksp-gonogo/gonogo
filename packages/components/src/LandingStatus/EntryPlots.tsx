import type { HeldGrade } from "@ksp-gonogo/sitrep-sdk";
import {
  HeldFigure,
  heldWord,
  SectionTitle,
  useElementSize,
} from "@ksp-gonogo/ui-kit";
import { memo } from "react";
import { GraphView } from "../Graph";
import { sameContent } from "../shared/sameContent";
import {
  type EntryDrawing,
  type EntryPlot,
  entryProfile,
  wayDown,
} from "./entryLayers";

/** The heading of the plot of height against distance. */
export const WAY_DOWN_TITLE = "Way down";

/** The height of a plot's heading row and the gap under it, as the plot board has them. */
const HEADING_PX = 17;
const GAP_PX = 8;

/** Each plot's height against its width where nothing limits it. */
const PROFILE_ASPECT = 0.61;
const WAY_DOWN_ASPECT = 0.34;

/** The least height each is drawn at. Where the two do not fit at it, the way down goes and the profile takes the room. */
const PROFILE_LEAST_PX = 130;
const WAY_DOWN_LEAST_PX = 80;

/** The room under the plots the site's own line takes, then the entry's heading, one of its rows, and the second line a long part name gives the first of them. */
const SITE_LINE_PX = 90;
const ROWS_HEADING_PX = 24;
const ROW_PX = 16;
const LONG_NAME_PX = 14;

/** The least of their own height the plots are drawn at so that the rows under them are in view without scrolling. */
const SHRUNK_LEAST = 0.8;

/** The room left for the plots once `rows` rows are in view under them, or the whole of it where that would leave the plots too small. */
export function roomAbove(rows: number, width: number, room: number): number {
  const wanted =
    width * (PROFILE_ASPECT + WAY_DOWN_ASPECT) +
    2 * (HEADING_PX + GAP_PX) +
    GAP_PX;
  const left =
    room - SITE_LINE_PX - ROWS_HEADING_PX - LONG_NAME_PX - rows * ROW_PX;
  return left >= wanted * SHRUNK_LEAST ? left : room;
}

/** The heights of the two plots in a room `room` px tall, the way down left out where it has none. */
export function entryHeights(
  width: number,
  room: number | undefined,
): { profile: number; wayDown?: number } {
  const wanted = {
    profile: width * PROFILE_ASPECT,
    way: width * WAY_DOWN_ASPECT,
  };
  if (room === undefined)
    return { profile: wanted.profile, wayDown: wanted.way };
  const band = HEADING_PX + GAP_PX;
  const both = room - 2 * band - GAP_PX;
  const share = Math.min(1, both / (wanted.profile + wanted.way));
  const profile = wanted.profile * share;
  const way = wanted.way * share;
  if (profile >= PROFILE_LEAST_PX && way >= WAY_DOWN_LEAST_PX)
    return { profile, wayDown: way };
  return {
    profile: Math.max(PROFILE_LEAST_PX, Math.min(wanted.profile, room - band)),
  };
}

/** The width the two plots take in a room `room` px tall with their shapes kept, for a tile with room for the rows beside them. */
export function entryWidth(room: number): number {
  return (
    (room - 2 * (HEADING_PX + GAP_PX) - GAP_PX) /
    (PROFILE_ASPECT + WAY_DOWN_ASPECT)
  );
}

/** The subjects of the two plots that stand before the change to the ground under the craft and after it. */
export const PROFILE_SUBJECT = "descent-profile";
export const SIDE_SUBJECT = "landing-cross-section";

/**
 * The two plots of the way down through the air, each the full width of the
 * board: the descent profile, and the way down from the side.
 */
export function EntryPlots({
  drawing,
  fitHeight,
  fill = false,
  rows,
  held,
}: Readonly<{
  drawing: EntryDrawing;
  /** The height in px the two share. Without it each takes its own shape. */
  fitHeight?: number;
  /** Share the height of the board itself, for a tile whose plots stand as tall as its window. */
  fill?: boolean;
  /** How many rows stand under the plots, which they make room for where they can. Absent where the rows stand beside them. */
  rows?: number;
  /** How the flight is held, while nothing is heard of the craft. */
  held?: HeldGrade;
}>) {
  const { ref, size } = useElementSize({ w: 0, h: 0 });
  const whole = fill && size.h > 0 ? size.h : fitHeight;
  const room =
    rows === undefined || whole === undefined
      ? whole
      : roomAbove(rows, size.w, whole);
  const heights = entryHeights(size.w, room);
  const sized = (height: number) => ({
    width: size.w,
    height: Math.round(height),
  });
  const profileSize = sized(heights.profile);
  const waySize = heights.wayDown && sized(heights.wayDown);
  const way = waySize ? wayDown(drawing, waySize) : undefined;
  return (
    <div
      data-entry-plots=""
      style={{
        position: "relative",
        display: "flex",
        flexDirection: "column",
        gap: GAP_PX,
        minWidth: 0,
        height: fill ? "100cqh" : undefined,
      }}
    >
      {/* Measured on its own, since the plots set the height of the box they stand in. */}
      <div
        ref={ref}
        aria-hidden="true"
        style={{
          position: "absolute",
          inset: "0 0 auto",
          height: fill ? "100cqh" : 1,
          pointerEvents: "none",
        }}
      />
      {size.w > 0 && (
        <>
          <WidePlot
            subject={PROFILE_SUBJECT}
            title="Descent profile"
            plot={entryProfile(drawing, profileSize)}
            height={profileSize.height}
            held={held}
          />
          {way && waySize && (
            <WidePlot
              subject={SIDE_SUBJECT}
              title={WAY_DOWN_TITLE}
              plot={way}
              height={waySize.height}
              held={held}
            />
          )}
        </>
      )}
    </div>
  );
}

const ONE_LINE = {
  minWidth: 0,
  overflow: "hidden",
  textOverflow: "ellipsis",
  whiteSpace: "nowrap",
} as const;

/** A plot's title on one line, with the held mark while the flight is held. */
export function PlotHeading({
  title,
  held,
}: {
  title: string;
  held?: HeldGrade;
}) {
  return (
    <SectionTitle style={ONE_LINE} data-tooltip={title}>
      {held === undefined ? (
        title
      ) : (
        <HeldFigure caption={heldWord(held)}>{title}</HeldFigure>
      )}
    </SectionTitle>
  );
}

/** One plot under its heading, compared by what it draws. */
const WidePlot = memo(function WidePlot({
  subject,
  title,
  plot,
  height,
  held,
}: {
  /** The plot of the board below it that this one turns into. */
  subject: string;
  title: string;
  plot: EntryPlot;
  height: number;
  held?: HeldGrade;
}) {
  return (
    <div style={{ minWidth: 0 }} data-plot-subject={subject}>
      <div
        data-plot-heading=""
        style={{ height: HEADING_PX, marginBottom: GAP_PX }}
      >
        <PlotHeading title={title} held={held} />
      </div>
      <div
        data-plot-square=""
        style={{ height, display: "flex", flexDirection: "column" }}
      >
        {/* The layers carry values already read, and with no series GraphView fetches no Topic */}
        {/* gonogo:reads none */}
        <GraphView
          chrome="bare"
          aria-label={title}
          layers={plot.layers}
          config={{
            series: [],
            windowSec: 0,
            xDomain: plot.xDomain,
            yDomainPrimary: plot.yDomain,
            hideXAxis: true,
            spatial: true,
          }}
        />
      </div>
    </div>
  );
}, sameContent);
