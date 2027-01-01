import { useCallback, useEffect, useRef, useState } from "react";
import { READOUT_TRIPLE_PX } from "./AttitudeReadout";
import { type AttitudeRoom, readAttitudeRoom } from "./attitudeRoom";

/**
 * Measured height of what `AttitudeIndicator` puts below the dial (heading
 * strip, readout row and gaps). A column shorter than
 * `MIN_DIAL_PX + ATTITUDE_CHROME_PX` holds no dial at all.
 */
export const ATTITUDE_CHROME_PX = 74;

/** The largest dial drawn beside the control surface, so the surface keeps its room. */
export const CONTROL_DIAL_CAP_PX = 200;

/** The smallest dial worth drawing: a floor on whether to draw, never a size clamp. */
export const MIN_DIAL_PX = 80;

/** The largest dial drawn anywhere: past this its tick text blurs. */
const DIAL_CAP_PX = 600;

/** The throttle bar and its gap, held beside the dial. */
const THROTTLE_RESERVE_PX = 42;

/**
 * Absorbs the error of adding up lengths a browser serialises to a few decimals,
 * so a sum that is a whole pixel never floors to the one below. Layout units are
 * 1/64 or 1/60 of a pixel, so no real length falls within that error of .99.
 */
const LENGTH_ERROR_PX = 0.01;

interface DialWants {
  /** Holds room for the throttle bar beside the dial. */
  reserveThrottle: boolean;
  /** Caps the dial so the control surface keeps its room. */
  controlSurface: boolean;
  /** The tile is wide enough for the SAS and RCS row. */
  controlRowWanted: boolean;
  /** Nothing but room stands between the tile and a dial. */
  dialPossible: boolean;
}

/**
 * The dial's size and whether the control row is drawn, from the room alone.
 * The row gives way when the dial fits without it and not with it, so a larger
 * tile never loses a dial a smaller one draws.
 */
function fitDial(
  room: AttitudeRoom,
  {
    reserveThrottle,
    controlSurface,
    controlRowWanted,
    dialPossible,
  }: DialWants,
): { dialFit: number; showControlRow: boolean } {
  // Reserved by tile width, not by the bar's visibility, which follows the dial's.
  const across = room.columnWidth - (reserveThrottle ? THROTTLE_RESERVE_PX : 0);
  const cap = controlSurface ? CONTROL_DIAL_CAP_PX : DIAL_CAP_PX;
  const fitIn = (height: number) =>
    Math.min(
      cap,
      Math.floor(
        Math.min(across, height - ATTITUDE_CHROME_PX) + LENGTH_ERROR_PX,
      ),
    );
  /*
   * With the control surface out the attitude section has a height of its own,
   * the same under the dial and the readout, and a row left out would not hand
   * its height to the dial. The row stays and the dial gives way instead.
   */
  if (controlSurface) {
    return {
      dialFit: fitIn(room.columnHeight),
      showControlRow: controlRowWanted,
    };
  }
  const alone = fitIn(room.room);
  if (!controlRowWanted) return { dialFit: alone, showControlRow: false };
  const besideRow = fitIn(room.room - room.controlRowCost);
  const rowYields =
    dialPossible && besideRow < MIN_DIAL_PX && alone >= MIN_DIAL_PX;
  return {
    dialFit: rowYields ? alone : besideRow,
    showControlRow: !rowYields,
  };
}

/**
 * Measures the room for the dial, the numeric readout and the control row, and
 * says which of them the tile draws. The answer follows from the tile's size
 * and what wants to be drawn, and from nothing drawn or measured before.
 */
export function useDialFit({
  held,
  bannerDrawn,
  ...wants
}: DialWants & {
  /** Whether the fly-by-wire banner shares the control row's section, so the row adds that section's gap. */
  bannerDrawn: boolean;
  /** Keeps the last fit while true, so opening a section below the attitude column leaves its dial where it was. */
  held: boolean;
}): {
  /**
   * The largest square dial the attitude column fits on both axes: the fit
   * itself, never clamped up to {@link MIN_DIAL_PX}, so a column too small says
   * so. 180 until the column is measured.
   */
  dialFit: number;
  /** The attitude column's measured height; 0 until it is measured. */
  columnHeight: number;
  /** Whether the readout's three cells fit on one line; true until the column is measured. */
  readoutAcross: boolean;
  /** The attitude column's measured width, which the numeric readout scales its figures against; 0 until it is measured. */
  columnWidth: number;
  /** Whether the control row is drawn: false while it is the row that keeps the dial off the tile. */
  showControlRow: boolean;
  attachAttitude: (el: HTMLDivElement | null) => void;
  attachControlRow: (el: HTMLDivElement | null) => void;
} {
  const [room, setRoom] = useState<AttitudeRoom | null>(null);
  const columnRef = useRef<HTMLDivElement | null>(null);
  const controlRowRef = useRef<HTMLDivElement | null>(null);
  const observerRef = useRef<ResizeObserver | null>(null);
  const observedRef = useRef(new Set<Element>());
  const columnSizeRef = useRef<{ width: number; height: number } | null>(null);
  const heldRef = useRef(held);
  const bannerDrawnRef = useRef(bannerDrawn);
  // The ResizeObserver closure reads these refs.
  heldRef.current = held;
  bannerDrawnRef.current = bannerDrawn;

  /* Every box is read afresh on any report, so which box reported, and in what order, changes nothing. */
  const measure = useCallback(() => {
    const column = columnRef.current;
    const observer = observerRef.current;
    if (column === null || observer === null) return;
    for (const el of boxesAround(column, controlRowRef.current)) {
      if (observedRef.current.has(el)) continue;
      observedRef.current.add(el);
      observer.observe(el);
    }
    const columnSize = columnSizeRef.current;
    if (heldRef.current || columnSize === null) return;
    const next = readAttitudeRoom({
      column,
      columnSize,
      controlRow: controlRowRef.current,
      bannerDrawn: bannerDrawnRef.current,
    });
    setRoom((prev) => (prev !== null && sameRoom(prev, next) ? prev : next));
  }, []);

  /** A callback ref on the attitude column, which renders in both branches: a ref on the dial would stop observing once the fit said no. */
  const attachAttitude = useCallback(
    (el: HTMLDivElement | null) => {
      observerRef.current?.disconnect();
      observerRef.current = null;
      observedRef.current.clear();
      columnRef.current = el;
      if (!el || typeof ResizeObserver === "undefined") return;
      columnSizeRef.current = laidOutSize(
        el.clientWidth,
        el.clientHeight,
        columnSizeRef.current,
      );
      observerRef.current = new ResizeObserver((entries) => {
        for (const { target, contentRect } of entries) {
          if (target !== el) continue;
          columnSizeRef.current = laidOutSize(
            contentRect.width,
            contentRect.height,
            columnSizeRef.current,
          );
        }
        measure();
      });
      measure();
    },
    [measure],
  );
  /** A callback ref on the control row's own box, drawn or only measured. */
  const attachControlRow = useCallback(
    (el: HTMLDivElement | null) => {
      const previous = controlRowRef.current;
      if (previous !== null) {
        observerRef.current?.unobserve(previous);
        observedRef.current.delete(previous);
      }
      controlRowRef.current = el;
      if (el !== null) measure();
    },
    [measure],
  );
  // A resize while held was not read, so the room is read again once the fit is released.
  useEffect(() => {
    if (!held) measure();
  }, [held, measure]);

  const fit =
    room === null
      ? { dialFit: 180, showControlRow: wants.controlRowWanted }
      : fitDial(room, wants);
  return {
    ...fit,
    readoutAcross: room === null || room.columnWidth >= READOUT_TRIPLE_PX,
    columnWidth: Math.floor(room?.columnWidth ?? 0),
    columnHeight: Math.floor(room?.columnHeight ?? 0),
    attachAttitude,
    attachControlRow,
  };
}

/** A size once both axes have one, else the last known: a tile that is not on screen reports zero. */
function laidOutSize(
  width: number,
  height: number,
  last: { width: number; height: number } | null,
): { width: number; height: number } | null {
  return width > 0 && height > 0 ? { width, height } : last;
}

/** Every box whose size the room is worked out from. */
function boxesAround(
  column: HTMLElement,
  controlRow: HTMLElement | null,
): Element[] {
  const body = column.closest("[data-panel-body]");
  return [
    column,
    ...(controlRow === null ? [] : [controlRow]),
    ...(body === null ? [] : [body, ...body.children]),
  ];
}

function sameRoom(a: AttitudeRoom, b: AttitudeRoom): boolean {
  return (
    a.columnWidth === b.columnWidth &&
    a.columnHeight === b.columnHeight &&
    a.room === b.room &&
    a.controlRowCost === b.controlRowCost
  );
}
