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
import { type Flight, sameFlight } from "./useKeptPlots";
import { type Places, placesIn } from "./viewPlaces";

/**
 * How long a flight is on screen before its plots move. What a screen opened
 * in the middle of a descent knows of it arrives a piece at a time, and the
 * plots it settles on are the ones it opens with.
 */
export const SETTLED_MS = 1500;

/** How long plots that come or go are gathered before they move, so those whose data arrives within a moment of each other make one movement. */
export const GATHER_MS = 250;

/** Which plots the widget is laid out for. */
export interface Arrangement {
  view: DescentView;
  /** The subjects on the board, in order. In the entry, those that stand beside its own two. */
  plots: readonly string[];
  flight: Flight;
}

const sameSet = (a: Arrangement, b: Arrangement): boolean =>
  a.view === b.view &&
  a.plots.length === b.plots.length &&
  a.plots.every((subject, i) => subject === b.plots[i]);

/** One movement from the plots on screen to another set of them. */
export interface ViewChange {
  /** Counts up, so a movement turned back half way is a new one. */
  id: number;
  to: Arrangement;
  /** Where everything stood when it began. */
  from: Places;
  /** How far between the entry, 0, and the ground, 1, the plots were drawn when it began. */
  setOut: number;
  /** The wide shapes the entry's plots had, which their words are placed by. Absent where the entry was not on screen. */
  entryPlaces: Places["plots"] | undefined;
}

export interface ViewOnScreen {
  /** What the widget is laid out for. Absent until the first draw. */
  drawn?: Arrangement;
  change?: ViewChange;
}

/** What is on screen, held by the widget ahead of the readings that decide what should be. */
export function useViewOnScreen() {
  return useState<ViewOnScreen>({});
}

/** Whether the entry's own plots are on screen, whole or on their way in or out. */
export const entryOnScreen = ({ drawn, change }: ViewOnScreen): boolean =>
  drawn?.view === "entry" || change?.entryPlaces !== undefined;

/**
 * The plots to lay the widget out for. They are the wanted ones, except that
 * where the wanted set changes the old one stands a moment longer, until what
 * else comes or goes with it is known, and the change that follows starts from
 * the places it had. With less motion asked for, on another flight, before the
 * flight has settled, or where nothing can be measured, the one set gives way
 * to the other at once.
 */
export function useViewChange(
  [{ drawn, change }, setOnScreen]: ReturnType<typeof useViewOnScreen>,
  wanted: Arrangement,
  window: RefObject<HTMLElement>,
  stack: RefObject<HTMLElement>,
  enabled: boolean,
): {
  standing: Arrangement;
  change: ViewChange | undefined;
  /** How far the plots have come, which the change writes as it draws. */
  reached: RefObject<number>;
  finish: () => void;
} {
  const reduced = usePrefersReducedMotion();
  const reached = useRef(0);
  const settled = useRef(false);
  const ids = useRef(0);
  const gathering = useRef<ReturnType<typeof setTimeout>>();
  const { vesselId, timeline } = wanted.flight;
  const moves =
    enabled && !reduced && typeof requestAnimationFrame === "function";
  const stays =
    moves && drawn !== undefined && sameFlight(drawn.flight, wanted.flight);

  const latest = useRef({ drawn, change, wanted });
  useLayoutEffect(() => {
    latest.current = { drawn, change, wanted };
  });

  const begin = useCallback(() => {
    gathering.current = undefined;
    const now = latest.current;
    const box = window.current;
    if (!box || !now.drawn || sameSet(now.drawn, now.wanted)) return;
    const from = placesIn(box, stack.current, false);
    const inEntry = now.drawn.view === "entry";
    ids.current += 1;
    setOnScreen({
      drawn: now.wanted,
      change: {
        id: ids.current,
        to: now.wanted,
        from,
        setOut: now.change ? reached.current : inEntry ? 0 : 1,
        entryPlaces:
          now.change?.entryPlaces ?? (inEntry ? from.plots : undefined),
      },
    });
  }, [window, stack, setOnScreen]);

  useLayoutEffect(() => {
    const stop = () => {
      clearTimeout(gathering.current);
      gathering.current = undefined;
    };
    if (!stays) {
      stop();
      if (
        change ||
        !drawn ||
        !sameSet(drawn, wanted) ||
        !sameFlight(drawn.flight, wanted.flight)
      )
        setOnScreen({ drawn: wanted });
      return;
    }
    if (sameSet(drawn, wanted)) {
      stop();
      return;
    }
    const width = window.current?.getBoundingClientRect().width ?? 0;
    if (width === 0 || !(settled.current || change)) {
      stop();
      setOnScreen({ drawn: wanted });
      return;
    }
    /* A plot still fading in has no place to set out from, so one that comes or goes meanwhile waits its turn. */
    if (change && drawn.view === wanted.view) return;
    gathering.current ??= setTimeout(begin, GATHER_MS);
  });

  useEffect(() => () => clearTimeout(gathering.current), []);

  // biome-ignore lint/correctness/useExhaustiveDependencies: another flight is what starts the wait again
  useEffect(() => {
    settled.current = false;
    const timer = setTimeout(() => {
      settled.current = true;
    }, SETTLED_MS);
    return () => clearTimeout(timer);
  }, [vesselId, timeline]);

  const finish = useCallback(
    () => setOnScreen(({ drawn: at }) => ({ drawn: at })),
    [setOnScreen],
  );
  return {
    standing: stays ? drawn : wanted,
    change: stays ? change : undefined,
    reached,
    finish,
  };
}
