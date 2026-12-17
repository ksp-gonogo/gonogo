import { useEffect, useReducer, useRef } from "react";
import { useTelemetryStoreOptional } from "./context";

/**
 * Renders the caller on each animation frame that moves the undelayed UT, for
 * as long as `active`. A caller whose answer depends on the time only while a
 * command travels reads the time at render and turns this on for that stretch,
 * so it costs nothing while nothing is travelling.
 */
export function useFrameTicks(active: boolean): void {
  // gonogo:reads none
  const clock = useTelemetryStoreOptional()?.clock;
  const [, renderAgain] = useReducer((count: number) => count + 1, 0);
  const drawnAt = useRef<number | undefined>(undefined);
  drawnAt.current = clock?.utNowEstimate();
  useEffect(() => {
    if (!clock || !active) return;
    return clock.onFrame(() => {
      if (!Object.is(clock.utNowEstimate(), drawnAt.current)) renderAgain();
    });
  }, [clock, active]);
}

/** The undelayed UT in seconds at this render, 0 with no clock or a time that is not finite. */
export function useUtNowAtRender(): number {
  // gonogo:reads none
  const utNow = useTelemetryStoreOptional()?.clock.utNowEstimate();
  return utNow !== undefined && Number.isFinite(utNow) ? utNow : 0;
}
