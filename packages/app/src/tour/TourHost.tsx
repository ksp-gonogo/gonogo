import { useFlightPlans } from "@ksp-gonogo/components";
import type { Screen } from "@ksp-gonogo/core";
import { useScreenMode } from "@ksp-gonogo/sitrep-sdk/spine";
import { useCallback, useEffect, useRef, useState } from "react";
import { Tour } from "./Tour";
import { mustWait } from "./target";
import { hasSeenTour, markTourSeen, onTourRequested } from "./tourStore";
import type { TourId } from "./tours";

const LOOK_AGAIN_MS = 500;

/**
 * Starts each guided tour by itself once on a screen: the dashboard's when the
 * screen has no widgets and keeps no layout, and Planning's the first time
 * the screen is in Planning with no Flight Plan saved. Neither starts while a
 * dialog, a fired alarm or an abort is up, or while the other tour is running.
 * Also starts one on request, which is how Settings shows it again.
 */
export function TourHost({
  screen,
  hosting,
  widgets,
  layouts,
  lastAddedId,
}: {
  screen: Screen;
  /** Whether this screen hosts the game, and so owns the settings its stations follow. */
  hosting: boolean;
  /** Whether this screen shows any widget. */
  widgets: boolean;
  /** Whether this screen has any saved layout. */
  layouts: boolean;
  /** The id of the widget just added by hand, cleared a moment after. */
  lastAddedId: string | null;
}) {
  const empty = !widgets && !layouts;
  const [running, setRunning] = useState<TourId>();
  const planning = useScreenMode()?.mode === "planning";
  const planless = useFlightPlans().length === 0;

  const start = useCallback(
    (tour: TourId) => {
      markTourSeen(tour, screen);
      setRunning(tour);
    },
    [screen],
  );
  useEffect(() => onTourRequested(start), [start]);

  /* Someone who already has widgets has found the dashboard, so clearing it later does not start the tour. */
  useEffect(() => {
    if (!empty) markTourSeen("dashboard", screen);
  }, [empty, screen]);

  const due: TourId | undefined = planning
    ? planless
      ? "planning"
      : undefined
    : empty
      ? "dashboard"
      : undefined;
  useEffect(() => {
    if (running || !due || hasSeenTour(due, screen)) return;
    const timer = setInterval(() => {
      if (!mustWait()) start(due);
    }, LOOK_AGAIN_MS);
    return () => clearInterval(timer);
  }, [running, due, screen, start]);

  /* Leaving Planning takes away everything its tour points at. */
  const was = useRef(planning);
  useEffect(() => {
    if (was.current && !planning)
      setRunning((tour) => (tour === "planning" ? undefined : tour));
    was.current = planning;
  }, [planning]);

  const [added, setAdded] = useState<string>();
  useEffect(() => {
    if (lastAddedId) setAdded(lastAddedId);
  }, [lastAddedId]);

  const end = useCallback(() => setRunning(undefined), []);
  return running ? (
    <Tour
      key={running}
      id={running}
      hosting={hosting}
      layouts={layouts}
      added={added}
      onEnd={end}
    />
  ) : null;
}
