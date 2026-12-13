import { getModes } from "@ksp-gonogo/core";
import {
  useTelemetryOverlayRouting,
  useTelemetryStoreOptional,
  useViewClockOptional,
  type ViewClockView,
} from "@ksp-gonogo/sitrep-sdk/spine";

/**
 * The clock the header's time and the signal-loss timer read: the live game's
 * while the mode on screen keeps the game's time (its `clock` is `"game"`, as
 * planning's is), and otherwise the clock its values are read at, which in a
 * replay follows the recording.
 */
export function useHeaderClock(): ViewClockView | undefined {
  const overlay = useTelemetryOverlayRouting();
  // gonogo:reads none
  const live = useTelemetryStoreOptional()?.clock;
  const shown = useViewClockOptional();
  const keepsGameTime =
    overlay !== undefined &&
    getModes().find((m) => m.id === overlay.mode)?.clock === "game";
  return keepsGameTime ? live : shown;
}
