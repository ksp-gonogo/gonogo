import { usePrefersReducedMotion } from "@ksp-gonogo/ui-kit";
import {
  type RefObject,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import type { DescentView } from "./entryView";
import { type Places, placesIn } from "./viewPlaces";

/**
 * How long a view stands before leaving it is a movement. What a screen opened
 * in the middle of a descent knows of it arrives a piece at a time, and the
 * view it settles on is the one it opens with.
 */
export const SETTLED_MS = 1500;

/** One movement from a view to the other. */
export interface ViewChange {
  /** Counts up, so a movement turned back half way is a new one. */
  id: number;
  to: DescentView;
  /** Where everything stood when it began. */
  from: Places;
  /** How far between the entry, 0, and the ground, 1, the plots were drawn when it began. */
  setOut: number;
  /** The wide shapes the entry's plots had, which their words are placed by. */
  entryPlaces: Places["plots"] | undefined;
}

export interface ViewOnScreen {
  /** The view the widget is laid out for. Absent until the first draw. */
  drawn?: DescentView;
  change?: ViewChange;
}

/** What is on screen, held by the widget ahead of the readings that decide what should be. */
export function useViewOnScreen() {
  return useState<ViewOnScreen>({});
}

/**
 * The view to lay the widget out for. It is the wanted one, except that where
 * the craft has come through the height between the two the old one is drawn
 * once more and measured, and the change that follows starts from those places.
 * With less motion asked for, before the view has settled, or where nothing
 * can be measured, the one gives way to the other at once.
 */
export function useViewChange(
  [{ drawn, change }, setOnScreen]: ReturnType<typeof useViewOnScreen>,
  wanted: {
    view: DescentView;
    /** The craft came to this view through the height between the two. */
    through: boolean;
  },
  window: RefObject<HTMLElement>,
  stack: RefObject<HTMLElement>,
  enabled: boolean,
): {
  view: DescentView;
  change: ViewChange | undefined;
  /** How far the plots have come, which the change writes as it draws. */
  reached: RefObject<number>;
  finish: () => void;
} {
  const reduced = usePrefersReducedMotion();
  const reached = useRef(0);
  const stood = useRef<DescentView>();
  const ids = useRef(0);
  const moves =
    enabled &&
    !reduced &&
    wanted.through &&
    typeof requestAnimationFrame === "function";
  const view = moves && drawn !== undefined ? drawn : wanted.view;

  useLayoutEffect(() => {
    if (drawn === wanted.view) {
      if (change && !moves) setOnScreen({ drawn });
      return;
    }
    const settled = change !== undefined || stood.current === drawn;
    const box = window.current;
    const from =
      moves && settled && drawn !== undefined && box
        ? placesIn(box, stack.current, false)
        : undefined;
    const measured =
      from !== undefined &&
      [...from.plots.values()].some((p) => p.square.width > 0);
    if (!measured) {
      setOnScreen({ drawn: wanted.view });
      return;
    }
    ids.current += 1;
    const atRest = drawn === "entry" ? 0 : 1;
    setOnScreen({
      drawn: wanted.view,
      change: {
        id: ids.current,
        to: wanted.view,
        from,
        setOut: change ? reached.current : atRest,
        entryPlaces:
          change?.entryPlaces ?? (drawn === "entry" ? from.plots : undefined),
      },
    });
  }, [drawn, change, wanted.view, moves, window, stack, setOnScreen]);

  useEffect(() => {
    stood.current = undefined;
    const timer = setTimeout(() => {
      stood.current = drawn;
    }, SETTLED_MS);
    return () => clearTimeout(timer);
  }, [drawn]);

  const finish = useCallback(
    () => setOnScreen(({ drawn: at }) => ({ drawn: at })),
    [setOnScreen],
  );
  return { view, change: moves ? change : undefined, reached, finish };
}
