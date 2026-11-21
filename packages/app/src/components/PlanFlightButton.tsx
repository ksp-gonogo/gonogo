import { useCraftPlanId } from "@ksp-gonogo/components";
import { useGameContext, useTelemetry } from "@ksp-gonogo/core";
import { stillTrue, useModes } from "@ksp-gonogo/sitrep-sdk";
import { exitScreenMode, useScreenMode } from "@ksp-gonogo/sitrep-sdk/spine";
import { IconButton, PlanIcon } from "@ksp-gonogo/ui-kit";
import { useEffect, useRef } from "react";
import { useOtherPlanners, usePlannerLink } from "../modes/planners";
import {
  enterableIn,
  enteredByScreen,
  enterModeHere,
  shortcutWords,
} from "../modes/screenModes";
import { useStationNameOptional } from "../stationIdentity";

/** What the hosting screen is called to the others while it plans. */
const HOST_NAME = "Main screen";

/** The words the mark on the Plan button stands for, read by assistive technology. */
function markWords(
  others: readonly string[],
  applied: boolean,
): string | undefined {
  if (others.length > 0) return `Planning on ${others.join(", ")}`;
  if (applied) return "A Flight Plan is applied to this craft";
  return undefined;
}

/**
 * The switch into planning mode, for this screen alone, in the vehicle editor
 * or in flight: pressed, this screen shows the craft's predicted flight, from
 * the pad in the editor and from where it flies now in flight, while every
 * other screen stays as it was; pressed again, the game as it is. A mark on
 * it says another screen is planning, or that a Flight Plan is applied to the
 * craft. Draws nothing in other scenes and at the pilot seat.
 */
export function PlanFlightButton() {
  const { seat, scene } = useGameContext();
  const mode = useModes()
    .filter(enteredByScreen)
    .find((m) => m.id === "planning");
  const vesselId = stillTrue(
    useTelemetry("vessel.identity"),
    undefined,
  )?.vesselId;
  const planning = useScreenMode()?.mode === "planning";
  const others = useOtherPlanners();
  const applied = useCraftPlanId() !== undefined;
  const link = usePlannerLink();
  const name = useStationNameOptional() ?? HOST_NAME;

  /*
   * Planning is about the craft in the scene it was entered in: it ends when
   * the game is heard to change scene or, in flight, to fly another craft,
   * not while either is still unknown.
   */
  const planned = useRef<{ scene?: string; vessel?: string }>({});
  useEffect(() => {
    if (!planning) {
      planned.current = {};
      return;
    }
    if (scene === "Unknown") return;
    const at = planned.current;
    const left = at.scene !== undefined && at.scene !== scene;
    const other =
      scene === "Flight" &&
      vesselId !== undefined &&
      at.vessel !== undefined &&
      at.vessel !== vesselId;
    if (left || other) {
      exitScreenMode();
      return;
    }
    planned.current = {
      scene,
      vessel: scene === "Flight" ? (vesselId ?? at.vessel) : undefined,
    };
  }, [planning, scene, vesselId]);

  useEffect(() => {
    link?.report(planning ? name : null);
  }, [link, planning, name]);
  useEffect(() => () => link?.report(null), [link]);

  if (!mode || !enterableIn(mode, scene) || seat !== "mission-control")
    return null;
  const words = markWords(others, applied);
  const shortcut = shortcutWords(mode);
  return (
    <IconButton
      aria-label="Plan"
      pressed={planning}
      {...(shortcut
        ? {
            shortcut,
            "aria-keyshortcuts": shortcut
              .replace("Ctrl", "Control")
              .replace("Cmd", "Meta"),
          }
        : {})}
      {...(words
        ? {
            mark: {
              kind: others.length > 0 ? "dot" : "ring",
              count: others.length,
              label: words,
            },
          }
        : {})}
      onClick={() => (planning ? exitScreenMode() : enterModeHere(mode))}
    >
      <PlanIcon />
    </IconButton>
  );
}
