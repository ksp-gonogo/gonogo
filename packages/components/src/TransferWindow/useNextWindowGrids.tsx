import type { CelestialBody } from "@ksp-gonogo/sitrep-client";
import {
  type ReactNode,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import {
  type PorkchopResult,
  type PorkchopWindow,
  usePorkchops,
} from "./usePorkchop";

/** The least time between two grids of destinations the operator has not chosen, so no frame solves more than one. */
const GRID_STAGGER_MS = 300;

export interface WantedGrid {
  dest: CelestialBody;
  window: PorkchopWindow;
}

interface AskedGrid extends WantedGrid {
  /** When this was last moved, as a count: the oldest is moved first. */
  turn: number;
}

const sameWindow = (a: PorkchopWindow, b: PorkchopWindow) =>
  a.nowUt === b.nowUt && a.centerDepUt === b.centerDepUt;

/**
 * The next window's porkchop for every destination, by body index. The chosen
 * destination's is asked for at once; the rest follow one at a time, once it has
 * answered. `feeds` must be rendered for any grid to be solved. A grid that has
 * solved stays in `results` while its successor is pending.
 */
export function useNextWindowGrids({
  origin,
  bodies,
  selectedIndex,
  wanted,
}: {
  origin: CelestialBody | null | undefined;
  bodies: CelestialBody[];
  selectedIndex: number | null;
  wanted: readonly WantedGrid[];
}): { results: ReadonlyMap<number, PorkchopResult>; feeds: ReactNode } {
  const originIndex = origin?.index ?? null;
  const [asked, setAsked] = useState<ReadonlyMap<string, AskedGrid>>(new Map());
  const [answers, setAnswers] = useState<ReadonlyMap<string, PorkchopResult>>(
    new Map(),
  );
  const turn = useRef(0);

  const routeOf = (destIndex: number) => `${originIndex}:${destIndex}`;
  const stale = wanted.filter((w) => {
    const held = asked.get(routeOf(w.dest.index));
    return !held || !sameWindow(held.window, w.window);
  });
  const chosen = stale.find((w) => w.dest.index === selectedIndex);
  // A refusal is an answer too: another destination may still solve.
  const chosenStatus =
    selectedIndex === null
      ? undefined
      : answers.get(routeOf(selectedIndex))?.status;
  const chosenAnswered = chosenStatus === "ready" || chosenStatus === "refused";
  const turnOf = (w: WantedGrid) =>
    asked.get(routeOf(w.dest.index))?.turn ?? -1;
  const queued = chosenAnswered
    ? [...stale].sort((a, b) => turnOf(a) - turnOf(b))[0]
    : undefined;
  const next = chosen ?? queued;
  const nextRoute = next ? routeOf(next.dest.index) : null;

  // Read by the timer, which must not restart each time the widget renders or a window moves.
  const nextRef = useRef(next);
  nextRef.current = next;
  const immediate = chosen !== undefined;

  // biome-ignore lint/correctness/useExhaustiveDependencies: `asked` restarts the timer when the same destination is due again straight after a move.
  useEffect(() => {
    if (nextRoute === null) return;
    const take = () => {
      const grid = nextRef.current;
      if (!grid) return;
      turn.current += 1;
      const at = turn.current;
      setAsked((held) => new Map(held).set(nextRoute, { ...grid, turn: at }));
    };
    if (immediate) {
      take();
      return;
    }
    const timer = setTimeout(take, GRID_STAGGER_MS);
    return () => clearTimeout(timer);
  }, [nextRoute, immediate, asked]);

  const onResult = useCallback((route: string, result: PorkchopResult) => {
    setAnswers((held) => {
      const before = held.get(route);
      if (before === result) return held;
      // A moved window is asked again, and the last grid stands until it answers.
      if (result.status === "pending" && before?.status === "ready") {
        return held;
      }
      return new Map(held).set(route, result);
    });
  }, []);

  const results = new Map<number, PorkchopResult>();
  for (const w of wanted) {
    const answer = answers.get(routeOf(w.dest.index));
    if (answer) results.set(w.dest.index, answer);
  }

  const feeds = origin
    ? wanted.flatMap((w) => {
        const route = routeOf(w.dest.index);
        const grid = asked.get(route);
        return grid
          ? [
              <NextWindowGrid
                key={route}
                route={route}
                origin={origin}
                dest={w.dest}
                bodies={bodies}
                window={grid.window}
                onResult={onResult}
              />,
            ]
          : [];
      })
    : null;

  return { results, feeds };
}

function NextWindowGrid({
  route,
  origin,
  dest,
  bodies,
  window,
  onResult,
}: {
  route: string;
  origin: CelestialBody;
  dest: CelestialBody;
  bodies: CelestialBody[];
  window: PorkchopWindow;
  onResult: (route: string, result: PorkchopResult) => void;
}) {
  const [result] = usePorkchops({
    origin,
    dest,
    bodies,
    windows: [window],
  });
  useEffect(() => onResult(route, result), [route, result, onResult]);
  return null;
}
