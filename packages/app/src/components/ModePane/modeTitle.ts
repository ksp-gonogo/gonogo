import {
  type ModeDefinition,
  useGameContext,
  useTelemetry,
} from "@ksp-gonogo/core";
import { stillTrue } from "@ksp-gonogo/sitrep-sdk";

/**
 * The name a mode's pane goes by on every screen: the craft in flight for live
 * and for planning, "Editor" for planning a craft in the editor, and the
 * mode's own name for any other mode.
 */
export function useModeTitleFor(): (mode: ModeDefinition) => string {
  const { inFlight } = useGameContext();
  const vesselName = stillTrue(
    useTelemetry("vessel.identity"),
    undefined,
  )?.name;
  return (mode) =>
    mode.id === "live"
      ? (vesselName ?? "Vessel")
      : mode.id === "planning"
        ? inFlight
          ? (vesselName ?? "Vessel")
          : "Editor"
        : mode.name;
}
