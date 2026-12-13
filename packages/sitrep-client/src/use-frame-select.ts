import {
  useTelemetryStoreOptional,
  type ViewClockView,
} from "@ksp-gonogo/sitrep-sdk/spine";
import { useEffect, useReducer, useRef } from "react";

/**
 * What `select` makes of the live clock, worked out again on every animation
 * frame. The caller renders again only when that result changes, compared with
 * `Object.is`, so a widget with nothing timed on screen does not render at the
 * display's rate. `select` is given `undefined` when no `TelemetryProvider` is
 * mounted. Used by the command capability warning, which ages a warning only
 * while it has one.
 */
export function useFrameSelect<T>(
  select: (clock: ViewClockView | undefined) => T,
): T {
  // gonogo:reads none
  const clock = useTelemetryStoreOptional()?.clock;
  const selectRef = useRef(select);
  selectRef.current = select;
  const [, renderAgain] = useReducer((count: number) => count + 1, 0);
  const selected = select(clock);
  const shown = useRef(selected);
  shown.current = selected;
  useEffect(() => {
    if (!clock) return;
    return clock.onFrame(() => {
      if (!Object.is(selectRef.current(clock), shown.current)) renderAgain();
    });
  }, [clock]);
  return selected;
}

/** The clock's undelayed UT in seconds, as `useUtNow` gives it: `undefined` with no clock or a time that is not finite. */
export function utNowOf(clock: ViewClockView | undefined): number | undefined {
  const utNow = clock?.utNowEstimate();
  return utNow !== undefined && Number.isFinite(utNow) ? utNow : undefined;
}
